// The notes list's New drawing button: an empty, named drawing that opens straight away.
const button = document.getElementById('newDrawing') as HTMLButtonElement,
  msg = document.getElementById('msg') as HTMLElement;

button.onclick = async () => {
  const title = prompt('Name for the new drawing', 'Untitled drawing');
  if (title === null || !title.trim()) return;
  button.disabled = true;
  const response = await fetch('/api/notes/blank', {
    method: 'POST',
    headers: { 'X-Concepts-Action': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  }).catch(() => null);
  let body: { url?: string; error?: string } = {};
  try {
    body = (await response?.json()) ?? {};
  } catch {}
  if (response?.status === 201 && body.url) return location.assign(body.url);
  button.disabled = false;
  msg.textContent = body.error || 'The drawing couldn’t be created. Check your connection and try again.';
  msg.classList.add('err');
};
