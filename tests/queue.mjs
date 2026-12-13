import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSaveQueue } from '../app/static/viewer/queue.ts';

test('changes during a merge are saved before reloading', async () => {
  const events = [];
  let value = 0;
  const queue = createSaveQueue({
    revision: 1,
    snapshot: () => ++value,
    async send(body, rev, continuation) {
      events.push([body, rev, continuation]);
      return { rev: rev + 2, merged: true };
    },
    reload: () => events.push('reload'),
    report: assert.fail,
  });
  queue.schedule();
  const pending = queue.flush();
  queue.schedule();
  assert.ok(await pending);
  assert.deepEqual(events, [[1, 1, false], [2, 3, true], 'reload']);
});

test('failed save stays pending and can be retried', async () => {
  let tries = 0;
  const queue = createSaveQueue({
    revision: 0,
    snapshot: () => ({}),
    report() {},
    async send() {
      if (!tries++) throw new Error();
      return { rev: 1, merged: false };
    },
  });
  queue.schedule();
  assert.equal(await queue.flush(), false);
  assert.equal(await queue.flush(), true);
  assert.equal(tries, 2);
});

test('only an idle queue can adopt a remote revision and end a merge continuation', async () => {
  const calls = [];
  const queue = createSaveQueue({
    revision: 1,
    snapshot: () => ({}),
    reload() {},
    report: assert.fail,
    async send(_body, rev, continuation) {
      calls.push([rev, continuation]);
      return { rev: rev + 1, merged: true };
    },
  });
  queue.schedule();
  assert.throws(() => queue.adopt(3));
  const pending = queue.flush();
  assert.throws(() => queue.adopt(3));
  await pending;
  assert.ok(queue.merged);
  assert.throws(() => queue.adopt(1));
  queue.adopt(3);
  assert.equal(queue.merged, false);
  queue.schedule();
  await queue.flush();
  assert.deepEqual(calls, [
    [1, false],
    [3, false],
  ]);
});
