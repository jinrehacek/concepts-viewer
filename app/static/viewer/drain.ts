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

// The save id travels in the body: older servers ignore it, and no header has to be added to each server.
const withId = (body: string, id: string) => `{"save":"${id}"${body === '{}' ? '' : ','}${body.slice(1)}`;

export async function putEdits(note: string, generation: string, attempt: Attempt) {
  let response: Response;
  try {
    response = await fetch(`/api/notes/${note}/edits`, {
      method: 'PUT',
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
export async function fetchEdits(note: string, generation: string) {
  let response: Response;
  try {
    response = await fetch(`/n/${note}/edits.json`, { cache: 'no-store' });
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
async function mergeOnto(record: OutboxRecord, mine: string) {
  const theirs = await fetchEdits(record.note, record.generation);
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

/** Sends everything in a record, updating it in place and on disk after each step, then deletes it. */
export async function drainRecord(record: OutboxRecord) {
  let sent = false;
  for (;;) {
    const attempt = record.attempt;
    if (attempt) {
      let result: { rev: number; merged: boolean };
      try {
        result = await putEdits(record.note, record.generation, attempt);
      } catch (error) {
        if ((error as Error).message !== 'expired') throw error;
        // The draft holds everything the attempt does, and what came after it.
        await mergeOnto(record, record.draft ?? attempt.body);
        continue;
      }
      Object.assign(record, { attempt: null, base: attempt.body, rev: result.rev, continuation: result.merged });
      await putRecord(record);
      sent = true;
    } else if (record.draft !== null) await mergeOnto(record, record.draft);
    else {
      if (sent) await refreshCopy(record);
      return deleteRecord(record.key);
    }
  }
}

// The offline copy of the note's edits still predates what was just sent, and with the record gone nothing else on
// this device would show the sent work offline. A merged save didn't end at the record's state: ask the server.
async function refreshCopy(record: OutboxRecord) {
  try {
    const { rev, state } = record.continuation
      ? await fetchEdits(record.note, record.generation)
      : { rev: record.rev, state: null };
    await cacheEdits(record.note, record.generation, state ? JSON.stringify(state) : record.base, rev);
  } catch {}
}

/** Sends the records of closed tabs. Stops at the first sign of being offline. Records the server refuses for
 * good stay on the device, except for deleted notes. `retry` says whether some may go out later. */
export async function drainOrphans(note?: string) {
  let sent = 0,
    reachable = true;
  const claimed: Awaited<ReturnType<typeof claimOrphans>> = await claimOrphans(note).catch(() => []);
  for (const { record, release } of claimed) {
    try {
      if (reachable) {
        await drainRecord(record);
        sent++;
      }
    } catch (error) {
      if (error instanceof SaveError && error.message === 'gone') await deleteRecord(record.key).catch(() => {});
      else if (!(error instanceof SaveError) || error.retry) reachable = false;
    } finally {
      release();
    }
  }
  return { sent, retry: !reachable };
}
