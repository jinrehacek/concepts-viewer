import { ArrowLeft, FilePlus, FolderPlus, Search, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createDrawing } from './ui/blank';
import { GalleryCard } from './ui/gallery-card';
import type { Drop } from './ui/gallery-drag';
import { headers, type Layout, type Library, place, readLibrary, rememberFolder, saveLayout, send } from './ui/library';
import { NameDialog, type Naming } from './ui/name-dialog';

function Gallery() {
  const [library, setLibrary] = useState<Library>();
  const [folderId, setFolderId] = useState(location.hash.slice(1));
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const [naming, setNaming] = useState<Naming>();
  const file = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  function ask(request: Naming) {
    opener.current = document.activeElement as HTMLElement;
    setNaming(request);
  }
  function close() {
    setNaming(undefined);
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
    const note = library.notes.get(key);
    if (!note) {
      const id = key.slice(2),
        group = library.layout.folders[id];
      if (group.notes.length && !confirm('Delete “' + group.name + '”? Its drawings will move to My library.')) return;
      await update(layout => {
        if (!layout.folders[id]) return;
        layout.order.splice(layout.order.indexOf(key), 1, ...layout.folders[id].notes);
        delete layout.folders[id];
      });
      return;
    }
    if (
      !confirm(
        'Delete “' + note.title + '” from the viewer? Links to it will stop working. Your Concepts file isn’t touched.',
      )
    )
      return;
    const response = await fetch('/api/notes/' + key, { method: 'DELETE', headers });
    if (!response.ok) throw Error('Couldn’t delete this drawing. Try again.');
    // readLibrary removes deleted drawings from the stored order and folders.
    await update(() => {}, true);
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
  return (
    <>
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
          <button
            disabled={!library || !!progress}
            id="drop"
            type="button"
            title="Upload .concepts files to this server"
            aria-label={progress || 'Upload'}
            onClick={() => file.current?.click()}
          >
            <Upload />
            {progress && <span id="label">{progress}</span>}
          </button>
          <button
            disabled={!library}
            id="newDrawing"
            type="button"
            title="Blank canvas"
            aria-label="Blank canvas"
            onClick={blank}
          >
            <FilePlus />
          </button>
          {!current && (
            <button
              disabled={!library}
              id="newFolder"
              type="button"
              title="New folder"
              aria-label="New folder"
              onClick={newFolder}
            >
              <FolderPlus />
            </button>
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
              remove={() => remove(key).catch(error => setMessage(error.message))}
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
            <button
              id="clear"
              type="button"
              onClick={() => {
                setQuery('');
                search.current?.focus();
              }}
            >
              Clear search
            </button>
          </p>
        ) : (
          <p>Start a blank canvas or drop .concepts files here to upload them to this server.</p>
        ))}
      {naming && <NameDialog request={naming} close={close} />}
    </>
  );
}
createRoot(document.getElementById('gallery')!).render(<Gallery />);
