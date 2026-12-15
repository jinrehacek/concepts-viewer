// Before the note is drawn: send what earlier visits left unsaved, or, offline, pick up where the last one stopped.
import { type Attempt, type OutboxRecord, claimOrphans, deleteRecord, latest, newId } from './outbox.js';
import { SaveError, drainRecord } from './drain.js';
import { keptEdits } from '../offline.js';
import type { Edits } from './types.js';

export interface Recovery {
  edits: Edits;
  // This tab's outbox record, and the lock on it when the tab took over a record left offline.
  key: string;
  release: (() => void) | null;
  base: string;
  continuation: boolean;
  attempt: Attempt | null;
  pending: boolean;
  // Unsaved work this drawing can't take: made on an earlier version, or refused by the server.
  stuck: OutboxRecord[];
}

const WAIT = 4000;
const strip = ({ rev: _, ...state }: Edits) => JSON.stringify(state);

export async function recover(
  note: string,
  generation: string,
  edits: Edits,
  refetch: (signal: AbortSignal) => Promise<Edits>,
) {
  const fresh: Recovery = {
    edits,
    key: `${note}/${newId()}`,
    release: null,
    base: strip(edits),
    continuation: false,
    attempt: null,
    pending: false,
    stuck: [],
  };
  const claimed: Awaited<ReturnType<typeof claimOrphans>> = await claimOrphans(note).catch(() => []);
  if (!claimed.length) return fresh;
  const left: typeof claimed = [];
  let reachable = true,
    sent = 0;
  const stop = new AbortController(),
    started = Date.now();
  const work = (async () => {
    for (const item of claimed) {
      const { record, release } = item;
      if (record.generation !== generation) {
        fresh.stuck.push(record);
        release();
        continue;
      }
      try {
        if (!reachable) throw new SaveError('offline', true);
        await drainRecord(record, stop.signal);
        sent++;
        release();
      } catch (error) {
        const kind = error instanceof SaveError ? error : new SaveError('offline', true);
        if (kind.message === 'storage') {
          // Sent, but the copy couldn't take it. The page reads the server's edits, and the record stays for a later
          // drain. It shows the saves if that read fails.
          sent++;
          left.push(item);
          continue;
        }
        if (kind.retry) {
          reachable = false;
          left.push(item);
          continue;
        }
        release();
        if (kind.message === 'gone') await deleteRecord(record.key).catch(() => {});
        else fresh.stuck.push(record);
      }
    }
  })();
  // A hanging connection mustn't keep the note from opening. What is still being sent stops as if offline, and the
  // note opens with it below. The save ids make sending it again later safe.
  const late = await Promise.race([work.then(() => false), new Promise(r => setTimeout(r, WAIT, true))]);
  if (late) {
    stop.abort();
    await work;
  }
  // Sending updated the device's copy. After a hang, asking the server for its edits would hang too. The server can
  // also stop answering just now, so this waits only for what is left of WAIT, and then takes the copy.
  if (sent) {
    const deadline = () => AbortSignal.timeout(Math.max(1000, started + WAIT - Date.now()));
    const read = late ? null : await refetch(deadline()).catch(() => null);
    const now: Edits | null = read ?? (await keptEdits(note, generation));
    if (now && (now.rev || 0) >= (fresh.edits.rev || 0)) {
      fresh.edits = now;
      fresh.base = strip(now);
    }
  }
  // A record with nothing left to send only waits for the copy to have its save, which the server may have merged
  // with others' edits (see drainRecord). Edits loaded at its revision or later include that save, so the note opens
  // with them and the record is left for the next drain.
  const waiting = ({ record }: (typeof left)[number]) =>
    !record.attempt && record.draft === null && (fresh.edits.rev || 0) >= record.rev;
  for (const item of left.filter(waiting)) item.release();
  const open = left.filter(item => !waiting(item));
  if (!open.length) return fresh;
  // Offline: show the newest record's edits and carry on from it. Older ones wait for the connection.
  const { record, release } = open.pop()!;
  for (const other of open) other.release();
  return {
    ...fresh,
    edits: { ...JSON.parse(latest(record)), rev: record.rev },
    key: record.key,
    release,
    base: record.base,
    continuation: record.continuation,
    attempt: record.attempt,
    pending: record.draft !== null,
  };
}
