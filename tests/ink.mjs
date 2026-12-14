import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startStroke, tipPredictor, SETTINGS, SMOOTH } from '../app/static/viewer/ink.ts';

function shapeStroke(samples, settings) {
  const stroke = startStroke(settings);
  for (const sample of samples) stroke.add(...sample);
  return stroke.finish();
}

// Largest turn between consecutive segments, in degrees. A polygon-looking circle has big ones.
const sharpest = pts => {
  let worst = 0;
  for (let i = 2; i + 3 < pts.length; i += 2) {
    const a = Math.atan2(pts[i + 1] - pts[i - 1], pts[i] - pts[i - 2]),
      b = Math.atan2(pts[i + 3] - pts[i + 1], pts[i + 2] - pts[i]);
    worst = Math.max(worst, Math.abs(((((b - a) * 180) / Math.PI + 540) % 360) - 180));
  }
  return worst;
};
const circle = (n, pressure) =>
  Array.from({ length: n + 1 }, (_, i) => [
    100 * Math.cos((i / n) * 2 * Math.PI),
    100 * Math.sin((i / n) * 2 * Math.PI),
    pressure(i / n),
  ]);

test('a densely sampled circle has no corners', () => {
  const { pts, q } = shapeStroke(circle(240, () => 0.5));
  assert.ok(sharpest(pts) < 12, `turned ${sharpest(pts)}°`);
  assert.equal(q.length * 2, pts.length);
});

test('ends exactly where the pen lifted', () => {
  const s = circle(60, t => 0.3 + 0.4 * t);
  const { pts } = shapeStroke(s);
  assert.deepEqual(pts.slice(-2), s.at(-1).slice(0, 2));
});

test('pressure maps onto the width factor', () => {
  const line = p => Array.from({ length: 50 }, (_, i) => [i * 3, 0, p]);
  const at = p => shapeStroke(line(p)).q.at(-1);
  assert.ok(at(0.1) < at(0.4) && at(0.4) < at(0.9), [at(0.1), at(0.4), at(0.9)].join());
  assert.deepEqual([at(0.001), at(0.5), at(1)], [113, 128, 143]);
});

test('missing pressure and speed changes never taper the stroke', () => {
  for (const p of [0, 0.5]) {
    const { q } = shapeStroke(Array.from({ length: 50 }, (_, i) => [i * i * 0.2, 0, p]));
    assert.deepEqual(new Set(q), new Set([128]));
  }
  const { pts, q } = shapeStroke([
    [0, 0, 0.7],
    [10, 0, 0.7],
    [50, 0, 0],
  ]);
  assert.equal(q.length, 3);
  assert.equal(q[2], q[1]);
  assert.equal(pts[4], 50);
});

test('no thinning keeps the width flat', () => {
  const { q } = shapeStroke(
    circle(80, t => t),
    { streamline: 0.5, thinning: 0 },
  );
  assert.deepEqual(new Set(q), new Set([128]));
});

test('a tap makes a dot', () => {
  const { pts, q } = shapeStroke([[5, 5, 0.5]]);
  assert.deepEqual(pts, [5, 5]);
  assert.equal(q.length, 1);
});

test('tip looks ahead only through consistent motion and ignores repeated reports', () => {
  const predict = tipPredictor();
  const tip = (clientX, clientY, timeStamp) => predict({ clientX, clientY, timeStamp });
  tip(0, 0, 0);
  tip(4, 0, 4);
  assert.equal(tip(8, 0, 8).clientX, 16);
  assert.equal(tip(4, 0, 4).clientX, 16);
  assert.equal(tip(8, 4, 12).clientY, 4);
  assert.equal(tip(8, 0, 16).clientY, 0);
  assert.equal(tip(8, -8, 44).clientY, -8);
  tip(8, -24, 48);
  assert.equal(tip(8, -40, 52).clientY, -50);
  assert.equal(tip(8, -40, 56).clientY, -40);
});

import { splitCurve } from '../app/static/viewer/erase.ts';

test('a fast pass cuts between samples and interpolates pressure at both round ends', () => {
  const line = [[0, 100], [0, 0], [0.5, 1.5], 4];
  const path = [
    [50, -100],
    [50, 100],
  ];
  assert.deepEqual(splitCurve(...line, path, 8), [
    { p: [0, 0, 40, 0], q: [64, 115] },
    { p: [60, 0, 100, 0], q: [141, 192] },
  ]);
  assert.deepEqual(splitCurve(...line, path, 8, true), []);
  assert.equal(splitCurve(...line, [[50, 11]], 8), null);
});

test('overlapping passes, returns and dots', () => {
  const pieces = splitCurve(
    [0, 100],
    [0, 0],
    [1, 1],
    2,
    [
      [80, -10],
      [80, 20],
      [20, 20],
      [20, -10],
      [20, 0],
    ],
    4,
  );
  assert.deepEqual(
    pieces.map(p => p.p),
    [
      [0, 0, 15, 0],
      [25, 0, 75, 0],
      [85, 0, 100, 0],
    ],
  );
  assert.deepEqual(
    splitCurve(
      [5],
      [2],
      [1],
      2,
      [
        [0, 0],
        [10, 0],
      ],
      2,
    ),
    [],
  );
  assert.equal(splitCurve([5], [2], [1], 2, [[0, 0]], 2), null);
});

test('smoothing irons out a shaky line and still ends at the pen', () => {
  const shaky = Array.from({ length: 80 }, (_, i) => [i * 4, i % 2 ? 3 : -3, 0.5]);
  const wobble = ({ pts }) => Math.max(...pts.filter((_, k) => k % 2 && k > 20 && k < pts.length - 20).map(Math.abs));
  const plain = shapeStroke(shaky),
    smooth = shapeStroke(shaky, { ...SETTINGS, streamline: SMOOTH });
  assert.ok(wobble(smooth) < wobble(plain) / 2, `${wobble(smooth)} vs ${wobble(plain)}`);
  assert.deepEqual(smooth.pts.slice(-2), shaky.at(-1).slice(0, 2));
  assert.equal(smooth.q.length * 2, smooth.pts.length);
  // The tail glides in rather than jumping the last gap.
  const gaps = [];
  for (let k = smooth.pts.length - 2; k > smooth.pts.length - 8; k -= 2)
    gaps.push(Math.hypot(smooth.pts[k] - smooth.pts[k - 2], smooth.pts[k + 1] - smooth.pts[k - 1]));
  assert.ok(Math.max(...gaps) < 4, gaps.join());
});
