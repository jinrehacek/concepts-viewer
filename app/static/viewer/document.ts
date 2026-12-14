import { active, names, muted, imported } from './layers.js';
import { buf, edits } from './boot.js';
import type { Matrix } from './types.js';

// ---- Stroke store. Everything is indexed by stroke number; new ink is appended after the file's strokes.
const CELL = 1024,
  STEP = 1.2,
  MAX_SUB = 10,
  STRIDE = 8,
  LOD_GAP = 6,
  LOD_ZOOM = 0.6,
  MAX_PAL = 32,
  HIDDEN = 2,
  SELECTED = 1;
const head = new DataView(buf),
  N0 = head.getUint32(0, true),
  nPts0 = head.getUint32(4, true);
const fileArray = (T: Float32ArrayConstructor | Uint32ArrayConstructor, i: number): number[] =>
  Array.from(new T(buf, 8 + 4 * i * N0, N0));
const widths = fileArray(Float32Array, 0),
  colors = fileArray(Uint32Array, 1),
  counts = fileArray(Uint32Array, 2);
// Stroke flags: bit 1 is a snapped line or shape, bit 2 a highlighter drawn under the writing.
const straight = fileArray(Uint32Array, 3),
  dashes = fileArray(Float32Array, 4),
  times = fileArray(Float32Array, 5);
let P = new Float32Array(nPts0 * 2 + 200000),
  nPts = nPts0;
P.set(new Float32Array(buf, 8 + 24 * N0, 2 * nPts0));
// Width factor per point from pen pressure, 128 = the stroke's own width. Boxes leave room for the widest.
const PRESSURE_ROOM = 1.25;
let Q = new Uint8Array(P.length / 2).fill(128);
Q.set(new Uint8Array(buf, 8 + 24 * N0 + 8 * nPts0, nPts0));
// The file as uploaded. Remote edits rebuild imported strokes from these, never from accumulated moves.
const file = {
  widths: new Float32Array(buf, 8, N0),
  colors: new Uint32Array(buf, 8 + 4 * N0, N0),
  dashes: new Float32Array(buf, 8 + 16 * N0, N0),
  points: new Float32Array(buf, 8 + 24 * N0, 2 * nPts0),
};
const offsets: number[] = [];
for (let s = 0, o = 0; s < N0; o += counts[s++]) offsets[s] = o;
const strokeCount = () => counts.length;

const cum = { strokes: new Map<number, Matrix>(), images: new Map<number, Matrix>() }; // running transform of each file item, relative to the upload
const identity: Matrix = [1, 0, 0, 1, 0, 0];
const mul = (p: Matrix, q: Matrix): Matrix => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
];
const invert = (m: Matrix): Matrix => {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const asMatrix = (v: Matrix): Matrix => (v.length === 2 ? [1, 0, 0, 1, v[0], v[1]] : v);
const movePoints = (s: number, m: Matrix) => {
  for (let i = offsets[s], e = i + counts[s]; i < e; i++) {
    const x = P[2 * i],
      y = P[2 * i + 1];
    P[2 * i] = m[0] * x + m[2] * y + m[4];
    P[2 * i + 1] = m[1] * x + m[3] * y + m[5];
  }
};
// Imported width overrides are stored before the item's accumulated transform.
const overrides = new Map<number, number>();
for (const [key, width] of Object.entries(edits.widths || {})) {
  const s = +key;
  if (s >= 0 && s < N0) {
    overrides.set(s, width);
    widths[s] = width;
  }
}
for (const [k, v] of Object.entries(edits.strokes || {})) {
  const s = +k,
    m = asMatrix(v);
  if (s >= N0) continue;
  cum.strokes.set(s, m);
  movePoints(s, m);
  widths[s] *= scaleOf(m);
  dashes[s] *= scaleOf(m);
}
for (const [k, v] of Object.entries(edits.colors || {})) if (+k < N0) colors[+k] = v;
const recolored = new Set(Object.keys(edits.colors || {}).map(Number));
const addPoints = (pts: ArrayLike<number>, scale: ArrayLike<number> | null | undefined) => {
  const n = pts.length / 2;
  if (2 * (nPts + n) > P.length) {
    const q = new Float32Array(P.length * 2 + pts.length);
    q.set(P);
    P = q;
  }
  if (nPts + n > Q.length) {
    const q = new Uint8Array(P.length / 2).fill(128);
    q.set(Q);
    Q = q;
  }
  if (scale) Q.set(scale, nPts);
  else Q.fill(128, nPts, nPts + n);
  P.set(pts, 2 * nPts);
  const o = nPts;
  nPts += n;
  return o;
};
// Point counts can change when another editor replaces a stroke. The old points stay as unused space.
const setPoints = (s: number, pts: ArrayLike<number>, scale: ArrayLike<number> | null | undefined) => {
  if (pts.length / 2 === counts[s]) {
    P.set(pts, 2 * offsets[s]);
    if (scale) Q.set(scale, offsets[s]);
    else Q.fill(128, offsets[s], offsets[s] + counts[s]);
  } else {
    offsets[s] = addPoints(pts, scale);
    counts[s] = pts.length / 2;
  }
};
const STRAIGHT = 1,
  WASH = 2;
const washOf = (s: number) => (straight[s] & WASH || colors[s] >>> 24 < 255 ? colors[s] : 0);
const inkIds: string[] = [];
// A stable tie breaker for strokes with the same timestamp, including split ink.
const replayOrder = times.map((_, s) => s);
// Concurrent writers can choose the same order. Only pieces of the same stroke share a rank.
const replaySource: (string | undefined)[] = [];
let nextOrder = N0;
const originalLayer = Array<string>(N0).fill('source');
for (const { id, start, count } of imported) {
  if (count) originalLayer.fill(id, start, start! + count);
}
const layer = originalLayer.slice();
const assignments = new Map<number, string>();
for (const [key, id] of Object.entries(edits.assignments || {})) {
  const s = +key;
  if (s >= 0 && s < N0 && names.has(id)) {
    assignments.set(s, id);
    layer[s] = id;
  }
}
const removed = new Set(edits.hidden || []);
const hidden = { has: (s: number) => removed.has(s) || muted.has(layer[s]) };
const addRecord = (
  pts: ArrayLike<number>,
  width: number,
  color: number,
  flags: number,
  dash: number,
  t: number,
  scale: ArrayLike<number> | null | undefined,
  id: string = crypto.randomUUID(),
  group: string = active,
  order: number = nextOrder,
  source?: string,
) => {
  replaySource[strokeCount()] = order < N0 ? undefined : source || id;
  replayOrder.push(order);
  nextOrder = Math.max(nextOrder, order + 1);
  layer.push(names.has(group) ? group : 'notes');
  inkIds[strokeCount()] = id;
  offsets.push(addPoints(pts, scale));
  counts.push(pts.length / 2);
  widths.push(width);
  colors.push(color);
  straight.push(+flags);
  dashes.push(dash);
  times.push(t);
  return strokeCount() - 1;
};
// q is the width factor per point (128 = the stroke's width). Ink saved before pens had pressure has none.
for (const i of edits.ink || [])
  addRecord(
    i.p,
    i.w,
    i.c,
    (i.s ? STRAIGHT : 0) | (i.h ? WASH : 0),
    0,
    i.t,
    i.q || null,
    i.id,
    i.layer || 'notes',
    i.replayOrder,
    i.replaySource,
  );

// ---- Ranks and colours
const lastWrite = () => times.reduce((a, b) => Math.max(a, b), 0);
const byTime: number[] = [],
  rank: number[] = [];
const sorted = times
  .map((_, s) => s)
  .sort(
    (a, b) =>
      times[a] - times[b] ||
      replayOrder[a] - replayOrder[b] ||
      (replaySource[a] || '').localeCompare(replaySource[b] || ''),
  );
for (const s of sorted) {
  const prior = byTime.at(-1);
  if (
    prior === undefined ||
    times[prior] !== times[s] ||
    replayOrder[prior] !== replayOrder[s] ||
    replaySource[prior] !== replaySource[s]
  )
    byTime.push(s);
  rank[s] = byTime.length - 1;
}
// Colours with the same name share one entry, so black and almost-black are one ink.
// Highlights stay apart from pen ink of the same colour.
const colorName = (key: number) => {
  const r = key & 255,
    g = (key >> 8) & 255,
    b = (key >> 16) & 255,
    mx = Math.max(r, g, b),
    mn = Math.min(r, g, b),
    d = mx - mn;
  if (d < 28) return mx < 70 ? 'Black' : mx > 225 ? 'White' : 'Grey';
  const hue = (mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  return hue < 45 || hue >= 355
    ? 'Orange'
    : hue < 70
      ? 'Yellow'
      : hue < 170
        ? 'Green'
        : hue < 200
          ? 'Teal'
          : hue < 260
            ? 'Blue'
            : hue < 310
              ? 'Purple'
              : 'Pink';
};
const paletteNames: string[] = [],
  paletteTotal: number[] = [];
const paletteOf = (s: number) => {
  // A nearly opaque pen still counts as pen ink here, though it draws like a highlight.
  const name = colorName(colors[s] & 0xffffff) + (straight[s] & WASH || colors[s] >>> 24 < 200 ? ' highlight' : '');
  let i = paletteNames.indexOf(name);
  if (i < 0) {
    if (paletteNames.length < MAX_PAL) {
      paletteNames.push(name);
      paletteTotal.push(0);
      i = paletteNames.length - 1;
    } else i = MAX_PAL - 1;
  }
  return i;
};
// The swatch shows the entry's most used colour.
const paletteSwatch = (i: number) => {
  const n = new Map<number, number>();
  for (let s = 0; s < pal.length; s++)
    if (pal[s] === i && !hidden.has(s)) {
      const k = colors[s] & 0xffffff;
      n.set(k, (n.get(k) || 0) + 1);
    }
  let best = 0,
    most = -1;
  for (const [k, c] of n)
    if (c > most) {
      most = c;
      best = k;
    }
  return best;
};
const pal = colors.map((_, s) => {
  const p = paletteOf(s);
  paletteTotal[p]++;
  return p;
});

export {
  replaySource,
  replayOrder,
  originalLayer,
  overrides,
  assignments,
  layer,
  removed,
  nPts0,
  STRIDE,
  offsets,
  counts,
  P,
  Q,
  straight,
  STRAIGHT,
  MAX_SUB,
  STEP,
  pal,
  hidden,
  HIDDEN,
  dashes,
  widths,
  colors,
  rank,
  LOD_GAP,
  PRESSURE_ROOM,
  strokeCount,
  washOf,
  CELL,
  MAX_PAL,
  asMatrix,
  cum,
  byTime,
  times,
  identity,
  LOD_ZOOM,
  scaleOf,
  colorName,
  paletteNames,
  paletteTotal,
  paletteSwatch,
  SELECTED,
  movePoints,
  N0,
  mul,
  recolored,
  paletteOf,
  addRecord,
  lastWrite,
  invert,
  inkIds,
  WASH,
  file,
  setPoints,
};
