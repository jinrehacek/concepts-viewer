import { Ellipsis, Folder, FolderInput, GripVertical, Pencil, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { type Drop, startDrag } from './gallery-drag';
import { type Library, rememberFolder } from './library';
import { Button, buttonVariants } from './shadcn/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from './shadcn/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './shadcn/dropdown-menu';
import { Tip } from './tip';

const plural = (count: number, noun: string) => count + ' ' + noun + (count === 1 ? '' : 's');

function Preview({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <>Preview unavailable</>
  ) : (
    <img draggable={false} alt="" loading="lazy" src={url + 'preview.png'} onError={() => setFailed(true)} />
  );
}

// The ⋯ button and a right-click open the same actions, each in its own kind of menu.
const dropdown = {
  Item: DropdownMenuItem,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};
const context = {
  Item: ContextMenuItem,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};
const menuWidth = 'w-[230px] max-[541px]:w-[160px]';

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
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Rename and Delete open a dialog. It waits until the menu has closed, so the two don't fight over focus.
  const next = useRef<() => void>(undefined);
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
    : plural(count, 'drawing');
  const touch = matchMedia('(pointer:coarse)').matches;
  const drag = (event: React.PointerEvent<HTMLElement>) => startDrag(event, entry, move);
  const contents =
    note &&
    [
      note.stats.strokes && plural(note.stats.strokes, 'imported stroke'),
      note.stats.images && plural(note.stats.images, 'image'),
    ]
      .filter(Boolean)
      .join(' · ');
  const link = (
    <a
      href={url}
      onClick={() => {
        if (note) rememberFolder(url, folder);
      }}
    >
      <span className="paper">{note ? <Preview url={url} /> : <Folder className="ficon" />}</span>
      <span className="name">{name}</span>
      <span className="meta">{description}</span>
      {search && parent && <small>{layout.folders[parent].name}</small>}
    </a>
  );
  function closed(event: Event) {
    const run = next.current;
    if (!run) return;
    next.current = undefined;
    event.preventDefault();
    more.current?.focus();
    run();
  }
  const actions = (Menu: typeof dropdown | typeof context) => (
    <>
      <Menu.Item
        onSelect={() => {
          next.current = rename;
        }}
      >
        <Pencil />
        Rename
      </Menu.Item>
      {note && Object.keys(layout.folders).length > 0 && (
        <Menu.Sub>
          <Menu.SubTrigger>
            <FolderInput />
            Move to…
          </Menu.SubTrigger>
          <Menu.SubContent>
            {parent && (
              <Menu.Item onSelect={() => move(entry, { into: '', ref: null, after: true })}>My library</Menu.Item>
            )}
            {Object.entries(layout.folders).map(
              ([fid, f]) =>
                fid !== parent && (
                  <Menu.Item key={fid} onSelect={() => move(entry, { into: fid, ref: null, after: true })}>
                    <span className="truncate">{f.name}</span>
                  </Menu.Item>
                ),
            )}
          </Menu.SubContent>
        </Menu.Sub>
      )}
      <Menu.Item
        variant="destructive"
        onSelect={() => {
          next.current = remove;
        }}
      >
        <Trash2 />
        Delete
      </Menu.Item>
    </>
  );
  return (
    <ContextMenu modal={false}>
      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        <ContextMenuTrigger asChild>
          <li
            className={'row note' + (note ? '' : ' folder')}
            data-id={note?.id}
            data-folder={note ? undefined : id}
            data-parent={parent}
          >
            {contents ? (
              <Tip label={contents} delay={800}>
                {link}
              </Tip>
            ) : (
              link
            )}
            {!touch && !search && (
              <Tip label="Drag to move">
                <span
                  className={buttonVariants({ variant: 'overlay', size: 'overlay', className: 'grip cursor-grab' })}
                  onPointerDown={drag}
                >
                  <GripVertical />
                </span>
              </Tip>
            )}
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="overlay"
                size="overlay"
                className="more"
                ref={more}
                aria-label={'Actions for ' + name}
                style={{ touchAction: touch ? 'none' : undefined }}
                onPointerDown={event => {
                  // Radix opens the menu on press. On a touch screen a press can start a drag, so open it on click.
                  event.preventDefault();
                  if (touch && !search) drag(event);
                }}
                onClick={() => setOpen(!open)}
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
          </li>
        </ContextMenuTrigger>
        <DropdownMenuContent
          align="end"
          className={menuWidth}
          onInteractOutside={event => {
            // The button's own click closes the menu. Closing it here too would make that click open it again.
            if (more.current?.contains(event.target as Node)) event.preventDefault();
          }}
          onCloseAutoFocus={closed}
        >
          {actions(dropdown)}
        </DropdownMenuContent>
        <ContextMenuContent className={menuWidth} onCloseAutoFocus={closed}>
          {actions(context)}
        </ContextMenuContent>
      </DropdownMenu>
    </ContextMenu>
  );
}
