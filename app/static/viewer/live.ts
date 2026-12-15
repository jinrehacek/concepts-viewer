import { muted } from './layers.js';
import { $, archived, manifest, ptrs, toast, view } from './boot.js';
import { W, H, draw } from './camera.js';
import { saves, onMerge, reloadMerged, adoptRemote } from './persistence.js';
import { reconcile } from './remote.js';
import { seen, gone, viewMessage, resetPresence, onPresence, renewViewer } from './presence.js';
import type { InkStyle } from './pointers.js';
import type { Edits, PeerMessage, PeerView } from './types.js';

interface Preview {
  peer: string;
  key: string;
  line: SVGPolylineElement;
  layer: string;
  timer?: number;
}

const drawing = manifest.generation || manifest.fingerprint;
let socket: WebSocket | null | undefined,
  retry = 500,
  reconnect: number | undefined;
const previews = new Map<string, Preview>();
const svg = <K extends keyof SVGElementTagNameMap>(tag: K) =>
  document.createElementNS('http://www.w3.org/2000/svg', tag);
const group = svg('g');
$('over').prepend(group);

export function positionInk() {
  for (const item of previews.values()) item.line.style.display = muted.has(item.layer) ? 'none' : '';
  group.setAttribute('transform', `translate(${W / 2} ${H / 2}) scale(${view.z}) translate(${-view.cx} ${-view.cy})`);
}

// Only stream new samples. Slow connections may skip previews, never saves.
export function previewInk({ pts }: { pts: number[] }, style: InkStyle) {
  if (socket?.readyState !== 1) return;
  const { key, width: w, argb } = style;
  while (style.sent < pts.length && socket.bufferedAmount <= 65536) {
    const p = pts.slice(style.sent, style.sent + 512);
    socket.send(JSON.stringify({ key, layer: style.group, w, c: argb >>> 0, p }));
    style.sent += p.length;
  }
}
export function cancelInk(key: string) {
  if (socket?.readyState === 1) socket.send(JSON.stringify({ key, cancel: true }));
}

function remove(id: string) {
  const item = previews.get(id);
  if (!item) return;
  clearTimeout(item.timer);
  item.line.remove();
  previews.delete(id);
}
function receive(data: PeerMessage) {
  const { peer, key, layer = 'notes', p, w, c, cancel, left } = data;
  if (left) {
    for (const [id, item] of previews) if (item.peer === peer) remove(id);
    return gone(peer);
  }
  if (data.view) return seen(data as PeerView);
  const id = peer + ':' + key;
  if (cancel) return remove(id);
  if (!Array.isArray(p)) return;
  let item = previews.get(id);
  if (!item) {
    if (previews.size >= 128) remove(previews.keys().next().value!);
    const line = svg('polyline');
    // Ink messages carry a colour and width.
    const argb = c!;
    const r = argb & 255,
      g = (argb >> 8) & 255,
      b = (argb >> 16) & 255;
    const light = view.dark && argb >>> 24 === 255 && 0.3 * r + 0.59 * g + 0.11 * b < 77;
    line.setAttribute('stroke', light ? '#e8ebed' : `rgb(${r},${g},${b})`);
    line.setAttribute('opacity', String((argb >>> 24) / 255));
    line.setAttribute('stroke-width', String(w));
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('fill', 'none');
    group.append(line);
    line.style.display = muted.has(layer) ? 'none' : '';
    item = { peer, key: key!, line, layer };
    previews.set(id, item);
  }
  const points = item.line.points;
  for (let i = 0; i < p.length; i += 2) {
    const point = $<SVGSVGElement>('over').createSVGPoint();
    point.x = p[i];
    point.y = p[i + 1];
    if (!points.length) points.appendItem(point); // A zero-length segment shows a single tap.
    points.appendItem(point);
    if (points.length > 8192) points.removeItem(0);
  }
  clearTimeout(item.timer);
  item.timer = setTimeout(() => remove(id), 10000);
}

// Patch this tab in place. Reload only when the incoming state can't be reproduced here.
function apply(state: Edits & { rev: number; ink: NonNullable<Edits['ink']> }) {
  let done = false;
  try {
    done = reconcile(state);
  } catch (error) {
    console.error(error);
  }
  if (!done) return reloadMerged();
  adoptRemote(state);
  const saved = new Set(state.ink.map(i => i.id));
  for (const [id, item] of previews) if (saved.has(item.key)) remove(id);
  draw();
}

let wanted = 0,
  fetching = false,
  timer: number | undefined;
const busy = () => ptrs.size || view.drag || saves.busy;
function refresh(rev = saves.revision) {
  wanted = Math.max(wanted, rev);
  clearTimeout(timer);
  timer = setTimeout(sync, 50);
}
async function sync() {
  if (fetching || (wanted <= saves.revision && !saves.merged)) return;
  if (busy()) {
    timer = setTimeout(sync, 200);
    return;
  }
  fetching = true;
  try {
    const response = await fetch('edits.json', { cache: 'no-store' });
    if (!response.ok) throw Error();
    if (response.headers.get('X-Concepts-Drawing') !== drawing) return replaced();
    const state = await response.json();
    // A gesture or PUT may have started while the response was in flight.
    if (!busy() && (state.rev > saves.revision || (saves.merged && state.rev === saves.revision))) apply(state);
  } catch {
    timer = setTimeout(sync, 2000);
    return;
  } finally {
    fetching = false;
  }
  if (wanted > saves.revision || saves.merged) refresh();
}
function replaced() {
  toast('This drawing was replaced. Reload before editing again.', 8000);
}
function connect() {
  const url = new URL('live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('drawing', drawing);
  const ws = new WebSocket(url);
  socket = ws;
  ws.onopen = () => {
    announce(true);
    // The server is reachable again: send what waited.
    saves.flush();
  };
  ws.onmessage = event => {
    retry = 500;
    const data = JSON.parse(event.data);
    if ('rev' in data) refresh(data.rev);
    else if ('taken' in data) {
      if (renewViewer(data.taken)) announce(true);
    } else receive(data);
  };
  ws.onclose = event => {
    if (socket !== ws) return;
    for (const id of previews.keys()) remove(id);
    resetPresence();
    if (event.code === 1008 && event.reason === 'replaced') return replaced();
    reconnect = setTimeout(connect, retry);
    retry = Math.min(15000, retry * 2);
  };
}
// Others can follow this view. Send it at most ten times a second, and only when it changed.
let sentView = '',
  lastSent = 0,
  viewTimer = 0;
export function announce(force = false) {
  if (socket?.readyState !== 1) return;
  const message = viewMessage(),
    text = JSON.stringify(message);
  if (!force && text === sentView) return;
  clearTimeout(viewTimer);
  const wait = 100 - (performance.now() - lastSent);
  if (!force && wait > 0) {
    viewTimer = setTimeout(announce, wait);
    return;
  }
  socket.send(text);
  sentView = text;
  lastSent = performance.now();
}
export function startLive() {
  if (archived) return;
  onMerge(refresh);
  onPresence(announce);
  connect();
  addEventListener('pagehide', () => {
    clearTimeout(reconnect);
    for (const id of previews.keys()) remove(id);
    socket?.close();
    socket = null;
  });
  addEventListener('pageshow', event => {
    if (event.persisted) connect();
  });
  // A socket still connecting or closing from the offline stretch would wait out the long backoff. Replace it.
  addEventListener('online', () => {
    retry = 500;
    if (!socket || socket.readyState === WebSocket.OPEN) return;
    clearTimeout(reconnect);
    const stale = socket;
    connect();
    stale.close();
  });
}
