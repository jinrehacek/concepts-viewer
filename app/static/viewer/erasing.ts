import { splitCurve } from './erase.js';
import { curveOf, rangeMain, boxes, data } from './geometry.js';
import {
  times,
  layer,
  STRAIGHT,
  STRIDE,
  colors,
  strokeCount,
  widths,
  dashes,
  straight,
  setPoints,
} from './document.js';
import { appendStroke, redrawStrokes, setHidden } from './strokes.js';
import { shownNow } from './selection.js';
import { record } from './history.js';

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
