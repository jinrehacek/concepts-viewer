import { names, active, activate, savePreferences, muted, locked, writable } from './layers.js';
import { syncTools } from './tools.js';
import { splitCurve } from './erase.js';
import { $, view, toast, archived, canvas, ptrs } from './boot.js';
import { save, saves } from './persistence.js';
import {
  buildChunks,
  curveOf,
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
  times,
  replaySource,
  replayOrder,
  originalLayer,
  overrides,
  assignments,
  layer,
  removed,
  STRAIGHT,
  STRIDE,
  SELECTED,
  colors,
  hidden,
  pal,
  strokeCount,
  offsets,
  counts,
  P,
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
  colorName,
  straight,
  Q,
  setPoints,
} from './document.js';
import { uploadSpan } from './renderer.js';
import { removedImages, images, hiddenImages, moveQuad, imageBox } from './images.js';
import { dirty, vis, stop } from './camera.js';
import { closePanels } from './panels.js';
import { savedColors, setupPicker, toCss } from './color.js';
import type { Matrix } from './types.js';

// An undoable change.
interface Command {
  do: () => void;
  undo: () => void;
}

// ---- Editing. Changes are saved beside the note, never written into it.
const SWATCHES = [0xff000000, 0xffbd5e18, 0xff46b045, 0xff2233ff];
const MARKERS = [0xff28eaff, 0xff63ec7b, 0xffffce46, 0xffbd76ff];
// The colour in hand stays across visits, like the width.
const remembered = (kind: string, fallback: number) => {
  try {
    const c = Number(localStorage.getItem('color:' + kind));
    return c ? c >>> 0 : fallback;
  } catch {
    return fallback;
  }
};
let penColor = remembered('pen', SWATCHES[0]),
  markerColor = remembered('marker', MARKERS[0]);
const inkColor = () => (view.tool === 'marker' ? markerColor : penColor);
const undoStack: Command[] = [],
  redoStack: Command[] = [];
const syncHistory = () => {
  $<HTMLButtonElement>('undo').disabled = !undoStack.length;
  $<HTMLButtonElement>('redo').disabled = !redoStack.length;
};
const record = (cmd: Command) => {
  undoStack.push(cmd);
  redoStack.length = 0;
  syncHistory();
  save();
};
const run = (cmd: Command) => {
  cmd.do();
  record(cmd);
};
// A gesture in progress can already have changed the drawing (erasing does, frame by frame) without recording it yet.
const undo = () => {
  if (ptrs.size) return;
  const c = undoStack.pop();
  if (!c) return;
  setSelection([], []);
  c.undo();
  redoStack.push(c);
  syncHistory();
  save();
};
const redo = () => {
  if (ptrs.size) return;
  const c = redoStack.pop();
  if (!c) return;
  setSelection([], []);
  c.do();
  undoStack.push(c);
  syncHistory();
  save();
};
$('undo').onclick = undo;
$('redo').onclick = redo;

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
const measureSelection = () => {
  if (!view.selS.length && !view.selI.length) {
    view.selBox = null;
    return;
  }
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const s of view.selS) {
    x0 = Math.min(x0, boxes[4 * s]);
    y0 = Math.min(y0, boxes[4 * s + 1]);
    x1 = Math.max(x1, boxes[4 * s + 2]);
    y1 = Math.max(y1, boxes[4 * s + 3]);
  }
  for (const i of view.selI) {
    const m = images[i];
    x0 = Math.min(x0, m.x0);
    y0 = Math.min(y0, m.y0);
    x1 = Math.max(x1, m.x1);
    y1 = Math.max(y1, m.y1);
  }
  view.selBox = [x0, y0, x1, y1];
};
const syncStrip = () => {
  syncTools(view.tool, widths[view.selS[0]]);
  const hasSel = !!view.selBox,
    pen = view.tool !== 'select';
  $('strip').hidden = !view.editing || !(hasSel || pen);
  $('selTools').hidden = !hasSel;
  $('toLayer').hidden = !view.selS.length;
  const shown = shownColor();
  let match = false;
  for (const b of document.querySelectorAll<HTMLElement>('.swatch[data-c]')) {
    const on = (+b.dataset.c! & 0xffffff) === (shown & 0xffffff);
    b.classList.toggle('on', on);
    match ||= on;
  }
  // The wheel stands for any colour the swatches don't have.
  const wheel = $('wheelButton');
  wheel.classList.toggle('on', !match);
  wheel.style.setProperty('--now', toCss(shown));
};
const shownColor = () => (view.selS.length ? colors[view.selS[0]] : inkColor());
function setSelection(strokes: number[], imgs: number[]) {
  flagAll(view.selS, 0);
  allChunks.forEach(c => {
    c.sel = false;
  });
  images.forEach(im => {
    im.sel = false;
  });
  view.selS = strokes;
  view.selI = imgs;
  flagAll(view.selS, SELECTED);
  view.selI.forEach(i => {
    images[i].sel = true;
  });
  measureSelection();
  syncStrip();
  dirty();
  if ($('layers').matches(':popover-open')) renderLayers();
}
const shownNow = (s: number) => !hidden.has(s) && writable(layer[s]) && vis[pal[s]] > 0.5;
const inPolygon = (x: number, y: number, poly: number[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const yi = poly[i + 1],
      yj = poly[j + 1];
    if (yi > y !== yj > y && x < ((poly[j] - poly[i]) * (y - yi)) / (yj - yi) + poly[i]) inside = !inside;
  }
  return inside;
};
const selectInside = (poly: number[], add: boolean) => {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < poly.length; i += 2) {
    x0 = Math.min(x0, poly[i]);
    x1 = Math.max(x1, poly[i]);
    y0 = Math.min(y0, poly[i + 1]);
    y1 = Math.max(y1, poly[i + 1]);
  }
  const picked = add ? new Set(view.selS) : new Set<number>(),
    pickedI = add ? new Set(view.selI) : new Set<number>();
  for (let s = 0; s < strokeCount(); s++) {
    if (!shownNow(s) || boxes[4 * s] > x1 || boxes[4 * s + 2] < x0 || boxes[4 * s + 1] > y1 || boxes[4 * s + 3] < y0)
      continue;
    const o = offsets[s],
      n = counts[s],
      step = Math.max(1, Math.floor(n / 8));
    let hits = 0,
      tried = 0;
    for (let i = 0; i < n; i += step, tried++) if (inPolygon(P[2 * (o + i)], P[2 * (o + i) + 1], poly)) hits++;
    if (hits * 2 >= tried) picked.add(s);
  }
  images.forEach((im, i) => {
    if (writable(im.layer) && !hiddenImages.has(i) && inPolygon((im.x0 + im.x1) / 2, (im.y0 + im.y1) / 2, poly))
      pickedI.add(i);
  });
  setSelection([...picked], [...pickedI]);
  if (!view.selBox) toast('Nothing inside that loop. Draw around the writing.');
};
const strokeAt = (x: number, y: number, reach = 12 / view.z) => {
  let best = -1,
    bestD = reach;
  for (let s = 0; s < strokeCount(); s++) {
    if (
      !shownNow(s) ||
      boxes[4 * s] - reach > x ||
      boxes[4 * s + 2] + reach < x ||
      boxes[4 * s + 1] - reach > y ||
      boxes[4 * s + 3] + reach < y
    )
      continue;
    // Test the visible segments so a long line can be erased between reports.
    const [start, count] = rangeMain[s];
    for (let i = start; i < start + count; i++) {
      const k = i * STRIDE,
        dx = data[k + 2] - data[k],
        dy = data[k + 3] - data[k + 1];
      const px = x - data[k],
        py = y - data[k + 1];
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(px - t * dx, py - t * dy) - data[k + 4];
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
  }
  return best;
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

function setEditing(on: boolean) {
  if (archived) return;
  view.editing = on;
  if (!on) $('layers').hidePopover();
  if (!on) {
    setSelection([], []);
    setTool('select');
  }
  stop();
  canvas.classList.toggle('pick', on);
  $('view').hidden = on;
  $('edit').hidden = !on;
  if (on) {
    closePanels();
    toast('Circle or tap to select. Two fingers look around.');
  }
  syncStrip();
}
function setTool(name: string) {
  view.tool = name;
  showSwatches();
  for (const b of document.querySelectorAll<HTMLElement>('.tool')) b.classList.toggle('on', b.dataset.tool === name);
  if (name !== 'select') setSelection([], []);
  syncStrip();
}
$('pick').onclick = () => setEditing(true);
$('done').onclick = () => setEditing(false);
document.querySelectorAll<HTMLElement>('.tool').forEach(b => {
  b.onclick = () => setTool(b.dataset.tool!);
});
const chooseColor = (c: number) => {
  if (view.selS.length) {
    const list = view.selS.slice(),
      old = list.map(s => colors[s]),
      next = list.map((_s, i) => (c & 0xffffff) | (old[i] & 0xff000000));
    run({ do: () => paint(list, next), undo: () => paint(list, old) });
  } else {
    if (view.tool === 'marker') markerColor = c;
    else penColor = c;
    try {
      localStorage.setItem('color:' + paletteKind(), String(c >>> 0));
    } catch {}
  }
  syncStrip();
};
const paletteKind = () => (view.tool === 'marker' ? 'marker' : 'pen');
function showSwatches() {
  const kind = paletteKind(),
    builtIn = kind === 'marker' ? MARKERS : SWATCHES;
  const own = savedColors(kind).filter(c => !builtIn.some(b => (b & 0xffffff) === (c & 0xffffff)));
  const wheel = document.createElement('button'),
    ring = document.createElement('i');
  wheel.id = 'wheelButton';
  wheel.className = 'swatch wheel';
  wheel.title = 'Custom colour';
  wheel.setAttribute('aria-label', 'Custom colour');
  wheel.append(ring);
  wheel.popoverTargetElement = $('colors');
  $('swatches').replaceChildren(
    ...[...builtIn, ...own].map(c => {
      const b = document.createElement('button'),
        dot = document.createElement('i');
      b.className = 'swatch';
      b.dataset.c = String(c);
      b.setAttribute('aria-label', colorName(c & 0xffffff));
      dot.style.background = toCss(c);
      b.append(dot);
      b.onclick = () => chooseColor(c);
      return b;
    }),
    wheel,
  );
}
showSwatches();
setupPicker({
  pick: chooseColor,
  changed: () => {
    showSwatches();
    syncStrip();
  },
  source: () => [paletteKind(), shownColor()],
});
const removeSelection = () => {
  const list = view.selS.slice(),
    imgs = view.selI.slice();
  setSelection([], []);
  run({ do: () => setHidden(list, imgs, true), undo: () => setHidden(list, imgs, false) });
};
const duplicateSelection = () => {
  if (!view.selS.length) return toast('Pasted images can’t be duplicated yet.');
  const gap = 34 / view.z,
    made: number[] = [];
  for (const s of view.selS) {
    const o = offsets[s],
      pts = Array.from(P.subarray(2 * o, 2 * (o + counts[s])));
    for (let i = 0; i < pts.length; i += 2) {
      pts[i] += gap;
      pts[i + 1] += gap;
    }
    made.push(
      appendStroke(pts, widths[s], colors[s], straight[s], dashes[s], Q.slice(o, o + counts[s]), { group: layer[s] }),
    );
  }
  const cmd = { do: () => setHidden(made, [], false), undo: () => setHidden(made, [], true) };
  record(cmd);
  setSelection(made, []);
};
$('del').onclick = removeSelection;
$('dup').onclick = duplicateSelection;
$('reset').onclick = async () => {
  if (!confirm('Put everything back as uploaded? This removes your layers, moves, colours, deletions and new ink.'))
    return;
  const outcome = await saves.reset();
  if (outcome === 'sent') location.reload();
  else if (outcome === 'waiting')
    toast('Couldn’t put everything back: earlier changes haven’t reached the server yet. Try again online.', 8000);
  else if (outcome === 'unkept')
    toast('Couldn’t put everything back: the server didn’t answer, and this device has no room to keep it.', 8000);
};

export {
  record,
  run,
  applyMatrix,
  measureSelection,
  inkColor,
  selectInside,
  strokeAt,
  setSelection,
  appendStroke,
  setHidden,
  redo,
  undo,
  duplicateSelection,
  setEditing,
  setTool,
  removeSelection,
};

// One erase step: the strokes it hid and the pieces it added in their place.
export interface EraseStep {
  originals: number[];
  made: number[];
}
// One gesture erases in steps while the pen moves. Each step swaps strokes for the pieces that survive.
// A piece this gesture made earlier (in `own`) is cut in place, so a long scrub doesn't pile up hidden strokes.
export function eraseStep(path: number[][], radius: number, whole: boolean, own: Set<number>): EraseStep | null {
  const originals: number[] = [],
    made: number[] = [],
    reused: number[] = [];
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [x, y] of path) {
    left = Math.min(left, x - radius);
    right = Math.max(right, x + radius);
    top = Math.min(top, y - radius);
    bottom = Math.max(bottom, y + radius);
  }
  for (let s = 0, end = strokeCount(); s < end; s++) {
    const k = 4 * s;
    if (boxes[k] > right || boxes[k + 2] < left || boxes[k + 1] > bottom || boxes[k + 3] < top || !shownNow(s))
      continue;
    let pieces: { p: number[]; q: number[] }[] | null;
    if (dashes[s]) {
      // Only the painted dots can be hit. Keep survivors at their original positions.
      const [start, count] = rangeMain[s];
      pieces = [];
      for (let i = start; i < start + count; i++) {
        const x = data[i * STRIDE],
          y = data[i * STRIDE + 1];
        if (!splitCurve([x], [y], [1], widths[s], path, radius)) pieces.push({ p: [x, y], q: [128] });
      }
      if (pieces.length === count) continue;
      if (whole) pieces = [];
    } else {
      pieces = splitCurve(...curveOf(s), widths[s], path, radius, whole);
      if (!pieces) continue;
    }
    if (own.has(s) && pieces.length) {
      const [{ p, q }] = pieces.splice(0, 1);
      setPoints(s, p, q);
      reused.push(s);
    } else originals.push(s);
    // The points already follow the rendered curve. Smoothing again would move the cut ends.
    for (const { p, q } of pieces)
      made.push(
        appendStroke(p, widths[s], colors[s], straight[s] | STRAIGHT, 0, q, {
          group: layer[s],
          time: times[s],
          original: s,
        }),
      );
  }
  if (reused.length) redrawStrokes(reused);
  for (const s of made) own.add(s);
  if (!originals.length && !made.length) return null;
  swap(originals, made);
  return { originals, made };
}
const swap = (off: number[], on: number[]) => {
  setHidden(off, [], true);
  setHidden(on, [], false);
};
// Undo walks the steps backwards, because a later step can cut pieces an earlier one made.
export function dropErase(steps: EraseStep[]) {
  for (const { originals, made } of steps.toReversed()) swap(made, originals);
}
export function recordErase(steps: EraseStep[]) {
  if (!steps.length) return;
  record({
    do: () => {
      for (const { originals, made } of steps) swap(originals, made);
    },
    undo: () => dropErase(steps),
  });
}

export function renderLayers() {
  $('layersButton').title = 'Layers · ' + names.get(active);
  const n = view.selS.length;
  $('layers').querySelector('.phead span')!.textContent = n ? `Move ${n} stroke${n > 1 ? 's' : ''} to…` : 'Layers';
  $('layerList').replaceChildren(
    ...Array.from(names, ([id, name]) => {
      const row = document.createElement('div');
      row.className = 'layerRow';
      const button = (label: string, action: () => void) => {
        const b = document.createElement('button');
        b.className = 'only';
        b.textContent = label;
        b.setAttribute('aria-label', label + ' ' + name);
        b.onclick = action;
        row.append(b);
        return b;
      };
      // With strokes selected, tapping a layer moves them there.
      const choose = button('Use', () => {
        if (view.selS.length) return moveToLayer(id);
        activate(id);
        renderLayers();
        $('layers').hidePopover();
      });
      choose.className = 'row' + (id === active ? ' here' : '');
      choose.setAttribute('aria-pressed', String(id === active));
      choose.disabled = !writable(id);
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = name;
      choose.replaceChildren(label);
      if (view.selS.length) {
        button('Move to', () => moveToLayer(id)).disabled = !writable(id);
      }
      button(muted.has(id) ? 'Show' : 'Hide', () => toggleLayer(id, muted));
      button(locked.has(id) ? 'Unlock' : 'Lock', () => toggleLayer(id, locked));
      button('Rename', () => nameLayer(id));
      return row;
    }).reverse(),
  );
}
function toggleLayer(id: string, setting: Set<string>) {
  setSelection([], []);
  if (setting.has(id)) setting.delete(id);
  else setting.add(id);
  if (setting === muted) {
    const list: number[] = [];
    for (let s = 0; s < strokeCount(); s++) if (layer[s] === id && !removed.has(s)) list.push(s);
    flagAll(list, muted.has(id) ? HIDDEN : 0);
    layoutChanged();
  }
  savePreferences();
  renderLayers();
}
// Without an id, this makes a new layer.
function nameLayer(id?: string) {
  const name = prompt('Layer name', names.get(id as string) || 'Layer ' + names.size)?.trim();
  if (!name) return;
  if (name.length > 64) return toast('Use up to 64 characters.');
  const key = id || crypto.randomUUID();
  names.set(key, name);
  if (!id) activate(key);
  renderLayers();
  save();
}
$('layers').addEventListener('beforetoggle', e => {
  if (e.newState === 'open') renderLayers();
});
$('addLayer').onclick = () => nameLayer();
renderLayers();

function moveToLayer(id: string) {
  const list = view.selS.slice(),
    before = list.map(s => layer[s]);
  const assign = (ids: string[]) => {
    list.forEach((s, i) => {
      layer[s] = ids[i];
      if (s < N0) {
        if (ids[i] === originalLayer[s]) assignments.delete(s);
        else assignments.set(s, ids[i]);
      }
    });
    buildChunks();
    uploadSpan(0, used / STRIDE);
    layoutChanged();
  };
  setSelection([], []);
  run({ do: () => assign(list.map(() => id)), undo: () => assign(before) });
  activate(id);
  renderLayers();
  $('layers').hidePopover();
}

$('size').onchange = () => {
  if (view.tool !== 'select' || !view.selS.length) return;
  const list = view.selS.slice(),
    before = list.map(s => widths[s]),
    width = $<HTMLInputElement>('size').valueAsNumber;
  const old = list.map(s => overrides.get(s));
  const resizeInk = (values: number[], restore: boolean) => {
    let lo = Infinity,
      hi = 0;
    list.forEach((s, i) => {
      const ratio = values[i] / widths[s];
      widths[s] = values[i];
      if (s < N0) {
        if (restore && old[i] == null) overrides.delete(s);
        else overrides.set(s, restore ? old[i]! : values[i] / scaleOf(cum.strokes.get(s) || identity));
      }
      for (const [start, count] of [rangeMain[s], rangeLite[s]]) {
        for (let j = start; j < start + count; j++) data[j * STRIDE + 4] *= ratio;
        lo = Math.min(lo, start);
        hi = Math.max(hi, start + count);
      }
      refreshBounds(s);
    });
    if (hi > lo) uploadSpan(lo, hi);
    measureSelection();
    layoutChanged();
  };
  run({
    do: () =>
      resizeInk(
        list.map(() => width),
        false,
      ),
    undo: () => resizeInk(before, true),
  });
};
