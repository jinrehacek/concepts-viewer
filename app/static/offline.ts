// The page's side of offline use: registering the service worker in sw.ts and writing into its cache.
// No viewer state, so the notes list and the viewer can both import it.

// Also in sw.ts.
const CACHE = 'concepts-offline-v1';

/** After a save, the offline copy of the note's edits becomes what the server now has, so reopening the note
 * offline shows it. Merged saves wait until this tab has the server's result. */
export async function cacheEdits(note: string, generation: string, state: string, rev: number) {
  if (!navigator.serviceWorker?.controller) return;
  const body = state === '{}' ? `{"rev":${rev}}` : `${state.slice(0, -1)},"rev":${rev}}`;
  try {
    const cache = await caches.open(CACHE);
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
  } catch {}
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
