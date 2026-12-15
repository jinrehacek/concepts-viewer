import { $, ptrs } from './boot.js';
import { save } from './persistence.js';
import { setSelection } from './selection.js';

// An undoable change.
interface Command {
  do: () => void;
  undo: () => void;
}

// ---- Editing. Changes are saved beside the note, never written into it.
const undoStack: Command[] = [],
  redoStack: Command[] = [];
const syncHistory = () => {
  $<HTMLButtonElement>('undo').disabled = !undoStack.length;
  $<HTMLButtonElement>('redo').disabled = !redoStack.length;
};
const record = (cmd: Command) => {
  undoStack.push(cmd);
  redoStack.length = 0;
  syncHistory();
  save();
};
const run = (cmd: Command) => {
  cmd.do();
  record(cmd);
};
// A gesture in progress can already have changed the drawing (erasing does, frame by frame) without recording it yet.
const undo = () => {
  if (ptrs.size) return;
  const c = undoStack.pop();
  if (!c) return;
  setSelection([], []);
  c.undo();
  redoStack.push(c);
  syncHistory();
  save();
};
const redo = () => {
  if (ptrs.size) return;
  const c = redoStack.pop();
  if (!c) return;
  setSelection([], []);
  c.do();
  undoStack.push(c);
  syncHistory();
  save();
};
$('undo').onclick = undo;
$('redo').onclick = redo;

export { record, run, undo, redo };
