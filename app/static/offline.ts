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
    const ready = await navigator.serviceWorker.ready;
    const urls = [location.pathname, ...performance.getEntriesByType('resource').map(entry => entry.name)];
    ready.active?.postMessage({ warm: urls.filter(url => url.startsWith('/') || url.startsWith(location.origin)) });
  } catch (error) {
    console.warn('Offline use is unavailable:', error);
  }
}
