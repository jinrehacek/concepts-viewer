// A note as /api/notes lists it.
interface NoteRow {
  id: string;
  title: string;
  uploaded: number;
  stats: { strokes: number; images: number };
}
interface Folder {
  name: string;
  open: boolean;
  notes: string[];
}
// Where a dragged row would land. line is the row the drop marker sits against.
interface Drop {
  into: string;
  ref: string | null;
  after: boolean;
  line?: Element | null;
  indent?: boolean;
  onto?: HTMLElement;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (n: number) => n.toLocaleString('en-US');
const say = (text: string, err?: boolean) => {
  $('msg').textContent = text;
  $('msg').classList.toggle('err', !!err);
};
const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;

const ICON = {
  del: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6"/></svg>',
  ren: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5Z"/></svg>',
  grip: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="4.5" cy="3" r="1.2"/><circle cx="9.5" cy="3" r="1.2"/><circle cx="4.5" cy="7" r="1.2"/><circle cx="9.5" cy="7" r="1.2"/><circle cx="4.5" cy="11" r="1.2"/><circle cx="9.5" cy="11" r="1.2"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 7.5l5 5 5-5"/></svg>',
  folder: '<svg class="ficon" viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5.5v9.5h15V7.5H9.5L8 5.5Z"/></svg>',
};
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};
const action = (cls: string, title: string, label: string, icon: string, fn: () => void) => {
  const b = el('button', `act ${cls}`, icon);
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', label);
  b.onclick = fn;
  return b;
};

// The layout: top-level order of note ids and 'f:<id>' folders, and each folder's notes. Stored on the server.
let notes = new Map<string, NoteRow>(),
  layout: { order: string[]; folders: Record<string, Folder> } = { order: [], folders: {} };
const folderKey = (id: string) => `f:${id}`;

// Drop notes that were deleted, and put new ones at the top, newest first.
function normalize() {
  const seen = new Set<string>(),
    keep = (id: string) => notes.has(id) && !seen.has(id) && seen.add(id);
  for (const f of Object.values(layout.folders)) f.notes = f.notes.filter(keep);
  layout.order = layout.order.filter(e => (e.startsWith('f:') ? layout.folders[e.slice(2)] : keep(e)));
  for (const id of Object.keys(layout.folders))
    if (!layout.order.includes(folderKey(id))) layout.order.push(folderKey(id));
  const fresh = [...notes.values()]
    .filter(r => !seen.has(r.id))
    .sort((a, b) => b.uploaded - a.uploaded)
    .map(r => r.id);
  layout.order.unshift(...fresh);
}

async function save() {
  const res = await fetch('/api/library', {
    method: 'PUT',
    headers: { 'X-Concepts-Action': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(layout),
  }).catch(() => null);
  if (!res?.ok) say('The new order couldn’t be saved. Reload and try again.', true);
}

async function refresh() {
  const [res, lib] = await Promise.all([fetch('/api/notes'), fetch('/api/library').catch(() => null)]);
  if (!res.ok) return say('Your notes couldn’t be listed. Reload the page.', true);
  notes = new Map(((await res.json()) as NoteRow[]).map(r => [r.id, r]));
  if (lib?.ok) layout = await lib.json();
  normalize();
  render();
}

function noteRow(row: NoteRow, parent: string | null) {
  const li = el('li', 'row note'),
    a = el('a'),
    name = el('span', 'name'),
    meta = el('span', 'meta'),
    grip = el('span', 'grip', ICON.grip);
  li.dataset.id = row.id;
  li.dataset.parent = parent || '';
  a.href = `/n/${row.id}/`;
  name.textContent = row.title;
  const parts = [
    plural(row.stats.strokes, 'stroke'),
    plural(row.stats.images, 'image'),
    new Date(row.uploaded * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
  ];
  parts.forEach((text, i) => {
    if (i) meta.append(Object.assign(el('span', 'sig'), { textContent: ' · ' }));
    meta.append(Object.assign(el('span', 'part'), { textContent: text }));
  });
  a.append(name, meta);
  grip.title = 'Drag to move';
  grip.onpointerdown = e => startDrag(e, li, 'note', row.id);
  li.append(
    grip,
    a,
    action('ren', 'Rename', `Rename ${row.title}`, ICON.ren, () => rename(row)),
    action('del', 'Delete', `Delete ${row.title}`, ICON.del, () => remove(row)),
  );
  return li;
}

function folderItem(fid: string) {
  const f = layout.folders[fid],
    li = el('li', 'folder' + (f.open ? '' : ' closed')),
    head = el('div', 'row fhead'),
    fold = el('button', 'fold'),
    grip = el('span', 'grip', ICON.grip);
  li.dataset.folder = fid;
  head.dataset.folder = fid;
  fold.type = 'button';
  fold.setAttribute('aria-expanded', String(f.open));
  fold.innerHTML = ICON.chev + ICON.folder;
  fold.append(
    Object.assign(el('span', 'name'), { textContent: f.name }),
    Object.assign(el('span', 'meta'), { textContent: plural(f.notes.length, 'note') }),
  );
  fold.onclick = () => {
    f.open = !f.open;
    render();
    save();
  };
  grip.title = 'Drag to move';
  grip.onpointerdown = e => startDrag(e, li, 'folder', fid);
  head.append(
    grip,
    fold,
    action('ren', 'Rename folder', `Rename folder ${f.name}`, ICON.ren, () => renameFolder(fid)),
    action('del', 'Delete folder', `Delete folder ${f.name}`, ICON.del, () => removeFolder(fid)),
  );
  li.append(head);
  if (f.open) {
    const sub = el('ul', 'sub');
    sub.dataset.folder = fid;
    if (f.notes.length) sub.append(...f.notes.map(id => noteRow(notes.get(id)!, fid)));
    else sub.append(Object.assign(el('li', 'hint'), { textContent: 'Empty. Drop notes on the folder name.' }));
    li.append(sub);
  }
  return li;
}

function render() {
  const list = $('list');
  list.replaceChildren(
    ...layout.order.map(e => (e.startsWith('f:') ? folderItem(e.slice(2)) : noteRow(notes.get(e)!, null))),
    Object.assign(el('div'), { id: 'mark' }),
  );
  list.hidden = !layout.order.length;
  $('empty').hidden = !!notes.size;
}

$('newFolder').onclick = () => {
  const name = prompt('Folder name', 'New folder');
  if (name === null || !name.trim()) return;
  const fid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  layout.folders[fid] = { name: name.trim(), open: true, notes: [] };
  layout.order.unshift(folderKey(fid));
  render();
  save();
};

function renameFolder(fid: string) {
  const f = layout.folders[fid],
    name = prompt('Folder name', f.name);
  if (name === null || !name.trim()) return;
  f.name = name.trim();
  render();
  save();
}

function removeFolder(fid: string) {
  const f = layout.folders[fid];
  if (
    f.notes.length &&
    !confirm(`Delete the folder “${f.name}”? Its ${plural(f.notes.length, 'note')} move out of it; none are deleted.`)
  )
    return;
  const at = layout.order.indexOf(folderKey(fid));
  layout.order.splice(at, 1, ...f.notes);
  delete layout.folders[fid];
  render();
  save();
}

// ---- Drag to reorder, by the grip on each row. Pointer events, so it works with touch too.
// A drop is { into: folder id or '' for the top level, ref: the entry it goes next to, after }. A note dropped on
// the middle of a folder row goes to the end of that folder.
let drag: {
  li: HTMLElement;
  kind: string;
  id: string;
  y0: number;
  scroll0: number;
  rows: HTMLElement[];
  drop: Drop | null;
} | null = null;
function startDrag(e: PointerEvent, li: HTMLElement, kind: string, id: string) {
  if (e.button > 0) return;
  e.preventDefault();
  const rows = [...$('list').querySelectorAll<HTMLElement>('.row')].filter(r => !li.contains(r));
  drag = { li, kind, id, y0: e.clientY, scroll0: scrollY, rows, drop: null };
  li.classList.add('lifted');
  document.body.classList.add('dragging');
  const grip = e.currentTarget as HTMLElement;
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = moveDrag;
  grip.onpointerup = grip.onpointercancel = endDrag;
}

// Runs only during a drag.
function findDrop(y: number): Drop | null {
  const { rows, kind } = drag!;
  const r = rows.find(x => x.getBoundingClientRect().bottom > y) || rows[rows.length - 1];
  if (!r) return null;
  const box = r.getBoundingClientRect(),
    below = y > box.top + box.height / 2;
  if (r.classList.contains('fhead')) {
    const fid = r.dataset.folder!,
      f = layout.folders[fid],
      edge = box.height * 0.3;
    if (kind === 'folder') return { into: '', ref: folderKey(fid), after: below, line: below ? r.parentElement : r };
    if (y < box.top + edge) return { into: '', ref: folderKey(fid), after: false, line: r };
    const inside = f.notes.filter(n => n !== drag!.id);
    if (y > box.bottom - edge && f.open && inside.length)
      return {
        into: fid,
        ref: inside[0],
        after: false,
        line: drag!.rows.find(x => x.dataset.id === inside[0]),
        indent: true,
      };
    if (y > box.bottom - edge && !f.open) return { into: '', ref: folderKey(fid), after: true, line: r.parentElement };
    return { into: fid, ref: null, after: true, onto: r };
  }
  const parent = r.dataset.parent;
  if (kind === 'folder' && parent) {
    const head = r.closest('.folder');
    return { into: '', ref: folderKey(parent), after: true, line: head };
  }
  return { into: parent!, ref: r.dataset.id!, after: below, line: r, indent: !!parent };
}

function moveDrag(e: PointerEvent) {
  if (!drag) return;
  if (e.clientY < 70) scrollBy(0, -14);
  else if (e.clientY > innerHeight - 70) scrollBy(0, 14);
  drag.li.style.transform = `translateY(${e.clientY - drag.y0 + scrollY - drag.scroll0}px)`;
  drag.drop = findDrop(e.clientY);
  const d = drag.drop,
    mark = $('mark'),
    list = $('list').getBoundingClientRect();
  for (const x of document.querySelectorAll('.into')) x.classList.remove('into');
  mark.style.display = 'none';
  if (!d) return;
  if (d.onto) return d.onto.classList.add('into');
  const box = d.line!.getBoundingClientRect(),
    at = d.after ? box.bottom + 1 : box.top - 3;
  Object.assign(mark.style, { display: 'block', top: `${at - list.top}px`, left: d.indent ? '2.1rem' : '0' });
}

function endDrag(e: PointerEvent) {
  if (!drag) return;
  const { li, kind, id, drop } = drag;
  const grip = e.currentTarget as HTMLElement;
  grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
  drag = null;
  li.classList.remove('lifted');
  li.style.transform = '';
  document.body.classList.remove('dragging');
  $('mark').style.display = 'none';
  for (const x of document.querySelectorAll('.into')) x.classList.remove('into');
  if (!drop || e.type === 'pointercancel') return;
  const key = kind === 'folder' ? folderKey(id) : id;
  const lists = [layout.order, ...Object.values(layout.folders).map(f => f.notes)];
  for (const l of lists) {
    const i = l.indexOf(key);
    if (i >= 0) l.splice(i, 1);
  }
  const target = drop.into ? layout.folders[drop.into].notes : layout.order;
  let at = drop.ref === null ? target.length : target.indexOf(drop.ref);
  if (at < 0) at = target.length;
  else if (drop.ref !== null && drop.after) at++;
  target.splice(at, 0, key);
  if (drop.into) layout.folders[drop.into].open = true;
  render();
  save();
}

async function rename(row: NoteRow) {
  const title = prompt('New name for this note. Uploading the file again keeps it.', row.title);
  if (title === null || !title.trim() || title.trim() === row.title) return;
  const res = await fetch(`/api/notes/${row.id}`, {
    method: 'PATCH',
    headers: { 'X-Concepts-Action': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  let body: { error?: string; title?: string } = {};
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) return say(body.error || 'That note couldn’t be renamed. Try again.', true);
  say(`Renamed to ${body.title}.`);
  refresh();
}

async function remove(row: NoteRow) {
  if (
    !confirm(`Delete “${row.title}” from the viewer? Links to it will stop working. Your Concepts file isn’t touched.`)
  )
    return;
  const res = await fetch(`/api/notes/${row.id}`, { method: 'DELETE', headers: { 'X-Concepts-Action': '1' } });
  if (!res.ok) return say('That note couldn’t be deleted. Try again.', true);
  say(`Deleted ${row.title}.`);
  notes.delete(row.id);
  normalize();
  await save();
  refresh();
}

function send(file: File, onprogress: (fraction: number) => void) {
  return new Promise<{ url?: string; error?: string }>(resolve => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/notes');
    xhr.setRequestHeader('X-Concepts-Action', '1');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onprogress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: { url?: string; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      resolve(xhr.status === 201 ? { url: body.url } : { error: body.error || 'The upload failed.' });
    };
    xhr.onerror = () => resolve({ error: 'The upload failed. Check that Tailscale is connected.' });
    xhr.send(file);
  });
}

// One at a time: the server builds notes one by one anyway, and a long batch shows steady progress.
async function upload(files: FileList | File[]) {
  files = [...files];
  if (!files.length) return;
  const button = $<HTMLButtonElement>('drop'),
    label = $('label'),
    original = label.textContent,
    failed: string[] = [];
  let last: { url?: string; error?: string } | undefined;
  button.disabled = true;
  say('');
  for (const [i, file] of files.entries()) {
    const prefix = files.length > 1 ? `${i + 1} of ${files.length} · ${file.name} · ` : '';
    label.textContent = `${prefix}Uploading…`;
    last = await send(file, f => {
      label.textContent = f < 1 ? `${prefix}Uploading… ${Math.round(f * 100)}%` : `${prefix}Reading your strokes…`;
    });
    if (last.error) failed.push(`${file.name}: ${last.error}`);
  }
  // At least one file was sent.
  if (files.length === 1 && last!.url) return location.assign(last!.url);
  button.disabled = false;
  label.textContent = original;
  $<HTMLInputElement>('file').value = '';
  const ok = files.length - failed.length;
  if (failed.length)
    say(
      `${ok ? `Added ${plural(ok, 'note')}. ` : ''}${plural(failed.length, 'file')} failed. ${failed.join(' ')}`,
      true,
    );
  else say(`Added ${plural(ok, 'note')}.`);
  refresh();
}

$('drop').onclick = () => $('file').click();
$('file').onchange = e => upload((e.target as HTMLInputElement).files!);
addEventListener('dragover', e => {
  e.preventDefault();
  document.body.classList.add('over');
});
addEventListener('dragleave', e => {
  if (!e.relatedTarget) document.body.classList.remove('over');
});
addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove('over');
  upload(e.dataTransfer!.files);
});
refresh();
