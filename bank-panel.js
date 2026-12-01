(() => {
  'use strict';
  const root = new URL('./', document.currentScript.src);
  const get = id => document.getElementById(id);
  const button = get('bank-import'), input = get('bank-file'), status = get('bank-status');
  const progress = get('bank-progress');
  const cards = [...document.querySelectorAll('.banks [data-bank-code]')];
  const resources = [...document.querySelectorAll('.resources a')];
  for (const link of [...cards, ...resources]) link.dataset.originalPath = link.getAttribute('href');
  let busy = false, ready = false, checking = 0;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('bank-updates:' + root.href) : null;

  function size(bytes) {
    return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GiB' : Math.round(bytes / 1024 ** 2) + ' MiB';
  }

  async function storage() {
    try {
      const {quota, usage} = await navigator.storage.estimate();
      if (Number.isFinite(quota) && Number.isFinite(usage)) {
        get('bank-space').textContent = '앱에서 사용할 수 있는 예상 여유 공간 ' + size(Math.max(0, quota - usage));
      }
    } catch { get('bank-space').textContent = ''; }
  }

  async function installed() {
    const current = ++checking;
    const bank = await BankStore.active(root.href);
    if (current !== checking) return;
    get('bank-installed').textContent = bank
      ? bank.count.toLocaleString('ko-KR') + '문항 · 원본 ZIP ' + size(bank.size) + ' · 오프라인 사용 가능'
      : '이 기기에 불러온 문제은행이 없습니다.';
    if (!bank) return;
    document.documentElement.dataset.bankActive = '';
    const base = new URL('installed/' + encodeURIComponent(bank.version) + '/', root);
    for (const card of cards) {
      const info = bank.banks.find(b => b.code === card.dataset.bankCode);
      card.hidden = !info;
      if (!info) continue;
      card.href = new URL(card.dataset.originalPath, base);
      card.querySelector('.subjects').textContent = info.subjects.join(' · ');
      card.querySelector('.meta').textContent = info.count.toLocaleString('ko-KR') + '문항';
    }
    for (const link of resources) {
      link.href = new URL(link.dataset.originalPath, base);
      if (Array.isArray(bank.resources)) link.closest('li').hidden = !bank.resources.includes(link.dataset.originalPath);
    }
    for (const section of document.querySelectorAll('.resources section')) {
      section.hidden = !section.querySelector('li:not([hidden])');
    }
  }

  async function onChange() {
    try { await Promise.all([installed(), storage()]); }
    catch { status.textContent = '이 기기의 문제은행 저장소를 열 수 없습니다.'; }
  }

  function checkController() {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) return;
    const messages = new MessageChannel();
    const timer = setTimeout(() => messages.port1.close(), 5000);
    messages.port1.onmessage = ({data}) => {
      clearTimeout(timer);
      messages.port1.close();
      ready = data?.packageReady === true;
      button.disabled = busy || !ready;
      if (ready && !busy && status.dataset.waiting) {
        status.textContent = '';
        delete status.dataset.waiting;
      }
    };
    sw.postMessage({action: 'package-ready'}, [messages.port2]);
  }

  function importFile(file) {
    if (!file || busy || !ready) return;
    busy = true;
    button.disabled = true;
    progress.hidden = false;
    progress.removeAttribute('value');
    status.textContent = 'ZIP을 확인하는 중입니다.';
    let worker, lastSpaceUpdate = 0;
    function finish(message) {
      worker?.terminate();
      busy = false;
      button.disabled = !ready;
      progress.hidden = true;
      status.textContent = message;
      onChange();
    }
    try {
      navigator.storage.persist?.().catch(() => {});
      worker = new Worker(new URL('bank-worker.js', root));
      worker.onmessage = ({data}) => {
        if (data.type === 'progress') {
          if (performance.now() - lastSpaceUpdate >= 3000) {
            lastSpaceUpdate = performance.now();
            storage();
          }
          if (data.total > 0) {
            progress.max = data.total;
            progress.value = data.done;
            status.textContent = (data.phase || '저장 중') + ' · ' + Math.floor(100 * data.done / data.total) + '%';
          } else status.textContent = data.phase || '준비 중입니다.';
        } else if (data.type === 'complete') {
          finish('가져오기 완료. 아래 문제은행을 열어 공부하세요.');
          channel?.postMessage('changed');
        } else if (data.type === 'error') finish(data.message);
      };
      worker.onerror = () => finish('ZIP을 불러오지 못했습니다. 앱을 다시 열고 시도해 주세요.');
      worker.postMessage({file});
    } catch { finish('가져오기를 시작하지 못했습니다. 앱을 다시 열고 시도해 주세요.'); }
  }

  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    importFile(file);
  });
  button.addEventListener('click', () => input.click());
  if (!window.isSecureContext || !navigator.storage?.getDirectory || !navigator.serviceWorker || !navigator.locks || !window.Worker) {
    get('bank-installed').textContent = '';
    status.textContent = 'ZIP을 가져오려면 최신 Safari에서 문제은행 HTTPS 주소를 여세요.';
    return;
  }
  status.textContent = '오프라인 실행에 필요한 파일을 준비하는 중입니다.';
  status.dataset.waiting = '1';
  navigator.serviceWorker.addEventListener('controllerchange', checkController);
  navigator.serviceWorker.ready.then(checkController);
  checkController();
  onChange();
  if (channel) channel.onmessage = onChange;
  window.addEventListener('pageshow', onChange);
})();
