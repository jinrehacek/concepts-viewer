// An empty body resets the note's edits.
type Body<T> = T | Record<string, never>;

/** One save as it went out. Until the server answers, it is resent unchanged before any newer edits, so a save whose
 * answer was lost can't be undone by a later snapshot merging against the old revision. */
export interface Attempt<T> {
  id: string;
  body: Body<T>;
  revision: number;
  continuation: boolean;
}

/** What must survive the tab closing: the unanswered save and the newer edits behind it. */
export interface Kept<T> {
  attempt: Attempt<T> | null;
  draft: T | null;
  revision: number;
  continuation: boolean;
}

interface SaveQueueOptions<T> {
  revision: number;
  continuation?: boolean;
  // A save recovered from an earlier visit, still unanswered, and whether newer edits wait behind it.
  attempt?: Attempt<T> | null;
  pending?: boolean;
  snapshot: () => T;
  send: (
    body: Body<T>,
    revision: number,
    continuation: boolean,
    id: string,
  ) => Promise<{ rev: number; merged: boolean }>;
  newId?: () => string;
  // Stores the work that isn't on the server yet, or forgets it when nothing is left. Must not throw.
  keep?: (state: Kept<T>) => unknown;
  // The queue forgets the answered save only once this settles. If it throws, the save counts as unanswered and is
  // resent with the same id, which gets the same answer.
  acked?: (attempt: Attempt<T>, result: { rev: number; merged: boolean }) => unknown;
  // Milliseconds until a failed save is tried again, or null to wait for the next edit or flush().
  retry?: (error: Error, failures: number) => number | null;
  // Whether the server refused a save outright, so it can't have landed.
  refused?: (error: Error) => boolean;
  // Whether the last keep() stored the work. A reset that hasn't gone out is dropped when it wasn't stored.
  kept?: () => boolean;
  reload: () => void;
  report: (error: Error) => void;
}

// The transport resolves with {rev, merged}. Only one save may be in flight.
export function createSaveQueue<T>({
  revision,
  continuation = false,
  attempt = null,
  pending = false,
  snapshot,
  send,
  newId = () => String(Math.random()).slice(2),
  keep = () => {},
  acked = () => {},
  retry = () => null,
  refused = () => false,
  kept = () => true,
  reload,
  report,
}: SaveQueueOptions<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    retryTimer: ReturnType<typeof setTimeout> | undefined,
    active: Promise<boolean> | null | undefined,
    resetting = false,
    failures = 0,
    lastError: Error | null = null;
  const state = (draft: T | null): Kept<T> => ({ attempt, draft, revision, continuation });
  const keepDraft = () => keep(state(snapshot()));
  async function drain() {
    clearTimeout(retryTimer);
    try {
      do {
        while (attempt || pending) {
          if (!attempt) {
            pending = false;
            attempt = { id: newId(), body: resetting ? {} : snapshot(), revision, continuation };
            resetting = false;
            await keep(state(null));
          }
          const result = await send(attempt.body, attempt.revision, attempt.continuation, attempt.id);
          await acked(attempt, result);
          revision = result.rev;
          continuation = result.merged;
          attempt = null;
          failures = 0;
        }
        await keep(state(null));
        // An edit made while the record was cleared goes out in this drain too.
      } while (pending);
      if (continuation) reload();
      return true;
    } catch (error) {
      lastError = error as Error;
      resetting = false;
      await (pending ? keepDraft() : keep(state(null)));
      report(error as Error);
      const wait = retry(error as Error, ++failures);
      if (wait !== null) retryTimer = setTimeout(flush, wait);
      return false;
    } finally {
      clearTimeout(timer);
      active = null;
    }
  }
  function flush() {
    clearTimeout(timer);
    // Edits made while a save hangs are kept on the device, so closing the tab can't lose them.
    if (active && pending) keepDraft();
    if (!active && (pending || attempt)) active = drain();
    return active || Promise.resolve(true);
  }
  function schedule() {
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(flush, 350);
  }
  /** Starts a reset, which needs the server. 'waiting' while earlier work can't go out. Once sent, the reset is kept
   * and resent like any save until the server answers, since it may have landed: 'sent', and the page can reload.
   * It is dropped instead when the server turns it down, which report() has shown: 'refused'. Or when it didn't go
   * out and the device couldn't store it, so a reload would lose it: 'unkept'. */
  async function reset(): Promise<'sent' | 'waiting' | 'refused' | 'unkept'> {
    if (active && !(await active)) return 'waiting';
    if (attempt && !(await flush())) return 'waiting';
    resetting = pending = true;
    if ((await flush()) || !lastError || active) return 'sent';
    const outcome = refused(lastError) ? 'refused' : kept() ? 'sent' : 'unkept';
    if (outcome === 'sent') return outcome;
    attempt = null;
    await (pending ? keepDraft() : keep(state(null)));
    return outcome;
  }
  return {
    schedule,
    flush,
    reset,
    /** Store unsaved work now, as the page hides. */
    keepNow() {
      if (pending) return keepDraft();
      return attempt ? keep(state(null)) : undefined;
    },
    get busy() {
      return !!active || pending || !!attempt;
    },
    get revision() {
      return revision;
    },
    get merged() {
      return continuation;
    },
    adopt(rev: number) {
      if (active || pending || attempt || rev < revision) throw new Error('Stale edit snapshot');
      revision = rev;
      continuation = false;
    },
  };
}
