const status = document.getElementById('msg')!;
const list = document.getElementById('list')!;
try {
  const response = await fetch('/api/archive');
  if (!response.ok) throw new Error();
  const notes: { id: string; title: string; uploaded: number }[] = await response.json();
  status.textContent = notes.length ? '' : 'No drawings have been replaced yet.';
  for (const note of notes) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    const title = document.createElement('span');
    const date = document.createElement('time');
    row.className = 'row';
    link.href = '/archive/' + note.id + '/';
    title.className = 'name';
    title.textContent = note.title;
    date.className = 'meta';
    const archived = new Date(note.uploaded * 1000);
    date.dateTime = archived.toISOString();
    date.textContent = archived.toLocaleString();
    link.append(title, date);
    row.append(link);
    list.append(row);
  }
} catch {
  status.textContent = 'Could not load the archive. Reload to try again.';
}
