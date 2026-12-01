importScripts('bank-store.js');

const files = {"index.html":"sha256-iGPCBGyZ8X4M0xqGS99VOBofkF8rrEPytB+EWM2DrbM=","pwa.js":"sha256-VTldBmA723krN2gU8C+P9mC1byc9/pRWlBL5Y/Zs2WY=","offline.css":"sha256-OuDqG6YjBBGJQJGZA0MINDUKJrqwy9PsrGvpmZPoQms=","manifest.webmanifest":"sha256-H8lUSawfCgfaqYCn1GBq6NKDQ+593A0NpR6MnYMXUGs=","icon-180.png":"sha256-nX6jzV97iMjvWk5EDNLKWPEvTm2ydBnnqYT5JNgt4nk=","icon-192.png":"sha256-nnyGRa/D6ZoQCVNBOuo5fciNBla/hExJRESRGE/Gnkg=","icon-512.png":"sha256-wmbrcHCfyBGp5YeZQG0pZn1ayNF08I7L+dE48nU4cos=","bank-store.js":"sha256-e5+FGukYZafjdqiw1gGgAOZffx/cF2fDCQZLaavGB54=","bank-panel.js":"sha256-0LwzwcE3XNtRFPMzxolWHlXMpKSM+SEY9JbEDNpPgkw=","bank-worker.js":"sha256-1Gqk6VtiUHOjVpJ0NGr+2RHR6NwVr8E1Rs0tFEag+70=","bank-history.js":"sha256-4aQjHS97mTk7e9nBd14w6T4MSMP17/oSoNGTFyxZ5Ps=","bank-templates/law.html":"sha256-2wsVtdtXicKelOL8CJv7eZrrC3ex+hVcW6A6m2J+UfQ=","bank-templates/science.html":"sha256-wLbzrOdYItNZguGyMJIRMxUtR4Sckz6JbsZP7mv8KtA=","bank-templates/external.html":"sha256-Jk425YDSEBYZYQq10WapwCH7TgpqvaJeS/7DOA2COYI="};
const onlinePages = {"law":"law_pilot/practice/worksheet.html","science":"classification_2027/practice/worksheet.html","external":"classification_2027/practice/external.html"};
const scope = self.registration.scope;
const prefix = 'repatent:' + scope + ':';
const shellPrefix = prefix + 'shell:';
const shellName = shellPrefix + 'd39e467e228d55596eca2c71';
const imageCache = prefix + 'images-v1';
const savedCache = prefix + 'subjects-v1';
const catalogCache = prefix + 'catalog-v1';
const absolute = path => new URL(path, scope).href;
const home = absolute('index.html');
const homeAlias = absolute('공부하기.html');
const shellURLs = new Set(Object.keys(files).map(absolute));
const pages = new Map(Object.entries(onlinePages).map(([code, path]) => [path, code]));
const onlineURLs = new Set([...pages.keys()].map(absolute));
const installedPath = new URL('installed/', scope).pathname;
const catalogURL = absolute('offline-catalog.json');
const downloads = new Map();

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shellName);
    const oldName = (await caches.keys()).find(name => name.startsWith(shellPrefix) && name !== shellName);
    const old = oldName && await caches.open(oldName);
    const manifestKey = absolute('.shell-integrity');
    const previous = old && await old.match(manifestKey);
    const fingerprints = previous ? await previous.json() : {};
    const requests = [];
    for (const [path, integrity] of Object.entries(files)) {
      const url = absolute(path);
      const reusable = fingerprints[path] === integrity && await old.match(url);
      if (reusable) await cache.put(url, reusable);
      else requests.push(new Request(url, {cache: 'reload', integrity}));
    }
    await cache.addAll(requests);
    await cache.put(manifestKey, new Response(JSON.stringify(files)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const previous = names.filter(n => n.startsWith(shellPrefix) && n !== shellName);
    // Existing installations may have their only offline catalog in the previous shell.
    const catalog = await caches.open(catalogCache);
    if (!await catalog.match(catalogURL)) {
      for (const name of previous.reverse()) {
        const saved = await (await caches.open(name)).match(catalogURL);
        if (saved) {
          await catalog.put(catalogURL, saved);
          break;
        }
      }
    }
    await Promise.all(previous.map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

let catalogPromise;
async function loadCatalog() {
  const cache = await caches.open(catalogCache);
  if (self.navigator.onLine !== false) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(catalogURL, {cache: 'no-cache', signal: controller.signal});
      if (response.ok) {
        const data = await response.clone().json();
        await cache.put(catalogURL, response);
        return data;
      }
    } catch {
      // The LAN host can be unavailable even when the device is online.
    } finally { clearTimeout(timeout); }
  }
  const saved = await cache.match(catalogURL);
  return saved ? saved.json() : {};
}

function catalog() {
  if (!catalogPromise) {
    catalogPromise = loadCatalog().finally(() => { catalogPromise = undefined; });
  }
  return catalogPromise;
}

function studyURL(group) {
  const url = new URL(group.page, scope);
  url.searchParams.set('subject', group.subject);
  return url.href;
}

async function status() {
  const groups = await catalog();
  const saved = await caches.open(savedCache);
  return Promise.all(Object.entries(groups).map(async ([id, group]) => {
    const page = studyURL(group);
    const snapshot = await saved.match(page);
    return {id, bank: group.bank, subject: group.subject, count: group.count, bytes: group.bytes, page,
      saved: !!snapshot, outdated: !!snapshot && snapshot.headers.get('X-Study-Revision') !== group.revision};
  }));
}

async function revision(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash.slice(0, 12), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function storeImage(cache, href) {
  const response = await fetch(href, {cache: 'reload'});
  if (!response.ok) throw new Error('문항 이미지를 받을 수 없습니다.');
  const bytes = await response.arrayBuffer();
  if (await revision(bytes) !== new URL(href).searchParams.get('v')) throw new Error('자료가 변경되었습니다. 다시 열어 저장해 주세요.');
  await cache.put(href, new Response(bytes, {headers: {'Content-Type': 'image/webp'}}));
}

async function saveSubject(group, notify) {
  const page = await fetch(absolute(group.page), {cache: 'no-cache'});
  if (!page.ok) throw new Error('문제은행 화면을 읽을 수 없습니다.');
  const bytes = await page.arrayBuffer();
  if (await revision(bytes) !== group.revision) throw new Error('문제은행 버전이 변경되었습니다. 다시 저장해 주세요.');
  const cache = await caches.open(imageCache);
  const existing = new Set((await cache.keys()).map(key => key.url));
  const missing = group.assets.map(absolute).filter(url => !existing.has(url));
  let done = group.assets.length - missing.length;
  let next = 0;
  let failure;
  notify(done, group.assets.length);
  async function downloadNext() {
    while (!failure && next < missing.length) {
      const url = missing[next++];
      try {
        await storeImage(cache, url);
        done++;
        if (done % 10 === 0 || done === group.assets.length) notify(done, group.assets.length);
      } catch (error) {
        failure = error;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(6, missing.length)}, downloadNext));
  if (failure) throw failure;
  // Publish the new subject page only once every referenced image is available.
  // On interruption the preceding snapshot stays usable and a retry reuses the images.
  const saved = await caches.open(savedCache);
  await saved.put(studyURL(group), new Response(bytes, {
    headers: {'Content-Type': 'text/html; charset=utf-8', 'X-Study-Revision': group.revision}
  }));
}

async function save(id, port) {
  const groups = await catalog();
  const group = groups[id];
  if (!group) throw new Error('과목을 찾을 수 없습니다.');
  let job = downloads.get(id);
  if (!job) {
    const ports = new Set([port]);
    const notify = (done, total) => {
      for (const listener of ports) listener.postMessage({progress: true, done, total});
    };
    job = {ports, finished: saveSubject(group, notify).finally(() => downloads.delete(id))};
    downloads.set(id, job);
  } else job.ports.add(port);
  await job.finished;
}

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (!port) return;
  if (event.data?.action === 'package-ready') {
    port.postMessage({packageReady: true});
    return;
  }
  event.waitUntil((async () => {
    try {
      if (event.data?.action === 'save') await save(event.data.id, port);
      else if (event.data?.action !== 'status') throw new Error('알 수 없는 요청입니다.');
      port.postMessage({groups: await status()});
    } catch (error) {
      port.postMessage({error: error.name === 'QuotaExceededError' ? '기기의 여유 공간을 확보한 뒤 다시 저장해 주세요.' :
        '저장을 완료하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'});
    }
  })());
});

async function route(request, url) {
  const base = url.origin + url.pathname;
  if (url.searchParams.has('v') && url.pathname.endsWith('.webp')) {
    const cache = await caches.open(imageCache);
    return (await cache.match(request)) || fetch(request);
  }
  const cache = await caches.open(shellName);
  if (base === scope || base === homeAlias || base === home) return (await cache.match(home)) || fetch(request);
  if (request.mode === 'navigate' && onlineURLs.has(base)) {
    if (url.searchParams.has('subject')) {
      const saved = await caches.open(savedCache);
      const snapshot = await saved.match(url.href);
      if (snapshot) return snapshot;
    }
    // Bare bank links use the full question pool online. When disconnected,
    // take the learner to their complete saved subjects instead of a broken mixed sheet.
    if (self.navigator.onLine === false) return Response.redirect(home + '#offline', 302);
    try {
      const response = await fetch(request, {cache: 'no-store'});
      return response.ok || response.status < 500 ? response : Response.redirect(home + '#offline', 302);
    }
    catch { return Response.redirect(home + '#offline', 302); }
  }
  return (await cache.match(base)) || fetch(request);
}

const inlineMedia = {
  webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', avif: 'image/avif', pdf: 'application/pdf'
};

function fileResponse(file, request, name) {
  const extension = name.split('.').pop().toLowerCase();
  const type = Object.hasOwn(inlineMedia, extension) ? inlineMedia[extension] : null;
  const headers = new Headers({
    'Content-Type': type || 'application/octet-stream', 'Content-Length': String(file.size),
    'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store'
  });
  if (!type) headers.set('Content-Disposition', 'attachment');
  // Safari's PDF reader asks for individual byte ranges, often starting with bytes=0-1.
  const requested = request.headers.get('Range');
  let body = file;
  let status = 200;
  if (requested && request.method === 'GET') {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(requested.trim());
    // Unsupported range units or multipart requests can be answered with the whole file.
    if (m && (m[1] || m[2])) {
      const first = m[1] ? Number(m[1]) : Math.max(0, file.size - Number(m[2]));
      const last = m[1] && m[2] ? Math.min(Number(m[2]), file.size - 1) : file.size - 1;
      if (first > last || first >= file.size) {
        headers.set('Content-Range', 'bytes */' + file.size);
        headers.set('Content-Length', '0');
        return new Response(null, {status: 416, headers});
      }
      body = file.slice(first, last + 1);
      headers.set('Content-Range', `bytes ${first}-${last}/${file.size}`);
      headers.set('Content-Length', String(body.size));
      status = 206;
    }
  }
  return new Response(request.method === 'HEAD' ? null : body, {status, headers});
}

async function installed(request, url) {
  let parts;
  try {
    parts = url.pathname.slice(installedPath.length).split('/').map(decodeURIComponent);
  } catch {
    return new Response(null, {status: 400});
  }
  const version = parts.shift();
  if (!version || !parts.length || parts.some(s => !s || s === '.' || s === '..' || /[\\/\u0000]/.test(s))) {
    return new Response(null, {status: 404});
  }
  try {
    const active = await BankStore.active(scope);
    if (!active || active.version !== version) {
      return new Response('문제은행이 교체되었습니다. 홈 화면에서 다시 열어 주세요.', {
        status: 410, headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}
      });
    }
    const code = pages.get(parts.join('/'));
    if (code) {
      const cache = await caches.open(shellName);
      const [template, data] = await Promise.all([
        cache.match(absolute('bank-templates/' + code + '.html')),
        BankStore.readBank(scope, version, code)
      ]);
      if (!template || !data) return new Response(null, {status: 404});
      const markup = request.method === 'HEAD' ? null :
        (await template.text()).replace('__BANK_JSON__', () => JSON.stringify(data).replace(/</g, '\\u003c'));
      return new Response(markup, {headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
      }});
    }
    const root = await BankStore.directory(scope);
    let dir = await root.getDirectoryHandle(version);
    const name = parts.pop();
    for (const part of parts) dir = await dir.getDirectoryHandle(part);
    const handle = await dir.getFileHandle(name);
    return fileResponse(await handle.getFile(), request, name);
  } catch (error) {
    return new Response(null, {status: ['NotFoundError', 'TypeMismatchError'].includes(error.name) ? 404 : 503});
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (!request.url.startsWith(scope)) return;
  const url = new URL(request.url);
  if (url.pathname.startsWith(installedPath)) {
    event.respondWith(['GET', 'HEAD'].includes(request.method) ? installed(request, url) :
      new Response(null, {status: 405, headers: {'Allow': 'GET, HEAD'}}));
    return;
  }
  if (request.method !== 'GET') return;
  const base = url.origin + url.pathname;
  if (shellURLs.has(base) || onlineURLs.has(base) || base === homeAlias || base === scope || (url.searchParams.has('v') && url.pathname.endsWith('.webp'))) {
    event.respondWith(route(request, url));
  }
});
