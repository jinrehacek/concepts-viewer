import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simulate } from '../src/compare.ts';
import { device } from '../src/devices.ts';
import { type Shared, share } from '../src/framing.ts';
import { contains, viewRect } from '../src/geometry.ts';
import { DEFAULT_SETTINGS, Follower } from '../src/follower.ts';
import { buildLesson } from '../src/lesson.ts';
import { presenterAt } from '../src/timeline.ts';

const lesson = buildLesson(),
  settings = { ...DEFAULT_SETTINGS, policy: { ...DEFAULT_SETTINGS.policy, delayMs: 3000, noticeMs: 500 } },
  at = (t: number, frozen = null): Shared => share('calculation', lesson, presenterAt(lesson, t), frozen);

/** Runs a follower from `from` to `to` lesson time with real time equal to lesson time. */
const run = (f: Follower, from: number, to: number, frozen = null) => {
  for (let t = from; t <= to; t += 16) f.tick(t, at(t, frozen), settings);
};

const fresh = (id = 'call') => {
  const d = device(id);
  return new Follower(d, { cx: 600, cy: 400, scale: 1 });
};

test('a follower settles on the active calculation', () => {
  const f = fresh();
  run(f, 0, 20_000);
  assert.equal(f.mode, 'following');
  assert.ok(contains(viewRect(f.camera, f.device), at(20_000).region));
});

test('steering cancels an automatic move in the same frame', () => {
  const f = fresh();
  f.tick(0, at(0), settings);
  f.tick(16, at(16), settings);
  assert.ok(f.moving, 'the first framing starts a glide');
  const mine = { cx: -500, cy: -500, scale: 0.5 };
  f.steer(32, mine, at(32));
  assert.equal(f.moving, false);
  f.tick(48, at(48), settings);
  assert.deepEqual(f.camera, mine);
  assert.equal(f.mode, 'free');
});

test('after looking away, the reader drifts back only once they stop and new writing appears', () => {
  const f = fresh();
  run(f, 0, 20_000);
  const away = { cx: 3000, cy: 3000, scale: 1 };
  f.press(20_000, at(20_000));
  f.steer(20_010, away, at(20_010));
  // Holding still with the finger down: nothing moves, however long.
  run(f, 20_016, 26_000);
  assert.deepEqual(f.camera, away);
  f.release(26_000);
  run(f, 26_000, 28_900);
  assert.notEqual(f.mode, 'returning');
  assert.deepEqual(f.camera, away);
  run(f, 28_900, 40_000);
  assert.equal(f.mode, 'following');
  assert.ok(contains(viewRect(f.camera, f.device), at(40_000).region));
});

test('the manual return works with automatic return off', () => {
  const f = fresh(),
    manual = { ...settings, policy: { ...settings.policy, autoReturn: false } };
  f.steer(0, { cx: 5000, cy: 0, scale: 1 }, at(0));
  for (let t = 0; t <= 30_000; t += 16) f.tick(t, at(t), manual);
  assert.equal(f.mode, 'free');
  f.returnNow();
  for (let t = 30_000; t <= 36_000; t += 16) f.tick(t, at(t), manual);
  assert.equal(f.mode, 'following');
});

test('a frozen share holds the followers while the presenter writes elsewhere', () => {
  const f = fresh();
  run(f, 0, 20_000);
  const held = at(20_000).region,
    camera = { ...f.camera };
  // Later the presenter moves on to another calculation.
  for (let t = 20_000; t <= 70_000; t += 16)
    f.tick(t, share('calculation', lesson, presenterAt(lesson, t), held), settings);
  assert.deepEqual(f.camera, camera);
  assert.notDeepEqual(at(70_000).region, held);
});

test('framing the calculation keeps the newest writing on screen and readable on every screen', () => {
  for (const id of ['call', 'laptop', 'phone', 'phone-landscape', 'tablet-portrait']) {
    const m = simulate(lesson, 'calculation', id);
    assert.ok(m.seen > 0.9, `${id}: ${m.seen}`);
    assert.ok(m.textPx >= 16, `${id}: ${m.textPx}px`);
    assert.ok(m.peakPan <= DEFAULT_SETTINGS.limits.maxPan * 1.05, `${id}: ${m.peakPan}`);
  }
});

test('framing the calculation moves the camera less than chasing the pen', () => {
  const frame = simulate(lesson, 'calculation', 'call'),
    chase = simulate(lesson, 'pen', 'call');
  assert.ok(frame.moves * 2 < chase.moves, `${frame.moves} vs ${chase.moves}`);
  assert.ok(frame.travel < chase.travel);
});

test('framing writes larger than mirroring the tablet on a portrait phone', () => {
  const frame = simulate(lesson, 'calculation', 'phone'),
    mirror = simulate(lesson, 'mirror', 'phone');
  assert.ok(frame.textPx > mirror.textPx * 1.5, `${frame.textPx} vs ${mirror.textPx}`);
});

test('a paused lesson adds no writing time to the numbers', () => {
  const f = fresh(),
    stroke = lesson.strokes[20],
    paused = at(stroke.t0 + 10);
  assert.ok(paused.writing);
  for (let now = 0; now <= 1000; now += 16) f.tick(now, at(stroke.t0 - 1000 + now), settings);
  const writing = f.metrics.writingMs;
  for (let now = 1000; now <= 31_000; now += 16) f.tick(now, paused, settings);
  assert.ok(f.metrics.writingMs - writing < 50, `${f.metrics.writingMs - writing} ms counted while paused`);
});
