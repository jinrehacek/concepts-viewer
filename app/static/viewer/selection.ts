import { $, view, toast } from './boot.js';
import { allChunks, boxes, data, rangeMain } from './geometry.js';
import { STRIDE, SELECTED, hidden, layer, pal, strokeCount, offsets, counts, P } from './document.js';
import { writable } from './layers.js';
import { images, hiddenImages } from './images.js';
import { dirty, vis } from './camera.js';
import { flagAll } from './strokes.js';
import { syncStrip } from './strip.js';

// The layers panel shows how many strokes are selected. It lives above this module, so it registers here.
let selectionShown: () => void = () => {};
const onSelectionShown = (show: () => void) => {
  selectionShown = show;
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
  if ($('layers').matches(':popover-open')) selectionShown();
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

export { measureSelection, setSelection, shownNow, selectInside, strokeAt, onSelectionShown };
