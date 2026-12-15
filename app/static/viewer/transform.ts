import { $, view } from './boot.js';
import { toWorld, dirty } from './camera.js';
import { isIdentity } from './persistence.js';
import { invert, identity } from './document.js';
import { run } from './history.js';
import { applyMatrix } from './strokes.js';
import { measureSelection } from './selection.js';

// Moving, resizing and rotating the selection.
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

export { insideSelection, commitDrag };
