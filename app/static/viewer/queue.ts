// The transport resolves with {rev, merged}. Only one snapshot may be in flight.
export function createSaveQueue({ revision, snapshot, send, reload, report }) {
  let timer,
    active,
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
      report(error);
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
    adopt(rev) {
      if (active || pending || rev < revision) throw new Error('Stale edit snapshot');
      revision = rev;
      continuation = false;
    },
  };
}
