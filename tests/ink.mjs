import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startStroke, tipPredictor } from '../app/static/viewer/ink.js';

function shapeStroke(samples, settings) {
  const stroke = startStroke(settings);
  for (const sample of samples) stroke.add(...sample);
  return stroke.finish();
}

// Largest turn between consecutive segments, in degrees. A polygon-looking circle has big ones.
const sharpest = pts => {
  let worst = 0;
  for (let i = 2; i + 3 < pts.length; i += 2) {
    const a = Math.atan2(pts[i + 1] - pts[i - 1], pts[i] - pts[i - 2]), b = Math.atan2(pts[i + 3] - pts[i + 1], pts[i + 2] - pts[i]);
    worst = Math.max(worst, Math.abs(((b - a) * 180 / Math.PI + 540) % 360 - 180));
  }
  return worst;
};
const circle = (n, pressure) => Array.from({ length: n + 1 }, (_, i) => [100 * Math.cos(i / n * 2 * Math.PI), 100 * Math.sin(i / n * 2 * Math.PI), pressure(i / n)]);

test('a densely sampled circle has no corners', () => {
  const { pts, q } = shapeStroke(circle(240, () => .5));
  assert.ok(sharpest(pts) < 12, `turned ${sharpest(pts)}°`);
  assert.equal(q.length * 2, pts.length);
});

test('ends exactly where the pen lifted', () => {
  const s = circle(60, t => .3 + .4 * t);
  const { pts } = shapeStroke(s);
  assert.deepEqual(pts.slice(-2), s.at(-1).slice(0, 2));
});

test('pressure maps onto the width factor', () => {
  const line = (p) => Array.from({ length: 50 }, (_, i) => [i * 3, 0, p]);
  const at = p => shapeStroke(line(p)).q.at(-1);
  assert.ok(at(.1) < at(.4) && at(.4) < at(.9), [at(.1), at(.4), at(.9)].join());
  assert.deepEqual([at(.001), at(.5), at(1)], [113, 128, 143]);
});

test('missing pressure and speed changes never taper the stroke', () => {
  for (const p of [0, .5]) {
    const { q } = shapeStroke(Array.from({ length: 50 }, (_, i) => [i * i * .2, 0, p]));
    assert.deepEqual(new Set(q), new Set([128]));
  }
  const { pts, q } = shapeStroke([[0, 0, .7], [10, 0, .7], [50, 0, 0]]);
  assert.equal(q.length, 3);
  assert.equal(q[2], q[1]);
  assert.equal(pts[4], 50);
});

test('no thinning keeps the width flat', () => {
  const { q } = shapeStroke(circle(80, t => t), { streamline: .5, thinning: 0 });
  assert.deepEqual(new Set(q), new Set([128]));
});

test('a tap makes a dot', () => {
  const { pts, q } = shapeStroke([[5, 5, .5]]);
  assert.deepEqual(pts, [5, 5]);
  assert.equal(q.length, 1);
});

test('tip looks ahead only through consistent motion and ignores repeated reports', () => {
  const predict = tipPredictor();
  const tip = (clientX, clientY, timeStamp) => predict({clientX, clientY, timeStamp});
  tip(0, 0, 0); tip(4, 0, 4);
  assert.equal(tip(8, 0, 8).clientX, 16);
  assert.equal(tip(4, 0, 4).clientX, 16);
  assert.equal(tip(8, 4, 12).clientY, 4);
  assert.equal(tip(8, 0, 16).clientY, 0);
  assert.equal(tip(8, -8, 44).clientY, -8);
  tip(8, -24, 48);
  assert.equal(tip(8, -40, 52).clientY, -50);
  assert.equal(tip(8, -40, 56).clientY, -40);
});
