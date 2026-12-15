// The save queue's offline behaviour and the device-side merge. Run with: node --test tests/outbox.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSaveQueue } from '../app/static/viewer/queue.ts';
import { mergeEdits } from '../app/static/viewer/merge.ts';

const offline = () => Object.assign(new Error('offline'), { retry: true });

function queueWith(send, extra = {}) {
  const kept = [];
  let edits = 0;
  const queue = createSaveQueue({
    revision: 0,
    snapshot: () => `edit ${++edits}`,
    send,
    newId: (() => {
      let n = 0;
      return () => `id${++n}`;
    })(),
    keep: state => kept.push(structuredClone(state)),
    reload() {},
    report() {},
    ...extra,
  });
  return { queue, kept };
}

test('a save whose answer was lost is resent unchanged before newer edits', async () => {
  const sent = [];
  let landed = false;
  const { queue } = queueWith(async (body, rev, continuation, id) => {
    sent.push([body, rev, id]);
    if (!landed) {
      landed = true;
      throw offline();
    }
    return { rev: rev + 1, merged: false };
  });
  queue.schedule();
  assert.equal(await queue.flush(), false);
  queue.schedule(); // a later edit, such as deleting what the lost save added
  assert.equal(await queue.flush(), true);
  assert.deepEqual(sent, [
    ['edit 1', 0, 'id1'],
    ['edit 1', 0, 'id1'],
    ['edit 2', 1, 'id2'],
  ]);
});

test('work is kept before it is sent, newer edits are kept on failure, and nothing is left once saved', async () => {
  let fail = true;
  const { queue, kept } = queueWith(async (_body, rev) => {
    if (fail) throw offline();
    return { rev: rev + 1, merged: false };
  });
  queue.schedule();
  await queue.flush();
  assert.deepEqual(kept[0], {
    attempt: { id: 'id1', body: 'edit 1', revision: 0, continuation: false },
    draft: null,
    revision: 0,
    continuation: false,
  });
  queue.schedule();
  await queue.flush();
  assert.equal(kept.at(-1).attempt.id, 'id1');
  assert.match(kept.at(-1).draft, /^edit/);
  fail = false;
  assert.equal(await queue.flush(), true);
  assert.deepEqual(kept.at(-1), { attempt: null, draft: null, revision: 2, continuation: false });
});

test('a failed retry backs off and a later flush recovers', async () => {
  const waits = [];
  let tries = 0;
  const { queue } = queueWith(
    async (_b, rev) => {
      if (++tries < 4) throw offline();
      return { rev: rev + 1, merged: false };
    },
    { retry: (error, failures) => (error.retry ? (waits.push(failures), 1) : null) },
  );
  queue.schedule();
  await queue.flush();
  while (queue.busy) await new Promise(r => setTimeout(r, 5));
  assert.equal(tries, 4);
  assert.deepEqual(waits, [1, 2, 3]);
  assert.equal(queue.revision, 1);
});

test('a refusal is not retried on its own, but the work stays kept', async () => {
  let calls = 0;
  const { queue, kept } = queueWith(
    async () => {
      calls++;
      throw Object.assign(new Error('replaced'), { retry: false });
    },
    { retry: error => (error.retry ? 1 : null) },
  );
  queue.schedule();
  assert.equal(await queue.flush(), false);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(calls, 1);
  assert.equal(kept.at(-1).attempt.body, 'edit 1');
  assert.ok(queue.busy);
});

test('a recovered save goes out first, with its own revision and continuation', async () => {
  const sent = [];
  const { queue } = queueWith(
    async (body, rev, continuation, id) => {
      sent.push([body, rev, continuation, id]);
      return { rev: rev + 1, merged: false };
    },
    {
      revision: 4,
      continuation: true,
      attempt: { id: 'old', body: 'kept', revision: 4, continuation: true },
      pending: true,
    },
  );
  assert.throws(() => queue.adopt(9));
  await queue.flush();
  assert.deepEqual(sent, [
    ['kept', 4, true, 'old'],
    ['edit 1', 5, false, 'id1'],
  ]);
});

test('a storage failure does not stop saving', async () => {
  const sent = [];
  const queue = createSaveQueue({
    revision: 0,
    snapshot: () => 'edit',
    send: async (body, rev) => (sent.push(body), { rev: rev + 1, merged: false }),
    keep: async () => {}, // persistence.ts catches storage errors itself and reports them
    reload() {},
    report: assert.fail,
  });
  queue.schedule();
  assert.ok(await queue.flush());
  assert.deepEqual(sent, ['edit']);
});

test('merge: their additions stay, my deletions and changes win, unknown fields merge whole', () => {
  const stroke = (id, x = 0) => ({ id, p: [x, 0, 1, 1], w: 1, c: 0, t: 0 });
  const base = { strokes: { 1: [1, 1] }, hidden: [3], ink: [stroke('a'), stroke('b')], paper: { kind: 'plain' } };
  const mine = { strokes: { 1: [2, 2] }, hidden: [], ink: [stroke('a', 5), stroke('m')], paper: { kind: 'grid' } };
  const theirs = {
    strokes: { 1: [9, 9], 2: [4, 4] },
    hidden: [3, 7],
    ink: [stroke('a'), stroke('b'), stroke('t')],
    paper: { kind: 'dots' },
    colors: { 5: 1 },
  };
  assert.deepEqual(mergeEdits(base, mine, theirs), {
    strokes: { 1: [2, 2], 2: [4, 4] },
    images: {},
    colors: { 5: 1 },
    hidden: [7],
    hiddenImages: [],
    ink: [stroke('a', 5), stroke('t'), stroke('m')],
    paper: { kind: 'grid' },
  });
});

test('merge: a state nobody changed comes back as theirs', () => {
  const theirs = {
    strokes: { 1: [3, 3] },
    images: {},
    colors: {},
    hidden: [],
    hiddenImages: [],
    ink: [],
    layers: { x: 'X' },
  };
  assert.deepEqual(mergeEdits({}, {}, theirs), theirs);
});

test('merge: a stroke whose fields come in another order is unchanged', () => {
  const saved = { id: 'a', t: 0, c: 0, w: 1, p: [0, 0, 1, 1] };
  const rebuilt = { id: 'a', p: [0, 0, 1, 1], w: 1, c: 0, t: 0 };
  const theirs = { ink: [{ ...saved, c: 3 }] };
  assert.deepEqual(mergeEdits({ ink: [saved] }, { ink: [rebuilt] }, theirs).ink, theirs.ink);
  assert.deepEqual(mergeEdits({ ink: [saved] }, { ink: [rebuilt] }, { ink: [] }).ink, []);
});

test('a reset waits for earlier work, and is refused while that work cannot go out', async () => {
  const sent = [];
  let up = false;
  const { queue, kept } = queueWith(async (body, rev, _continuation, id) => {
    sent.push([body, id]);
    if (!up) throw offline();
    return { rev: rev + 1, merged: false };
  });
  queue.schedule();
  await queue.flush();
  assert.equal(await queue.reset(), 'waiting');
  assert.deepEqual(sent, [
    ['edit 1', 'id1'],
    ['edit 1', 'id1'],
  ]);
  assert.equal(kept.at(-1).attempt.body, 'edit 1', 'no reset is kept behind the unanswered save');
  up = true;
  assert.equal(await queue.reset(), 'sent');
  assert.deepEqual(sent.slice(2), [
    ['edit 1', 'id1'],
    [{}, 'id2'],
  ]);
});

test('a reset that went out unanswered is kept and resent like any save', async () => {
  const sent = [];
  let up = false;
  const { queue, kept } = queueWith(async (body, rev, _continuation, id) => {
    sent.push([body, id]);
    if (!up) throw offline();
    return { rev: rev + 1, merged: false };
  });
  assert.equal(await queue.reset(), 'sent', 'it may have landed, so the page reloads to show it');
  assert.deepEqual(kept.at(-1).attempt, { id: 'id1', body: {}, revision: 0, continuation: false });
  up = true;
  queue.schedule();
  assert.equal(await queue.flush(), true);
  assert.deepEqual(sent, [
    [{}, 'id1'],
    [{}, 'id1'],
    ['edit 1', 'id2'],
  ]);
});

test('an answered save stays kept until acked settles', async () => {
  let settle;
  const { queue, kept } = queueWith(async (_body, rev) => ({ rev: rev + 1, merged: false }), {
    acked: () => new Promise(resolve => (settle = resolve)),
  });
  queue.schedule();
  const done = queue.flush();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(kept.at(-1).attempt.id, 'id1', 'the record is still there while the copy is updated');
  settle();
  assert.equal(await done, true);
  assert.equal(kept.at(-1).attempt, null);
});

test('a reset the server refuses is dropped', async () => {
  const refusal = Object.assign(new Error('replaced'), { retry: false });
  const { queue, kept } = queueWith(
    async () => {
      throw refusal;
    },
    { refused: error => error.retry === false },
  );
  assert.equal(await queue.reset(), 'refused');
  assert.deepEqual(kept.at(-1), { attempt: null, draft: null, revision: 0, continuation: false });
  assert.equal(queue.busy, false);
});

test('a reset that did not go out and could not be stored is dropped', async () => {
  const { queue, kept } = queueWith(
    async () => {
      throw offline();
    },
    { kept: () => false },
  );
  assert.equal(await queue.reset(), 'unkept', 'a reload would lose it');
  assert.deepEqual(kept.at(-1), { attempt: null, draft: null, revision: 0, continuation: false });
  assert.equal(queue.busy, false);
});

test('a save is resent with its id when acked throws', async () => {
  const sent = [];
  let copied = false;
  const { queue, kept } = queueWith(
    async (body, rev, _continuation, id) => {
      sent.push([body, id]);
      return { rev: 1, merged: true };
    },
    {
      acked() {
        if (!copied) throw offline();
      },
    },
  );
  queue.schedule();
  assert.equal(await queue.flush(), false);
  assert.equal(kept.at(-1).attempt.id, 'id1', 'kept until its result is on the device');
  copied = true;
  assert.equal(await queue.flush(), true);
  assert.deepEqual(sent, [
    ['edit 1', 'id1'],
    ['edit 1', 'id1'],
  ]);
  assert.equal(queue.revision, 1);
});
