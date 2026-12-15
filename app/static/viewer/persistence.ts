import { names, imported } from './layers.js';
import { manifest, view, edits, toast, archived, recovery, offlineCopy } from './boot.js';
import {
  replaySource,
  replayOrder,
  assignments,
  overrides,
  N0,
  strokeCount,
  removed,
  layer,
  offsets,
  inkIds,
  P,
  Q,
  counts,
  widths,
  colors,
  straight,
  STRAIGHT,
  WASH,
  times,
  cum,
  recolored,
} from './document.js';
import { removedImages } from './images.js';
import { paper } from './paper.js';
import { type Kept, createSaveQueue } from './queue.js';
import { SaveError, drainOrphans, fetchEdits, putEdits } from './drain.js';
import { type OutboxRecord, deleteRecord, lockRecord, newId, putRecord } from './outbox.js';
import { cacheEdits } from '../offline.js';
import type { Recovery } from './recover.js';
import type { Edits, InkRecord, Matrix } from './types.js';

const REJOIN = 'concepts-rejoin';
let refresh: () => void;
const onMerge = (callback: () => void) => {
  refresh = callback;
};
const reloadMerged = () => {
  try {
    sessionStorage.setItem(REJOIN, JSON.stringify({ id: manifest.id, editing: view.editing, tool: view.tool }));
  } catch {}
  location.reload();
};
const packMatrix = (m: Matrix) => (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 ? [m[4], m[5]] : m);
const isIdentity = (m: Matrix) =>
  Math.abs(m[0] - 1) < 1e-6 &&
  Math.abs(m[1]) < 1e-6 &&
  Math.abs(m[2]) < 1e-6 &&
  Math.abs(m[3] - 1) < 1e-6 &&
  Math.abs(m[4]) < 1e-3 &&
  Math.abs(m[5]) < 1e-3;
// Round-trip fields owned by other tools, without retaining a second copy of point arrays.
const metadata = new Map<string, Record<string, unknown>>();
function rememberInk({ id, p, q, w, c, t, s, h, layer, replayOrder, replaySource, ...extra }: InkRecord) {
  if (Object.keys(extra).length) metadata.set(id, extra);
  else metadata.delete(id);
}
for (const stroke of edits.ink || []) rememberInk(stroke);
const inkOf = (s: number) => {
  const o = offsets[s],
    q = Array.from(Q.subarray(o, o + counts[s]));
  const stroke: InkRecord = {
    ...metadata.get(inkIds[s]),
    id: inkIds[s],
    p: Array.from(P.subarray(2 * o, 2 * (o + counts[s])), v => Math.round(v * 100) / 100),
    w: widths[s],
    c: colors[s],
    s: !!(straight[s] & STRAIGHT),
    h: !!(straight[s] & WASH),
    t: times[s],
  };
  stroke.replayOrder = replayOrder[s];
  if (replaySource[s] && replaySource[s] !== inkIds[s]) stroke.replaySource = replaySource[s];
  if (q.some(v => v !== 128)) stroke.q = q;
  if (layer[s] !== 'notes') stroke.layer = layer[s];
  return stroke;
};
const snapshot = () => {
  const pack = (map: Map<number, Matrix>) =>
    Object.fromEntries([...map].filter(([, m]) => !isIdentity(m)).map(([k, m]) => [k, packMatrix(m)]));
  const ink = [];
  for (let s = N0; s < strokeCount(); s++) if (!removed.has(s)) ink.push(inkOf(s));
  // Unchanged source names belong to the manifest, including names longer than the editor limit.
  const layers = Object.fromEntries(names);
  for (const { id, name } of imported) if (layers[id] === name) delete layers[id];
  return {
    layers,
    assignments: Object.fromEntries(assignments),
    widths: Object.fromEntries(overrides),
    strokes: pack(cum.strokes),
    images: pack(cum.images),
    hidden: [...removed].filter(s => s < N0),
    hiddenImages: [...removedImages],
    colors: Object.fromEntries([...recolored].map(s => [s, colors[s]])),
    ink,
    // Left out until someone picks a paper. The server keeps a stored one when a save has none.
    ...(paper.current && { paper: { ...paper.current } }),
  };
};

// ---- Saving. Unsaved work is kept on this device until the server has it. See docs/offline.md.
const generation = manifest.generation || manifest.fingerprint;
// Archived notes are read-only and skip recovery.
const outbox: Recovery = recovery || {
  edits,
  key: '',
  release: null,
  base: '{}',
  continuation: false,
  attempt: null,
  pending: false,
  stuck: [],
};
let base = outbox.base,
  release = outbox.release,
  // The device couldn't store unsaved work, so closing the tab would lose it.
  unkept = false,
  // The server has this tab's saves but the offline copy doesn't. The record stays, with nothing left to send, until a
  // later save writes the copy or, once the tab is closed, a drain does. See drainRecord.
  uncopied = false,
  troubled = false;

// One write at a time, in order: two at once would both ask for the record's lock, and the second would wait forever.
let keeping = Promise.resolve();
function keep(kept: Kept<string>) {
  const write = keeping.then(() => keepOnce(kept));
  keeping = write;
  return write;
}

async function keepOnce({ attempt, draft, revision, continuation }: Kept<string>) {
  try {
    if (!attempt && !draft && !uncopied) {
      if (release) await deleteRecord(outbox.key);
      release?.();
      release = null;
    } else {
      if (!release) {
        release = await lockRecord(outbox.key, true);
        // Ask the browser not to evict what this device now holds alone. Usually granted without a prompt.
        navigator.storage?.persist?.().catch(() => {});
      }
      const record: OutboxRecord = {
        key: outbox.key,
        note: manifest.id,
        generation,
        rev: revision,
        continuation,
        base,
        attempt: attempt && { ...attempt, body: bodyOf(attempt.body) },
        draft,
        updated: 0,
      };
      await putRecord(record);
    }
    unkept = false;
  } catch (error) {
    console.error(error);
    if (!unkept) toast('This device couldn’t keep your changes, maybe because its storage is full.', 8000);
    unkept = true;
  }
}
const bodyOf = (body: string | Record<string, never>) => (typeof body === 'string' ? body : '{}');

async function copySaved(body: string, result: { rev: number; merged: boolean }) {
  if (!result.merged) return cacheEdits(manifest.id, generation, body, result.rev);
  if (!navigator.serviceWorker?.controller) return true;
  try {
    const now = await fetchEdits(manifest.id, generation);
    return cacheEdits(manifest.id, generation, JSON.stringify(now.state), now.rev);
  } catch (error) {
    // A replaced or deleted drawing has no copy to bring up to date.
    return !(error instanceof SaveError && error.retry);
  }
}

const saves = createSaveQueue<string>({
  revision: edits.rev || 0,
  continuation: outbox.continuation,
  attempt: outbox.attempt,
  pending: outbox.pending,
  snapshot: () => JSON.stringify(snapshot()),
  send: (body, revision, continuation, id) =>
    putEdits(manifest.id, generation, { id, body: bodyOf(body), revision, continuation }),
  newId,
  keep,
  async acked(attempt, result) {
    // Before the record goes: until the copy has the save, the record is what shows it offline. A merged save's
    // result is only on the server, so it is read first.
    uncopied = !(await copySaved(bodyOf(attempt.body), result));
    base = bodyOf(attempt.body);
    if (troubled) {
      toast('Back online. Your changes are saved.');
      // The server is back, so work closed tabs left for this note can go too.
      drainOrphans(manifest.id);
    }
    troubled = false;
  },
  retry: (error, failures) =>
    error instanceof SaveError && error.retry ? Math.min(30000, 1000 * 2 ** Math.min(failures - 1, 5)) : null,
  // An expired save isn't refused when it was kept: the reload that report() starts merges it on this device and
  // sends it. One the device couldn't keep would be lost by that reload, so report() doesn't start it.
  refused: error => error instanceof SaveError && !error.retry && (error.message !== 'expired' || unkept),
  kept: () => !unkept,
  reload: () => refresh(),
  report(error) {
    const kind = error.message;
    if (kind === 'expired') {
      // The server no longer has the revision these edits start from. The next load merges them on this device.
      if (!unkept) return reloadMerged();
      toast('This tab is too far behind to merge. Your last changes are unsaved.', 8000);
    } else if (kind === 'replaced')
      toast('This drawing was replaced. Reload to choose what to do with your changes.', 8000);
    else if (kind === 'gone') toast('This note was deleted, so your changes can’t be saved.', 8000);
    else if (kind === 'rejected') toast('The server refused these changes. Reload to download them.', 8000);
    else if (!troubled)
      toast(
        unkept
          ? 'Offline. Keep this page open until you reconnect, or your changes are lost.'
          : 'Offline. Your changes are kept on this device and sync when you reconnect.',
        6000,
      );
    troubled = true;
  },
});
const save = () => {
  if (!archived) saves.schedule();
};
/** Saved, or safely stored on this device: the page may close. */
const settle = async () => (await saves.flush()) || !unkept;
/** This tab now matches the server's edits at state.rev. */
function adoptRemote(state: Edits & { rev: number }) {
  saves.adopt(state.rev);
  const { rev, ...rest } = state;
  base = JSON.stringify(rest);
  cacheEdits(manifest.id, generation, base, rev);
}
if (!archived) {
  // Leaving or hiding the page stores what isn't saved yet, then tries to send it.
  addEventListener('pagehide', () => saves.keepNow());
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saves.keepNow();
      saves.flush();
    }
  });
  const reconnect = () => {
    saves.flush();
    drainOrphans(manifest.id);
  };
  addEventListener('online', reconnect);
  if (offlineCopy) toast('Offline. Showing the copy on this device. Changes sync when you reconnect.', 6000);
  // Work left by earlier tabs that couldn't go out while the page loaded. Recovered work goes out now too.
  setTimeout(reconnect, 1000);
}

export { saves, save, settle, adoptRemote, isIdentity, snapshot, REJOIN, rememberInk, onMerge, reloadMerged, inkOf };
