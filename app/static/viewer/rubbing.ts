import { inkWidth, wholeStroke } from './tools.js';
import { $, view } from './boot.js';
import { toWorld } from './camera.js';
import { save } from './persistence.js';
import { setSelection } from './selection.js';
import { eraseStep, recordErase, dropErase } from './erasing.js';
import type { EraseStep } from './erasing.js';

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
let rub: Rub | null = null;
// Erasing happens as the pen moves, at most once a frame, and saves as one undo step when it lifts.
function beginErase(e: PointerEvent, button: boolean) {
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

export { rub, beginErase, eraseAt, endErase };
