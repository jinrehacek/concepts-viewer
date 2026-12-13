import { names, muted } from './layers.js';
import { $, archived, manifest, ptrs, toast, view } from './boot.js';
import { W, H, draw } from './camera.js';
import { STRAIGHT, WASH, inkIds, N0 } from './document.js';
import { appendStroke } from './editing.js';
import { saves, snapshot, rememberInk, onMerge, reloadMerged } from './persistence.js';

const drawing = manifest.generation || manifest.fingerprint;
let socket, retry = 500, reconnect;
const previews = new Map();
const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
const group = svg('g');
$('over').prepend(group);

export function positionInk() {
  for (const item of previews.values()) item.line.style.display = muted.has(item.layer) ? 'none' : '';
  group.setAttribute('transform', `translate(${W / 2} ${H / 2}) scale(${view.z}) translate(${-view.cx} ${-view.cy})`);
}

// Only stream new samples. Slow connections may skip previews, never saves.
export function previewInk({ pts }, style) {
  if (socket?.readyState !== 1) return;
  const { key, width: w, argb } = style;
  while (style.sent < pts.length && socket.bufferedAmount <= 65536) {
    const p = pts.slice(style.sent, style.sent + 512);
    socket.send(JSON.stringify({ key, layer: style.group, w, c: argb >>> 0, p }));
    style.sent += p.length;
  }
}
export function cancelInk(key) {
  if (socket?.readyState === 1) socket.send(JSON.stringify({ key, cancel: true }));
}

function remove(id) {
  const item = previews.get(id);
  if (!item) return;
  clearTimeout(item.timer);
  item.line.remove();
  previews.delete(id);
}
function receive({ peer, key, layer = 'notes', p, w, c, cancel, left }) {
  if (left) {
    for (const [id, item] of previews) if (item.peer === peer) remove(id);
    return;
  }
  const id = peer + ':' + key;
  if (cancel) return remove(id);
  let item = previews.get(id);
  if (!item) {
    if (previews.size >= 128) remove(previews.keys().next().value);
    const line = svg('polyline');
    const r = c & 255, g = c >> 8 & 255, b = c >> 16 & 255;
    const light = view.dark && (c >>> 24) === 255 && .3 * r + .59 * g + .11 * b < 77;
    line.setAttribute('stroke', light ? '#e8ebed' : `rgb(${r},${g},${b})`);
    line.setAttribute('opacity', (c >>> 24) / 255);
    line.setAttribute('stroke-width', w);
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('fill', 'none');
    group.append(line);
    line.style.display = muted.has(layer) ? 'none' : '';
    item = { peer, key, line, layer };
    previews.set(id, item);
  }
  const points = item.line.points;
  for (let i = 0; i < p.length; i += 2) {
    const point = $('over').createSVGPoint();
    point.x = p[i]; point.y = p[i + 1];
    if (!points.length) points.appendItem(point); // A zero-length segment shows a single tap.
    points.appendItem(point);
    if (points.length > 8192) points.removeItem(0);
  }
  clearTimeout(item.timer);
  item.timer = setTimeout(() => remove(id), 10000);
}

// Additions keep existing stroke indices and local undo commands valid. Other
// edits can invalidate those commands, so rebuild from disk once idle.
function apply(state) {
  const local = snapshot();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const field of ['strokes', 'images', 'colors', 'hidden', 'hiddenImages', 'layers', 'widths', 'assignments']) {
    if (!same(local[field], state[field])) return reloadMerged();
  }
  const incoming = new Map(state.ink.map(i => [i.id, i]));
  for (const stroke of local.ink) {
    const other = incoming.get(stroke.id);
    if (!other || Object.keys(stroke).length !== Object.keys(other).length ||
        Object.keys(stroke).some(k => !same(stroke[k], other[k]))) return reloadMerged();
    incoming.delete(stroke.id);
  }
  const known = new Set(inkIds.slice(N0));
  for (const id of incoming.keys()) if (known.has(id)) return reloadMerged();
  for (const i of incoming.values()) {
    // Older fragments must be inserted into the replay timeline on reload.
    if (i.replaySource || i.replayOrder < N0) return reloadMerged();
    if (i.layer && !names.has(i.layer)) names.set(i.layer, i.layer.slice(0, 64));
    rememberInk(i);
    appendStroke(i.p, i.w, i.c, (i.s ? STRAIGHT : 0) | (i.h ? WASH : 0), 0, i.q, { group: i.layer || 'notes', key: i.id, time: i.t, order: i.replayOrder });
  }
  saves.adopt(state.rev);
  const saved = new Set(state.ink.map(i => i.id));
  for (const [id, item] of previews) if (saved.has(item.key)) remove(id);
  draw();
}

let wanted = 0, fetching = false, timer;
const busy = () => ptrs.size || view.drag || saves.busy;
function refresh(rev = saves.revision) {
  wanted = Math.max(wanted, rev);
  clearTimeout(timer);
  timer = setTimeout(sync, 50);
}
async function sync() {
  if (fetching || (wanted <= saves.revision && !saves.merged)) return;
  if (busy()) { timer = setTimeout(sync, 200); return; }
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
  const ws = socket = new WebSocket(url);
  ws.onmessage = event => {
    retry = 500;
    const data = JSON.parse(event.data);
    if ('rev' in data) refresh(data.rev);
    else receive(data);
  };
  ws.onclose = event => {
    if (socket !== ws) return;
    for (const id of previews.keys()) remove(id);
    if (event.code === 1008 && event.reason === 'replaced') return replaced();
    reconnect = setTimeout(connect, retry);
    retry = Math.min(15000, retry * 2);
  };
}
export function startLive() {
  if (archived) return;
  onMerge(refresh);
  connect();
  addEventListener('pagehide', () => {
    clearTimeout(reconnect);
    for (const id of previews.keys()) remove(id);
    socket?.close();
    socket = null;
  });
  addEventListener('pageshow', event => { if (event.persisted) connect(); });
}
