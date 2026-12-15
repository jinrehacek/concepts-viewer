import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_POLICY, FollowState, type Signal } from '../src/follow.ts';
import { rect } from '../src/geometry.ts';

const policy = { ...DEFAULT_POLICY, delayMs: 4000, noticeMs: 1000, stayIfVisible: true };
const ink = (inkCount: number, frozen = false): Signal => ({ inkCount, frozen, latest: rect(0, 0, 10, 10) });
const hidden = () => false;

test('input takes control at once, even mid-return', () => {
  const s = new FollowState();
  s.returnNow();
  assert.equal(s.mode, 'returning');
  s.input(100, 5);
  assert.equal(s.mode, 'free');
});

test('without new writing the reader stays where they are', () => {
  const s = new FollowState();
  s.input(0, 5);
  s.release(0);
  assert.equal(s.update(60_000, ink(5), policy, hidden), 'free');
});

test('new writing brings the reader back after the idle delay, with a countdown first', () => {
  const s = new FollowState();
  s.input(0, 5);
  s.release(0);
  assert.equal(s.update(1000, ink(6), policy, hidden), 'pending');
  assert.equal(s.returnIn(1000, policy), 3000);
  assert.equal(s.update(3999, ink(7), policy, hidden), 'pending');
  assert.equal(s.update(4000, ink(7), policy, hidden), 'returning');
});

test('a reader idle for a long time still gets a notice before the camera moves', () => {
  const s = new FollowState();
  s.input(0, 5);
  s.release(0);
  assert.equal(s.update(30_000, ink(6), policy, hidden), 'pending');
  assert.equal(s.returnIn(30_000, policy), 1000);
  assert.equal(s.update(31_000, ink(6), policy, hidden), 'returning');
});

test('input during the countdown cancels it and restarts the wait', () => {
  const s = new FollowState();
  s.input(0, 5);
  s.release(0);
  s.update(3500, ink(6), policy, hidden);
  s.input(3600, 6);
  s.release(3600);
  assert.equal(s.update(4100, ink(6), policy, hidden), 'free', 'ink seen at the input no longer counts');
  assert.equal(s.update(5000, ink(7), policy, hidden), 'pending');
  assert.equal(s.update(7599, ink(7), policy, hidden), 'pending');
  assert.equal(s.update(7600, ink(7), policy, hidden), 'returning');
});

test('nothing returns while a finger is down', () => {
  const s = new FollowState();
  s.input(0, 5, true);
  assert.equal(s.update(60_000, ink(9), policy, hidden), 'free');
});

test('turning automatic return off leaves only manual return', () => {
  const s = new FollowState(),
    manual = { ...policy, autoReturn: false };
  s.input(0, 5);
  s.release(0);
  assert.equal(s.update(60_000, ink(9), manual, hidden), 'free');
  s.returnNow();
  assert.equal(s.mode, 'returning');
  s.arrived();
  assert.equal(s.mode, 'following');
});

test('writing already on screen does not pull the reader away', () => {
  const s = new FollowState();
  s.input(0, 5);
  s.release(0);
  assert.equal(
    s.update(10_000, ink(9), policy, () => true),
    'free',
  );
  assert.equal(
    s.update(10_000, ink(9), { ...policy, stayIfVisible: false }, () => true),
    'pending',
  );
});

test('a frozen share is not a reason to return', () => {
  const s = new FollowState();
  s.input(0, 5);
  s.release(0);
  assert.equal(s.update(10_000, ink(9, true), policy, hidden), 'free');
});

test('scrubbing the lesson backwards does not count as new writing', () => {
  const s = new FollowState();
  s.input(0, 50);
  s.release(0);
  s.update(100, ink(10), policy, hidden);
  assert.equal(s.update(10_000, ink(10), policy, hidden), 'free');
});
