import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contains, fit, rect, toBoard, viewRect, zoomAt } from '../src/geometry.ts';

test('fit shows the whole region inside the margin', () => {
  const region = rect(100, 50, 900, 350),
    view = { w: 390, h: 844 },
    cam = fit(region, view, 16, 0.01, 10),
    inner = viewRect({ ...cam, scale: cam.scale }, { w: view.w - 32, h: view.h - 32 });
  assert.ok(contains(inner, region));
  assert.ok(Math.abs((region.x1 - region.x0) * cam.scale - (view.w - 32)) < 1e-6, 'width-limited on a portrait phone');
});

test('fit respects the zoom limits', () => {
  assert.equal(fit(rect(0, 0, 10, 10), { w: 1000, h: 1000 }, 0, 0.1, 2).scale, 2);
});

test('zooming keeps the board point under the cursor', () => {
  const view = { w: 800, h: 600 },
    cam = { cx: 300, cy: 200, scale: 1.3 },
    at = { x: 123, y: 456 },
    before = toBoard(cam, view, at),
    after = toBoard(zoomAt(cam, view, at, 1.7, 0.1, 10), view, at);
  assert.ok(Math.abs(before.x - after.x) < 1e-9 && Math.abs(before.y - after.y) < 1e-9);
});
