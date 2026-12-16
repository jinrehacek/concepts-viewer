// The service worker. The server serves it as /sw.js, so its scope is the whole site. It keeps a copy of every
// page, script and note file that loads, and answers from that copy only when the network fails or hangs: online,
// everything comes fresh from the server as before. Saves never pass through here. See docs/offline.md.
// A classic worker script: no imports. tsconfig.sw.json type-checks it against the worker's globals.

declare const self: ServiceWorkerGlobalScope;

// Also in offline.ts, which writes saved edits into this cache.
const CACHE = 'concepts-offline-v1';
// A copy answers when the network takes longer than this. The network reply still refreshes the copy.
const PATIENCE = 5000;
const NOTE = /^\/n\/([0-9a-fA-F-]{32,36})\//;
const FILES = ['/', '/api/notes', '/api/library', '/manifest.webmanifest', '/favicon.svg'];
// The installed app opens the notes list, so it is kept even when this device has only opened notes directly. Its
// lists change, so they are fetched again each time. pwa.js and its imports load on every page.
const LAUNCH = ['/', '/favicon.svg', '/static/home.js', '/static/viewer-ui.css', '/static/home.css'];
const LISTS = ['/api/notes', '/api/library'];

function cacheable(url: URL) {
  if (url.origin !== location.origin) return false;
  const path = url.pathname;
  if (FILES.includes(path) || /^\/(?:apple-touch-icon|icon-\d+)\.png$/.test(path)) return true;
  if (path.startsWith('/static/')) return true;
  // Archived notes stay online only: nothing is kept that the notes list no longer shows.
  return NOTE.test(path) && !path.endsWith('/live');
}

self.addEventListener('install', event => {
  // Upgrade the shell atomically even when the first visit is directly to a drawing.
  // Keep the previous worker active if any asset or either library list is unavailable.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...LAUNCH, ...LISTS])));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith('concepts-offline-') && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

async function forget(cache: Cache, keep: (note: string) => boolean) {
  for (const request of await cache.keys()) {
    const note = new URL(request.url).pathname.match(NOTE)?.[1];
    if (note && !keep(note)) await cache.delete(request);
  }
}

// When the request for a copy started. A new drawing's files can arrive before its notes.json does.
const FETCHED = 'X-Concepts-Fetched';
// On a note's notes.json: when the request for its drawing's first copy started. Older requests were for the drawing
// it replaced, and their replies are not kept.
const SINCE = 'X-Concepts-Since';
const fetchedAt = (response: Response | undefined) => Number(response?.headers.get(FETCHED)) || 0;

// Also in offline.ts, which writes the edits a save leaves. Every write of a note's files holds the note's lock, so
// checking what the copy holds and writing are one step.
const noteLock = (note: string) => `concepts-note-copy-${note}`;
const locked = (note: string, write: () => Promise<void>) =>
  self.navigator.locks ? self.navigator.locks.request(noteLock(note), write) : write();
const revOf = async (response: Response | undefined) =>
  (
    await response
      ?.clone()
      .json()
      .catch(() => null)
  )?.rev || 0;

const generationOf = async (response: Response | undefined) => {
  const meta = await response
    ?.clone()
    .json()
    .catch(() => null);
  return meta ? String(meta.generation || meta.fingerprint) : null;
};

/** Keep a good reply, and drop copies the reply shows are out of date. `started` is when its request went out. */
async function store(cache: Cache, request: Request, response: Response, started: number) {
  const url = new URL(request.url),
    path = url.pathname,
    note = path.match(NOTE)?.[1];
  // The note was deleted. Its copy goes with it.
  if (response.status === 404 && note && (path === `/n/${note}/` || path.endsWith('/notes.json')))
    return forget(cache, id => id !== note);
  if (response.status !== 200 || response.type !== 'basic') return;
  if (path === '/api/notes') {
    const rows = await response
      .clone()
      .json()
      .catch(() => null);
    if (Array.isArray(rows)) {
      const listed = new Set(rows.map((row: { id: string }) => row.id));
      await forget(cache, id => listed.has(id));
    }
  }
  const headers = new Headers(response.headers);
  headers.set(FETCHED, String(started));
  const status = { status: 200, statusText: response.statusText, headers };
  if (!note || path === `/n/${note}/`) return cache.put(request, new Response(response.body, status));
  // A note's file is read in full first, so a slow download doesn't hold the lock, and the copy is checked once it's
  // here: the drawing may have been replaced meanwhile.
  const body = await response.arrayBuffer();
  await locked(note, async () => {
    // A replaced drawing: never pair its new notes.json with the old notes.bin or edits. Files requested since this
    // notes.json went out are the new drawing's, so they stay, and so does the page, which is the same for any
    // drawing. Replies to requests sent earlier, still on their way, are the old drawing's too.
    const manifest = await cache.match(`/n/${note}/notes.json`);
    let since = Number(manifest?.headers.get(SINCE)) || 0;
    if (started < since) return;
    const kept = new Response(body, status);
    if (path.endsWith('/notes.json')) {
      const [before, after] = await Promise.all([generationOf(manifest), generationOf(kept)]);
      if (before && after && before !== after) {
        since = started;
        for (const old of await cache.keys()) {
          const oldPath = new URL(old.url).pathname;
          if (oldPath.match(NOTE)?.[1] !== note || oldPath === `/n/${note}/`) continue;
          if (fetchedAt(await cache.match(old)) < started) await cache.delete(old);
        }
      }
      headers.set(SINCE, String(since));
      return cache.put(request, new Response(body, status));
    }
    // A reply to a request sent before a save can arrive after it, and must not put the older revision back.
    if (path.endsWith('/edits.json')) {
      const before = await cache.match(request);
      const drawing = (r: Response) => r.headers.get('X-Concepts-Drawing');
      if (before && drawing(before) === drawing(kept) && (await revOf(before)) > (await revOf(kept))) return;
    }
    await cache.put(request, kept);
  });
}

/** The copy of a request, marked as coming from this device. An unseen note's page falls back to any viewer page:
 * they are all the same file, and it then says the note isn't on this device. */
async function copy(cache: Cache, request: Request) {
  let hit = await cache.match(request, { ignoreVary: true, ignoreSearch: request.mode === 'navigate' });
  if (!hit && request.mode === 'navigate' && NOTE.test(new URL(request.url).pathname)) {
    const page = (await cache.keys()).find(r => /^\/n\/[^/]+\/$/.test(new URL(r.url).pathname));
    hit = page && (await cache.match(page));
  }
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  headers.set('X-Concepts-Offline', '1');
  return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
}

// Set when the network kept a request waiting past PATIENCE, until it answers one. A page loads its modules in
// rounds, one per level of imports, and a network that takes requests and never answers would make each round wait.
let stalled = false;

async function networkFirst(event: FetchEvent) {
  const cache = await caches.open(CACHE),
    started = Date.now();
  let timer = 0;
  // The copy can still answer until the reply's body has arrived and been stored. A body can stall too.
  const network = fetch(event.request).then(async response => {
    stalled = false;
    // A proxy's 502 or 503 during an outage says nothing about the note. The copy answers if there is one.
    if (response.status >= 500) {
      clearTimeout(timer);
      return (await copy(cache, event.request)) || response;
    }
    await store(cache, event.request, response.clone(), started).catch(() => {});
    clearTimeout(timer);
    return response;
  });
  event.waitUntil(network.catch(() => {}));
  const patience = stalled || !self.navigator.onLine ? 0 : PATIENCE;
  const slow = new Promise<Response>(resolve => {
    timer = setTimeout(async () => {
      const hit = await copy(cache, event.request);
      if (hit && patience) stalled = true;
      resolve(hit || network);
    }, patience);
  });
  try {
    return await Promise.race([network, slow]);
  } catch {
    clearTimeout(timer);
    return (await copy(cache, event.request)) || Response.error();
  }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  // no-store asks for the server's answer or nothing: saves read the server's edits that way before merging.
  if (request.method !== 'GET' || request.cache === 'no-store' || !cacheable(new URL(request.url))) return;
  event.respondWith(networkFirst(event));
});

// A page loaded before this worker controlled it lists what it fetched, so its first visit is kept too. Each page
// sends its list, which also keeps the notes list ready to open offline.
self.addEventListener('message', event => {
  const urls: unknown = event.data?.warm;
  if (!Array.isArray(urls)) return;
  event.waitUntil(
    (async () => {
      // A page that loaded while this worker was activating missed its claim, and would stay uncontrolled.
      await self.clients.claim();
      const cache = await caches.open(CACHE);
      // All at once: the sooner the copy is complete, the sooner the reader can go offline.
      await Promise.all(
        [...urls, ...LAUNCH, ...LISTS].map(async href => {
          const url = new URL(String(href), location.origin);
          if (!cacheable(url)) return;
          if (!LISTS.includes(url.pathname) && (await cache.match(url.href, { ignoreVary: true }))) return;
          const request = new Request(url.href),
            started = Date.now();
          await fetch(request)
            .then(response => store(cache, request, response, started))
            .catch(() => {});
        }),
      );
    })(),
  );
});
