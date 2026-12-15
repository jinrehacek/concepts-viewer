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

function cacheable(url: URL) {
  if (url.origin !== location.origin) return false;
  const path = url.pathname;
  if (FILES.includes(path) || /^\/(?:apple-touch-icon|icon-\d+)\.png$/.test(path)) return true;
  if (path.startsWith('/static/')) return true;
  // Archived notes stay online only: nothing is kept that the notes list no longer shows.
  return NOTE.test(path) && !path.endsWith('/live');
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(cache => cache.add('/'))
      .catch(() => {}),
  );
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

const generationOf = async (response: Response | undefined) => {
  const meta = await response?.json().catch(() => null);
  return meta ? String(meta.generation || meta.fingerprint) : null;
};

/** Keep a good reply, and drop copies the reply shows are out of date. */
async function store(cache: Cache, request: Request, response: Response) {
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
  // A replaced drawing: never pair its new notes.json with the old notes.bin or edits.
  if (note && path.endsWith('/notes.json')) {
    const [before, after] = await Promise.all([
      generationOf(await cache.match(request)),
      generationOf(response.clone()),
    ]);
    if (before && after && before !== after) await forget(cache, id => id !== note);
  }
  await cache.put(request, response);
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

async function networkFirst(event: FetchEvent) {
  const cache = await caches.open(CACHE);
  const network = fetch(event.request).then(async response => {
    await store(cache, event.request, response.clone()).catch(() => {});
    return response;
  });
  event.waitUntil(network.catch(() => {}));
  const slow = new Promise<Response>(resolve =>
    setTimeout(async () => resolve((await copy(cache, event.request)) || network), PATIENCE),
  );
  try {
    return await Promise.race([network, slow]);
  } catch {
    return (await copy(cache, event.request)) || Response.error();
  }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  // no-store asks for the server's answer or nothing: saves read the server's edits that way before merging.
  if (request.method !== 'GET' || request.cache === 'no-store' || !cacheable(new URL(request.url))) return;
  event.respondWith(networkFirst(event));
});

// A page loaded before this worker controlled it lists what it fetched, so its first visit is kept too.
self.addEventListener('message', event => {
  const urls: unknown = event.data?.warm;
  if (!Array.isArray(urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // All at once: the sooner the copy is complete, the sooner the reader can go offline.
      await Promise.all(
        urls.map(async href => {
          const url = new URL(String(href), location.origin);
          if (!cacheable(url) || (await cache.match(url.href, { ignoreVary: true }))) return;
          const request = new Request(url.href);
          await fetch(request)
            .then(response => store(cache, request, response))
            .catch(() => {});
        }),
      );
    })(),
  );
});
