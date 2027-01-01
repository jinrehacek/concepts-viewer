// A small single-stroke hand font for the worked example. Each glyph sits in a box one unit tall:
// y = 0 is the top of a digit or capital, y = 1 the baseline, and lowercase letters start near y = 0.4.
// Strokes are listed in the order a person writes them.

export type Point = readonly [number, number];
export type GlyphStroke = readonly Point[];

export interface Glyph {
  /** Advance width, in glyph units. */
  w: number;
  strokes: readonly GlyphStroke[];
}

/** Points on an ellipse from angle a0 to a1, in degrees. Angles grow clockwise on screen; 0 points right. */
const arc = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): Point[] => {
  const n = Math.max(4, Math.ceil(Math.abs(a1 - a0) / 15)),
    out: Point[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
};

/** Points on a cubic Bézier curve. */
const curve = (p0: Point, p1: Point, p2: Point, p3: Point): Point[] => {
  const out: Point[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12,
      u = 1 - t,
      a = u * u * u,
      b = 3 * u * u * t,
      c = 3 * u * t * t,
      d = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
  return out;
};

const glyph = (w: number, ...strokes: GlyphStroke[]): Glyph => ({ w, strokes });

export const GLYPHS: Readonly<Record<string, Glyph>> = {
  '0': glyph(0.62, arc(0.3, 0.5, 0.27, 0.5, -95, 268)),
  '1': glyph(0.42, [
    [0.1, 0.2],
    [0.3, 0],
    [0.3, 1],
  ]),
  '2': glyph(0.64, [...arc(0.3, 0.29, 0.26, 0.27, -170, 25), [0.04, 1], [0.6, 0.99]]),
  '3': glyph(0.6, [...arc(0.27, 0.26, 0.24, 0.24, -160, 90), ...arc(0.27, 0.74, 0.28, 0.26, -90, 160)]),
  '4': glyph(0.64, [
    [0.46, 1],
    [0.46, 0],
    [0.03, 0.68],
    [0.62, 0.68],
  ]),
  '5': glyph(0.62, [[0.56, 0.01], [0.13, 0], [0.08, 0.46], ...arc(0.3, 0.69, 0.27, 0.31, -145, 150)]),
  '6': glyph(0.62, [
    ...curve([0.52, 0.03], [0.22, 0.1], [0.03, 0.42], [0.05, 0.72]),
    ...arc(0.3, 0.73, 0.25, 0.27, 180, -175),
  ]),
  '7': glyph(0.6, [
    [0.03, 0.01],
    [0.6, 0],
    [0.22, 1],
  ]),
  '8': glyph(0.6, arc(0.3, 0.26, 0.21, 0.25, 90, 450), arc(0.3, 0.74, 0.27, 0.26, -90, 270)),
  '9': glyph(0.62, [...arc(0.3, 0.3, 0.26, 0.29, 0, -360), [0.56, 0.36], [0.5, 1]]),
  x: glyph(
    0.52,
    [
      [0.02, 0.42],
      [0.46, 1],
    ],
    [
      [0.46, 0.42],
      [0.02, 1],
    ],
  ),
  a: glyph(0.58, [...arc(0.25, 0.71, 0.22, 0.29, -25, -360), [0.48, 0.44], [0.48, 1], [0.54, 0.96]]),
  b: glyph(
    0.56,
    [
      [0.06, 0],
      [0.06, 1],
    ],
    arc(0.28, 0.72, 0.23, 0.28, 195, 530),
  ),
  c: glyph(0.52, arc(0.27, 0.72, 0.24, 0.28, -40, -318)),
  e: glyph(0.54, [[0.04, 0.7], [0.48, 0.7], ...arc(0.26, 0.71, 0.22, 0.29, 0, -305)]),
  h: glyph(
    0.56,
    [
      [0.06, 0],
      [0.06, 1],
    ],
    [...curve([0.06, 0.62], [0.14, 0.34], [0.46, 0.34], [0.46, 0.62]), [0.46, 1]],
  ),
  k: glyph(
    0.52,
    [
      [0.06, 0],
      [0.06, 1],
    ],
    [
      [0.44, 0.42],
      [0.07, 0.72],
      [0.46, 1],
    ],
  ),
  l: glyph(0.28, [
    [0.12, 0],
    [0.1, 0.9],
    [0.2, 1],
  ]),
  o: glyph(0.54, arc(0.26, 0.71, 0.23, 0.29, -90, -452)),
  r: glyph(
    0.44,
    [
      [0.06, 0.42],
      [0.06, 1],
    ],
    curve([0.06, 0.64], [0.12, 0.42], [0.3, 0.38], [0.42, 0.46]),
  ),
  t: glyph(
    0.42,
    [
      [0.2, 0.08],
      [0.2, 0.9],
      [0.34, 1],
    ],
    [
      [0.02, 0.42],
      [0.4, 0.42],
    ],
  ),
  v: glyph(0.52, [
    [0.02, 0.42],
    [0.24, 1],
    [0.48, 0.42],
  ]),
  C: glyph(0.7, arc(0.37, 0.5, 0.34, 0.5, -40, -320)),
  D: glyph(
    0.68,
    [
      [0.07, 0],
      [0.07, 1],
    ],
    curve([0.07, 0.01], [0.8, -0.02], [0.8, 1.02], [0.07, 0.99]),
  ),
  F: glyph(
    0.6,
    [
      [0.58, 0],
      [0.07, 0],
      [0.07, 1],
    ],
    [
      [0.07, 0.48],
      [0.46, 0.48],
    ],
  ),
  S: glyph(0.62, [
    ...curve([0.56, 0.1], [0.36, -0.06], [0.02, 0.04], [0.1, 0.28]),
    ...curve([0.1, 0.28], [0.2, 0.5], [0.62, 0.44], [0.57, 0.75]),
    ...curve([0.57, 0.75], [0.52, 1.05], [0.12, 1.03], [0.03, 0.85]),
  ]),
  '=': glyph(
    0.6,
    [
      [0.04, 0.5],
      [0.54, 0.49],
    ],
    [
      [0.04, 0.74],
      [0.54, 0.73],
    ],
  ),
  '+': glyph(
    0.6,
    [
      [0.04, 0.62],
      [0.54, 0.61],
    ],
    [
      [0.29, 0.36],
      [0.29, 0.88],
    ],
  ),
  '-': glyph(0.56, [
    [0.05, 0.62],
    [0.5, 0.61],
  ]),
  '±': glyph(
    0.56,
    [
      [0.05, 0.44],
      [0.5, 0.43],
    ],
    [
      [0.27, 0.2],
      [0.27, 0.68],
    ],
    [
      [0.05, 0.9],
      [0.5, 0.89],
    ],
  ),
  '(': glyph(0.36, curve([0.3, -0.06], [0.02, 0.25], [0.02, 0.8], [0.3, 1.1])),
  ')': glyph(0.36, curve([0.06, -0.06], [0.34, 0.25], [0.34, 0.8], [0.06, 1.1])),
  '·': glyph(0.26, [
    [0.12, 0.62],
    [0.14, 0.64],
  ]),
  ',': glyph(0.24, [
    [0.12, 0.9],
    [0.06, 1.14],
  ]),
  // The bar reaches over the next glyph, which is how a short radicand is written by hand.
  '√': glyph(0.5, [
    [0, 0.6],
    [0.1, 0.53],
    [0.27, 1.02],
    [0.46, -0.05],
    [1.0, -0.06],
  ]),
  '✓': glyph(0.78, [
    [0.02, 0.56],
    [0.24, 0.96],
    [0.74, 0.04],
  ]),
  ' ': glyph(0.36),
};

export const glyphFor = (ch: string): Glyph => {
  const g = GLYPHS[ch];
  if (!g) throw new Error(`No glyph for ${JSON.stringify(ch)}`);
  return g;
};
