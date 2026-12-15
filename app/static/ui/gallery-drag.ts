// Where a dragged row would land. line is the row the drop marker sits against.
export interface Drop {
  into: string;
  ref: string | null;
  after: boolean;
  line?: Element | null;
  onto?: HTMLElement;
}

const $ = (id: string) => document.getElementById(id)!;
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
  place: (key: string, drop: Drop) => void;
} | null = null;
export function startDrag(e: React.PointerEvent<HTMLElement>, key: string, place: (key: string, drop: Drop) => void) {
  const li = e.currentTarget.closest('li')!;
  const kind = key.startsWith('f:') ? 'folder' : 'note',
    id = kind === 'folder' ? key.slice(2) : key;
  if (e.button > 0 || drag) return;
  if ((e.currentTarget as HTMLElement).classList.contains('grip')) e.preventDefault();
  const rows = [...$('list').querySelectorAll<HTMLElement>('.row')].filter(r => !li.contains(r));
  drag = { place, li, kind, id, x0: e.clientX, y0: e.clientY, scroll0: scrollY, rows, drop: null };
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
    ref: folder ? 'f:' + folder : r.dataset.id!,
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
  const { li, kind, id, drop, place } = drag;
  const grip = e.currentTarget as HTMLElement;
  grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
  drag = null;
  li.classList.remove('lifted');
  li.style.transform = '';
  document.body.classList.remove('dragging');
  $('mark').style.display = 'none';
  for (const x of document.querySelectorAll('.into')) x.classList.remove('into');
  if (!drop || e.type === 'pointercancel') return;
  const key = kind === 'folder' ? 'f:' + id : id;
  place(key, drop);
}
