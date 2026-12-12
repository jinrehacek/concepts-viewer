import { $, view, canvas, ptrs, calm } from './boot.js';
import { toWorld, dirty, stop, W, H, zoomAt, flyTo, zoomTarget, draw, fitView, clampZ } from './camera.js';
import { isIdentity } from './persistence.js';
import { invert, identity } from './document.js';
import { run, applyMatrix, measureSelection, inkColor, selectInside, strokeAt, setSelection, appendStroke, setHidden, redo, undo, duplicateSelection, setEditing, setTool, removeSelection } from './editing.js';
import { inTime, playing, pause, play } from './replay.js';
import { goSection, togglePanel, panels, closePanels } from './panels.js';
import { setDark, fullScreen, leaveToList } from './menu.js';
import { toggleMini } from './minimap.js';

// ---- Pointers
let pinch = null, vx = 0, vy = 0, lastMove = 0, lastTap = 0, tapX = 0, tapY = 0, moved = 0;
let gesture = null, lasso = [], grabX = 0, grabY = 0, inkPts = [], addMode = false;
const clearOverlay = () => { lasso = []; $('lassoPath').setAttribute('points', ''); $('inkPath').setAttribute('points', ''); };
const insideSelection = (sx, sy) => {
  if (!view.selBox) return false;
  const [x, y] = toWorld(sx, sy), m = 8 / view.z;
  return x > view.selBox[0] - m && x < view.selBox[2] + m && y > view.selBox[1] - m && y < view.selBox[3] + m;
};
const inkWidth = () => view.tool === 'marker' ? Math.min(60, Math.max(7, 15 / view.z)) : Math.min(12, Math.max(1, 2.7 / view.z));
const commitDrag = () => {
  const m = view.drag.m, list = view.selS.slice(), imgs = view.selI.slice();
  view.drag = null; $('box').classList.remove('busy');
  if (isIdentity(m)) return dirty();
  const inverse = invert(m);
  run({ do: () => applyMatrix(list, imgs, m), undo: () => applyMatrix(list, imgs, inverse) });
  measureSelection(); dirty();
};
canvas.addEventListener('pointerdown', e => {
  stop();
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); pinch = null; vx = vy = 0; moved = 0; lastMove = performance.now();
  if (e.pointerType === 'pen') view.stylusSeen = true;
  const fingerLooks = e.pointerType === 'touch' && view.stylusSeen && view.tool !== 'select';
  if (!view.editing || view.spaceHeld || e.button === 1 || fingerLooks) { gesture = 'view'; canvas.classList.add('drag'); return; }
  if (ptrs.size > 1) { gesture = 'view'; clearOverlay(); inkPts = []; view.drag = null; $('box').classList.remove('busy'); dirty(); return; }
  addMode = e.shiftKey;
  if (view.tool !== 'select') { gesture = 'ink'; inkPts = [...toWorld(e.clientX, e.clientY)]; const c = view.tool === 'marker' ? (inkColor & 0xffffff) | 0x5a000000 : inkColor;
    const p = $('inkPath'); p.setAttribute('stroke', `rgb(${c & 255},${c >> 8 & 255},${c >> 16 & 255})`); p.setAttribute('stroke-opacity', view.tool === 'marker' ? .35 : 1); p.setAttribute('stroke-width', inkWidth() * view.z); return; }
  if (!addMode && insideSelection(e.clientX, e.clientY)) { gesture = 'move'; [grabX, grabY] = toWorld(e.clientX, e.clientY); view.drag = { m: identity.slice() }; return; }
  gesture = 'lasso'; lasso = [e.clientX, e.clientY];
});
canvas.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId);
  if (!p) { if (view.editing && view.tool === 'select') canvas.classList.toggle('over', insideSelection(e.clientX, e.clientY)); return; }
  const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
  moved += Math.hypot(dx, dy);
  if (gesture === 'lasso') {
    if (Math.hypot(e.clientX - lasso[lasso.length - 2], e.clientY - lasso[lasso.length - 1]) > 5) { lasso.push(e.clientX, e.clientY); $('lassoPath').setAttribute('points', lasso.join(' ')); }
    return;
  }
  if (gesture === 'ink') {
    const [x, y] = toWorld(e.clientX, e.clientY), n = inkPts.length;
    if (Math.hypot(x - inkPts[n - 2], y - inkPts[n - 1]) * view.z > 1.5) {
      inkPts.push(x, y);
      const screen = [];
      for (let i = 0; i < inkPts.length; i += 2) screen.push((inkPts[i] - view.cx) * view.z + W / 2, (inkPts[i + 1] - view.cy) * view.z + H / 2);
      $('inkPath').setAttribute('points', screen.join(' '));
    }
    return;
  }
  if (gesture === 'move') { const [x, y] = toWorld(e.clientX, e.clientY); view.drag.m = [1, 0, 0, 1, x - grabX, y - grabY]; $('box').classList.toggle('busy', moved > 2); dirty(); return; }
  if (ptrs.size === 1 && gesture !== 'pinching') {
    const now = performance.now(), dt = Math.max(1, now - lastMove); lastMove = now;
    vx = vx * .7 + dx / dt * .3; vy = vy * .7 + dy / dt * .3;
    view.cx -= dx / view.z; view.cy -= dy / view.z; dirty();
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch) { view.cx -= (mx - pinch.mx) / view.z; view.cy -= (my - pinch.my) / view.z; zoomAt(mx, my, d / pinch.d); }
    pinch = { mx, my, d };
  }
});
const release = e => {
  if (!ptrs.delete(e.pointerId)) return;
  pinch = null;
  if (ptrs.size) return;
  canvas.classList.remove('drag');
  const g = gesture; gesture = null;
  if (g === 'lasso') {
    const poly = [];
    for (let i = 0; i < lasso.length; i += 2) poly.push(...toWorld(lasso[i], lasso[i + 1]));
    const enough = lasso.length >= 8;
    clearOverlay();
    if (enough) selectInside(poly, addMode);
    else {
      const [x, y] = toWorld(e.clientX, e.clientY), s = strokeAt(x, y);
      if (s >= 0) setSelection(addMode ? [...new Set([...view.selS, s])] : [s], addMode ? view.selI : []);
      else if (!addMode) setSelection([], []);
    }
    return;
  }
  if (g === 'ink') {
    const pts = inkPts.slice(); inkPts = [];
    clearOverlay();
    if (pts.length >= 2) {
      const marker = view.tool === 'marker', w = inkWidth(), c = marker ? (inkColor & 0xffffff) | 0x5a000000 : inkColor;
      const s = appendStroke(pts, w, c, 0, 0);
      run({ do: () => setHidden([s], [], false), undo: () => setHidden([s], [], true) });
    }
    return;
  }
  if (g === 'move') return commitDrag();
  if (view.editing && g !== 'view') return;
  const now = performance.now();
  if (moved < 8) {
    if (now - lastTap < 320 && Math.hypot(e.clientX - tapX, e.clientY - tapY) < 30) { flyTo(zoomTarget(e.clientX, e.clientY, 2)); lastTap = 0; }
    else { lastTap = now; tapX = e.clientX; tapY = e.clientY; }
  } else if (!calm && !view.editing && now - lastMove < 60 && Math.hypot(vx, vy) > .15) {
    let t = now;
    const glide = at => {
      const dt = at - t; t = at; const f = Math.exp(-dt / 240);
      view.cx -= vx * dt / view.z; view.cy -= vy * dt / view.z; vx *= f; vy *= f; draw();
      view.inertia = Math.hypot(vx, vy) > .02 ? requestAnimationFrame(glide) : 0;
    };
    view.inertia = requestAnimationFrame(glide);
  }
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

// Resize and rotate handles
const handleDrag = (el, kind) => {
  let anchor, start, angle0;
  el.addEventListener('pointerdown', e => {
    e.stopPropagation();
    try { el.setPointerCapture(e.pointerId); } catch {}
    const [x, y] = toWorld(e.clientX, e.clientY);
    anchor = kind === 'scale' ? [view.selBox[0], view.selBox[1]] : [(view.selBox[0] + view.selBox[2]) / 2, (view.selBox[1] + view.selBox[3]) / 2];
    start = Math.max(1e-3, Math.hypot(x - anchor[0], y - anchor[1])); angle0 = Math.atan2(y - anchor[1], x - anchor[0]);
    view.drag = { m: identity.slice() }; $('box').classList.add('busy');
  });
  el.addEventListener('pointermove', e => {
    if (!view.drag || !anchor) return;
    const [x, y] = toWorld(e.clientX, e.clientY), [ax, ay] = anchor;
    let a = 1, b = 0, c = 0, d = 1;
    if (kind === 'scale') a = d = Math.max(.05, Math.hypot(x - ax, y - ay) / start);
    else { let t = Math.atan2(y - ay, x - ax) - angle0; if (e.shiftKey) t = Math.round(t / (Math.PI / 12)) * Math.PI / 12; a = d = Math.cos(t); b = Math.sin(t); c = -b; }
    view.drag.m = [a, b, c, d, ax - a * ax - c * ay, ay - b * ax - d * ay];
    dirty();
  });
  const end = () => { if (view.drag && anchor) { anchor = null; commitDrag(); } };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
};
handleDrag($('hScale'), 'scale'); handleDrag($('hTurn'), 'turn');

const zoomBtn = f => flyTo(zoomTarget(W / 2, H / 2, f), 240);
const showAll = () => flyTo(fitView(), 420);
$('in').onclick = () => zoomBtn(1.6);
$('out').onclick = () => zoomBtn(1 / 1.6);
$('fit').onclick = showAll;
// The zoom readout resets to actual size around the middle of the screen.
$('pct').onclick = () => flyTo({ cx: view.cx, cy: view.cy, z: clampZ(1) }, 320);
addEventListener('keyup', e => { if (e.key === ' ') { view.spaceHeld = false; canvas.classList.remove('drag'); } });
addEventListener('keydown', e => {
  if ($('keys').open) return;
  const k = e.key, mod = e.ctrlKey || e.metaKey;
  if (mod && k.toLowerCase() === 'z' && view.editing) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k.toLowerCase() === 'd' && view.editing) { e.preventDefault(); return duplicateSelection(); }
  if (mod || e.altKey) return;
  if (e.target.tagName === 'INPUT' && k.startsWith('Arrow')) return;
  const step = 120 / view.z, lower = k.toLowerCase();
  if (k === ' ') { if (view.editing) view.spaceHeld = true; else if (inTime()) playing ? pause() : play(); }
  else if (k === '+' || k === '=') zoomBtn(1.6);
  else if (k === '-') zoomBtn(1 / 1.6);
  else if (k === '0') showAll();
  else if (k === '[') goSection(view.currentSection - 1);
  else if (k === ']') goSection(view.currentSection + 1);
  else if (k === '?') $('keys').showModal();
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
  else if (lower === 'm' && view.editing) setTool('marker');
  else if ((k === 'Delete' || k === 'Backspace') && view.editing && view.selBox) removeSelection();
  else if (k === 'Escape') {
    // Esc closes whatever is open; with nothing open it goes back to the list of notes.
    const open = Object.keys(panels).some(p => !$(p).hidden) || document.fullscreenElement || document.querySelector('dialog[open]');
    if (view.editing) { view.selBox ? setSelection([], []) : setEditing(false); } else if (open) closePanels(); else leaveToList();
  }
  else if (k.startsWith('Arrow')) {
    stop();
    const dx = (k === 'ArrowRight') - (k === 'ArrowLeft'), dy = (k === 'ArrowDown') - (k === 'ArrowUp');
    if (view.editing && view.selBox) { const m = [1, 0, 0, 1, dx * 8 / view.z, dy * 8 / view.z], list = view.selS.slice(), imgs = view.selI.slice(), back = invert(m); run({ do: () => applyMatrix(list, imgs, m), undo: () => applyMatrix(list, imgs, back) }); measureSelection(); }
    else { view.cx += dx * step; view.cy += dy * step; }
    dirty();
  } else return;
  e.preventDefault();
});
