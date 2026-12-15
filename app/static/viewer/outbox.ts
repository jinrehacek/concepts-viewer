// Edits not yet on the server, kept in IndexedDB on this device. One record per tab with unsaved work, so two tabs
// writing offline never overwrite each other. The tab holds a Web Lock named after its record while the record
// exists. A record whose lock is free belongs to a tab that closed, and the next page that loads sends it.
// No viewer state lives here: the notes list imports this module too.

/** One save as it was sent. Resent unchanged, with the same id, until the server answers. */
export interface Attempt {
  id: string;
  body: string;
  revision: number;
  continuation: boolean;
}

export interface OutboxRecord {
  key: string;
  note: string;
  generation: string;
  // The revision and continuation flag the next new save starts from.
  rev: number;
  continuation: boolean;
  // JSON of the edits the tab last knew the server had. A merge on this device diffs against it.
  base: string;
  attempt: Attempt | null;
  // JSON of newer edits that haven't been sent yet.
  draft: string | null;
  updated: number;
}

const NAME = 'concepts-offline',
  STORE = 'outbox',
  LOCK = 'concepts-outbox:';
let db: Promise<IDBDatabase> | undefined;

function open() {
  db ||= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.catch(() => {
    db = undefined;
  });
  return db;
}

async function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T> | undefined) {
  const tx = (await open()).transaction(STORE, mode);
  const request = act(tx.objectStore(STORE));
  return new Promise<T | undefined>((resolve, reject) => {
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error || request?.error);
  });
}

// Writes go out one after another, so an older copy of a record can't land after a newer one.
let chain: Promise<unknown> = Promise.resolve();
function queued<T>(task: () => Promise<T>) {
  const next = chain.then(task, task);
  chain = next.catch(() => {});
  return next;
}

export const putRecord = (record: OutboxRecord) =>
  queued(() => run('readwrite', store => store.put({ ...record, updated: Date.now() })));
export const deleteRecord = (key: string) => queued(() => run('readwrite', store => store.delete(key)));

export async function listRecords(note?: string) {
  const all = ((await run('readonly', store => store.getAll())) || []) as OutboxRecord[];
  return all.filter(r => note === undefined || r.note === note).sort((a, b) => a.updated - b.updated);
}

/** Resolves with a release function once this page holds the lock, or with null when someone else holds it.
 * Without Web Locks every record counts as free; the save ids keep a double send harmless. */
export function lockRecord(key: string, wait = false) {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise<(() => void) | null>(resolve => {
    navigator.locks
      .request(LOCK + key, { ifAvailable: !wait }, lock => {
        if (!lock) return resolve(null);
        return new Promise<void>(release => resolve(release));
      })
      .catch(() => resolve(null));
  });
}

const getRecord = (key: string) => run('readonly', store => store.get(key)) as Promise<OutboxRecord | undefined>;

/** Records of tabs that closed, each locked for the caller. The list only names them: a tab may write its record
 * again before it closes, so each is read once its lock is held. */
export async function claimOrphans(note?: string) {
  const claimed: { record: OutboxRecord; release: () => void }[] = [];
  for (const { key } of await listRecords(note)) {
    const release = await lockRecord(key);
    if (!release) continue;
    const record = await getRecord(key).catch(() => undefined);
    if (record) claimed.push({ record, release });
    else release();
  }
  return claimed;
}

/** What the record's tab showed last: its newest unsent edits, else the save in flight, else what the server had. */
export const latest = (record: OutboxRecord) => record.draft ?? record.attempt?.body ?? record.base;

// randomUUID needs a secure context. A self-hosted server on plain HTTP still saves.
export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
