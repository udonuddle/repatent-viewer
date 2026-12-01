(() => {
  'use strict';
  const root = new URL('./', document.currentScript.src);
  const panel = document.documentElement.hasAttribute('data-local-only') ? null : document.getElementById('offline');
  const select = document.getElementById('offline-subject');
  const button = document.getElementById('offline-save');
  const status = document.getElementById('offline-status');
  const savedList = document.getElementById('offline-saved');
  let registration, groups = [], busy = false;

  function say(text) {
    if (status) status.textContent = text;
  }

  function message(action, id, progress) {
    const worker = registration.active;
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      let timer;
      function close() {
        clearTimeout(timer);
        channel.port1.close();
      }
      function resetTimer() {
        clearTimeout(timer);
        timer = setTimeout(() => {
          close();
          reject(new Error('응답이 지연되고 있습니다. 다시 시도해 주세요.'));
        }, 90000);
      }
      channel.port1.onmessage = ({data}) => {
        if (data.progress) {
          resetTimer();
          if (progress) progress(data);
          return;
        }
        close();
        if (data.error) reject(new Error(data.error));
        else resolve(data.groups);
      };
      resetTimer();
      worker.postMessage({action, id}, [channel.port2]);
    });
  }

  function updateSelection() {
    if (!panel || !groups.length) return;
    const selected = groups.find(g => g.id === select.value);
    document.getElementById('offline-size').textContent =
      selected.count.toLocaleString('ko-KR') + '문항 · 이미지 ' + (selected.bytes / 1000000).toFixed(1) + ' MB';
    button.disabled = busy || (selected.saved && !selected.outdated);
    button.textContent = selected.saved ? (selected.outdated ? '과목 업데이트' : '저장 완료') : '이 과목 저장';
    select.disabled = busy;
  }

  function render(list) {
    groups = list;
    if (!panel) return;
    if (!select.options.length) {
      const banks = new Map();
      for (const group of groups) {
        if (!banks.has(group.bank)) {
          const optgroup = document.createElement('optgroup');
          optgroup.label = group.bank;
          banks.set(group.bank, optgroup);
          select.append(optgroup);
        }
        banks.get(group.bank).append(new Option(group.subject, group.id));
      }
    }
    savedList.replaceChildren();
    for (const group of groups.filter(g => g.saved)) {
      const item = document.createElement('li'), link = document.createElement('a');
      link.href = group.page;
      link.textContent = group.bank + ' · ' + group.subject + ' 풀기';
      item.append(link);
      savedList.append(item);
    }
    document.getElementById('offline-controls').hidden = false;
    updateSelection();
  }

  async function download(group) {
    busy = true;
    updateSelection();
    try {
      say(group.subject + ' 저장 준비 중…');
      render(await message('save', group.id, ({done, total}) => {
        say(group.subject + ' 이미지 저장 중 · ' + done + ' / ' + total);
      }));
      say(group.subject + ' 저장 완료. 아래 과목을 열어 공부하세요.');
      return true;
    } catch (error) {
      say(error.message);
      return false;
    } finally {
      busy = false;
      updateSelection();
    }
  }

  async function refresh() {
    if (!panel || !registration || busy || !registration.active) return;
    try {
      render(await message('status'));
      if (navigator.onLine) {
        for (const group of groups.filter(g => g.outdated)) {
          if (busy || !await download(group)) break;
        }
      }
    } catch (error) { say(error.message); }
  }

  async function start() {
    if (!window.isSecureContext || !('serviceWorker' in navigator) || location.protocol === 'file:') {
      say('오프라인 과목을 저장하려면 Safari에서 공부하기 HTTPS 주소를 여세요.');
      return;
    }
    if (select) {
      select.onchange = updateSelection;
      button.onclick = () => download(groups.find(g => g.id === select.value));
    }
    try {
      registration = await navigator.serviceWorker.register(new URL('sw.js', root), {scope: root.href, updateViaCache: 'none'});
      const installing = registration.installing;
      if (installing && !registration.active) installing.addEventListener('statechange', () => {
        if (installing.state === 'redundant') say('오프라인 준비에 실패했습니다. 연결을 확인하고 새로고침해 주세요.');
      });
      registration = await navigator.serviceWorker.ready;
      navigator.serviceWorker.addEventListener('controllerchange', refresh);
      say(navigator.onLine ? '' : '인터넷 연결이 없습니다. 저장한 과목을 선택하세요.');
      await refresh();
      window.addEventListener('online', refresh);
      window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
    } catch { say('오프라인 저장을 준비하지 못했습니다. 연결을 확인하고 새로고침해 주세요.'); }
  }
  start();
})();
