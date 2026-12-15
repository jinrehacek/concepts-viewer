// The page's side of offline use: registering the service worker in sw.ts and writing into its cache.
// No viewer state, so the notes list and the viewer can both import it.

// Also in sw.ts.
const CACHE = 'concepts-offline-v1';
// Also in sw.ts. Every write of a note's files holds this lock, so checking what the copy holds and writing are one
// step: an older revision never replaces a newer one.
const noteLock = (note: string) => `concepts-note-copy-${note}`;
const locked = (note: string, write: () => Promise<void>) =>
  navigator.locks ? navigator.locks.request(noteLock(note), write) : write();

/** After a save, the offline copy of the note's edits becomes what the server now has, so reopening the note
 * offline shows it. A copy of a later revision of the same drawing stays: a resent save is answered with its first,
 * older revision. So does a copy of another drawing: a save of the old one can be answered after the copy moved on.
 * False when the copy couldn't be written, for example because storage is full. */
export async function cacheEdits(note: string, generation: string, state: string, rev: number) {
  if (!navigator.serviceWorker?.controller) return true;
  const body = state === '{}' ? `{"rev":${rev}}` : `${state.slice(0, -1)},"rev":${rev}}`;
  try {
    const cache = await caches.open(CACHE);
    await locked(note, async () => {
      const [kept, meta] = await Promise.all([
        cache.match(`/n/${note}/edits.json`),
        cache.match(`/n/${note}/notes.json`).then(r => r?.json()),
      ]);
      if (meta && String(meta.generation || meta.fingerprint) !== generation) return;
      if (kept && kept.headers.get('X-Concepts-Drawing') !== generation) return;
      if (kept && ((await kept.json()).rev || 0) > rev) return;
      await cache.put(
        `/n/${note}/edits.json`,
        new Response(body, {
          headers: {
            'Content-Type': 'application/json',
            'X-Concepts-Drawing': generation,
            // As sw.ts stamps its copies.
            'X-Concepts-Fetched': String(Date.now()),
          },
        }),
      );
    });
    return true;
  } catch {
    return false;
  }
}

/** This device's copy of a note's edits, if it belongs to this drawing. */
export async function keptEdits(note: string, generation: string) {
  try {
    const kept = await (await caches.open(CACHE)).match(`/n/${note}/edits.json`);
    return kept?.headers.get('X-Concepts-Drawing') === generation ? await kept.json() : null;
  } catch {
    return null;
  }
}

/** Starts the service worker and hands it what this page loaded before it was in control. */
export async function startOffline() {
  if (!('serviceWorker' in navigator) || !isSecureContext) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const worker = (await navigator.serviceWorker.ready).active;
    // Even a page the worker controls now may have loaded before it took over. It skips what it already has.
    if (!worker) return;
    const warm = (urls: string[]) =>
      worker.postMessage({ warm: urls.filter(url => url.startsWith('/') || url.startsWith(location.origin)) });
    warm([location.pathname, ...performance.getEntriesByType('resource').map(entry => entry.name)]);
    // Requests that went out before the worker took control and are still loading, such as a large notes.bin,
    // never pass through it. Each is handed over as it finishes.
    new PerformanceObserver(list => warm(list.getEntries().map(entry => entry.name))).observe({ type: 'resource' });
  } catch (error) {
    console.warn('Offline use is unavailable:', error);
  }
}
