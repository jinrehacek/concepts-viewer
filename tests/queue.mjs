import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSaveQueue } from '../app/static/viewer/queue.js';

test('changes during a merge are saved before reloading', async () => {
  const events = [];
  let value = 0;
  const queue = createSaveQueue({
    revision: 1, snapshot: () => ++value,
    async send(body, rev, continuation) {
      events.push([body, rev, continuation]);
      return { rev: rev + 2, merged: true };
    },
    reload: () => events.push('reload'), report: assert.fail,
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
    revision: 0, snapshot: () => ({}), report() {},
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
