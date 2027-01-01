import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Page } from './ui/page';
import { Button } from './ui/shadcn/button';

interface Archived {
  id: string;
  title: string;
  uploaded: number;
}

function Archive() {
  const [notes, setNotes] = useState<Archived[]>([]);
  const [status, setStatus] = useState('Loading…');
  useEffect(() => {
    async function load() {
      const response = await fetch('/api/archive');
      if (!response.ok) throw Error();
      const found: Archived[] = await response.json();
      setNotes(found);
      setStatus(found.length ? '' : 'No drawings have been replaced yet.');
    }
    load().catch(() => setStatus('Could not load the archive. Reload to try again.'));
  }, []);
  return (
    <Page
      links={
        <Button asChild variant="ghost" className="-mr-[10px]">
          <a href="/">← My library</a>
        </Button>
      }
    >
      <h1>Note archive</h1>
      <p>When you replace a drawing, its previous version and edits stay here for viewing.</p>
      <p id="msg" role="status">
        {status}
      </p>
      <ul id="list">
        {notes.map(note => {
          const archived = new Date(note.uploaded * 1000);
          return (
            <li className="row" key={note.id}>
              <a href={'/archive/' + note.id + '/'}>
                <span className="name">{note.title}</span>
                <time className="meta" dateTime={archived.toISOString()}>
                  {archived.toLocaleString()}
                </time>
              </a>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}

createRoot(document.getElementById('root')!).render(<Archive />);
