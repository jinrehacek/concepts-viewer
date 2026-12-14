import {
  colors,
  strokeCount,
  hidden,
  washOf,
  colorName,
  widths,
  times,
  PRESSURE_ROOM,
  straight,
  STRAIGHT,
} from './document.js';
import { profile } from './boot.js';
import { boxes } from './geometry.js';
import type { Box } from './types.js';

// A heading: its strokes, bounds, when it was written, and 1 for a main heading or 2 for a subheading.
export interface Section {
  strokes: number[];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  t: number;
  level: number;
}

// ---- Sections: found from how the notes are written, so they work for any file.
// A heading is writing with an underline of the same colour, or writing clearly bigger than the rest.
const isBlack = (s: number) => {
  const c = colors[s],
    r = c & 255,
    g = (c >> 8) & 255,
    b = (c >> 16) & 255;
  return r < 60 && g < 60 && b < 60;
};
const sameRgb = (a: number, b: number) => (colors[a] & 0xffffff) === (colors[b] & 0xffffff);
function detectSections(): Section[] {
  // Highlights are wide marks over writing, never headings or underlines.
  const live: number[] = [];
  for (let s = 0; s < strokeCount(); s++) if (!hidden.has(s) && !washOf(s)) live.push(s);
  if (!live.length) return [];
  // Headings are written in one ink: the profile's heading colours, or else the note's most used ink.
  // That leaves out side notes in another colour, which are often underlined too.
  const inkName = (s: number) => colorName(colors[s] & 0xffffff);
  let headingInk = profile.headingColors;
  if (!Array.isArray(headingInk) || !headingInk.length) {
    const count = new Map<string, number>();
    for (const s of live) count.set(inkName(s), (count.get(inkName(s)) || 0) + 1);
    headingInk = [[...count].sort((a, b) => b[1] - a[1])[0][0]];
  }
  const headingInkOk = (s: number) => headingInk!.includes(inkName(s));
  const G = 128,
    grid = new Map<string, number[]>();
  for (const s of live) {
    const k =
      Math.floor((boxes[4 * s] + boxes[4 * s + 2]) / 2 / G) +
      ':' +
      Math.floor((boxes[4 * s + 1] + boxes[4 * s + 3]) / 2 / G);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(s);
  }
  const near = (x0: number, y0: number, x1: number, y1: number) => {
    const out: number[] = [];
    for (let i = Math.floor(x0 / G) - 1; i <= Math.floor(x1 / G) + 1; i++)
      for (let j = Math.floor(y0 / G) - 1; j <= Math.floor(y1 / G) + 1; j++) {
        for (const s of grid.get(i + ':' + j) || []) {
          const mx = (boxes[4 * s] + boxes[4 * s + 2]) / 2,
            my = (boxes[4 * s + 1] + boxes[4 * s + 3]) / 2;
          if (mx >= x0 && mx <= x1 && my >= y0 && my <= y1) out.push(s);
        }
      }
    return out;
  };
  const sorted = live.map(s => widths[s]).sort((a, b) => a - b),
    median = sorted[sorted.length >> 1] || 1;
  const found: Section[] = [];
  const addHeading = (strokes: number[]) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity,
      t = Infinity,
      w = 0;
    for (const s of strokes) {
      x0 = Math.min(x0, boxes[4 * s]);
      y0 = Math.min(y0, boxes[4 * s + 1]);
      x1 = Math.max(x1, boxes[4 * s + 2]);
      y1 = Math.max(y1, boxes[4 * s + 3]);
      t = Math.min(t, times[s]);
      w = Math.max(w, widths[s]);
    }
    if (found.some(h => x0 < h.x1 && x1 > h.x0 && y0 < h.y1 && y1 > h.y0)) return;
    found.push({ strokes, x0, y0, x1, y1, t, level: w >= median * 1.5 || y1 - y0 > 90 ? 1 : 2 });
  };
  // Underlined headings first. A fraction bar has something right beneath it, so it doesn't count.
  for (const s of live) {
    const r = (widths[s] / 2) * PRESSURE_ROOM,
      w = boxes[4 * s + 2] - boxes[4 * s] - 2 * r,
      h = boxes[4 * s + 3] - boxes[4 * s + 1] - 2 * r;
    if (w < 80 || h > Math.max(14, w * 0.06) || !headingInkOk(s)) continue;
    const x0 = boxes[4 * s],
      x1 = boxes[4 * s + 2],
      y0 = boxes[4 * s + 1],
      y1 = boxes[4 * s + 3];
    const above = near(x0 - 16, y0 - 100, x1 + 16, y0 + 8).filter(o => o !== s);
    const same = above.filter(o => sameRgb(o, s));
    if (same.length < 4 || same.length < above.length * 0.55) continue;
    if (near(x0, y1 + 1, x1, y1 + 15).length > 2) continue;
    // Black underlines are usually maths, so a black heading has to stand alone on its line.
    if (isBlack(s) && near(x0 - 150, y0 - 60, x0 - 4, y0).length + near(x1 + 4, y0 - 60, x1 + 150, y0).length > 2)
      continue;
    addHeading([...same, s]);
  }
  // Big writing without an underline.
  const big = live.filter(
    s => widths[s] >= median * 1.7 && headingInkOk(s) && !(isBlack(s) && widths[s] < median * 2.5),
  );
  const seen = new Set<number>();
  for (const s of big) {
    if (seen.has(s)) continue;
    const group = [s];
    seen.add(s);
    for (let i = 0; i < group.length; i++) {
      const g = group[i],
        m = 46,
        around = near(boxes[4 * g] - m, boxes[4 * g + 1] - m, boxes[4 * g + 2] + m, boxes[4 * g + 3] + m);
      for (const o of around)
        if (!seen.has(o) && widths[o] >= median * 1.7 && sameRgb(o, s)) {
          seen.add(o);
          group.push(o);
        }
    }
    if (group.length >= 4) addHeading(group);
  }
  // A title over several lines, or with a gap between words, is found in pieces. Join pieces that sit
  // directly under each other or next to each other on one line.
  const joins = (a: Section, b: Section) => {
    const ha = a.y1 - a.y0,
      hb = b.y1 - b.y0,
      h = Math.max(ha, hb);
    const xOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0),
      yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const yGap = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1),
      xGap = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
    const stacked = yGap < h * 0.6 && (xOverlap > 0 || Math.abs(a.x0 - b.x0) < h);
    const inLine = yOverlap > Math.min(ha, hb) * 0.5 && xGap < h * 1.2;
    return stacked || inLine;
  };
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < found.length && !merged; i++)
      for (let j = i + 1; j < found.length && !merged; j++) {
        const a = found[i],
          b = found[j];
        if (!joins(a, b)) continue;
        found[i] = {
          strokes: [...a.strokes, ...b.strokes],
          x0: Math.min(a.x0, b.x0),
          y0: Math.min(a.y0, b.y0),
          x1: Math.max(a.x1, b.x1),
          y1: Math.max(a.y1, b.y1),
          t: Math.min(a.t, b.t),
          level: Math.min(a.level, b.level),
        };
        found.splice(j, 1);
        merged = true;
      }
  }
  // Writing is wider than tall. Squarer finds are small drawings, such as matrices with an underline.
  // Writing has letters: strokes taller than a line is thick. Finds made only of flat lines are dividers or boxes.
  const letters = (h: Section) =>
    h.strokes.filter(
      s => !(straight[s] & STRAIGHT) && boxes[4 * s + 3] - boxes[4 * s + 1] - widths[s] * PRESSURE_ROOM > 12,
    ).length;
  let result = found.filter(h => h.x1 - h.x0 >= (h.y1 - h.y0) * 1.4 && letters(h) >= 3);
  // Hand-tuned fixes from the profile, in canvas coordinates [x0, y0, x1, y1]:
  // hide drops a found heading whose centre lies in the box, add makes the strokes inside a box a heading.
  const sec = profile.sections || {},
    inBox = (b: Box, x: number, y: number) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
  for (const b of sec.hide || []) result = result.filter(h => !inBox(b, (h.x0 + h.x1) / 2, (h.y0 + h.y1) / 2));
  for (const a of sec.add || []) {
    const b = ((a as { box?: Box }).box || a) as Box,
      strokes = live.filter(s =>
        inBox(b, (boxes[4 * s] + boxes[4 * s + 2]) / 2, (boxes[4 * s + 1] + boxes[4 * s + 3]) / 2),
      );
    if (!strokes.length) continue;
    result = result.filter(h => !(h.x0 < b[2] && h.x1 > b[0] && h.y0 < b[3] && h.y1 > b[1]));
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity,
      t = Infinity;
    for (const s of strokes) {
      x0 = Math.min(x0, boxes[4 * s]);
      y0 = Math.min(y0, boxes[4 * s + 1]);
      x1 = Math.max(x1, boxes[4 * s + 2]);
      y1 = Math.max(y1, boxes[4 * s + 3]);
      t = Math.min(t, times[s]);
    }
    result.push({ strokes, x0, y0, x1, y1, t, level: (a as { level?: number }).level || 1 });
  }
  return result.sort((a, b) => a.t - b.t);
}

export { detectSections };
