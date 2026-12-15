import { names, imported } from './layers.js';
import { manifest, view, edits, toast, archived } from './boot.js';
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
import { createSaveQueue } from './queue.js';
import { paper } from './paper.js';
import type { InkRecord, Matrix } from './types.js';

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

async function sendEdits(body: object, revision: number, continuation: boolean) {
  const response = await fetch('/api/notes/' + manifest.id + '/edits', {
    method: 'PUT',
    headers: {
      'X-Concepts-Action': '1',
      'Content-Type': 'application/json',
      'X-Edits-Rev': String(revision),
      'X-Concepts-Drawing': manifest.generation || manifest.fingerprint,
      'X-Edits-Continuation': continuation ? '1' : '0',
    },
    body: JSON.stringify(body),
  });
  if (response.status === 409) throw new Error((await response.json()).error);
  if (!response.ok) throw new Error('failed');
  return response.json();
}

const saves = createSaveQueue({
  revision: edits.rev || 0,
  snapshot,
  send: sendEdits,
  reload: () => refresh(),
  report(error) {
    if (error.message === 'replaced') toast('This drawing was replaced. Reload before editing again.', 8000);
    else if (error.message === 'expired')
      toast('This tab is too far behind to merge. Your last changes are unsaved.', 8000);
    else toast('Changes were not saved. Check your connection and try again.');
  },
});
const save = () => {
  if (!archived) saves.schedule();
};

export { saves, save, isIdentity, snapshot, REJOIN, rememberInk, onMerge, reloadMerged, inkOf };
