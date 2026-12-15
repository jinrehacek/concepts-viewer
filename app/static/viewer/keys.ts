import { $, view, canvas } from './boot.js';
import { stop, W, H, flyTo, zoomTarget, fitView, clampZ, dirty } from './camera.js';
import { invert } from './document.js';
import { run, undo, redo } from './history.js';
import { applyMatrix } from './strokes.js';
import { measureSelection, setSelection } from './selection.js';
import { duplicateSelection, setEditing, setTool, removeSelection } from './editing.js';
import { inTime, playing, pause, play } from './replay.js';
import { goSection, togglePanel, panels, closePanels } from './panels.js';
import { setDark, fullScreen, leaveToList } from './menu.js';
import { toggleMini } from './minimap.js';
import { modalOpen, openShortcuts } from '../bridge.js';

// Keyboard shortcuts, and the zoom buttons that share their actions.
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
