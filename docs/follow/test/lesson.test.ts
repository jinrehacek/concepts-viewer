import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GLYPHS } from '../src/glyphs.ts';
import { buildLesson, presenterCamera } from '../src/lesson.ts';
import { blockBounds, drawnPoints, presenterAt, startedBy } from '../src/timeline.ts';

const lesson = buildLesson();

test('the lesson is the same on every run', () => {
  const again = buildLesson();
  assert.equal(again.strokes.length, lesson.strokes.length);
  assert.deepEqual(again.strokes[40].points[3], lesson.strokes[40].points[3]);
});

test('strokes are written one after another, and each point is timed inside its stroke', () => {
  for (let i = 0; i < lesson.strokes.length; i++) {
    const s = lesson.strokes[i];
    if (i) assert.ok(s.t0 >= lesson.strokes[i - 1].t1, `stroke ${i} starts after the previous one ends`);
    for (let k = 1; k < s.points.length; k++) assert.ok(s.points[k].t >= s.points[k - 1].t);
    assert.ok(s.points[0].t >= s.t0 && s.points[s.points.length - 1].t <= s.t1 + 1e-6);
  }
  assert.ok(lesson.duration > 60_000, 'long enough to test returns');
});

test('ink appears gradually', () => {
  const s = lesson.strokes[10],
    mid = (s.t0 + s.t1) / 2;
  assert.equal(startedBy(lesson.strokes, s.t0 - 1), 10);
  const n = drawnPoints(s, mid);
  assert.ok(n > 0 && n < s.points.length);
});

test('every glyph has a width and its strokes have at least two points', () => {
  for (const [ch, g] of Object.entries(GLYPHS)) {
    assert.ok(g.w > 0, ch);
    for (const s of g.strokes) assert.ok(s.length >= 2, ch);
  }
});

test('the presenter writes in four calculations and pans between them', () => {
  const blocks = new Set(lesson.strokes.map(s => s.block));
  assert.deepEqual([...blocks].sort(), ['check', 'factor', 'solve', 'vieta']);
  const start = presenterCamera(lesson, 0),
    end = presenterCamera(lesson, lesson.duration);
  assert.ok(Math.hypot(end.cx - start.cx, end.cy - start.cy) > 1000);
});

test('the presenter state reports the active calculation and the pen', () => {
  const s = lesson.strokes.find(x => x.block === 'check');
  assert.ok(s);
  const state = presenterAt(lesson, s.t1);
  assert.equal(state.block, 'check');
  assert.ok(state.writing);
  assert.ok(state.pen);
  const bounds = blockBounds(lesson, 'check', s.t1);
  assert.ok(bounds && bounds.x0 >= 1400);
});

test('the presenter pans smoothly between calculations instead of jumping', () => {
  const key = lesson.presenter[1],
    before = presenterCamera(lesson, key.t - 701),
    halfway = presenterCamera(lesson, key.t - 350),
    after = presenterCamera(lesson, key.t);
  assert.deepEqual(after, key.cam);
  assert.ok(Math.abs(halfway.cx - (before.cx + after.cx) / 2) < 1, `${before.cx} ${halfway.cx} ${after.cx}`);
});
