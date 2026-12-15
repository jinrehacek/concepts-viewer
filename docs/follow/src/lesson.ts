// The simulated lesson: a presenter solves a quadratic on a tablet, checks the roots, factors the
// polynomial and goes back to mark earlier steps. Calculations sit far enough apart that the presenter
// has to pan between them, and the last one is diagonally away from the first.

import { type Camera, type Size, smoothstep } from './geometry.ts';
import { type Stroke, Writer } from './handwriting.ts';

/** The presenter's tablet in landscape, in device pixels. */
export const PRESENTER_VIEW: Size = { w: 1280, h: 800 };

/** Glyph height of the main writing, in board units. */
export const LINE_SIZE = 44;

/** The presenter's camera arrives at `cam` at lesson time `t`, after a pan of PAN_MS. */
export interface CameraKey {
  t: number;
  cam: Camera;
}

export interface Lesson {
  strokes: readonly Stroke[];
  presenter: readonly CameraKey[];
  duration: number;
}

const PAN_MS = 700;

export const buildLesson = (seed = 7): Lesson => {
  const w = new Writer(seed),
    presenter: CameraKey[] = [];
  const panTo = (cx: number, cy: number) => {
    w.pause(PAN_MS);
    presenter.push({ t: w.t, cam: { cx, cy, scale: 1 } });
    w.pause(500);
  };
  const line = (block: string, x: number, y: number, ...parts: Parameters<Writer['write']>[3]) => {
    const r = w.write(block, x, y, parts, LINE_SIZE);
    w.pause(700 + ((x * 7 + y * 13) % 900));
    return r;
  };

  presenter.push({ t: 0, cam: { cx: 620, cy: 440, scale: 1 } });
  w.pause(1200);

  // Solve, top left.
  w.write('solve', 120, 110, ['Solve'], 34);
  w.pause(900);
  line('solve', 120, 190, 'x^2 - 5x + 6 = 0');
  line('solve', 120, 280, 'a = 1,  b = -5,  c = 6');
  const discriminant = line('solve', 120, 370, 'D = b^2 - 4ac = 25 - 24 = 1');
  line('solve', 120, 480, 'x_1_,_2 = ', { num: '5 ± √1', den: '2' });
  const roots = line('solve', 120, 620, 'x_1 = 3,   x_2 = 2');
  w.draw('solve', box(roots, 16));
  w.pause(2200);

  // Check, to the right.
  panTo(2020, 420);
  w.write('check', 1500, 130, ['Check'], 34);
  w.pause(800);
  line('check', 1500, 210, '3^2 - 5·3 + 6 = 9 - 15 + 6 = 0');
  w.write('check', 2270, 206, ['✓'], 40, 'mark');
  w.pause(900);
  line('check', 1500, 320, '2^2 - 5·2 + 6 = 4 - 10 + 6 = 0');
  w.write('check', 2270, 316, ['✓'], 40, 'mark');
  w.pause(2600);

  // Factor, below Solve.
  panTo(640, 1180);
  w.write('factor', 150, 880, ['Factor'], 34);
  w.pause(800);
  const factored = line('factor', 150, 960, 'x^2 - 5x + 6 = (x - 2)(x - 3)');
  line('factor', 150, 1060, '(x - 2)(x - 3) = 0');
  w.pause(600);

  // Back up to Solve: circle the discriminant, then link the factors to the roots.
  panTo(620, 720);
  w.draw('solve', ellipse(discriminant.x1 - 46, (discriminant.y0 + discriminant.y1) / 2, 60, 40));
  w.pause(900);
  w.draw('factor', arrow({ x: factored.x1 + 20, y: factored.y0 + 10 }, { x: roots.x1 + 40, y: roots.y1 + 10 }));
  w.pause(2400);

  // Vieta's formulas, diagonally away at the bottom right.
  panTo(2080, 1260);
  line('vieta', 1560, 1040, 'x_1 + x_2 = 3 + 2 = 5');
  line('vieta', 1560, 1140, 'x_1 · x_2 = 3 · 2 = 6');
  w.write('vieta', 2160, 1136, ['✓'], 40, 'mark');
  w.pause(3000);

  return { strokes: w.strokes, presenter, duration: w.t };
};

/** The presenter's camera at lesson time t. */
export const presenterCamera = (lesson: Lesson, t: number): Camera => {
  const keys = lesson.presenter;
  // Keep the previous key until the camera arrives at the next one, so the pan before it interpolates.
  let i = 0;
  while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
  const from = keys[i].cam,
    next = keys[i + 1];
  if (!next || t <= next.t - PAN_MS) return from;
  const f = smoothstep((t - (next.t - PAN_MS)) / PAN_MS);
  return {
    cx: from.cx + (next.cam.cx - from.cx) * f,
    cy: from.cy + (next.cam.cy - from.cy) * f,
    scale: from.scale * (next.cam.scale / from.scale) ** f,
  };
};

const box = (r: { x0: number; y0: number; x1: number; y1: number }, by: number) => [
  { x: r.x0 - by, y: r.y0 - by },
  { x: r.x1 + by, y: r.y0 - by + 3 },
  { x: r.x1 + by - 2, y: r.y1 + by },
  { x: r.x0 - by + 2, y: r.y1 + by - 2 },
  { x: r.x0 - by, y: r.y0 - by + 4 },
];

const ellipse = (cx: number, cy: number, rx: number, ry: number) => {
  const out = [];
  for (let i = 0; i <= 40; i++) {
    const a = -2.2 + (i / 40) * (Math.PI * 2 + 0.5);
    out.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return out;
};

const arrow = (from: { x: number; y: number }, to: { x: number; y: number }) => {
  const mid = { x: (from.x + to.x) / 2 + 120, y: (from.y + to.y) / 2 },
    out = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24,
      u = 1 - t;
    out.push({
      x: u * u * from.x + 2 * u * t * mid.x + t * t * to.x,
      y: u * u * from.y + 2 * u * t * mid.y + t * t * to.y,
    });
  }
  const end = out[out.length - 1],
    before = out[out.length - 3],
    a = Math.atan2(end.y - before.y, end.x - before.x);
  for (const turn of [2.6, 0, -2.6]) {
    out.push({ x: end.x + (turn ? 26 * Math.cos(a + turn) : 0), y: end.y + (turn ? 26 * Math.sin(a + turn) : 0) });
  }
  return out;
};
