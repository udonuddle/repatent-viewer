// All installed bank versions share this append-only notebook at the app's scope.
(() => {
  'use strict';
  const codes = ['law', 'science', 'external'];
  const root = new URL('./', document.currentScript.src).pathname;
  const dbName = 'repatent-notebook:' + root;
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(dbName) : null;
  const legacyPrefix = code => 'repatent.' + code + '.notebook.v1.';
  const migrated = new Set();
  let opening;

  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('batches');
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); opening = undefined; };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    }).catch(err => { opening = undefined; throw err; });
    return opening;
  }

  const invalid = () => new Error('풀이 기록 JSON의 형식을 확인하세요.');
  const collision = () => new Error('동일한 기록 번호에 서로 다른 답안이 있습니다.');
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
  const questionId = value => typeof value === 'string' && value.length > 0;
  const confidence = value => ['', 'sure', 'unsure'].includes(value);

  // Unlike a visible worksheet, a backup may also contain questions from an older edition.
  function normalize(code, value) {
    if (!value || !uuid(value.id) || !Number.isSafeInteger(value.time) ||
        value.time < 0 || value.time > 8640000000000000) throw invalid();
    const {id, time} = value;
    if ('target' in value) {
      const c = value.changes;
      if (!uuid(value.target) || !questionId(value.question) || !c || typeof c !== 'object' ||
          !Object.keys(c).length || Object.keys(c).some(key => !['confidence', 'memo'].includes(key)) ||
          ('confidence' in c && !confidence(c.confidence)) || ('memo' in c && typeof c.memo !== 'string')) throw invalid();
      const changes = {};
      if ('confidence' in c) changes.confidence = c.confidence;
      if ('memo' in c) changes.memo = c.memo;
      return {id, time, target: value.target, question: value.question, changes};
    }
    const seen = new Set();
    const choice = n => Number.isSafeInteger(n) && n >= 1 && (code === 'external' || n <= 5);
    if (!Array.isArray(value.answers) || !value.answers.length) throw invalid();
    const answers = value.answers.map(a => {
      if (!a || !questionId(a.question) || seen.has(a.question) || !choice(a.choice) ||
          !Array.isArray(a.key) || !a.key.length || !a.key.every(choice) ||
          new Set(a.key).size !== a.key.length || (a.confidence !== undefined && !confidence(a.confidence)) ||
          (a.memo !== undefined && typeof a.memo !== 'string')) throw invalid();
      seen.add(a.question);
      const answer = {question: a.question, choice: a.choice, key: [...a.key].sort(),
        confidence: a.confidence ?? '', memo: a.memo ?? ''};
      if (a.source !== undefined) {
        if (code !== 'external' || typeof a.source !== 'string') throw invalid();
        answer.source = a.source;
      }
      return answer;
    });
    return {id, time, answers};
  }

  // Validate the whole backup before writing. Conflicting immutable IDs abort the whole
  // transaction; matching IDs are idempotent across imports and simultaneous tabs.
  async function merge(groups) {
    const unique = new Map();
    for (const [code, items] of Object.entries(groups)) {
      if (!codes.includes(code) || !Array.isArray(items)) throw invalid();
      for (const item of items) {
        const batch = normalize(code, item);
        const key = code + '/' + batch.id;
        const existing = unique.get(key);
        if (existing && JSON.stringify(existing) !== JSON.stringify(batch)) throw collision();
        unique.set(key, batch);
      }
    }
    if (!unique.size) return 0;
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('batches', 'readwrite');
      const store = tx.objectStore('batches');
      let error, count = 0;
      const changed = new Set();
      for (const [key, batch] of unique) {
        const req = store.get(key);
        req.onsuccess = () => {
          if (error) return;
          if (req.result !== undefined) {
            if (JSON.stringify(req.result) !== JSON.stringify(batch)) {
              error = collision();
              tx.abort();
            }
            return;
          }
          store.add(batch, key);
          count += batch.answers?.length || 1;
          changed.add(key.split('/')[0]);
        };
      }
      tx.oncomplete = () => {
        if (changed.size) channel?.postMessage([...changed]);
        resolve(count);
      };
      tx.onabort = () => reject(error || tx.error || new Error('풀이 기록 저장이 중단됐습니다.'));
    });
  }

  async function migrate(code) {
    let warning = '';
    const prefix = legacyPrefix(code);
    let names;
    try { names = Object.keys(localStorage); } catch { return '이전 기기 기록을 읽을 수 없습니다.'; }
    for (const name of names) {
      if (!name.startsWith(prefix) || migrated.has(name)) continue;
      try {
        await merge({[code]: JSON.parse(localStorage.getItem(name))});
        migrated.add(name);
      } catch { warning = '이전 풀이 기록 일부를 옮기지 못했습니다.'; }
    }
    return warning;
  }

  async function read(code) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('batches');
      const range = IDBKeyRange.bound(code + '/', code + '/\uffff');
      const req = tx.objectStore('batches').getAll(range);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  function notebook(code, batches, pending, render) {
    let warning = '';
    async function load() {
      try {
        warning = await migrate(code);
        for (const entry of await read(code)) batches.set(entry.id, entry);
        for (const entry of pending.values()) batches.set(entry.id, entry);
      } catch { warning = '이 브라우저에서 풀이 기록 저장소를 열 수 없습니다.'; }
      render(warning);
    }
    channel?.addEventListener('message', event => { if (event.data.includes(code)) load(); });
    window.addEventListener('pageshow', event => { if (event.persisted) load(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
    async function save(additions) {
      for (const batch of additions) {
        batches.set(batch.id, batch);
        pending.set(batch.id, batch);
      }
      const queued = [...pending.values()];
      // Quiz scoring and the note editor use the new entries immediately.
      render(warning);
      try {
        await merge({[code]: queued});
        for (const batch of queued) pending.delete(batch.id);
        render(warning);
        return true;
      } catch {
        render(warning);
        return false;
      }
    }
    async function restore(items) {
      const count = await merge({[code]: items});
      await load();
      return count;
    }
    return {load, save, restore};
  }

  function parseBackup(data) {
    if (data?.format === 'repatent-history' && data.version === 1 && data.banks &&
        typeof data.banks === 'object' && !Array.isArray(data.banks) && Object.keys(data.banks).length) return data.banks;
    const code = codes.find(c => data?.format === 'repatent-' + c + '-history');
    if (code && [1, 2].includes(data.version)) return {[code]: data.batches};
    throw invalid();
  }

  function setupPanel() {
    const input = document.getElementById('bank-history-file');
    if (!input) return;
    const status = document.getElementById('bank-history-status');
    const readButton = document.getElementById('bank-history-import');
    const saveButton = document.getElementById('bank-history-export');
    readButton.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      readButton.disabled = saveButton.disabled = true;
      try {
        const groups = parseBackup(JSON.parse(await file.text()));
        const warnings = await Promise.all(codes.map(migrate));
        const count = await merge(groups);
        status.textContent = [count ? '풀이 기록 ' + count.toLocaleString('ko-KR') + '건을 추가했습니다.' :
          '추가할 새 기록이 없습니다.', ...new Set(warnings.filter(Boolean))].join(' ');
      } catch (error) { status.textContent = '기록을 불러오지 못했습니다. ' + error.message; }
      finally { input.value = ''; readButton.disabled = saveButton.disabled = false; }
    };
    saveButton.onclick = async () => {
      readButton.disabled = saveButton.disabled = true;
      try {
        const warnings = await Promise.all(codes.map(migrate));
        const entries = await Promise.all(codes.map(async code => [code, await read(code)]));
        const data = {format: 'repatent-history', version: 1, banks: Object.fromEntries(entries)};
        const url = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
        const link = document.createElement('a');
        link.href = url;
        link.download = '변리사-풀이기록-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        status.textContent = ['풀이 기록 JSON을 내보냈습니다.', ...new Set(warnings.filter(Boolean))].join(' ');
      } catch { status.textContent = '풀이 기록을 내보내지 못했습니다.'; }
      finally { readButton.disabled = saveButton.disabled = false; }
    };
  }
  window.BankHistory = {notebook};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupPanel, {once: true});
  else setupPanel();
})();
