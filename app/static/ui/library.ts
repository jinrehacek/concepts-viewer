// A note as /api/notes lists it.
export interface NoteRow {
  id: string;
  title: string;
  uploaded: number;
  stats: { strokes: number; images: number };
}
export interface Folder {
  name: string;
  open: boolean;
  notes: string[];
}

export interface Layout {
  order: string[];
  folders: Record<string, Folder>;
}
export interface Library {
  notes: Map<string, NoteRow>;
  layout: Layout;
}
export const headers = { 'X-Concepts-Action': '1', 'Content-Type': 'application/json' };
const folderKey = (id: string) => 'f:' + id;
export async function readLibrary(): Promise<Library> {
  const [res, lib] = await Promise.all([fetch('/api/notes'), fetch('/api/library')]);
  if (!res.ok || !lib.ok) throw Error('The library could not be loaded.');
  const notes = new Map<string, NoteRow>(((await res.json()) as NoteRow[]).map(row => [row.id, row]));
  const layout: Layout = await lib.json();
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

  return { notes, layout };
}
export async function saveLayout(layout: Layout) {
  const response = await fetch('/api/library', { method: 'PUT', headers, body: JSON.stringify(layout) }).catch(
    () => null,
  );
  if (!response?.ok) throw Error('Couldn’t save the library. Check your connection and try again.');
}
export function rememberFolder(path: string, folder: string) {
  try {
    sessionStorage.setItem('library-return', path + '#' + folder);
  } catch {}
}

export function place(layout: Layout, key: string, drop: import('./gallery-drag').Drop) {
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
}

export function send(file: File, onprogress: (fraction: number) => void) {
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
