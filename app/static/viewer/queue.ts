interface SaveQueueOptions<T> {
  revision: number;
  snapshot: () => T;
  // An empty body resets the note's edits.
  send: (
    body: T | Record<string, never>,
    revision: number,
    continuation: boolean,
  ) => Promise<{ rev: number; merged: boolean }>;
  reload: () => void;
  report: (error: Error) => void;
}

// The transport resolves with {rev, merged}. Only one snapshot may be in flight.
export function createSaveQueue<T>({ revision, snapshot, send, reload, report }: SaveQueueOptions<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    active: Promise<boolean> | null | undefined,
    pending = false,
    continuation = false,
    resetting = false;
  async function drain() {
    try {
      while (pending) {
        pending = false;
        const body = resetting ? {} : snapshot();
        const result = await send(body, revision, continuation);
        revision = result.rev;
        continuation = result.merged;
        resetting = false;
      }
      if (continuation) reload();
      return true;
    } catch (error) {
      pending = true;
      resetting = false;
      report(error as Error);
      return false;
    } finally {
      clearTimeout(timer);
      active = null;
    }
  }
  function flush() {
    clearTimeout(timer);
    if (!active && pending) active = drain();
    return active || Promise.resolve(true);
  }
  function schedule() {
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(flush, 350);
  }
  async function reset() {
    if (active && !(await active)) return false;
    resetting = pending = true;
    return flush();
  }
  return {
    schedule,
    flush,
    reset,
    get busy() {
      return !!active || pending;
    },
    get revision() {
      return revision;
    },
    get merged() {
      return continuation;
    },
    adopt(rev: number) {
      if (active || pending || rev < revision) throw new Error('Stale edit snapshot');
      revision = rev;
      continuation = false;
    },
  };
}
