// Shared by the home screen, the installer worker and the service worker.
globalThis.BankStore = (() => {
  const connections = new Map();

  function open(scope) {
    if (!connections.has(scope)) {
      const opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('repatent-bank:' + scope, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore('state');
          request.result.createObjectStore('banks');
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            connections.delete(scope);
          };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
      }).catch(error => {
        connections.delete(scope);
        throw error;
      });
      connections.set(scope, opening);
    }
    return connections.get(scope);
  }

  async function read(scope, store, key) {
    const db = await open(scope);
    return new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function directory(scope) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle('repatent-' + id, {create: true});
  }

  return {open, directory, active: scope => read(scope, 'state', 'active'),
    readBank: (scope, version, code) => read(scope, 'banks', [version, code])};
})();
