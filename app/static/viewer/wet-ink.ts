import { inkWidth, leashLength, streamlining } from './tools.js';
import { active } from './layers.js';
import { $, view } from './boot.js';
import { toWorld, dirty, W, H, dpr, draw } from './camera.js';
import { appendStroke, setHidden } from './strokes.js';
import { record } from './history.js';
import { inkColor } from './strip.js';
import { startStroke, tipPredictor } from './ink.js';
import { previewInk, cancelInk } from './live.js';
import { inkMetrics } from './ink-metrics.js';

// A pen report: where and when.
interface Report {
  clientX: number;
  clientY: number;
  timeStamp: number;
}
// The stroke being drawn, and how to draw and send it.
export interface InkStyle {
  key: string;
  sent: number;
  group: string;
  width: number;
  color: string;
  argb: number;
  predict?: (e: Report) => Report;
  raw?: Report | null;
  actual?: Report;
  timer?: number;
  moveTime?: number;
  x?: number;
  y?: number;
}

// ---- Ink in progress. Samples are [x, y, pressure] in canvas units, one per pen report, including the reports the
// browser bundles into a single event (coalesced events), which is what keeps fast curves round.
// Normal writing uses a 1× overlay and a predictive pen tip. The comparison
// modes keep their native-resolution baseline unless explicitly set to 1×.
const options = new URLSearchParams(location.search);
const inkMode = options.get('ink');
const diagnostics = ['debug', 'raw', 'predict'].includes(inkMode as string);
const predict = !diagnostics || inkMode === 'predict';
const metrics = diagnostics ? inkMetrics(inkMode === 'debug' ? 'normal' : inkMode!) : null;
const nativePreview = diagnostics && options.get('preview') !== '1';
const inkC = $<HTMLCanvasElement>('inkC'),
  inkCtx = inkC.getContext('2d')!;
// Keep finished pen strokes on the overlay during a burst of writing. A camera
// change or undo can redraw the board sooner, so retire the overlay on actual draw.
const tip = document.createElementNS('http://www.w3.org/2000/svg', 'path');
tip.id = 'inkTip';
tip.setAttribute('fill', 'none');
tip.setAttribute('stroke-linecap', 'round');
$('over').append(tip);
// Both are set for the whole of an ink gesture. The helpers below run only during one.
let stroke: ReturnType<typeof startStroke> | null = null,
  inkStyle: InkStyle | null = null,
  painted = 0,
  pendingInk = false,
  redrawTimer: number | undefined;
const wipeInk = () => {
  tip.removeAttribute('stroke');
  tip.removeAttribute('d');
  inkCtx.setTransform(1, 0, 0, 1, 0, 0);
  inkCtx.clearRect(0, 0, inkC.width, inkC.height);
  painted = 0;
};
function clearInk() {
  if (stroke) {
    metrics?.cancel();
    cancelInk(inkStyle!.key);
  }
  stroke = inkStyle = null;
  if (pendingInk) dirty();
  else wipeInk();
}
export function boardDrawn() {
  if (!pendingInk && !stroke) return;
  clearTimeout(redrawTimer);
  pendingInk = false;
  wipeInk();
  if (stroke) drawInk();
}
function drawInk(done = false) {
  const scale = nativePreview ? dpr : 1,
    w = Math.round(W * scale),
    h = Math.round(H * scale);
  if (inkC.width !== w || inkC.height !== h) {
    inkC.width = w;
    inkC.height = h;
    painted = 0;
  }
  const { pts, q } = stroke!;
  const style = inkStyle!;
  const X = (i: number) => (pts[2 * i] - view.cx) * view.z + W / 2,
    Y = (i: number) => (pts[2 * i + 1] - view.cy) * view.z + H / 2;
  const width = (style.width * view.z) / 128;
  inkCtx.setTransform(scale, 0, 0, scale, 0, 0);
  inkCtx.strokeStyle = inkCtx.fillStyle = style.color;
  inkCtx.lineCap = 'round';
  if (!painted) {
    inkCtx.beginPath();
    inkCtx.arc(X(0), Y(0), (width * q[0]) / 2, 0, 2 * Math.PI);
    inkCtx.fill();
    painted = 1;
  }
  // Keep the last quadratic in the movable tip until its endpoint is known.
  // When the filter reaches contact exactly, finish() won't append another point.
  const atContact = style.x === pts.at(-2) && style.y === pts.at(-1);
  const end = !done && atContact ? q.length - 2 : q.length - 1;
  if (done && q.length === 2) {
    inkCtx.beginPath();
    inkCtx.lineWidth = width * q[1];
    inkCtx.moveTo(X(0), Y(0));
    inkCtx.lineTo(X(1), Y(1));
    inkCtx.stroke();
  }
  for (; painted < end; painted++) {
    const i = painted;
    inkCtx.beginPath();
    inkCtx.lineWidth = width * q[i];
    if (i === 1) inkCtx.moveTo(X(0), Y(0));
    else inkCtx.moveTo((X(i - 1) + X(i)) / 2, (Y(i - 1) + Y(i)) / 2);
    if (done && i === q.length - 2) inkCtx.quadraticCurveTo(X(i), Y(i), X(i + 1), Y(i + 1));
    else inkCtx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
    inkCtx.stroke();
  }
  if (!done) {
    tip.setAttribute('stroke', style.color);
    tip.setAttribute('stroke-width', String(width * q[q.length - 1]));
    tip.setAttribute('opacity', inkC.style.opacity);
    if (style.raw) drawRawTip(style.raw);
    else if (!atContact || q.length > 1 || tip.hasAttribute('d'))
      drawRawTip({ clientX: (style.x! - view.cx) * view.z + W / 2, clientY: (style.y! - view.cy) * view.z + H / 2 });
  }
}
// Raw reports can arrive before pointermove. Only pointermove feeds the saved stroke.
function rawInk(event: PointerEvent) {
  const e = event.getCoalescedEvents?.().at(-1) || event;
  const style = inkStyle!;
  metrics?.raw(e);
  if (inkMode === 'debug' || e.timeStamp < style.moveTime!) return;
  // A board redraw can arrive between raw input and the matching move.
  if (style.predict) predictTip(e);
  else style.raw = { clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp };
  drawRawTip(style.raw!);
}
function predictTip(e: Report) {
  const style = inkStyle!;
  style.raw = style.predict!(e);
  if (style.raw.timeStamp !== e.timeStamp) return;
  style.actual = { clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp };
  // Return to the last contact point when the pen pauses.
  if (!style.timer)
    style.timer = setTimeout(function settle() {
      if (style !== inkStyle) return;
      const wait = 28 - (performance.now() - style.actual!.timeStamp);
      if (wait > 0) {
        style.timer = setTimeout(settle, wait);
        return;
      }
      style.timer = 0;
      style.raw = style.actual;
      drawRawTip(style.actual!);
    }, 28);
}
// Continue the canvas curve through its last control point. Raw input and
// prediction can move the endpoint without repainting any committed ink.
function drawRawTip({ clientX, clientY }: Pick<Report, 'clientX' | 'clientY'>) {
  const { pts } = stroke!;
  const k = Math.min(2 * painted, pts.length - 2),
    x = (pts[k] - view.cx) * view.z + W / 2,
    y = (pts[k + 1] - view.cy) * view.z + H / 2;
  // The first quadratic starts at the initial sample, all others at a midpoint.
  const weight = k === 2 ? 1 : 0.5;
  const mx = k ? x + (pts[k - 2] - pts[k]) * view.z * weight : x,
    my = k ? y + (pts[k - 1] - pts[k + 1]) * view.z * weight : y;
  tip.setAttribute('d', `M${mx} ${my} Q${x} ${y} ${clientX} ${clientY}`);
}
function addSamples(e: PointerEvent) {
  const began = metrics && performance.now();
  const reports = e.getCoalescedEvents?.();
  const list = reports?.length ? reports : [e];
  const style = inkStyle!,
    ink = stroke!;
  style.moveTime = list.at(-1)!.timeStamp;
  if (style.raw && style.moveTime! >= style.raw.timeStamp) style.raw = null;
  for (const c of list) {
    const [x, y] = toWorld(c.clientX, c.clientY);
    style.x = x;
    style.y = y;
    if (style.predict) {
      if (e.type === 'pointerdown') style.predict(c);
      else predictTip(c);
    }
    ink.add(x, y, c.pointerType === 'pen' ? c.pressure : 0.5);
  }
  drawInk();
  previewInk(ink, style);
  metrics?.input(e, list, began!);
}
// The caller has checked that the active layer takes ink.
function beginInk(e: PointerEvent) {
  painted = 0;
  clearTimeout(redrawTimer);
  if (pendingInk && (view.tool === 'marker' || inkC.style.opacity !== '1')) draw();
  const pen = view.tool === 'pen' && e.pointerType === 'pen';
  const leash = leashLength();
  stroke = startStroke({
    zoom: view.z,
    leash,
    streamline: streamlining(),
    ...(view.tool === 'marker' && { thinning: 0 }),
  });
  const c = view.tool === 'marker' ? (inkColor() & 0xffffff) | 0x5a000000 : inkColor(),
    r = c & 255,
    g = (c >> 8) & 255,
    b = (c >> 16) & 255;
  // Dark paper shows black ink as light grey and lightens colours a little, as the renderer does.
  const lift = (v: number) => Math.round(v + (255 - v) * 0.18),
    dark = view.dark && view.tool !== 'marker';
  const color = !dark
    ? `rgb(${r},${g},${b})`
    : (0.3 * r + 0.59 * g + 0.11 * b) / 255 < 0.3
      ? 'rgb(232,235,237)'
      : `rgb(${lift(r)},${lift(g)},${lift(b)})`;
  inkStyle = { key: crypto.randomUUID(), sent: 0, group: active, width: inkWidth(view.tool), color, argb: c };
  if (predict && pen && leash < 100) inkStyle.predict = tipPredictor();
  inkC.style.opacity = view.tool === 'marker' ? '0.35' : '1';
  addSamples(e);
}
function finishInk() {
  if (!inkStyle) return;
  const began = metrics && performance.now();
  const { pts, q } = stroke!.finish();
  drawInk(true);
  tip.removeAttribute('stroke');
  tip.removeAttribute('d');
  const { width, argb, key, group } = inkStyle;
  stroke = inkStyle = null;
  const s = appendStroke(pts, width, argb, 0, 0, q, { key, group });
  record({
    do: () => setHidden([s], [], false),
    undo: () => {
      cancelInk(key);
      setHidden([s], [], true);
    },
  });
  pendingInk = true;
  if (argb >>> 24 < 255) dirty();
  else redrawTimer = setTimeout(dirty, 250);
  metrics?.lift(began!);
}

export { stroke, inkStyle, clearInk, rawInk, addSamples, beginInk, finishInk };
