// The bare imports keep the load order from before this file was split. See pointers.ts.
import './erase.js';
import { $, view, toast, archived, canvas } from './boot.js';
import { saves } from './persistence.js';
import {
  colors,
  layer,
  offsets,
  counts,
  P,
  widths,
  overrides,
  dashes,
  straight,
  Q,
  scaleOf,
  N0,
  cum,
  identity,
  STRIDE,
} from './document.js';
import { rangeMain, rangeLite, data } from './geometry.js';
import { uploadSpan } from './renderer.js';
import { stop } from './camera.js';
import { closePanels } from './panels.js';
import './color.js';
import { record, run } from './history.js';
import { appendStroke, setHidden, refreshBounds, layoutChanged } from './strokes.js';
import { measureSelection, setSelection } from './selection.js';
import { syncStrip } from './strip.js';
import { showSwatches } from './swatches.js';
import './layer-panel.js';

// ---- Editing: entering and leaving edit mode, tools, and the selection's own buttons.
function setEditing(on: boolean) {
  if (archived) return;
  view.editing = on;
  if (!on) $('layers').hidePopover();
  if (!on) {
    setSelection([], []);
    setTool('select');
  }
  stop();
  canvas.classList.toggle('pick', on);
  $('view').hidden = on;
  $('edit').hidden = !on;
  if (on) {
    closePanels();
    toast('Circle or tap to select. Two fingers look around.');
  }
  syncStrip();
}
function setTool(name: string) {
  view.tool = name;
  showSwatches();
  for (const b of document.querySelectorAll<HTMLElement>('.tool')) b.classList.toggle('on', b.dataset.tool === name);
  if (name !== 'select') setSelection([], []);
  syncStrip();
}
$('pick').onclick = () => setEditing(true);
$('done').onclick = () => setEditing(false);
document.querySelectorAll<HTMLElement>('.tool').forEach(b => {
  b.onclick = () => setTool(b.dataset.tool!);
});
const removeSelection = () => {
  const list = view.selS.slice(),
    imgs = view.selI.slice();
  setSelection([], []);
  run({ do: () => setHidden(list, imgs, true), undo: () => setHidden(list, imgs, false) });
};
const duplicateSelection = () => {
  if (!view.selS.length) return toast('Pasted images can’t be duplicated yet.');
  const gap = 34 / view.z,
    made: number[] = [];
  for (const s of view.selS) {
    const o = offsets[s],
      pts = Array.from(P.subarray(2 * o, 2 * (o + counts[s])));
    for (let i = 0; i < pts.length; i += 2) {
      pts[i] += gap;
      pts[i + 1] += gap;
    }
    made.push(
      appendStroke(pts, widths[s], colors[s], straight[s], dashes[s], Q.slice(o, o + counts[s]), { group: layer[s] }),
    );
  }
  const cmd = { do: () => setHidden(made, [], false), undo: () => setHidden(made, [], true) };
  record(cmd);
  setSelection(made, []);
};
$('del').onclick = removeSelection;
$('dup').onclick = duplicateSelection;
$('reset').onclick = async () => {
  if (!confirm('Put everything back as uploaded? This removes your layers, moves, colours, deletions and new ink.'))
    return;
  const outcome = await saves.reset();
  if (outcome === 'sent') location.reload();
  else if (outcome === 'waiting')
    toast('Couldn’t put everything back: earlier changes haven’t reached the server yet. Try again online.', 8000);
  else if (outcome === 'unkept')
    toast('Couldn’t put everything back: the server didn’t answer, and this device has no room to keep it.', 8000);
};

$('size').onchange = () => {
  if (view.tool !== 'select' || !view.selS.length) return;
  const list = view.selS.slice(),
    before = list.map(s => widths[s]),
    width = $<HTMLInputElement>('size').valueAsNumber;
  const old = list.map(s => overrides.get(s));
  const resizeInk = (values: number[], restore: boolean) => {
    let lo = Infinity,
      hi = 0;
    list.forEach((s, i) => {
      const ratio = values[i] / widths[s];
      widths[s] = values[i];
      if (s < N0) {
        if (restore && old[i] == null) overrides.delete(s);
        else overrides.set(s, restore ? old[i]! : values[i] / scaleOf(cum.strokes.get(s) || identity));
      }
      for (const [start, count] of [rangeMain[s], rangeLite[s]]) {
        for (let j = start; j < start + count; j++) data[j * STRIDE + 4] *= ratio;
        lo = Math.min(lo, start);
        hi = Math.max(hi, start + count);
      }
      refreshBounds(s);
    });
    if (hi > lo) uploadSpan(lo, hi);
    measureSelection();
    layoutChanged();
  };
  run({
    do: () =>
      resizeInk(
        list.map(() => width),
        false,
      ),
    undo: () => resizeInk(before, true),
  });
};

export { setEditing, setTool, removeSelection, duplicateSelection };
// remote.ts imports these from here.
export { appendStroke, setHidden, redrawStrokes } from './strokes.js';
export { setSelection } from './selection.js';
export { renderLayers } from './layer-panel.js';
