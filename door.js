// Shared by the door page and the worker. The site holds only sealed files; opened ones exist in the phone alone, in the cache that also makes the game play offline.
const BUILD = '012fb1d08d87', SALT = '5c93c2dbaa0f0762116fd9081bbe1087', ROUNDS = 600000, OPEN_FILES = ["icon-192.png","icon-512.png","icon-mask-512.png","apple-touch-icon.png","manifest.webmanifest"];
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
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.trim()), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(SALT), iterations: ROUNDS }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}
/** A sealed file is 12 bytes of nonce, then the text with its tag. Throws with the wrong key. */
const unseal = (key, data) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
/** The whole file. A phone network drops one now and then: it gets four more chances. What the site says it does not have, it does not have. */
async function get(url) {
  for (let i = 0; ; i++) {
    let status = 0;
    try { const r = await fetch(url, { cache: 'no-cache' }); status = r.status; if (r.ok) { const data = await r.arrayBuffer(); return new Response(data, { headers: { 'content-type': r.headers.get('content-type') ?? '' } }); } } catch (e) { if (i >= 4) throw e; }
    if (status === 404 || (status && i >= 4)) throw new Error(`${status}`);
    await new Promise((r) => { setTimeout(r, 500 * 2 ** i); });
  }
}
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

// Asks for the password once, opens the game into the phone, and makes way for it.
const $ = (id) => document.getElementById(id), HERE = new URL('./', location.href).href;
const say = (text) => { $('say').textContent = text; };
const busy = (on) => { $('word').hidden = $('open').hidden = on; $('bar').hidden = !on; };
const later = (ms) => new Promise((r) => { setTimeout(r, ms); });
const note = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* no storage */ } } };
/** A phone keeps this page for a while, and its files may be gone since. True if it is on its way to the new one. `word` goes along, so that nobody types it twice. */
async function outdated(word) {
  const now = await fetch(`./build?n=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  if (!/^[0-9a-f]{12}$/.test(now) || now === BUILD || new URLSearchParams(location.search).get('b') === now) return false;
  if (word) note.set('rigged-word', word);
  location.replace(inside({ b: now })); return true;
}
/** Which build the worker in charge belongs to. Older ones do not answer. */
const buildOf = (w) => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = (e) => r(e.data); setTimeout(r, 400, ''); w.postMessage('build', [c.port2]); });
/** The worker of this very build has to be the one in charge: another one would show the door again. */
async function worker() {
  const reg = await navigator.serviceWorker.register('./sw.js'); const end = Date.now() + 25_000;
  for (let i = 0; !reg.active || await buildOf(reg.active) !== BUILD; i++) {
    if (Date.now() > end) throw new Error('worker');
    reg.waiting?.postMessage('go'); if (i % 20 === 0 && !reg.installing && !reg.waiting) await reg.update().catch(() => {}); await later(100);
  }
}
const inside = (more = {}) => { const q = new URLSearchParams(location.search); q.delete('b'); for (const k in more) q.set(k, more[k]); return `./${q.size ? `?${q}` : ''}`; };
async function enter(key, list) {
  busy(true); say('Getting the game ready.');
  await fill(key, list, HERE, (k) => { $('bar').firstElementChild.style.width = `${Math.floor(k * 25) * 4}%`; });
  await keepKey(key); await worker(); // in this order the worker finds everything in place
  for (const n of await caches.keys()) if (n.startsWith('rigged-') && n !== NAME) await caches.delete(n);
  location.replace(inside());
}
async function knock(find, word) {
  let list = null, key;
  try {
    if (await outdated(word)) return true;
    key = await find(); list = key ? await contents(key, HERE) : null;
    if (list) await enter(key, list);
    return !!list;
  } catch (e) {
    console.warn('[door]', e); busy(false); $('door').hidden = false;
    say(e.name === 'QuotaExceededError' ? 'This phone is out of space.' : e.message === '404' ? 'A new version is on its way. Try again in a few minutes.' : `The download stopped. Try again. (${e.message === 'worker' ? 'worker' : /^\d+$/.test(e.message) ? e.message : e.name})`); return null;
  }
}
$('door').addEventListener('submit', async (e) => {
  e.preventDefault(); if (!$('word').value.trim()) return;
  $('word').blur(); $('open').disabled = true; say('One moment.'); const word = $('word').value;
  if (await knock(() => keyFrom(word), word) === false) { say('Wrong password.'); $('word').select(); }
  $('open').disabled = false;
});
void (async () => {
  if (!('serviceWorker' in navigator) || !globalThis.caches || !crypto.subtle) { $('door').hidden = false; $('word').hidden = $('open').hidden = true; say('Open this page in a normal Safari or Chrome tab.'); return; }
  const word = note.get('rigged-word'); note.set('rigged-word', null);
  const tries = Number(note.get('rigged-tries') ?? 0); note.set('rigged-tries', String(tries + 1)); // opened, and the door again: do not go round for ever
  const kept = await keptKey(); $('door').hidden = false;
  if (word) { $('word').value = word; $('door').requestSubmit(); } else if (kept && tries < 3) await knock(async () => kept); else await outdated();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && $('bar').hidden && !$('open').disabled) void outdated($('word').value.trim()); });
})();
