// Turns lines of maths into timed pen strokes that look written by hand: each glyph is slanted, scaled and
// wobbled a little differently, and the pen slows at the ends of a stroke and lifts between strokes.

import { type Rect, rect, union, type Vec } from './geometry.ts';
import { type Glyph, glyphFor, type Point } from './glyphs.ts';
import { between, type Random, seeded } from './random.ts';

export type Ink = 'ink' | 'mark';

export interface InkPoint {
  x: number;
  y: number;
  /** Lesson time, in milliseconds. */
  t: number;
}

export interface Stroke {
  id: number;
  /** The calculation the stroke belongs to. */
  block: string;
  ink: Ink;
  points: readonly InkPoint[];
  t0: number;
  t1: number;
  bounds: Rect;
}

/** A line is text with `^2` for a superscript, `_1` for a subscript, and fractions as their own parts. */
export type Part = string | { num: string; den: string };

/** Board units per millisecond while the pen moves. */
const PEN_SPEED = 0.34;
/** The longest step between two stored points, in board units. */
const STEP = 4;

interface PlacedGlyph {
  glyph: Glyph;
  x: number;
  /** The top of the glyph's box. */
  y: number;
  size: number;
}

type Placed = PlacedGlyph | { bar: { x0: number; x1: number; y: number } };

export class Writer {
  readonly strokes: Stroke[] = [];
  /** Lesson time where the next stroke starts. */
  t = 0;
  private readonly random: Random;
  private readonly slant: number;

  constructor(seed: number, slant = 0.16) {
    this.random = seeded(seed);
    this.slant = slant;
  }

  pause(ms: number): void {
    this.t += ms;
  }

  /** Writes one line whose top left corner is at (x, y), with glyphs `size` units tall. Returns its bounds. */
  write(block: string, x: number, y: number, parts: readonly Part[], size = 44, ink: Ink = 'ink'): Rect {
    const placed: Placed[] = [];
    let cx = x;
    for (const part of parts) {
      if (typeof part === 'string') {
        cx = this.layout(part, cx, y, size, placed);
        continue;
      }
      // A fraction: numerator above a bar on the line's maths axis, denominator below it, both centred.
      // Placing them in this order writes the numerator, then the bar, then the denominator.
      const small = size * 0.82,
        axis = y + size * 0.62,
        num = measure(part.num, small),
        den = measure(part.den, small),
        barW = Math.max(num, den) + size * 0.3;
      this.layout(part.num, cx + (barW - num) / 2, axis - small * 1.12, small, placed);
      placed.push({ bar: { x0: cx, x1: cx + barW, y: axis } });
      this.layout(part.den, cx + (barW - den) / 2, axis + small * 0.16, small, placed);
      cx += barW + size * 0.2;
    }
    let bounds: Rect | null = null;
    for (const p of placed) {
      if ('bar' in p) {
        const { x0, x1, y: by } = p.bar;
        bounds = this.line(block, ink, { x: x0, y: by }, { x: x1, y: by + between(this.random, -2, 2) }, bounds);
      } else bounds = this.glyph(block, p, ink, bounds);
    }
    return bounds ?? rect(x, y, x, y + size);
  }

  /** Draws a freehand mark through the given points, such as a box, a circle or an arrow. */
  draw(block: string, path: readonly Vec[], ink: Ink = 'mark'): Rect {
    const wobble = this.wobble(3);
    const points = path.map((p, i) => ({ x: p.x + wobble(i, 0), y: p.y + wobble(i, 1) }));
    this.t += between(this.random, 180, 320);
    return this.stroke(block, ink, points).bounds;
  }

  private layout(text: string, x: number, y: number, size: number, out: Placed[]): number {
    let cx = x;
    for (let i = 0; i < text.length; i++) {
      let ch = text[i],
        s = size,
        dy = 0;
      if ((ch === '^' || ch === '_') && i + 1 < text.length) {
        // A superscript sits a little above the cap line, a subscript hangs below the baseline.
        dy = ch === '^' ? -size * 0.12 : size * 0.62;
        s = size * 0.58;
        ch = text[++i];
      }
      const glyph = glyphFor(ch);
      out.push({ glyph, x: cx, y: y + dy, size: s });
      cx += glyph.w * s + size * 0.08;
    }
    return cx;
  }

  private glyph(block: string, p: PlacedGlyph, ink: Ink, bounds: Rect | null): Rect {
    const r = this.random,
      size = p.size * between(r, 0.94, 1.06),
      tilt = between(r, -0.04, 0.04),
      dx = between(r, -1.5, 1.5),
      dy = between(r, -2, 2);
    for (const glyphStroke of p.glyph.strokes) {
      const wobble = this.wobble(size * 0.025);
      const points = densify(glyphStroke).map(([gx, gy], i) => {
        const lean = (1 - gy) * this.slant + gx * tilt;
        return {
          x: p.x + dx + (gx + lean) * size + wobble(i, 0),
          y: p.y + dy + gy * size + wobble(i, 1),
        };
      });
      this.t += bounds ? between(r, 70, 160) : 0;
      const stroke = this.stroke(block, ink, points);
      bounds = bounds ? union(bounds, stroke.bounds) : stroke.bounds;
    }
    this.t += between(r, 60, 200);
    return bounds ?? rect(p.x, p.y, p.x, p.y);
  }

  private line(block: string, ink: Ink, a: Vec, b: Vec, bounds: Rect | null): Rect {
    this.t += between(this.random, 120, 260);
    const stroke = this.stroke(block, ink, [a, b]);
    return bounds ? union(bounds, stroke.bounds) : stroke.bounds;
  }

  /** Stores a stroke through `path`, timed so the pen eases in and out. */
  private stroke(block: string, ink: Ink, path: readonly Vec[]): Stroke {
    const dense = resample(path),
      lengths = [0];
    for (let i = 1; i < dense.length; i++) {
      lengths.push(lengths[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y));
    }
    const total = lengths[lengths.length - 1],
      duration = Math.max(60, total / PEN_SPEED),
      t0 = this.t;
    const points = dense.map((p, i) => {
      const f = total ? lengths[i] / total : i / Math.max(1, dense.length - 1);
      // Slow near both ends of the stroke: time grows fastest where the pen starts and stops.
      const tau = f + (0.6 * Math.sin(2 * Math.PI * f)) / (2 * Math.PI);
      return { x: p.x, y: p.y, t: t0 + tau * duration };
    });
    let bounds = rect(points[0].x, points[0].y, points[0].x, points[0].y);
    for (const p of points) bounds = union(bounds, rect(p.x, p.y, p.x, p.y));
    this.t = t0 + duration;
    const stroke: Stroke = { id: this.strokes.length, block, ink, points, t0, t1: this.t, bounds };
    this.strokes.push(stroke);
    return stroke;
  }

  /** A slow, smooth offset per stroke, so lines bend a little instead of trembling. */
  private wobble(amplitude: number): (i: number, axis: 0 | 1) => number {
    const r = this.random,
      phase = [between(r, 0, 6.3), between(r, 0, 6.3)],
      freq = between(r, 0.08, 0.18);
    return (i, axis) => amplitude * Math.sin(freq * i + phase[axis]);
  }
}

/** The width of `text` at `size`, for centring fractions. */
export const measure = (text: string, size: number): number => {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    let ch = text[i],
      s = size;
    if ((ch === '^' || ch === '_') && i + 1 < text.length) {
      s = size * 0.58;
      ch = text[++i];
    }
    w += glyphFor(ch).w * s + size * 0.08;
  }
  return w;
};

/** Adds points along each segment of a glyph stroke so its shape survives the per-point wobble. */
const densify = (points: readonly Point[]): Point[] => {
  const out: Point[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1],
      [bx, by] = points[i],
      n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.06));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
};

/** Splits a path into steps no longer than STEP board units. */
const resample = (path: readonly Vec[]): Vec[] => {
  const out: Vec[] = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i],
      n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
};
