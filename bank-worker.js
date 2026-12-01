'use strict';
importScripts('bank-store.js');

const scope = new URL('./', self.location.href).href;
const pages = {
  law: 'law_pilot/practice/worksheet.html',
  science: 'classification_2027/practice/worksheet.html',
  external: 'classification_2027/practice/external.html'
};
const homeResources = [
  'law_pilot/law_type_catalog.xlsx', 'classification_2027/question_index.xlsx',
  'classification_2027/external_review.csv', 'classification_2027/practice/practice_12.pdf',
  'classification_2027/practice/practice_12_key.pdf'
];
const decoder = new TextDecoder('utf-8', {fatal: true});
const metadataLimit = 24 * 1024 * 1024;
const footerSize = 22;
const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function requireValue(test, message) {
  if (!test) throw new Error(message);
}

function zipPath(name) {
  // These names become both OPFS segments and relative URL paths.
  return name.length <= 1024 && name.split('/').every(part =>
    part && part !== '.' && part !== '..' && part.length <= 240 &&
    !/[\\:%?#<>"|*\u0000-\u001f\u007f]/u.test(part) && part.trim() === part);
}

function isAsset(path) {
  return /\.(?:webp|pdf|hwp|zip|csv|xlsx)$/i.test(path);
}

async function zipEntries(file) {
  requireValue(file.size >= footerSize, 'ZIP 파일이 너무 짧습니다.');
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65535 - footerSize)).arrayBuffer());
  let end = tail.byteLength - footerSize;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
    end + footerSize + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  requireValue(end >= 0, 'ZIP 파일의 끝을 찾을 수 없습니다. 다운로드를 확인하세요.');
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  requireValue(!tail.getUint16(end + 4, true) && !tail.getUint16(end + 6, true) &&
    tail.getUint16(end + 8, true) === count && count !== 65535 && length <= metadataLimit &&
    start + length === file.size - tail.byteLength + end,
  '분할 ZIP 또는 ZIP64 형식은 지원하지 않습니다. 일반 ZIP으로 선택하세요.');
  const buffer = await file.slice(start, start + length).arrayBuffer();
  const view = new DataView(buffer);
  const entries = new Map();
  let offset = 0;
  for (let i = 0; i < count; i++) {
    requireValue(offset + 46 <= length && view.getUint32(offset, true) === 0x02014b50, 'ZIP 파일 목록이 손상되었습니다.');
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const compressed = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    requireValue(next <= length && !view.getUint16(offset + 34, true) && local + 30 <= start &&
      !(flags & ~0x080e) && [0, 8].includes(method), '암호화되었거나 지원하지 않는 압축 형식입니다.');
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength));
    const path = name.endsWith('/') ? name.slice(0, -1) : name;
    requireValue(zipPath(path), '파일 이름 또는 경로가 올바르지 않습니다.');
    if (!name.endsWith('/')) {
      requireValue(!entries.has(path) && local + 30 + compressed <= start && (method || size === compressed),
        'ZIP 안에 중복되거나 손상된 파일이 있습니다.');
      entries.set(path, {name, flags, method, crc, compressed, size, local, boundary: start});
    }
    offset = next;
  }
  requireValue(offset === length, 'ZIP 파일 목록의 길이가 올바르지 않습니다.');
  return entries;
}

async function readEntry(file, entry, consume) {
  const {local, method, flags, compressed, size} = entry;
  const header = new DataView(await file.slice(local, local + 30).arrayBuffer());
  const nameBytes = header.getUint16(26, true);
  const dataStart = local + 30 + nameBytes + header.getUint16(28, true);
  requireValue(header.getUint32(0, true) === 0x04034b50 && header.getUint16(6, true) === flags &&
    header.getUint16(8, true) === method && dataStart + compressed <= entry.boundary &&
    decoder.decode(await file.slice(local + 30, local + 30 + nameBytes).arrayBuffer()) === entry.name,
  'ZIP 내부 파일의 위치가 올바르지 않습니다.');
  const payload = file.slice(dataStart, dataStart + compressed);
  let stream;
  // Keep small file-backed streams out of the native inflater on iOS WebKit.
  if (method === 8 && compressed <= 256 * 1024 && typeof FileReaderSync === 'function') {
    const bytes = new Uint8Array(new FileReaderSync().readAsArrayBuffer(payload));
    stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      }
    });
  } else stream = payload.stream();
  if (method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  let seen = 0, crc = 0xffffffff;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      seen += value.length;
      requireValue(seen <= size, '압축 해제 크기가 ZIP에 기록된 값과 다릅니다.');
      for (let i = 0; i < value.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ value[i]) & 255];
      consume(value);
    }
    requireValue(seen === size && ((crc ^ 0xffffffff) >>> 0) === entry.crc, 'ZIP 내부 파일 검증에 실패했습니다.');
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function readText(file, entry, maxBytes = metadataLimit) {
  requireValue(entry && entry.size <= maxBytes, '문제 데이터 파일이 없거나 너무 큽니다.');
  const bytes = new Uint8Array(entry.size);
  let offset = 0;
  await readEntry(file, entry, part => { bytes.set(part, offset); offset += part.length; });
  return decoder.decode(bytes);
}

function parseJSON(text) {
  return JSON.parse(text, (key, value) => {
    requireValue(!['__proto__', 'prototype', 'constructor'].includes(key), '문제 데이터의 항목 이름이 잘못되었습니다.');
    return value;
  });
}

async function bankFiles(file, entries) {
  if (entries.has('bank-package.json')) {
    const manifest = parseJSON(await readText(file, entries.get('bank-package.json'), 65536));
    requireValue(manifest.format === 'repatent-bank' && manifest.version === 1 &&
      manifest.banks && typeof manifest.banks === 'object' && !Array.isArray(manifest.banks),
    '지원하지 않는 문제은행 패키지 버전입니다.');
    const banks = Object.entries(manifest.banks);
    requireValue(banks.length > 0 && banks.every(([code, path]) =>
      Object.hasOwn(pages, code) && path === 'banks/' + code + '.json' && entries.has(path)), '문제은행 목록을 확인하세요.');
    return banks;
  }
  const banks = Object.entries(pages).filter(([, path]) => entries.has(path));
  requireValue(banks.length, '문제은행 ZIP을 선택하세요.');
  return banks;
}

function validateBank(code, bank, entries) {
  const error = '문항 데이터 또는 연결된 원본 자료를 확인하세요. (' + code + ')';
  const check = test => requireValue(test, error);
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const text = value => typeof value === 'string' && value.length > 0;
  const natural = value => Number.isSafeInteger(value) && value > 0;
  const dimensions = wh => Array.isArray(wh) && wh.length === 2 && wh.every(natural);
  const answers = (values, max) => Array.isArray(values) && values.length && values.every(n => natural(n) && n <= max);
  const directory = pages[code].split('/').slice(0, -1);
  function asset(reference, image = false) {
    check(text(reference) && !/[\\:%?\u0000-\u001f]/u.test(reference) && !reference.startsWith('/'));
    const [path, fragment, ...more] = reference.split('#');
    check(!more.length && (fragment === undefined || /^page=\d+$/.test(fragment)));
    const segments = path.split('/');
    const base = [...directory];
    while (segments[0] === '..') {
      check(base.length);
      base.pop();
      segments.shift();
    }
    check(zipPath(segments.join('/')));
    const name = [...base, ...segments].join('/');
    check((image ? /\.webp$/i.test(name) : /\.(?:pdf|hwp|zip|xlsx|csv)$/i.test(name)) && entries.has(name));
  }
  check(object(bank) && Array.isArray(bank.questions) && bank.questions.length);
  if (code === 'external') {
    check(object(bank.images) && object(bank.archivedChoices));
    for (const image of Object.values(bank.images)) {
      check(object(image) && dimensions(image.wh));
      asset(image.path, true);
    }
    for (const choices of Object.values(bank.archivedChoices)) check(natural(choices) && choices <= 10);
  } else {
    check(object(bank.years));
    for (const year of Object.values(bank.years)) {
      check(object(year));
      asset(year.key);
      if (code === 'law') {
        check(object(year.papers));
        for (const paper of Object.values(year.papers)) asset(paper.path);
      } else asset(year.paper);
    }
    if (code === 'science') {
      check(Array.isArray(bank.focus) && bank.focus.every(row =>
        object(row) && text(row.title) && text(row.subject) && Array.isArray(row.ids) && row.ids.every(text)));
    }
  }
  const ids = new Set(), subjects = new Set();
  for (const q of bank.questions) {
    check(object(q) && text(q.id) && !ids.has(q.id) && text(q.subject) && !Object.hasOwn(q, 'selectedSource'));
    ids.add(q.id);
    subjects.add(q.subject);
    if (code === 'external') {
      check(text(q.unitCode) && text(q.unit) && text(q.tier) && natural(q.choices) &&
        q.choices <= 10 && answers(q.ans, q.choices) && Array.isArray(q.sources) && q.sources.length);
      for (const source of q.sources) {
        check(object(source) && Object.hasOwn(bank.images, source.image) && natural(source.year) &&
          natural(source.n) && text(source.exam) && text(source.occurrence) &&
          (!Object.hasOwn(source, 'ans') || answers(source.ans, q.choices)));
        asset(source.paper);
        asset(source.key);
      }
      if (q.anchor) asset(q.anchor.paper);
    } else {
      check(natural(q.year) && natural(q.n) && Object.hasOwn(bank.years, q.year) && dimensions(q.wh) && answers(q.ans, 5));
      if (code === 'law') {
        check(text(q.type) && text(q.kind) && text(q.area) && natural(q.paper) && Object.hasOwn(bank.years[q.year].papers, q.paper));
      } else check(text(q.unit) && Array.isArray(q.tags) && q.tags.every(text));
      asset(q.imagePath, true);
    }
  }
  return {code, count: ids.size, subjects: Array.from(subjects).sort((a, b) => a.localeCompare(b, 'ko'))};
}

function activeBank(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('state').objectStore('state').get('active');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function publish(db, bank, data) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['banks', 'state'], 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('문제은행 교체가 중단되었습니다.'));
    const store = tx.objectStore('banks');
    try {
      store.clear();
      for (const [code, value] of data) store.put(value, [bank.version, code]);
      tx.objectStore('state').put(bank, 'active');
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

async function discardOtherVersions(root, keep) {
  for await (const [name, handle] of root.entries()) {
    if (handle.kind === 'directory' && name !== keep) await root.removeEntry(name, {recursive: true});
  }
}

async function importFile(file) {
  const entries = await zipEntries(file);
  const banks = await bankFiles(file, entries);
  const assets = [...entries.values()].filter(entry => isAsset(entry.name));
  const total = [...banks.map(([, path]) => entries.get(path)), ...assets].reduce((sum, entry) => sum + entry.size, 0);
  let done = 0, lastUpdate = 0;
  function progress(phase, force = false) {
    if (force || performance.now() - lastUpdate > 180) {
      self.postMessage({type: 'progress', done, total, phase});
      lastUpdate = performance.now();
    }
  }
  const root = await BankStore.directory(scope);
  const db = await BankStore.open(scope);
  const version = crypto.randomUUID();
  let stagingCreated = false, installed = false;
  try {
    const old = await activeBank(db);
    await discardOtherVersions(root, old?.version);
    const estimate = await navigator.storage.estimate();
    if (estimate.quota && Number.isFinite(estimate.usage)) {
      requireValue(estimate.quota - estimate.usage >= total, '기기 저장 공간이 부족합니다. 공간을 확보한 후 다시 선택하세요.');
    }
    const summary = {version, size: file.size, count: 0, banks: [], name: file.name,
      resources: homeResources.filter(path => entries.has(path))};
    const data = new Map();
    progress('문항 확인 중', true);
    for (const [code, path] of banks) {
      const entry = entries.get(path);
      let json = await readText(file, entry);
      if (path.endsWith('.html')) {
        const marker = '<script id="data" type="application/json">';
        const start = json.indexOf(marker);
        const end = json.indexOf('</script>', start + marker.length);
        requireValue(start >= 0 && end > start, '기존 ZIP에서 문항 데이터를 찾을 수 없습니다.');
        json = json.slice(start + marker.length, end);
      }
      const bank = parseJSON(json);
      const details = validateBank(code, bank, entries);
      data.set(code, bank);
      summary.banks.push(details);
      summary.count += details.count;
      done += entry.size;
    }
    const staging = await root.getDirectoryHandle(version, {create: true});
    stagingCreated = true;
    const dirs = new Map([['', staging]]);
    for (const entry of assets) {
      const parts = entry.name.split('/');
      const filename = parts.pop();
      let dir = staging, prefix = '';
      for (const part of parts) {
        prefix += part + '/';
        if (!dirs.has(prefix)) dirs.set(prefix, await dir.getDirectoryHandle(part, {create: true}));
        dir = dirs.get(prefix);
      }
      const handle = await dir.getFileHandle(filename, {create: true});
      const writer = await handle.createSyncAccessHandle();
      let at = 0;
      try {
        await readEntry(file, entry, bytes => {
          let offset = 0;
          while (offset < bytes.length) {
            const written = writer.write(bytes.subarray(offset), {at});
            requireValue(written > 0, '기기에 파일을 쓸 수 없습니다. 저장 공간을 확인하세요.');
            at += written;
            offset += written;
          }
          done += bytes.length;
          progress('자료 저장 중');
        });
      } finally {
        writer.close();
      }
    }
    progress('문제은행 교체 중', true);
    await publish(db, summary, data);
    installed = true;
    // Cleanup can resume after an interruption; the active pointer is already durable.
    await discardOtherVersions(root, version).catch(() => {});
    return summary;
  } finally {
    if (!installed && stagingCreated) await root.removeEntry(version, {recursive: true}).catch(() => {});
  }
}

self.onmessage = async ({data}) => {
  try {
    requireValue(data.file instanceof File, '문제은행 ZIP을 선택하세요.');
    requireValue(navigator.locks && navigator.storage?.getDirectory && self.DecompressionStream &&
      self.FileSystemFileHandle?.prototype.createSyncAccessHandle,
    'ZIP 가져오기에는 최신 iOS·iPadOS Safari 또는 OPFS를 지원하는 브라우저가 필요합니다.');
    // Check raw DEFLATE support before allocating storage.
    new DecompressionStream('deflate-raw');
    // A just-terminated worker may need a moment to release the previous OPFS writer and lock.
    const waiting = new AbortController();
    const timeout = setTimeout(() => waiting.abort(), 5000);
    try {
      const summary = await navigator.locks.request('repatent-bank-import:' + scope, {signal: waiting.signal}, () => {
        clearTimeout(timeout);
        return importFile(data.file);
      });
      self.postMessage({type: 'complete', bank: summary});
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    const errors = {
      QuotaExceededError: '저장 공간이 부족합니다. 공간을 확보한 뒤 다시 시도하세요.',
      AbortError: '다른 창에서 문제은행을 가져오는 중입니다. 잠시 후 다시 시도하세요.'
    };
    self.postMessage({type: 'error', message: errors[error.name] || error.message || 'ZIP을 가져올 수 없습니다.'});
  }
};
