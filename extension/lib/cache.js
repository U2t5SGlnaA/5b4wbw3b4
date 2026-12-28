// Translations kept on this device so the same message is not paid for twice.
// Entries are keyed by a hash; the original message is not stored.
const DB = 'translations';
const STORE = 'items';
const MAX_ITEMS = 5000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

let dbPromise;
function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('at', 'at');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

const store = async (mode) => (await open()).transaction(STORE, mode).objectStore(STORE);

export async function cacheId(parts) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function cacheGet(id) {
  const item = await done((await store('readonly')).get(id));
  return item && Date.now() - item.at < MAX_AGE_MS ? item.text : null;
}

export async function cachePut(id, text) {
  await done((await store('readwrite')).put({ id, text, at: Date.now() }));
}

export async function cachePrune() {
  const items = await store('readwrite');
  let excess = (await done(items.count())) - MAX_ITEMS;
  const cursorRequest = items.index('at').openCursor();
  await new Promise((resolve, reject) => {
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || (excess <= 0 && Date.now() - cursor.value.at < MAX_AGE_MS)) return resolve();
      cursor.delete();
      excess -= 1;
      cursor.continue();
    };
  });
}

export async function cacheClear() {
  await done((await store('readwrite')).clear());
}
