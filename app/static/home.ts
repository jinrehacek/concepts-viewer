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
  b.append(title);
  b.onclick = () => {
    b.closest<HTMLElement>('[popover]')?.hidePopover();
    fn();
  };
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

const search = $<HTMLInputElement>('search');
const query = () => search.value.trim().toLowerCase();
search.oninput = render;
$('clear').onclick = () => {
  search.value = '';
  render();
  search.focus();
};

// Only file new drawings. A re-upload keeps its existing place.
export async function fileNewDrawing(url: string, folder: string) {
  const id = url.split('/')[2];
  if (!layout.folders[folder] || notes.has(id)) return;
  if (!layout.folders[folder].notes.includes(id)) layout.folders[folder].notes.unshift(id);
  await save();
}

function actions(row: HTMLElement, title: string, ...items: HTMLElement[]) {
  const more = el(
    'button',
    'more',
    '<svg viewBox="0 0 20 20" aria-hidden="true"><path stroke-width="3" d="M4 10h.01M10 10h.01M16 10h.01"/></svg>',
  );
  more.setAttribute('aria-label', 'Actions for ' + title);
  const menu = el('div', 'actions');
  menu.popover = 'auto';
  menu.append(...items);
  more.popoverTargetElement = menu;
  // Touch combines the drag handle and menu to leave the preview unobstructed.
  const grip = row.querySelector<HTMLElement>('.grip')!;
  if (!grip.hidden && matchMedia('(pointer:coarse)').matches) {
    more.title = 'Tap for actions or drag to move';
    more.onpointerdown = grip.onpointerdown;
    more.style.touchAction = 'none';
    grip.hidden = true;
  }
  menu.ontoggle = () => {
    if (!menu.matches(':popover-open')) return;
    const rect = more.getBoundingClientRect();
    menu.style.left = Math.max(4, rect.right - menu.offsetWidth) + 'px';
    menu.style.top = Math.max(4, Math.min(rect.bottom, innerHeight - menu.offsetHeight - 6)) + 'px';
  };
  row.oncontextmenu = event => {
    if (menu.contains(event.target as Node)) return;
    event.preventDefault();
    menu.showPopover();
  };
  row.append(more, menu);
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
  a.onclick = () => rememberFolder(a.pathname);
  name.textContent = row.title;
  const paper = el('span', 'paper'),
    img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.onerror = () => {
    paper.textContent = 'Preview unavailable';
  };
  img.draggable = false;
  img.src = a.href + 'preview.png';
  paper.append(img);
  meta.textContent = new Date(row.uploaded * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  a.title = [row.title, plural(row.stats.strokes, 'imported stroke'), plural(row.stats.images, 'image')].join(' · ');
  a.append(paper, name, meta);
  if (query() && parent) a.append(Object.assign(el('small'), { textContent: layout.folders[parent].name }));
  grip.title = 'Drag to move';
  grip.hidden = !!query();
  grip.onpointerdown = e => startDrag(e, li, 'note', row.id);
  li.append(a, grip);
  const move = el('select');
  move.setAttribute('aria-label', 'Move to folder');
  move.add(new Option('Move to…', '', true, true));
  move.options[0].disabled = true;
  if (parent) move.add(new Option('My library', ''));
  for (const [id, f] of Object.entries(layout.folders)) if (id !== parent) move.add(new Option(f.name, id));
  move.hidden = move.length === 1;
  move.onchange = () => place(row.id, { into: move.value, ref: null, after: true });
  actions(
    li,
    row.title,
    action('ren', 'Rename', 'Rename ' + row.title, ICON.ren, () => rename(row)),
    move,
    action('del', 'Delete', 'Delete ' + row.title, ICON.del, () => remove(row)),
  );
  return li;
}

function folderItem(fid: string) {
  const f = layout.folders[fid],
    li = el('li', 'row note folder'),
    a = el('a'),
    grip = el('span', 'grip', ICON.grip);
  li.dataset.folder = fid;
  a.href = '#' + fid;
  a.append(
    el('span', 'paper', ICON.folder),
    Object.assign(el('span', 'name'), { textContent: f.name }),
    Object.assign(el('span', 'meta'), { textContent: plural(f.notes.length, 'drawing') }),
  );
  grip.title = 'Drag to move';
  grip.onpointerdown = e => startDrag(e, li, 'folder', fid);
  li.append(a, grip);
  actions(
    li,
    f.name,
    action('ren', 'Rename folder', 'Rename folder ' + f.name, ICON.ren, () => renameFolder(fid)),
    action('del', 'Delete folder', 'Delete folder ' + f.name, ICON.del, () => removeFolder(fid)),
  );
  return li;
}

export function rememberFolder(path: string, folder = currentFolder()) {
  try {
    sessionStorage.setItem('library-return', path + '#' + folder);
  } catch {}
}

export function currentFolder() {
  const id = location.hash.slice(1);
  return Object.hasOwn(layout.folders, id) ? id : '';
}
addEventListener('hashchange', () => {
  search.value = '';
  render();
});

function render() {
  const list = $('list'),
    term = query(),
    id = currentFolder(),
    folder = layout.folders[id];
  $('back').hidden = !folder;
  $('heading').textContent = folder?.name || 'My library';
  $('newFolder').hidden = !!folder;
  const entries = term
    ? [...notes.values()]
        .filter(row => row.title.toLowerCase().includes(term))
        .map(row => {
          const parent = Object.keys(layout.folders).find(key => layout.folders[key].notes.includes(row.id));
          return noteRow(row, parent || null);
        })
    : (folder?.notes ?? layout.order)
        .filter(e => e.startsWith('f:') || notes.has(e))
        .map(e => (e.startsWith('f:') ? folderItem(e.slice(2)) : noteRow(notes.get(e)!, id)));
  list.replaceChildren(...entries, Object.assign(el('div'), { id: 'mark' }));
  list.hidden = !entries.length;
  $('missing').hidden = !term || !!entries.length;
  $('empty').hidden = !!entries.length || !!term;
}

$('newFolder').onclick = () => {
  const name = prompt('Folder name', 'New folder');
  if (name === null || !name.trim()) return;
  const fid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  search.value = '';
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
  x0: number;
  y0: number;
  scroll0: number;
  rows: HTMLElement[];
  drop: Drop | null;
} | null = null;
function startDrag(e: PointerEvent, li: HTMLElement, kind: string, id: string) {
  if (e.button > 0 || drag) return;
  if ((e.currentTarget as HTMLElement).classList.contains('grip')) e.preventDefault();
  const rows = [...$('list').querySelectorAll<HTMLElement>('.row')].filter(r => !li.contains(r));
  drag = { li, kind, id, x0: e.clientX, y0: e.clientY, scroll0: scrollY, rows, drop: null };
  li.classList.add('lifted');
  document.body.classList.add('dragging');
  const grip = e.currentTarget as HTMLElement;
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = moveDrag;
  grip.onpointerup = grip.onpointercancel = endDrag;
}

// Runs only during a drag.
function findDrop(x: number, y: number): Drop | null {
  const { rows, kind } = drag!;
  let r: HTMLElement | undefined,
    nearest = Infinity;
  for (const row of rows) {
    const b = row.getBoundingClientRect();
    const distance = Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom));
    if (distance < nearest) {
      nearest = distance;
      r = row;
    }
  }
  if (!r) return null;
  const box = r.getBoundingClientRect(),
    fraction = (x - box.left) / box.width;
  const folder = r.dataset.folder;
  if (folder && kind === 'note' && fraction > 0.15 && fraction < 0.85)
    return { into: folder, ref: null, after: true, onto: r };
  return {
    into: r.dataset.parent || '',
    ref: folder ? folderKey(folder) : r.dataset.id!,
    after: fraction > 0.5,
    line: r,
  };
}

function moveDrag(e: PointerEvent) {
  if (!drag) return;
  if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6 && !drag.drop) return;
  if (e.clientY < 70) scrollBy(0, -14);
  else if (e.clientY > innerHeight - 70) scrollBy(0, 14);
  drag.li.style.transform = `translate(${e.clientX - drag.x0}px,${e.clientY - drag.y0 + scrollY - drag.scroll0}px)`;
  drag.drop = findDrop(e.clientX, e.clientY);
  const d = drag.drop,
    mark = $('mark'),
    list = $('list').getBoundingClientRect();
  for (const x of document.querySelectorAll('.into')) x.classList.remove('into');
  mark.style.display = 'none';
  if (!d) return;
  if (d.onto) return d.onto.classList.add('into');
  const box = d.line!.getBoundingClientRect();
  Object.assign(mark.style, {
    display: 'block',
    left: (d.after ? box.right + 3 : box.left - 5) - list.left + 'px',
    top: box.top - list.top + 'px',
    width: '2px',
    height: box.height + 'px',
  });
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
  place(key, drop);
}
function place(key: string, drop: Drop) {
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
    xhr.onerror = () => resolve({ error: 'The upload failed. Check your connection.' });
    xhr.send(file);
  });
}

// One at a time: the server builds notes one by one anyway, and a long batch shows steady progress.
async function upload(files: FileList | File[]) {
  const folder = currentFolder();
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
    if (last.url) await fileNewDrawing(last.url, folder);
    if (last.error) failed.push(`${file.name}: ${last.error}`);
  }
  // At least one file was sent.
  if (files.length === 1 && last!.url) {
    rememberFolder(last!.url, folder);
    return location.assign(last!.url);
  }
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
