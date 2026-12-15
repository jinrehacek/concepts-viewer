import { FileText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { OPEN_PDF, PDF_PLACED, type PdfPlaced, type PdfTarget, send } from '../bridge';
import { Choice, Sheet, Slider } from './dialog';

// What the server reports for each page: its size in canvas units and, for the first pages, a small picture.
interface PageInfo {
  w: number;
  h: number;
  thumb?: string;
}
type Direction = 'down' | 'right';
const MAX_BYTES = 256 * 2 ** 20;

async function post(url: string, file: File) {
  const response = await fetch(url, { method: 'POST', headers: { 'X-Concepts-Action': '1' }, body: file });
  let body: { error?: string } & Record<string, unknown> = {};
  try {
    body = await response.json();
  } catch {}
  if (!response.ok) throw new Error(body.error || 'That didn’t work. Check your connection and try again.');
  return body;
}

/** Choose a PDF, pick its pages, and place them one after another with room to write between them. */
export function PdfDialog() {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<PdfTarget | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [space, setSpace] = useState(0.75);
  const [direction, setDirection] = useState<Direction>('down');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const show = (event: Event) => {
      for (const el of document.querySelectorAll<HTMLElement>(':popover-open')) el.hidePopover();
      setTarget((event as CustomEvent<PdfTarget>).detail);
      setFile(null);
      setPages([]);
      setError('');
      setOpen(true);
    };
    addEventListener(OPEN_PDF, show);
    return () => removeEventListener(OPEN_PDF, show);
  }, []);

  const inspect = async (picked: File | undefined) => {
    if (!picked || !target) return;
    // A new choice replaces the old one, even if it turns out unreadable.
    setFile(null);
    setPages([]);
    setChosen(new Set());
    setError('');
    if (picked.size > MAX_BYTES) return setError('That PDF is over the 256 MB limit.');
    setBusy('Reading the PDF…');
    try {
      const body = await post(`/api/notes/${target.note}/pdf?inspect=1`, picked);
      const list = body.pages as PageInfo[];
      setFile(picked);
      setPages(list);
      setChosen(new Set(list.map((_, i) => i)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const order = [...chosen].sort((a, b) => a - b);
  // The gap is a share of the largest chosen page, along the direction the pages run.
  const extent = Math.max(0, ...order.map(i => (direction === 'down' ? pages[i].h : pages[i].w)));
  const gap = Math.round(space * extent);

  const place = async () => {
    if (!file || !target || !order.length) return;
    const [x0, y0, x1, y1] = target.box;
    const x = direction === 'down' || target.empty ? x0 : x1 + gap,
      y = direction === 'right' || target.empty ? y0 : y1 + gap;
    const query = new URLSearchParams({ pages: order.join(','), gap: String(gap), x: String(x), y: String(y) });
    query.set('dir', direction);
    setError('');
    setBusy(`Placing ${order.length} page${order.length === 1 ? '' : 's'}…`);
    try {
      const body = await post(`/api/notes/${target.note}/pdf?${query}`, file);
      const quads = (body.images as { quad: number[][] }[]).map(im => im.quad);
      setOpen(false);
      send<PdfPlaced>(PDF_PLACED, { quads });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const toggle = (i: number) => {
    const next = new Set(chosen);
    if (!next.delete(i)) next.add(i);
    setChosen(next);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={next => !busy && setOpen(next)}
      title="Place PDF pages"
      icon={<FileText aria-hidden size={18} strokeWidth={1.75} className="text-(--muted)" />}
    >
      <input
        ref={picker}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={event => {
          inspect(event.target.files?.[0]);
          event.target.value = ''; // so choosing the same file again still counts
        }}
      />
      <div className="mb-[12px] flex items-center gap-[8px]">
        <button type="button" className="text" disabled={!!busy} onClick={() => picker.current?.click()}>
          {file ? 'Choose another PDF' : 'Choose a PDF'}
        </button>
        {file && <span className="min-w-0 truncate text-(--muted)">{file.name}</span>}
      </div>
      {pages.length > 0 && (
        <>
          <div className="mb-[6px] flex items-center gap-[4px]">
            <span className="flex-1 text-(--muted)">
              {chosen.size} of {pages.length} page{pages.length === 1 ? '' : 's'}
            </span>
            <button type="button" className="text" onClick={() => setChosen(new Set(pages.map((_, i) => i)))}>
              All
            </button>
            <button type="button" className="text" onClick={() => setChosen(new Set())}>
              None
            </button>
          </div>
          <ul
            aria-label="Pages"
            className="m-0 mb-[12px] grid max-h-[40dvh] list-none grid-cols-[repeat(auto-fill,minmax(76px,1fr))] gap-[8px] overflow-y-auto p-[2px]"
          >
            {pages.map((page, i) => (
              // Pages can be told apart only by their pictures and numbers, so the order is the key.
              // biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
              <li key={i}>
                <button
                  type="button"
                  aria-pressed={chosen.has(i)}
                  aria-label={`Page ${i + 1}`}
                  onClick={() => toggle(i)}
                  className={`flex! h-auto! w-full flex-col gap-[4px] p-[4px]! ${chosen.has(i) ? 'on' : 'opacity-45'}`}
                >
                  {page.thumb ? (
                    <img src={page.thumb} alt="" className="block max-h-[96px] max-w-full shadow-(--shadow)" />
                  ) : (
                    <span
                      className="block w-[56px] bg-white shadow-(--shadow)"
                      style={{ aspectRatio: `${page.w} / ${page.h}` }}
                    />
                  )}
                  <span className="text-[12px] tabular-nums">{i + 1}</span>
                </button>
              </li>
            ))}
          </ul>
          <Choice
            label="Layout"
            value={direction}
            options={[
              ['down', 'One below another'],
              ['right', 'Side by side'],
            ]}
            onChange={setDirection}
          />
          <Slider
            label="Space between"
            min={0}
            max={2}
            step={0.05}
            value={space}
            shown={`${gap} mm`}
            onChange={setSpace}
          />
        </>
      )}
      {(busy || error) && (
        <p role="status" className={`mt-0 mb-[12px] ${error ? 'text-[#c0392b]' : 'text-(--muted)'}`}>
          {busy || error}
        </p>
      )}
      <div className="flex justify-end gap-[4px]">
        <button type="button" className="text" disabled={!!busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button type="button" className="text on" disabled={!!busy || !order.length} onClick={place}>
          Place {order.length || ''} page{order.length === 1 ? '' : 's'}
        </button>
      </div>
    </Sheet>
  );
}
