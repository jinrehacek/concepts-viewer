import { Archive, ArrowLeft, FilePlus, FolderPlus, Palette, Search, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createDrawing } from './ui/blank';
import { GalleryCard } from './ui/gallery-card';
import type { Drop } from './ui/gallery-drag';
import { headers, type Layout, type Library, place, readLibrary, rememberFolder, saveLayout, send } from './ui/library';
import { NameDialog, type Naming } from './ui/name-dialog';
import { Page } from './ui/page';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from './ui/shadcn/alert-dialog';
import { Button } from './ui/shadcn/button';
import { Tip } from './ui/tip';

// The server fills these in from HOME_LINK and SHOW_PALETTE.
const root = document.getElementById('root')!;
const { homeLink, palette } = root.dataset;

function Gallery() {
  const [library, setLibrary] = useState<Library>();
  const [folderId, setFolderId] = useState(location.hash.slice(1));
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const [naming, setNaming] = useState<Naming>();
  const [deleting, setDeleting] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  function ask(request: Naming) {
    opener.current = document.activeElement as HTMLElement;
    setNaming(request);
  }
  function close() {
    setNaming(undefined);
    setDeleting(undefined);
    requestAnimationFrame(() => opener.current?.focus());
  }
  // Serialize reads and writes, including imports. A failed save leaves the last good layout for the next action.
  const pending = useRef<Promise<Library | undefined>>(Promise.resolve(undefined));
  const update = useCallback((change?: (layout: Layout) => void, reload = false) => {
    const previous = pending.current;
    const next = previous.then(async saved => {
      const current = reload || !saved ? await readLibrary() : saved;
      if (!change) return current;
      const layout = structuredClone(current.layout);
      change(layout);
      await saveLayout(layout);
      return { ...current, layout };
    });
    pending.current = next.catch(() => previous);
    return next.then(setLibrary);
  }, []);
  const refresh = useCallback(async () => {
    try {
      await update(undefined, true);
    } catch {
      setMessage('Couldn’t load the library. Check your connection and reload.');
    }
  }, [update]);
  useEffect(() => {
    void refresh();
    function navigate() {
      setFolderId(location.hash.slice(1));
      setQuery('');
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, [refresh]);
  const folder = library && Object.hasOwn(library.layout.folders, folderId) ? folderId : '';
  const current = library?.layout.folders[folder];
  const term = query.trim().toLowerCase();
  const entries = library
    ? term
      ? [...library.notes.values()].filter(n => n.title.toLowerCase().includes(term)).map(n => n.id)
      : (current?.notes ?? library.layout.order)
    : [];

  function move(key: string, drop: Drop) {
    update(layout => place(layout, key, drop)).catch(error => setMessage(error.message));
  }
  async function fileNew(urls: string[]) {
    if (!folder || !library) return;
    const ids = urls.map(url => url.split('/')[2]).filter(id => !library.notes.has(id));
    if (!ids.length) return;
    // A batch can take minutes. Keep moves made while the server was importing it.
    await update(layout => {
      if (!layout.folders[folder]) throw Error('Folder no longer exists.');
      for (const id of new Set(ids)) {
        if (!layout.order.includes(id)) continue;
        place(layout, id, { into: folder, ref: layout.folders[folder].notes[0] ?? null, after: false });
      }
    }, true);
  }
  function open(url: string) {
    rememberFolder(url, folder);
    location.assign(url);
  }
  function blank() {
    ask({
      kind: 'drawing',
      submit: async title => {
        const url = await createDrawing(title);
        try {
          await fileNew([url]);
        } catch {
          await refresh();
          setMessage('The new drawing was saved in My library. It couldn’t be moved to this folder.');
          return;
        }
        open(url);
      },
    });
  }
  function newFolder() {
    ask({
      kind: 'folder',
      submit: async name => {
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        await update(layout => {
          layout.folders[id] = { name, open: true, notes: [] };
          layout.order.unshift('f:' + id);
        });
        setQuery('');
      },
    });
  }
  function rename(key: string) {
    if (!library) return;
    const note = library.notes.get(key),
      id = key.slice(2);
    if (!note) {
      ask({
        kind: 'folder',
        initial: library.layout.folders[id].name,
        submit: name =>
          update(layout => {
            layout.folders[id].name = name;
          }),
      });
      return;
    }
    ask({
      kind: 'drawing',
      initial: note.title,
      submit: async title => {
        const response = await fetch('/api/notes/' + key, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ title }),
        });
        if (!response.ok) throw Error('Couldn’t rename this drawing. Try again.');
        await refresh();
      },
    });
  }
  async function remove(key: string) {
    if (!library) return;
    if (!library.notes.has(key)) {
      const id = key.slice(2);
      await update(layout => {
        if (!layout.folders[id]) return;
        layout.order.splice(layout.order.indexOf(key), 1, ...layout.folders[id].notes);
        delete layout.folders[id];
      });
      return;
    }
    const response = await fetch('/api/notes/' + key, { method: 'DELETE', headers });
    if (!response.ok) throw Error('Couldn’t delete this drawing. Try again.');
    // readLibrary removes deleted drawings from the stored order and folders.
    await update(() => {}, true);
  }
  function confirmRemove(key: string) {
    // An empty folder has nothing to lose.
    if (!library?.notes.has(key) && !library?.layout.folders[key.slice(2)]?.notes.length) return void removeNow(key);
    opener.current = document.activeElement as HTMLElement;
    setDeleting(key);
  }
  function removeNow(key: string) {
    remove(key).catch(error => setMessage(error.message));
  }
  async function upload(files: File[]) {
    if (!files.length || progress || !library) return;
    setProgress('Uploading…');
    setMessage('');
    const urls: string[] = [],
      failed: string[] = [];
    try {
      for (const [i, item] of files.entries()) {
        const prefix = files.length > 1 ? i + 1 + '/' + files.length + ' · ' : '';
        const result = await send(item, f => setProgress(prefix + (f < 1 ? Math.round(f * 100) + '%' : 'Reading…')));
        if (result.url) urls.push(result.url);
        else failed.push(item.name + ': ' + (result.error || 'Upload failed.'));
      }
      await fileNew(urls);
      if (files.length === 1 && urls[0]) return open(urls[0]);
      setMessage(failed.join(' '));
    } catch {
      setMessage('Uploaded drawings are in My library. They couldn’t be moved into this folder.');
    } finally {
      setProgress('');
      if (file.current) file.current.value = '';
    }
    await refresh();
  }
  useEffect(() => {
    function over(event: DragEvent) {
      event.preventDefault();
      document.body.classList.add('over');
    }
    function leave(event: DragEvent) {
      if (!event.relatedTarget) document.body.classList.remove('over');
    }
    function drop(event: DragEvent) {
      event.preventDefault();
      document.body.classList.remove('over');
      void upload(Array.from(event.dataTransfer?.files ?? []));
    }
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  });
  const doomed = deleting && library ? library.notes.get(deleting) : undefined;
  const doomedName = doomed?.title ?? (deleting ? library?.layout.folders[deleting.slice(2)]?.name : undefined);
  return (
    <Page
      links={
        <nav className="links -mr-[10px]">
          <Tip label="Archive">
            <Button asChild variant="ghost">
              <a href="/archive/" aria-label="Archive">
                <Archive />
              </a>
            </Button>
          </Tip>
          {palette && (
            <Tip label="Colour palette">
              <Button asChild variant="ghost">
                <a href="/palette.png" target="_blank" rel="noopener" aria-label="Colour palette">
                  <Palette />
                </a>
              </Button>
            </Tip>
          )}
        </nav>
      }
    >
      {current && (
        <a id="back" className="inline-flex items-center gap-[6px]" href="/#">
          <ArrowLeft />
          My library
        </a>
      )}
      <section>
        <h1>{current?.name ?? 'My library'}</h1>
        <label className="search">
          <Search />
          <input
            ref={search}
            id="search"
            type="search"
            aria-label="Find a drawing"
            placeholder="Find a drawing"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
        <div className="tools">
          <Tip label="Upload">
            <Button
              disabled={!library || !!progress}
              id="drop"
              type="button"
              variant="outline"
              size="icon"
              className="in-[.over]:border-[#e4a494] in-[.over]:bg-[#ffe9df]"
              aria-label={progress || 'Upload'}
              onClick={() => file.current?.click()}
            >
              <Upload />
              {progress && <span id="label">{progress}</span>}
            </Button>
          </Tip>
          <Tip label="Blank canvas">
            <Button
              disabled={!library}
              id="newDrawing"
              type="button"
              variant="outline"
              size="icon"
              aria-label="Blank canvas"
              onClick={blank}
            >
              <FilePlus />
            </Button>
          </Tip>
          {!current && (
            <Tip label="New folder">
              <Button
                disabled={!library}
                id="newFolder"
                type="button"
                variant="outline"
                size="icon"
                aria-label="New folder"
                onClick={newFolder}
              >
                <FolderPlus />
              </Button>
            </Tip>
          )}
        </div>
      </section>
      {/* Android greys out .concepts files when given an accept filter. */}
      <input
        id="file"
        ref={file}
        type="file"
        multiple
        hidden
        onChange={e => upload(Array.from(e.target.files ?? []))}
      />
      <p id="msg" role="status" className="err">
        {message}
      </p>
      {library && (
        <ul className="gallery" id="list">
          {entries.map(key => (
            <GalleryCard
              key={key}
              entry={key}
              library={library}
              folder={folder}
              search={!!term}
              move={move}
              rename={() => rename(key)}
              remove={() => confirmRemove(key)}
            />
          ))}
          <li id="mark" aria-hidden="true" />
        </ul>
      )}
      {library &&
        !entries.length &&
        (term ? (
          <p>
            No drawings match.{' '}
            <Button
              id="clear"
              type="button"
              variant="ghost"
              className="text-primary"
              onClick={() => {
                setQuery('');
                search.current?.focus();
              }}
            >
              Clear search
            </Button>
          </p>
        ) : (
          <p>Start a blank canvas or drop .concepts files here to upload them to this server.</p>
        ))}
      {naming && <NameDialog request={naming} close={close} />}
      {deleting && (
        <AlertDialog open onOpenChange={open => !open && close()}>
          <AlertDialogContent>
            <AlertDialogTitle>Delete “{doomedName}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {doomed
                ? 'Links to it will stop working. Your Concepts file isn’t touched.'
                : 'Its drawings will move to My library.'}
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => removeNow(deleting)}>Delete</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {homeLink && (
        <footer>
          <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M3 16Q9.5 8.5 16 8.5T29 16Q22.5 23.5 16 23.5T3 16Z" strokeWidth="2.4" />
            <circle cx="16" cy="16" r="3.3" fill="currentColor" stroke="none" />
          </svg>
          <a href={homeLink}>{homeLink.replace(/^https?:\/\/|\/$/g, '')}</a>
        </footer>
      )}
    </Page>
  );
}
createRoot(root).render(<Gallery />);
