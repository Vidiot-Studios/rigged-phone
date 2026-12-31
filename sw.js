// Shared by the door page and the worker. The site holds only sealed files; opened ones exist in the phone alone, in the cache that also makes the game play offline.
const BUILD = '9e7906a96c01', SALT = '110b8fcee691d2fa8f3bf1921c423e46', ROUNDS = 600000, OPEN_FILES = ["icon-192.png","icon-512.png","icon-mask-512.png","apple-touch-icon.png","manifest.webmanifest"];
const NAME = `rigged-${BUILD}`, READY = 'ready';
const bytes = (hex) => Uint8Array.from(hex.match(/../g), (x) => parseInt(x, 16));

/** The key stays in the phone and cannot be read back out of it. */
async function shelf(mode, job) {
  const db = await new Promise((ok, no) => { const q = indexedDB.open('rigged-lock', 1); q.onupgradeneeded = () => q.result.createObjectStore('keys'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  try { return await new Promise((ok, no) => { const t = db.transaction('keys', mode), q = job(t.objectStore('keys')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); }); } finally { db.close(); }
}
const keptKey = () => shelf('readonly', (s) => s.get('key')).catch(() => undefined);
const keepKey = (key) => shelf('readwrite', (s) => s.put(key, 'key')).catch(() => {});
async function keyFrom(password) {
  const plain = password.toLowerCase().replace(/[^a-z0-9]/g, ''); // a phone likes to add capitals and spaces
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(plain), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(SALT), iterations: ROUNDS }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}
/** A sealed file is 12 bytes of nonce, then the text with its tag. Throws with the wrong key. */
const unseal = (key, data) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
async function get(url) { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${r.status} ${url}`); return r; }
/** What is inside: { path, type, name } of every sealed file. null if the key does not fit. */
async function contents(key, base) {
  const data = await (await get(new URL(`d/${BUILD}`, base))).arrayBuffer();
  let text; try { text = await unseal(key, data); } catch { return null; }
  return JSON.parse(new TextDecoder().decode(text));
}
const isReady = async (base) => !!(await caches.match(new URL(READY, base).href, { cacheName: NAME }));
/** Opens every file into the phone. Goes on where it was cut short, and takes over what an earlier build has already brought. */
async function fill(key, list, base, tell = () => {}) {
  const cache = await caches.open(NAME); const queue = [...list]; let done = 0;
  for (const f of OPEN_FILES) await cache.put(new URL(f, base).href, await get(new URL(f, base)));
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const url = new URL(f.path, base).href, fixed = f.path.startsWith('assets/'); // these carry their contents in their names
      if (!fixed || !(await cache.match(url))) {
        const known = fixed ? await caches.match(url) : undefined;
        await cache.put(url, known ?? new Response(await unseal(key, await (await get(new URL(`d/${f.name}`, base))).arrayBuffer()), { headers: { 'content-type': f.type } }));
      }
      tell(++done / list.length);
    }
  }));
  await cache.put(new URL(READY, base).href, new Response('1'));
}

// Serves the opened game from the phone. Without the key there is only the door. A new build waits until the game is closed, so two builds never mix.
const HOME = self.registration.scope;
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const key = await keptKey(), list = key && await contents(key, HOME);
    if (list) await fill(key, list, HOME); // a phone that knows the password gets the update by itself
  })());
});
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (await isReady(HOME)) for (const n of await caches.keys()) if (n.startsWith('rigged-') && n !== NAME) await caches.delete(n);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (event) => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.href.startsWith(HOME)) return;
  event.respondWith((async () => {
    const page = request.mode === 'navigate';
    if (!(await isReady(HOME))) return fetch(request);
    return (await caches.match(page ? new URL('index.html', HOME).href : request, { cacheName: NAME, ignoreSearch: page })) ?? fetch(request);
  })());
});
