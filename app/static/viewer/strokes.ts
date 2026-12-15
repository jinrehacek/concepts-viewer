import { view } from './boot.js';
import {
  buildChunks,
  rangeMain,
  rangeLite,
  ints,
  allChunks,
  chunkOf,
  boxes,
  data,
  measureStroke,
  used,
  emitMain,
  emitLite,
  placeChunk,
  rewriteStroke,
} from './geometry.js';
import {
  replaySource,
  replayOrder,
  layer,
  removed,
  STRIDE,
  SELECTED,
  colors,
  hidden,
  pal,
  widths,
  scaleOf,
  movePoints,
  dashes,
  N0,
  cum,
  mul,
  identity,
  HIDDEN,
  recolored,
  paletteTotal,
  paletteOf,
  addRecord,
  lastWrite,
  rank,
  byTime,
  washOf,
} from './document.js';
import { active } from './layers.js';
import { uploadSpan } from './renderer.js';
import { removedImages, images, moveQuad, imageBox } from './images.js';
import { dirty } from './camera.js';
import type { Matrix } from './types.js';

// Changes to strokes and images. Each keeps the GPU instance data, bounds and layout in step with the document.
const flag = (s: number, value: number): [number, number] => {
  let lo = Infinity,
    hi = 0;
  for (const [start, count] of [rangeMain[s], rangeLite[s]]) {
    for (let i = 0; i < count; i++) {
      const b = (start + i) * STRIDE + 7;
      ints[b] = (ints[b] & 0xff) | (value << 8);
    }
    lo = Math.min(lo, start);
    hi = Math.max(hi, start + count);
  }
  return [lo, hi];
};
const flagAll = (list: number[], value: number) => {
  let lo = Infinity,
    hi = 0;
  for (const s of list) {
    const [a, b] = flag(s, value);
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
    allChunks[chunkOf[s]].sel = value === SELECTED;
  }
  if (hi > lo) uploadSpan(lo, hi);
};
function refreshBounds(s: number) {
  measureStroke(s);
  const c = allChunks[chunkOf[s]],
    q = 4 * s;
  c.x0 = Math.min(c.x0, boxes[q]);
  c.y0 = Math.min(c.y0, boxes[q + 1]);
  c.x1 = Math.max(c.x1, boxes[q + 2]);
  c.y1 = Math.max(c.y1, boxes[q + 3]);
}
const applyMatrix = (strokes: number[], imgs: number[], m: Matrix) => {
  const k = scaleOf(m);
  let lo = Infinity,
    hi = 0;
  for (const s of strokes) {
    movePoints(s, m);
    widths[s] *= k;
    dashes[s] *= k;
    for (const [start, count] of [rangeMain[s], rangeLite[s]]) {
      for (let i = 0; i < count; i++) {
        const b = (start + i) * STRIDE,
          x0 = data[b],
          y0 = data[b + 1],
          x1 = data[b + 2],
          y1 = data[b + 3];
        data[b] = m[0] * x0 + m[2] * y0 + m[4];
        data[b + 1] = m[1] * x0 + m[3] * y0 + m[5];
        data[b + 2] = m[0] * x1 + m[2] * y1 + m[4];
        data[b + 3] = m[1] * x1 + m[3] * y1 + m[5];
        data[b + 4] *= k;
      }
      lo = Math.min(lo, start);
      hi = Math.max(hi, start + count);
    }
    refreshBounds(s);
    if (s < N0) cum.strokes.set(s, mul(m, cum.strokes.get(s) || identity));
  }
  for (const i of imgs) {
    moveQuad(images[i].flat, m);
    imageBox(images[i]);
    cum.images.set(i, mul(m, cum.images.get(i) || identity));
  }
  if (hi > lo) uploadSpan(lo, hi);
  layoutChanged();
};
const invalidateLayout = () => {
  view.boundsDirty = view.miniDirty = view.sectionsStale = true;
};
const layoutChanged = () => {
  invalidateLayout();
  dirty();
};
const setHidden = (strokes: number[], imgs: number[], on: boolean) => {
  let lo = Infinity,
    hi = 0;
  for (const s of strokes) {
    if (on) removed.add(s);
    else removed.delete(s);
    const [a, b] = flag(s, hidden.has(s) ? HIDDEN : 0);
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
  }
  for (const i of imgs) {
    if (on) removedImages.add(i);
    else removedImages.delete(i);
  }
  if (hi > lo) uploadSpan(lo, hi);
  layoutChanged();
};
const paint = (strokes: number[], values: number[]) => {
  let lo = Infinity,
    hi = 0;
  strokes.forEach((s, n) => {
    const c = values[n];
    colors[s] = c;
    if (s < N0) recolored.add(s);
    paletteTotal[pal[s]]--;
    pal[s] = paletteOf(s);
    paletteTotal[pal[s]]++;
    for (const [start, count] of [rangeMain[s], rangeLite[s]]) {
      for (let i = 0; i < count; i++) {
        const b = (start + i) * STRIDE;
        ints[b + 5] = c;
        ints[b + 7] = (ints[b + 7] & 0xff00) | pal[s];
      }
      lo = Math.min(lo, start);
      hi = Math.max(hi, start + count);
    }
  });
  if (hi > lo) uploadSpan(lo, hi);
  view.miniDirty = true;
  dirty();
};
// New strokes go at the end of the instance data, as a chunk of their own.
const appendStroke = (
  pts: ArrayLike<number>,
  width: number,
  color: number,
  flags: number,
  dash: number,
  scale: ArrayLike<number> | null | undefined,
  {
    group = active,
    key,
    time = lastWrite(),
    order,
    original,
  }: { group?: string; key?: string; time?: number; order?: number; original?: number } = {},
) => {
  const s = addRecord(pts, width, color, flags, dash, time, scale, key, group, order);
  if (original === undefined) {
    rank[s] = byTime.length;
    byTime.push(s);
  } else {
    // All fragments appear together at the original stroke's replay position.
    rank[s] = rank[original];
    replayOrder[s] = replayOrder[original];
    replaySource[s] = replaySource[original];
  }
  const p = paletteOf(s);
  pal[s] = p;
  paletteTotal[p]++;
  const start = used / STRIDE;
  emitChunk(s);
  uploadSpan(start, used / STRIDE);
  invalidateLayout();
  return s;
};
const emitChunk = (s: number) => {
  measureStroke(s);
  const start = used / STRIDE;
  chunkOf[s] = allChunks.length;
  emitMain(s);
  const lite = used / STRIDE;
  emitLite(s);
  placeChunk(
    {
      start,
      count: lite - start,
      lite,
      liteCount: used / STRIDE - lite,
      x0: boxes[4 * s],
      y0: boxes[4 * s + 1],
      x1: boxes[4 * s + 2],
      y1: boxes[4 * s + 3],
    },
    washOf(s),
    layer[s],
  );
};
// Another editor changed these strokes. Keep their indices, so undo still finds them, and draw them afresh.
// A stroke that fits its old slots keeps its place in the paint order. Otherwise it is drawn on top,
// and its old capsules stay hidden in their chunks until the next repack.
let retired = 0;
export function redrawStrokes(list: number[]) {
  const moved: number[] = [];
  let lo = Infinity,
    hi = 0;
  for (const s of list) {
    paletteTotal[pal[s]]--;
    pal[s] = paletteOf(s);
    paletteTotal[pal[s]]++;
    const [m0, mn] = rangeMain[s],
      [l0, ln] = rangeLite[s],
      left = rewriteStroke(s);
    if (left < 0) {
      measureStroke(s);
      moved.push(s);
      continue;
    }
    refreshBounds(s);
    retired += left;
    lo = Math.min(lo, m0, l0);
    hi = Math.max(hi, m0 + mn, l0 + ln);
  }
  for (const s of moved) retired += rangeMain[s][1] + rangeLite[s][1];
  // Repack once hidden leftovers make up a quarter of the instances, so draw calls don't grow all lesson.
  if (moved.length > 64 || retired * 4 > used / STRIDE) {
    buildChunks();
    uploadSpan(0, used / STRIDE);
    retired = 0;
  } else {
    for (const s of moved) {
      const [a, b] = flag(s, HIDDEN);
      lo = Math.min(lo, a);
      hi = Math.max(hi, b);
    }
    if (hi > lo) uploadSpan(lo, hi);
    const start = used / STRIDE;
    for (const s of moved) emitChunk(s);
    if (moved.length) uploadSpan(start, used / STRIDE);
  }
  view.miniDirty = true;
  layoutChanged();
}

export { flagAll, refreshBounds, applyMatrix, layoutChanged, setHidden, paint, appendStroke };
