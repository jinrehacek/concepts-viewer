import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Camera } from '../src/geometry.ts';
import { CUT_MS, DEFAULT_LIMITS, plan } from '../src/motion.ts';

const view = { w: 1280, h: 720 };

/** The fastest pan and zoom seen when sampling a move every millisecond. */
const peaks = (from: Camera, to: Camera, limits = DEFAULT_LIMITS) => {
  const move = plan(from, to, view, limits, 'glide');
  let pan = 0,
    zoom = 0,
    prev = move.at(0);
  for (let ms = 1; ms <= move.duration; ms++) {
    const next = move.at(ms),
      w = view.w / Math.max(prev.scale, next.scale);
    pan = Math.max(pan, (Math.hypot(next.cx - prev.cx, next.cy - prev.cy) / w) * 1000);
    zoom = Math.max(zoom, Math.abs(Math.log(next.scale / prev.scale)) * 1000);
    prev = next;
  }
  return { move, pan, zoom, end: move.at(move.duration) };
};

test('a glide stays under the pan and zoom caps and lands on the target', () => {
  const from = { cx: 0, cy: 0, scale: 1 },
    to = { cx: 900, cy: 300, scale: 0.7 },
    { move, pan, zoom, end } = peaks(from, to);
  assert.equal(move.kind, 'glide');
  assert.ok(pan <= DEFAULT_LIMITS.maxPan * 1.03, `pan ${pan}`);
  assert.ok(zoom <= DEFAULT_LIMITS.maxZoom * 1.03, `zoom ${zoom}`);
  assert.ok(
    Math.abs(end.cx - to.cx) < 1e-6 && Math.abs(end.cy - to.cy) < 1e-6 && Math.abs(end.scale - to.scale) < 1e-9,
  );
});

test('a pure zoom stays under the zoom cap', () => {
  const { pan, zoom } = peaks({ cx: 0, cy: 0, scale: 1 }, { cx: 0, cy: 0, scale: 2.2 });
  assert.ok(pan < 1e-6);
  assert.ok(zoom <= DEFAULT_LIMITS.maxZoom * 1.03);
});

test('a long glide zooms out on the way', () => {
  const from = { cx: 0, cy: 0, scale: 1 },
    to = { cx: 2400, cy: 0, scale: 1 },
    limits = { ...DEFAULT_LIMITS, maxMs: 60_000 },
    curved = plan(from, to, view, limits, 'glide'),
    straight = plan(from, to, view, { ...limits, rho: 0 }, 'glide');
  assert.ok(curved.at(curved.duration / 2).scale < 0.9);
  assert.equal(straight.at(straight.duration / 2).scale, 1);
});

test('zooming out only saves time on very long moves, because the zoom cap limits it', () => {
  const limits = { ...DEFAULT_LIMITS, maxMs: 60_000 },
    time = (d: number, rho: number) =>
      plan({ cx: 0, cy: 0, scale: 1 }, { cx: d, cy: 0, scale: 1 }, view, { ...limits, rho }, 'glide').duration;
  // Two screens away the straight pan is quicker. Six screens away the curved path is.
  assert.ok(time(2560, 1.2) > time(2560, 0));
  assert.ok(time(7680, 1.2) < time(7680, 0));
});

test('moves too long to glide become cuts that fade out quickly', () => {
  const move = plan({ cx: 0, cy: 0, scale: 1 }, { cx: 20_000, cy: 0, scale: 1 }, view, DEFAULT_LIMITS, 'glide');
  assert.equal(move.kind, 'cut');
  assert.equal(move.at(0).cx, 20_000);
  assert.ok(move.fade(0) > 0.5 && move.fade(CUT_MS) === 0);
});

test('reduced motion cuts every move', () => {
  const move = plan({ cx: 0, cy: 0, scale: 1 }, { cx: 50, cy: 0, scale: 1 }, view, DEFAULT_LIMITS, 'cut');
  assert.equal(move.kind, 'cut');
});

test('short moves are stretched so they never snap', () => {
  const move = plan({ cx: 0, cy: 0, scale: 1 }, { cx: 5, cy: 0, scale: 1 }, view, DEFAULT_LIMITS, 'glide');
  assert.equal(move.duration, DEFAULT_LIMITS.minMs);
});
