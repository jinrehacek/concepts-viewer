import {
  layer,
  nPts0,
  N0,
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
} from './document.js';

export interface Chunk {
  start: number;
  count: number;
  lite: number;
  liteCount: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  sel?: boolean;
  layer?: string;
  see?: number;
}
// A layer's ink: opaque chunks, and see-through chunks by colour.
interface Pass {
  chunks: Chunk[];
  glass: Map<number, Chunk[]>;
}

// ---- Instances: each stroke becomes short capsules, in a detailed and a zoomed-out version.
let cap = Math.max(1, nPts0) * 3 * STRIDE,
  data = new Float32Array(cap),
  ints = new Uint32Array(data.buffer),
  used = 0;
const emit = (x0: number, y0: number, x1: number, y1: number, r: number, c: number, ord: number, meta: number) => {
  if (used + STRIDE > cap) {
    cap *= 2;
    const d = new Float32Array(cap);
    d.set(data);
    data = d;
    ints = new Uint32Array(d.buffer);
  }
  data[used] = x0;
  data[used + 1] = y0;
  data[used + 2] = x1;
  data[used + 3] = y1;
  data[used + 4] = r;
  ints[used + 5] = c;
  data[used + 6] = ord;
  ints[used + 7] = meta;
  used += STRIDE;
};
const fx: number[] = [],
  fy: number[] = [],
  fw: number[] = [];
// The app's own curve: quadratic pieces between point midpoints, with each point as the control.
// The pressure width factor (fw) follows the same curve.
const flatten = (s: number, lite = false) => {
  const o = offsets[s],
    n = counts[s];
  fx.length = fy.length = fw.length = 0;
  const X = (i: number) => P[2 * (o + i)],
    Y = (i: number) => P[2 * (o + i) + 1],
    F = (i: number) => Q[o + i] / 128;
  if (straight[s] & STRAIGHT || n < 3) {
    for (let i = 0; i < n; i++) {
      fx.push(X(i));
      fy.push(Y(i));
      fw.push(F(i));
    }
    return;
  }
  fx.push(X(0));
  fy.push(Y(0));
  fw.push(F(0));
  for (let i = 1; i < n - 1; i++) {
    const ax = i === 1 ? X(0) : (X(i - 1) + X(i)) / 2,
      ay = i === 1 ? Y(0) : (Y(i - 1) + Y(i)) / 2,
      aw = i === 1 ? F(0) : (F(i - 1) + F(i)) / 2;
    const bx = i === n - 2 ? X(n - 1) : (X(i) + X(i + 1)) / 2,
      by = i === n - 2 ? Y(n - 1) : (Y(i) + Y(i + 1)) / 2,
      bw = i === n - 2 ? F(n - 1) : (F(i) + F(i + 1)) / 2;
    const qx = X(i),
      qy = Y(i),
      qw = F(i),
      k = lite
        ? 2
        : Math.min(
            MAX_SUB,
            Math.max(s >= N0 ? 2 : 1, Math.ceil((Math.hypot(qx - ax, qy - ay) + Math.hypot(bx - qx, by - qy)) / STEP)),
          );
    for (let j = 1; j <= k; j++) {
      const t = j / k,
        u = 1 - t;
      fx.push(u * u * ax + 2 * u * t * qx + t * t * bx);
      fy.push(u * u * ay + 2 * u * t * qy + t * t * by);
      fw.push(u * u * aw + 2 * u * t * qw + t * t * bw);
    }
  }
};
const metaOf = (s: number) => pal[s] | ((hidden.has(s) ? HIDDEN : 0) << 8);
const emitDots = (s: number, r: number, c: number, ord: number, meta: number) => {
  const gap = dashes[s];
  let next = 0;
  for (let i = 0; i + 1 < fx.length; i++) {
    const ax = fx[i],
      ay = fy[i],
      dx = fx[i + 1] - ax,
      dy = fy[i + 1] - ay,
      len = Math.hypot(dx, dy);
    while (next <= len && len > 0) {
      const x = ax + (dx * next) / len,
        y = ay + (dy * next) / len;
      emit(x, y, x, y, r, c, ord, meta);
      next += gap;
    }
    next -= len;
  }
  if (fx.length === 1) emit(fx[0], fy[0], fx[0], fy[0], r, c, ord, meta);
};
// Each stroke's [first slot, slot count] in the instance data.
const rangeMain: [number, number][] = [],
  rangeLite: [number, number][] = [],
  chunkOf: number[] = [];
const emitMain = (s: number, lite = false) => {
  const r = widths[s] / 2,
    c = colors[s],
    ord = rank[s],
    meta = metaOf(s),
    start = used / STRIDE;
  flatten(s, lite);
  if (dashes[s]) emitDots(s, r, c, ord, meta);
  else if (fx.length === 1) emit(fx[0], fy[0], fx[0], fy[0], r * fw[0], c, ord, meta);
  else
    for (let i = 0; i + 1 < fx.length; i++)
      emit(fx[i], fy[i], fx[i + 1], fy[i + 1], (r * (fw[i] + fw[i + 1])) / 2, c, ord, meta);
  const ranges = lite ? rangeLite : rangeMain;
  ranges[s] = [start, used / STRIDE - start];
};
// Points closer than LOD_GAP land on the same pixel when zoomed out.
const emitLite = (s: number) => {
  // For handwriting, the reports are controls, not points on the path.
  // Keep the midpoint of each quadratic even when the board is zoomed out.
  if (s >= N0 && !dashes[s] && !(straight[s] & STRAIGHT)) return emitMain(s, true);
  const o = offsets[s],
    n = counts[s],
    r = widths[s] / 2,
    c = colors[s],
    ord = rank[s],
    meta = metaOf(s),
    start = used / STRIDE;
  if (dashes[s]) {
    flatten(s);
    emitDots(s, r, c, ord, meta);
  } else {
    let lx = P[2 * o],
      ly = P[2 * o + 1],
      lw = Q[o] / 128;
    if (n === 1) emit(lx, ly, lx, ly, r * lw, c, ord, meta);
    for (let i = 1; i < n; i++) {
      const x = P[2 * (o + i)],
        y = P[2 * (o + i) + 1],
        w = Q[o + i] / 128;
      if (i === n - 1 || straight[s] & STRAIGHT || Math.hypot(x - lx, y - ly) >= LOD_GAP) {
        emit(lx, ly, x, y, (r * (lw + w)) / 2, c, ord, meta);
        lx = x;
        ly = y;
        lw = w;
      }
    }
  }
  rangeLite[s] = [start, used / STRIDE - start];
};
const boxes: number[] = [];
const measureStroke = (s: number) => {
  // Ink drawn here can be wider than PRESSURE_ROOM where the pen pressed hard.
  let room = PRESSURE_ROOM * 128;
  for (let i = offsets[s], e = i + counts[s]; i < e; i++) room = Math.max(room, Q[i]);
  const r = ((widths[s] / 2) * room) / 128;
  let a = Infinity,
    b = Infinity,
    c = -Infinity,
    d = -Infinity;
  for (let i = offsets[s], e = i + counts[s]; i < e; i++) {
    const x = P[2 * i],
      y = P[2 * i + 1];
    a = Math.min(a, x - r);
    b = Math.min(b, y - r);
    c = Math.max(c, x + r);
    d = Math.max(d, y + r);
  }
  boxes[4 * s] = a;
  boxes[4 * s + 1] = b;
  boxes[4 * s + 2] = c;
  boxes[4 * s + 3] = d;
};
const prepStart = performance.now();
for (let s = 0; s < strokeCount(); s++) measureStroke(s);

// Opaque ink shares a pass. Each see-through or highlighter colour gets its own, so overlapping segments don't darken.
const passes = new Map<string, Pass>(),
  allChunks: Chunk[] = [];
const placeChunk = (chunk: Chunk, see: number, id: string) => {
  if (!passes.has(id)) passes.set(id, { chunks: [], glass: new Map() });
  const { chunks, glass } = passes.get(id)!;
  chunk.sel = false;
  chunk.layer = id;
  chunk.see = see;
  allChunks.push(chunk);
  if (see) {
    if (!glass.has(see)) glass.set(see, []);
    glass.get(see)!.push(chunk);
  } else chunks.push(chunk);
};
// Layer moves are infrequent. Repack once so one draw call never spans two layers.
export function buildChunks() {
  used = 0;
  allChunks.length = 0;
  passes.clear();
  const groups = new Map<string, { see: number; list: number[] }>();
  for (let s = 0; s < strokeCount(); s++) {
    const see = washOf(s),
      k = layer[s] + ':' + see + ':' + Math.floor(boxes[4 * s] / CELL) + ':' + Math.floor(boxes[4 * s + 1] / CELL);
    if (!groups.has(k)) groups.set(k, { see, list: [] });
    groups.get(k)!.list.push(s);
  }
  for (const { see, list } of groups.values()) {
    const start = used / STRIDE,
      id = allChunks.length;
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const s of list) {
      x0 = Math.min(x0, boxes[4 * s]);
      y0 = Math.min(y0, boxes[4 * s + 1]);
      x1 = Math.max(x1, boxes[4 * s + 2]);
      y1 = Math.max(y1, boxes[4 * s + 3]);
      chunkOf[s] = id;
      emitMain(s);
    }
    const lite = used / STRIDE;
    for (const s of list) emitLite(s);
    placeChunk(
      { start, count: lite - start, lite, liteCount: used / STRIDE - lite, x0, y0, x1, y1 },
      see,
      layer[list[0]],
    );
  }
}
buildChunks();
const prepMs = Math.round(performance.now() - prepStart);

// Draw a changed stroke again in the slots it already has, so it keeps its place in the paint order.
// Returns how many slots it no longer needs, or -1 when it moved to another pass or needs more room.
export function rewriteStroke(s: number) {
  const c = allChunks[chunkOf[s]];
  if (!c || c.layer !== layer[s] || c.see !== washOf(s)) return -1;
  const [m0, mn] = rangeMain[s],
    [l0, ln] = rangeLite[s],
    at = used;
  emitMain(s);
  emitLite(s);
  const nm = rangeMain[s][1],
    nl = rangeLite[s][1];
  used = at;
  rangeMain[s] = [m0, mn];
  rangeLite[s] = [l0, ln];
  if (nm > mn || nl > ln) return -1;
  data.copyWithin(m0 * STRIDE, at, at + nm * STRIDE);
  data.copyWithin(l0 * STRIDE, at + nm * STRIDE, at + (nm + nl) * STRIDE);
  // Slots left over stay hidden until the next repack.
  for (const [start, from, to] of [
    [m0, nm, mn],
    [l0, nl, ln],
  ]) {
    for (let i = start + from; i < start + to; i++) {
      const b = i * STRIDE + 7;
      ints[b] = (ints[b] & 0xff) | (HIDDEN << 8);
    }
  }
  rangeMain[s] = [m0, nm];
  rangeLite[s] = [l0, nl];
  return mn - nm + ln - nl;
}

export {
  used,
  data,
  boxes,
  passes,
  rangeMain,
  rangeLite,
  ints,
  allChunks,
  chunkOf,
  measureStroke,
  emitMain,
  emitLite,
  placeChunk,
  prepMs,
};

// The arrays are scratch space shared by flatten and the renderer. Consume them immediately.
export function curveOf(s: number): [number[], number[], number[]] {
  flatten(s);
  return [fx, fy, fw];
}
