// Modules set up the page as they load. The bare imports keep the load order from before editing and pointer code
// moved into modules of their own.
import './tools.js';
import { writable, active } from './layers.js';
import { $, toast, view, canvas, ptrs, calm } from './boot.js';
import { toWorld, dirty, stop, zoomAt, flyTo, zoomTarget, draw } from './camera.js';
import './persistence.js';
import { identity } from './document.js';
import './editing.js';
import './replay.js';
import './panels.js';
import './menu.js';
import './minimap.js';
import './ink.js';
import './live.js';
import './ink-metrics.js';
import { selectInside, strokeAt, setSelection } from './selection.js';
import { stroke, inkStyle, clearInk, rawInk, addSamples, beginInk, finishInk } from './wet-ink.js';
import { rub, beginErase, eraseAt, endErase } from './rubbing.js';
import { insideSelection, commitDrag } from './transform.js';
import './keys.js';

declare global {
  interface HTMLElementEventMap {
    pointerrawupdate: PointerEvent;
  }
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
let penId: number | null = null;
// The S Pen side button arrives as the barrel button (buttons bit 2), a pen's eraser end as bit 32.
// Pointerdown also names the button, which covers pens that report it there only.
const sideButton = (e: PointerEvent) => e.pointerType === 'pen' && !!(e.buttons & 34);
const sideButtonDown = (e: PointerEvent) =>
  sideButton(e) || (e.pointerType === 'pen' && (e.button === 2 || e.button === 5));
// Some pens report the side button while hovering. Only the nib (bit 1) or the eraser end (bit 32) touches the screen.
const touching = (e: PointerEvent) => e.pointerType !== 'pen' || !!(e.buttons & 33);
// Each gesture is named before it begins, as the pen's raw reports check it.
function startErase(e: PointerEvent, button: boolean) {
  gesture = 'erase';
  beginErase(e, button);
}
function startInk(e: PointerEvent) {
  if (!writable(active)) {
    gesture = 'blocked';
    return toast('Choose a visible, unlocked layer.');
  }
  gesture = 'ink';
  beginInk(e);
}
canvas.addEventListener(
  'pointerrawupdate',
  event => {
    if (!stroke || gesture !== 'ink' || event.pointerId !== penId || event.pointerType !== 'pen') return;
    rawInk(event);
  },
  { passive: true },
);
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
    startErase(e, true);
    return true;
  }
  if (!held && gesture === 'erase' && rub!.button && e.buttons & 1) {
    endErase(true);
    if (view.tool === 'pen' || view.tool === 'marker') startInk(e);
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
  if (view.tool === 'eraser' || sideButtonDown(e)) return startErase(e, view.tool !== 'eraser');
  addMode = e.shiftKey;
  if (view.tool !== 'select') return startInk(e);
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

// Other modules imported these from here before the ink in progress moved to wet-ink.ts.
export { boardDrawn } from './wet-ink.js';
export type { InkStyle } from './wet-ink.js';
