import { Ellipsis, Folder, GripVertical, Pencil, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { type Drop, startDrag } from './gallery-drag';
import { type Library, rememberFolder } from './library';

function Preview({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <>Preview unavailable</>
  ) : (
    <img draggable={false} alt="" loading="lazy" src={url + 'preview.png'} onError={() => setFailed(true)} />
  );
}

export function GalleryCard({
  entry,
  library,
  folder,
  search,
  rename,
  remove,
  move,
}: {
  entry: string;
  library: Library;
  folder: string;
  search: boolean;
  rename: () => void;
  remove: () => void;
  move: (key: string, drop: Drop) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { notes, layout } = library;
  const note = notes.get(entry);
  const id = note ? entry : entry.slice(2);
  const group = layout.folders[id];
  const name = note ? note.title : group.name;
  const url = note ? '/n/' + id + '/' : '#' + id;
  const parent = search ? Object.keys(layout.folders).find(k => layout.folders[k].notes.includes(id)) || '' : folder;
  const count = group?.notes.length;
  const description = note
    ? new Date(note.uploaded * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
    : count + ' drawing' + (count === 1 ? '' : 's');
  const touch = matchMedia('(pointer:coarse)').matches;
  const drag = (event: React.PointerEvent<HTMLElement>) => startDrag(event, entry, move);
  const [expanded, setExpanded] = useState(false);
  // Measure after the folder choices mount so the last action stays reachable.
  useLayoutEffect(() => {
    if (!expanded) return;
    const panel = menu.current!,
      rect = more.current!.getBoundingClientRect();
    panel.style.left = Math.max(4, rect.right - panel.offsetWidth) + 'px';
    panel.style.top = Math.max(4, Math.min(rect.bottom, innerHeight - panel.offsetHeight - 6)) + 'px';
  }, [expanded]);
  return (
    <li
      className={'row note' + (note ? '' : ' folder')}
      data-id={note?.id}
      data-folder={note ? undefined : id}
      data-parent={parent}
      onContextMenu={event => {
        if (!menu.current?.contains(event.target as Node)) {
          event.preventDefault();
          menu.current?.showPopover();
        }
      }}
    >
      <a
        href={url}
        title={note ? name + ' · ' + note.stats.strokes + ' imported strokes · ' + note.stats.images + ' images' : name}
        onClick={() => {
          if (note) rememberFolder(url, folder);
        }}
      >
        <span className="paper">{note ? <Preview url={url} /> : <Folder className="ficon" />}</span>
        <span className="name">{name}</span>
        <span className="meta">{description}</span>
        {search && parent && <small>{layout.folders[parent].name}</small>}
      </a>
      {!touch && !search && (
        <span className="grip" title="Drag to move" onPointerDown={drag}>
          <GripVertical />
        </span>
      )}
      <button
        type="button"
        className="more"
        ref={more}
        popoverTarget={menuId}
        aria-label={'Actions for ' + name}
        style={{ touchAction: touch ? 'none' : undefined }}
        onPointerDown={touch && !search ? drag : undefined}
      >
        <Ellipsis />
      </button>
      <div
        id={menuId}
        ref={menu}
        className="actions"
        popover="auto"
        onToggle={event => setExpanded(event.currentTarget.matches(':popover-open'))}
      >
        <button
          type="button"
          onClick={() => {
            menu.current?.hidePopover();
            more.current?.focus();
            rename();
          }}
        >
          <Pencil />
          Rename
        </button>
        {note && expanded && Object.keys(layout.folders).length > 0 && (
          <select
            aria-label="Move to folder"
            defaultValue="-"
            onChange={event => {
              menu.current?.hidePopover();
              move(entry, { into: event.target.value, ref: null, after: true });
            }}
          >
            <option value="-" disabled>
              Move to…
            </option>
            {parent && <option value="">My library</option>}
            {Object.entries(layout.folders).map(
              ([fid, f]) =>
                fid !== parent && (
                  <option key={fid} value={fid}>
                    {f.name}
                  </option>
                ),
            )}
          </select>
        )}
        <button
          type="button"
          className="del"
          onClick={() => {
            menu.current?.hidePopover();
            remove();
          }}
        >
          <Trash2 />
          Delete
        </button>
      </div>
    </li>
  );
}
