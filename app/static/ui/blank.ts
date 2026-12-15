import { headers } from './library';

export async function createDrawing(title: string): Promise<string> {
  const response = await fetch('/api/notes/blank', { method: 'POST', headers, body: JSON.stringify({ title }) }).catch(
    () => null,
  );
  const body: { url?: string; error?: string } = await response?.json().catch(() => null);
  if (response?.status === 201 && body?.url) return body.url;
  throw Error(body?.error || 'The drawing couldn’t be created. Check your connection and try again.');
}
