import { inkWidth, wholeStroke, leashLength, streamlining } from './tools.js';
import { active, writable } from './layers.js';
import { $, toast, view, canvas, ptrs, calm } from './boot.js';
import { toWorld, dirty, stop, W, H, dpr, zoomAt, flyTo, zoomTarget, draw, fitView, clampZ } from './camera.js';
import { isIdentity, save } from './persistence.js';
import { invert, identity } from './document.js';
import {
  eraseStep,
  recordErase,
  dropErase,
  record,
  run,
  applyMatrix,
  measureSelection,
  inkColor,
  selectInside,
  strokeAt,
  setSelection,
  appendStroke,
  setHidden,
  redo,
  undo,
  duplicateSelection,
  setEditing,
  setTool,
  removeSelection,
} from './editing.js';
import type { EraseStep } from './editing.js';
import { inTime, playing, pause, play } from './replay.js';
import { goSection, togglePanel, panels, closePanels } from './panels.js';
import { setDark, fullScreen, leaveToList } from './menu.js';
import { toggleMini } from './minimap.js';
import { startStroke, tipPredictor } from './ink.js';
import { previewInk, cancelInk } from './live.js';
import { inkMetrics } from './ink-metrics.js';
import { modalOpen, openShortcuts } from '../bridge.js';

declare global {
  interface HTMLElementEventMap {
    pointerrawupdate: PointerEvent;
  }
}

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

// ---- Pointers
let pinch: { mx: number; my: number; d: number } | null = null,
  vx = 0,
  vy = 0,
  lastMove = 0,
  lastTap = 0,
  tapX = 0,
  tapY = 0,
  moved = 0;
let gesture: string | null = null,
  lasso: number[] = [],
  grabX = 0,
  grabY = 0,
  addMode = false;
const clearOverlay = () => {
  lasso = [];
  $('lassoPath').setAttribute('points', '');
  clearInk();
};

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
canvas.addEventListener(
  'pointerrawupdate',
  event => {
    if (!stroke || gesture !== 'ink' || event.pointerId !== penId || event.pointerType !== 'pen') return;
    const e = event.getCoalescedEvents?.().at(-1) || event;
    const style = inkStyle!;
    metrics?.raw(e);
    if (inkMode === 'debug' || e.timeStamp < style.moveTime!) return;
    // A board redraw can arrive between raw input and the matching move.
    if (style.predict) predictTip(e);
    else style.raw = { clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp };
    drawRawTip(style.raw!);
  },
  { passive: true },
);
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
const insideSelection = (sx: number, sy: number) => {
  if (!view.selBox) return false;
  const [x, y] = toWorld(sx, sy),
    m = 8 / view.z;
  return x > view.selBox[0] - m && x < view.selBox[2] + m && y > view.selBox[1] - m && y < view.selBox[3] + m;
};
const commitDrag = () => {
  const m = view.drag!.m,
    list = view.selS.slice(),
    imgs = view.selI.slice();
  view.drag = null;
  $('box').classList.remove('busy');
  if (isIdentity(m)) return dirty();
  const inverse = invert(m);
  run({ do: () => applyMatrix(list, imgs, m), undo: () => applyMatrix(list, imgs, inverse) });
  measureSelection();
  dirty();
};
// One erase gesture. Steps are erased as the pen moves; done counts the path points already erased.
interface Rub {
  path: number[][];
  screen: number[];
  steps: EraseStep[];
  own: Set<number>;
  done: number;
  frame: number;
  button: boolean;
  radius: number;
  whole: boolean;
}
let penId: number | null = null,
  rub: Rub | null = null;
// The S Pen side button arrives as the barrel button (buttons bit 2), a pen's eraser end as bit 32.
// Pointerdown also names the button, which covers pens that report it there only.
const sideButton = (e: PointerEvent) => e.pointerType === 'pen' && !!(e.buttons & 34);
const sideButtonDown = (e: PointerEvent) =>
  sideButton(e) || (e.pointerType === 'pen' && (e.button === 2 || e.button === 5));
// Some pens report the side button while hovering. Only the nib (bit 1) or the eraser end (bit 32) touches the screen.
const touching = (e: PointerEvent) => e.pointerType !== 'pen' || !!(e.buttons & 33);
// Erasing happens as the pen moves, at most once a frame, and saves as one undo step when it lifts.
function beginErase(e: PointerEvent, button: boolean) {
  gesture = 'erase';
  setSelection([], []);
  const diameter = inkWidth('eraser');
  rub = {
    path: [],
    screen: [],
    steps: [],
    own: new Set(),
    done: 0,
    frame: 0,
    button,
    radius: diameter / (2 * view.z),
    whole: !button && wholeStroke(),
  };
  $('rubPath').setAttribute('stroke-width', String(diameter));
  eraseAt(e);
}
function eraseAt(e: PointerEvent) {
  const rubbing = rub!;
  const reports = e.getCoalescedEvents?.();
  for (const c of reports?.length ? reports : [e]) {
    rubbing.path.push(toWorld(c.clientX, c.clientY));
    rubbing.screen.push(c.clientX, c.clientY);
  }
  // A short trail shows where the eraser is. What it touched is already gone.
  if (rubbing.screen.length > 24) rubbing.screen.splice(0, rubbing.screen.length - 24);
  $('rubPath').setAttribute('points', rubbing.screen.join(' '));
  rubbing.frame ||= requestAnimationFrame(eraseNow);
}
function eraseNow() {
  if (!rub) return;
  cancelAnimationFrame(rub.frame);
  rub.frame = 0;
  if (rub.path.length <= rub.done) return;
  // Overlap by one point so the swept path stays continuous between steps.
  const step = eraseStep(rub.path.slice(Math.max(0, rub.done - 1)), rub.radius, rub.whole, rub.own);
  rub.done = rub.path.length;
  if (step) rub.steps.push(step);
}
function endErase(keep: boolean) {
  if (!rub) return;
  if (keep) {
    eraseNow();
    recordErase(rub.steps);
  } else if (rub.steps.length) {
    // A save may have gone out mid-gesture. Save the restored strokes too.
    cancelAnimationFrame(rub.frame);
    dropErase(rub.steps);
    save();
  } else cancelAnimationFrame(rub.frame);
  cancelRub();
}
function cancelRub() {
  rub = null;
  $('rubPath').removeAttribute('points');
}
function beginInk(e: PointerEvent) {
  if (!writable(active)) {
    gesture = 'blocked';
    return toast('Choose a visible, unlocked layer.');
  }
  gesture = 'ink';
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
// Holding the side button mid-stroke erases until it is let go, then writing carries on.
// With the button held and the nib lifted, the pen hovers: nothing happens until it touches again.
function switchPen(e: PointerEvent) {
  const held = sideButton(e);
  if (gesture === 'hover') {
    if (touching(e)) start(e);
    return true;
  }
  if (!touching(e)) {
    if (gesture === 'erase') endErase(true);
    else if (gesture === 'ink') finishInk();
    else return false;
    gesture = 'hover';
    return true;
  }
  if (held && (gesture === 'ink' || gesture === 'lasso' || gesture === 'blocked')) {
    if (gesture === 'ink') finishInk();
    else clearOverlay();
    beginErase(e, true);
    return true;
  }
  if (!held && gesture === 'erase' && rub!.button && e.buttons & 1) {
    endErase(true);
    if (view.tool === 'pen' || view.tool === 'marker') beginInk(e);
    else gesture = 'blocked';
    return true;
  }
  return false;
}
canvas.addEventListener('contextmenu', e => {
  if (view.editing) e.preventDefault();
});
canvas.addEventListener('pointerdown', e => {
  // A palm may land either before or after the nib. Only the pen owns its gesture.
  if (penId !== null) return;
  if (view.editing && e.pointerType === 'pen') {
    penId = e.pointerId;
    if (ptrs.size) {
      endErase(false);
      ptrs.clear();
      clearOverlay();
      view.drag = null;
    }
    canvas.classList.remove('drag');
    $('box').classList.remove('busy');
  }
  stop();
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {}
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  pinch = null;
  vx = vy = 0;
  moved = 0;
  lastMove = performance.now();
  if (e.pointerType === 'pen') view.stylusSeen = true;
  const fingerLooks = e.pointerType === 'touch' && view.stylusSeen && view.tool !== 'select';
  if (!view.editing || view.spaceHeld || e.button === 1 || fingerLooks) {
    gesture = 'view';
    canvas.classList.add('drag');
    return;
  }
  if (ptrs.size > 1) {
    endErase(false);
    gesture = 'view';
    clearOverlay();
    view.drag = null;
    $('box').classList.remove('busy');
    dirty();
    return;
  }
  if (!touching(e)) {
    gesture = 'hover';
    return;
  }
  start(e);
});
function start(e: PointerEvent) {
  if (view.tool === 'eraser' || sideButtonDown(e)) return beginErase(e, view.tool !== 'eraser');
  addMode = e.shiftKey;
  if (view.tool !== 'select') return beginInk(e);
  if (!addMode && insideSelection(e.clientX, e.clientY)) {
    gesture = 'move';
    [grabX, grabY] = toWorld(e.clientX, e.clientY);
    view.drag = { m: identity.slice() };
    return;
  }
  gesture = 'lasso';
  lasso = [e.clientX, e.clientY];
}
canvas.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId);
  if (!p) {
    if (view.editing && view.tool === 'select') canvas.classList.toggle('over', insideSelection(e.clientX, e.clientY));
    return;
  }
  const dx = e.clientX - p.x,
    dy = e.clientY - p.y;
  p.x = e.clientX;
  p.y = e.clientY;
  moved += Math.hypot(dx, dy);
  if (e.pointerId === penId && switchPen(e)) return;
  if (gesture === 'blocked') return;
  if (gesture === 'erase') {
    eraseAt(e);
    return;
  }
  if (gesture === 'lasso') {
    if (Math.hypot(e.clientX - lasso[lasso.length - 2], e.clientY - lasso[lasso.length - 1]) > 5) {
      lasso.push(e.clientX, e.clientY);
      $('lassoPath').setAttribute('points', lasso.join(' '));
    }
    return;
  }
  if (gesture === 'ink') {
    if (inkStyle) addSamples(e);
    return;
  }
  if (gesture === 'move') {
    const [x, y] = toWorld(e.clientX, e.clientY);
    view.drag!.m = [1, 0, 0, 1, x - grabX, y - grabY];
    $('box').classList.toggle('busy', moved > 2);
    dirty();
    return;
  }
  if (ptrs.size === 1 && gesture !== 'pinching') {
    const now = performance.now(),
      dt = Math.max(1, now - lastMove);
    lastMove = now;
    vx = vx * 0.7 + (dx / dt) * 0.3;
    vy = vy * 0.7 + (dy / dt) * 0.3;
    view.cx -= dx / view.z;
    view.cy -= dy / view.z;
    dirty();
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()],
      mx = (a.x + b.x) / 2,
      my = (a.y + b.y) / 2,
      d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch) {
      view.cx -= (mx - pinch.mx) / view.z;
      view.cy -= (my - pinch.my) / view.z;
      zoomAt(mx, my, d / pinch.d);
    }
    pinch = { mx, my, d };
  }
});
const release = (e: PointerEvent) => {
  if (!ptrs.delete(e.pointerId)) return;
  if (e.pointerId === penId) penId = null;
  pinch = null;
  if (ptrs.size) return;
  canvas.classList.remove('drag');
  const g = gesture;
  gesture = null;
  if (g === 'erase') {
    if (e.type === 'pointerup') eraseAt(e);
    endErase(e.type === 'pointerup');
    return;
  }
  if (g === 'lasso') {
    const poly: number[] = [];
    for (let i = 0; i < lasso.length; i += 2) poly.push(...toWorld(lasso[i], lasso[i + 1]));
    const enough = lasso.length >= 8;
    clearOverlay();
    if (enough) selectInside(poly, addMode);
    else {
      const [x, y] = toWorld(e.clientX, e.clientY),
        s = strokeAt(x, y);
      if (s >= 0) setSelection(addMode ? [...new Set([...view.selS, s])] : [s], addMode ? view.selI : []);
      else if (!addMode) setSelection([], []);
    }
    return;
  }
  if (g === 'ink') {
    if (e.type === 'pointerup' && stroke) {
      const [x, y] = toWorld(e.clientX, e.clientY);
      stroke.add(x, y, 0);
    }
    return finishInk();
  }
  if (g === 'move') return commitDrag();
  if (view.editing && g !== 'view') return;
  const now = performance.now();
  if (moved < 8) {
    if (now - lastTap < 320 && Math.hypot(e.clientX - tapX, e.clientY - tapY) < 30) {
      flyTo(zoomTarget(e.clientX, e.clientY, 2));
      lastTap = 0;
    } else {
      lastTap = now;
      tapX = e.clientX;
      tapY = e.clientY;
    }
  } else if (!calm && !view.editing && now - lastMove < 60 && Math.hypot(vx, vy) > 0.15) {
    let t = now;
    const glide = (at: number) => {
      const dt = at - t;
      t = at;
      const f = Math.exp(-dt / 240);
      view.cx -= (vx * dt) / view.z;
      view.cy -= (vy * dt) / view.z;
      vx *= f;
      vy *= f;
      draw();
      view.inertia = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(glide) : 0;
    };
    view.inertia = requestAnimationFrame(glide);
  }
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('lostpointercapture', release);

// Resize and rotate handles
const handleDrag = (el: HTMLElement, kind: string) => {
  let anchor: number[] | null | undefined, start: number, angle0: number;
  el.addEventListener('pointerdown', e => {
    // The handles show only around a selection.
    const box = view.selBox!;
    e.stopPropagation();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
    const [x, y] = toWorld(e.clientX, e.clientY);
    anchor = kind === 'scale' ? [box[0], box[1]] : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    start = Math.max(1e-3, Math.hypot(x - anchor[0], y - anchor[1]));
    angle0 = Math.atan2(y - anchor[1], x - anchor[0]);
    view.drag = { m: identity.slice() };
    $('box').classList.add('busy');
  });
  el.addEventListener('pointermove', e => {
    if (!view.drag || !anchor) return;
    const [x, y] = toWorld(e.clientX, e.clientY),
      [ax, ay] = anchor;
    let a = 1,
      b = 0,
      c = 0,
      d = 1;
    if (kind === 'scale') a = d = Math.max(0.05, Math.hypot(x - ax, y - ay) / start);
    else {
      let t = Math.atan2(y - ay, x - ax) - angle0;
      if (e.shiftKey) t = (Math.round(t / (Math.PI / 12)) * Math.PI) / 12;
      a = d = Math.cos(t);
      b = Math.sin(t);
      c = -b;
    }
    view.drag.m = [a, b, c, d, ax - a * ax - c * ay, ay - b * ax - d * ay];
    dirty();
  });
  const end = () => {
    if (view.drag && anchor) {
      anchor = null;
      commitDrag();
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
};
handleDrag($('hScale'), 'scale');
handleDrag($('hTurn'), 'turn');

const zoomBtn = (f: number) => flyTo(zoomTarget(W / 2, H / 2, f), 240);
const showAll = () => flyTo(fitView(), 420);
$('in').onclick = () => zoomBtn(1.6);
$('out').onclick = () => zoomBtn(1 / 1.6);
$('fit').onclick = showAll;
// The zoom readout resets to actual size around the middle of the screen.
$('pct').onclick = () => flyTo({ cx: view.cx, cy: view.cy, z: clampZ(1) }, 320);
addEventListener('keyup', e => {
  if (e.key === ' ') {
    view.spaceHeld = false;
    canvas.classList.remove('drag');
  }
});
addEventListener('keydown', e => {
  // A React dialog handles its own keys. Radix closes it on Esc before this listener runs, and marks that handled.
  if (e.defaultPrevented || modalOpen()) return;
  // Typing a colour code is not a shortcut. Esc closes an open popover first, natively.
  if ((e.target as Element).matches?.('input:not([type]), input[type=text]')) return;
  if (e.key === 'Escape' && document.querySelector(':popover-open')) return;
  if ((e.target as Element).matches?.('summary') && (e.key === ' ' || e.key.startsWith('Arrow'))) return;
  const k = e.key,
    mod = e.ctrlKey || e.metaKey;
  if (mod && k.toLowerCase() === 'z' && view.editing) {
    e.preventDefault();
    return e.shiftKey ? redo() : undo();
  }
  if (mod && k.toLowerCase() === 'd' && view.editing) {
    e.preventDefault();
    return duplicateSelection();
  }
  if (mod || e.altKey) return;
  if ((e.target as HTMLElement).tagName === 'INPUT' && k.startsWith('Arrow')) return;
  const step = 120 / view.z,
    lower = k.toLowerCase();
  if (k === ' ') {
    if (view.editing) view.spaceHeld = true;
    else if (inTime()) playing ? pause() : play();
  } else if (k === '+' || k === '=') zoomBtn(1.6);
  else if (k === '-') zoomBtn(1 / 1.6);
  else if (k === '0') showAll();
  else if (k === '[') goSection(view.currentSection - 1);
  else if (k === ']') goSection(view.currentSection + 1);
  else if (k === '?') openShortcuts();
  else if (lower === 's') togglePanel('sections');
  else if (lower === 'c') togglePanel('focus');
  else if (lower === 't') togglePanel('time');
  else if (lower === 'k' && inTime()) playing ? pause() : play();
  else if (lower === 'd') setDark(!view.dark);
  else if (lower === 'f') fullScreen();
  else if (lower === 'n') toggleMini();
  else if (lower === 'e') setEditing(!view.editing);
  else if (lower === 'v' && view.editing) setTool('select');
  else if (lower === 'p' && view.editing) setTool('pen');
  else if (lower === 'r' && view.editing) setTool('eraser');
  else if (lower === 'm' && view.editing) setTool('marker');
  else if ((k === 'Delete' || k === 'Backspace') && view.editing && view.selBox) removeSelection();
  else if (k === 'Escape') {
    // Esc closes whatever is open; with nothing open it goes back to the list of notes.
    const open = Object.keys(panels).some(p => !$(p).hidden) || document.fullscreenElement;
    if (view.editing) {
      view.selBox ? setSelection([], []) : setEditing(false);
    } else if (open) closePanels();
    else leaveToList();
  } else if (k.startsWith('Arrow')) {
    stop();
    const dx = Number(k === 'ArrowRight') - Number(k === 'ArrowLeft'),
      dy = Number(k === 'ArrowDown') - Number(k === 'ArrowUp');
    if (view.editing && view.selBox) {
      const m = [1, 0, 0, 1, (dx * 8) / view.z, (dy * 8) / view.z],
        list = view.selS.slice(),
        imgs = view.selI.slice(),
        back = invert(m);
      run({ do: () => applyMatrix(list, imgs, m), undo: () => applyMatrix(list, imgs, back) });
      measureSelection();
    } else {
      view.cx += dx * step;
      view.cy += dy * step;
    }
    dirty();
  } else return;
  e.preventDefault();
});
