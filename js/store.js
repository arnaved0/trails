// Small IndexedDB wrapper.
// stores: tiles (key "z/x/y" -> ArrayBuffer of a terrain PNG), trails (saved/downloaded trails),
//         acts (recorded activities), areas (trail/lake/peak data for downloaded areas)
const DB = 'trails-app', VER = 1, STORES = ['tiles', 'trails', 'acts', 'areas'];
let dbp = null;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function tx(store, mode, fn) { const d = await db(); const t = d.transaction(store, mode); return req(fn(t.objectStore(store))); }

export const get = (store, key) => tx(store, 'readonly', s => s.get(key));
export const put = (store, key, val) => tx(store, 'readwrite', s => s.put(val, key));
export const del = (store, key) => tx(store, 'readwrite', s => s.delete(key));
export const all = (store) => tx(store, 'readonly', s => s.getAll());
export const keys = (store) => tx(store, 'readonly', s => s.getAllKeys());

// ask the browser not to clear our data under storage pressure (helps on iPhone)
export async function persist() { try { return await navigator.storage?.persist?.(); } catch { return false; } }
export async function usage() { try { return await navigator.storage?.estimate?.(); } catch { return null; } }
