// Local storage on this device (IndexedDB). Everything is saved here first, then synced.

const DB = 'pixelpocket', VER = 1;
let dbp;

function open() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('arts')) d.createObjectStore('arts', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function run(name, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(name, mode);
    const req = fn(t.objectStore(name));
    let out;
    if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

export const store = {
  all: () => run('arts', 'readonly', s => s.getAll()),
  get: id => run('arts', 'readonly', s => s.get(id)),
  put: rec => run('arts', 'readwrite', s => s.put(rec)),
  del: id => run('arts', 'readwrite', s => s.delete(id)),
  kvGet: k => run('kv', 'readonly', s => s.get(k)),
  kvSet: (k, v) => run('kv', 'readwrite', s => s.put(v, k)),
};

// Ask the browser not to clear our data when space runs low.
export function askPersist() {
  try { navigator.storage?.persist?.(); } catch { /* ignore */ }
}
