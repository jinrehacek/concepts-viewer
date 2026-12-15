// Sending saves and the records tabs left behind. No viewer state: the notes list drains records too.
import { type Attempt, type OutboxRecord, claimOrphans, deleteRecord, newId, putRecord } from './outbox.js';
import { mergeEdits } from './merge.js';
import { cacheEdits } from '../offline.js';

/** Why a save failed. `retry` is true when trying again later can work. 'replaced' and 'expired' are the
 * server's own words: the drawing changed under the edits, or it no longer has the revision they start from. */
export class SaveError extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) {
    super(message);
    this.retry = retry;
  }
}
const offline = () => new SaveError('offline', true);

// The save id travels in the body: older servers ignore it, and no header has to be added to each server. A reset
// is {}, which those servers recognize only while it is empty. With the id it says "layers":{}, which they also
// take as a reset.
const withId = (body: string, id: string) => `{"save":"${id}",${body === '{}' ? '"layers":{}}' : body.slice(1)}`;

// A save that hangs longer than this is given up and sent again, with the same id. Until then it holds up the rest.
const SEND_LIMIT = 60000;
// The same for reading the server's edits. Until a drain gives up, the records it holds stay locked.
const READ_LIMIT = 15000;
const within = (limit: number, signal?: AbortSignal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit);

export async function putEdits(note: string, generation: string, attempt: Attempt, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(`/api/notes/${note}/edits`, {
      method: 'PUT',
      signal: within(SEND_LIMIT, signal),
      headers: {
        'X-Concepts-Action': '1',
        'Content-Type': 'application/json',
        'X-Edits-Rev': String(attempt.revision),
        'X-Concepts-Drawing': generation,
        'X-Edits-Continuation': attempt.continuation ? '1' : '0',
      },
      body: withId(attempt.body, attempt.id),
    });
  } catch {
    throw offline();
  }
  // A body cut off on the way back leaves the outcome unknown. The same id makes the resend safe.
  const answer = await response.json().catch(() => null);
  if (response.ok && answer) return answer as { rev: number; merged: boolean };
  if (response.status === 409) throw new SaveError(answer?.error || 'conflict', false);
  if (response.status === 404) throw new SaveError('gone', false);
  if (response.ok || response.status >= 500) throw offline();
  throw new SaveError('rejected', false);
}

/** The server's edits now, bypassing the offline copy. */
export async function fetchEdits(note: string, generation: string, signal?: AbortSignal) {
  let response: Response;
  try {
    // The limit covers reading the body too.
    response = await fetch(`/n/${note}/edits.json`, { cache: 'no-store', signal: within(READ_LIMIT, signal) });
  } catch {
    throw offline();
  }
  if (response.status === 404) throw new SaveError('gone', false);
  if (!response.ok) throw offline();
  if (response.headers.get('X-Concepts-Drawing') !== generation) throw new SaveError('replaced', false);
  const { rev = 0, ...state } = await response.json().catch(() => {
    throw offline();
  });
  return { rev: rev as number, state: state as Record<string, unknown> };
}

// The server's history no longer reaches back to the record's base, or the record has edits never sent. Merge here
// against the server's current edits, and send the result as a new save from that revision.
async function mergeOnto(record: OutboxRecord, mine: string, signal?: AbortSignal) {
  const theirs = await fetchEdits(record.note, record.generation, signal);
  const body = JSON.stringify(mergeEdits(JSON.parse(record.base), JSON.parse(mine), theirs.state));
  Object.assign(record, {
    attempt: { id: newId(), body, revision: theirs.rev, continuation: false },
    base: JSON.stringify(theirs.state),
    rev: theirs.rev,
    continuation: false,
    draft: null,
  });
  await putRecord(record);
}

/** Sends everything in a record, updating it in place and on disk after each step, then deletes it. Aborting the
 * signal stops it as if the connection had dropped. */
export async function drainRecord(record: OutboxRecord, signal?: AbortSignal) {
  for (;;) {
    const attempt = record.attempt;
    if (attempt) {
      let result: { rev: number; merged: boolean };
      try {
        result = await putEdits(record.note, record.generation, attempt, signal);
      } catch (error) {
        if ((error as Error).message !== 'expired') throw error;
        // The draft holds everything the attempt does, and what came after it.
        await mergeOnto(record, record.draft ?? attempt.body, signal);
        continue;
      }
      Object.assign(record, { attempt: null, base: attempt.body, rev: result.rev, continuation: result.merged });
      await putRecord(record);
    } else if (record.draft !== null) await mergeOnto(record, record.draft, signal);
    else {
      // Tabs delete their records once nothing is left to send. One that remains empty is waiting for its copy.
      await refreshCopy(record, signal);
      return deleteRecord(record.key);
    }
  }
}

// The offline copy of the note's edits still predates what was just sent, and with the record gone nothing else on
// this device would show the sent work offline. The answer to a save may be older than the server's edits, after a
// merge or a resend, so the copy is the server's edits now. Failing that, the record's state, unless the copy is newer.
// A merged result is only on the server, so the record stays until it can be read. It also stays while the copy
// can't be written, for example because storage is full: that throws a 'storage' error, which says nothing about
// the server. A deleted or replaced drawing has no copy to bring up to date.
async function refreshCopy(record: OutboxRecord, signal?: AbortSignal) {
  let now: Awaited<ReturnType<typeof fetchEdits>>;
  try {
    now = await fetchEdits(record.note, record.generation, signal);
  } catch (error) {
    if (error instanceof SaveError && !error.retry) return;
    // When the record's state can't go into the copy either, the record stays, and the error still says the server
    // is away: then only the record shows its saves.
    if (record.continuation || !(await cacheEdits(record.note, record.generation, record.base, record.rev)))
      throw error;
    return;
  }
  if (!(await cacheEdits(record.note, record.generation, JSON.stringify(now.state), now.rev)))
    throw new SaveError('storage', true);
}

/** Sends the records of closed tabs. Stops at the first sign of being offline. Records the server refuses for
 * good stay on the device, except for deleted notes. `retry` says whether some may go out later, or are waiting
 * for room for the copy. */
export async function drainOrphans(note?: string) {
  let sent = 0,
    reachable = true,
    uncopied = false;
  const claimed: Awaited<ReturnType<typeof claimOrphans>> = await claimOrphans(note).catch(() => []);
  for (const { record, release } of claimed) {
    try {
      if (reachable) {
        await drainRecord(record);
        sent++;
      }
    } catch (error) {
      if (error instanceof SaveError && error.message === 'gone') await deleteRecord(record.key).catch(() => {});
      // The server has the record's saves. The other records go out now, and a later drain tries the copy again.
      else if (error instanceof SaveError && error.message === 'storage') uncopied = true;
      else if (!(error instanceof SaveError) || error.retry) reachable = false;
    } finally {
      release();
    }
  }
  return { sent, retry: !reachable || uncopied };
}
