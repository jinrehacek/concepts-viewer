// Unsaved work from an earlier visit that the server won't take for this drawing: it was made on a version of the
// drawing that has since been replaced, or the server refused it. The reader decides what happens to it.
import { manifest, recovery, toast } from './boot.js';
import { save, settle, snapshot } from './persistence.js';
import { reconcile } from './remote.js';
import { type OutboxRecord, deleteRecord, latest } from './outbox.js';
import { OPEN_RECOVERY, RECOVERY, RECOVERY_CHOICE, type RecoveryInfo } from '../bridge.js';
import type { InkRecord } from './types.js';

const stuck = recovery?.stuck || [];

// Strokes written since the record's tab last heard from the server. Earlier ones belong to the replaced version.
function unsavedInk(record: OutboxRecord) {
  const now = JSON.parse(latest(record)),
    before = new Set(((JSON.parse(record.base).ink || []) as InkRecord[]).map(i => i.id));
  return {
    ink: ((now.ink || []) as InkRecord[]).filter(i => !before.has(i.id)),
    layers: (now.layers || {}) as Record<string, string>,
  };
}

// Edits to the old version's strokes point at stroke numbers, so only new handwriting can move across. True once the
// strokes are saved here, or kept on this device as part of this drawing: only then may the old records go.
async function carry() {
  const state = snapshot(),
    have = new Set(state.ink.map(i => i.id));
  let added = 0;
  for (const record of stuck) {
    const { ink, layers } = unsavedInk(record);
    for (const { replaySource: _, replayOrder: __, ...stroke } of ink) {
      if (have.has(stroke.id)) continue;
      have.add(stroke.id);
      if (stroke.layer && !(stroke.layer in state.layers) && layers[stroke.layer])
        state.layers[stroke.layer] = layers[stroke.layer];
      state.ink.push(stroke as InkRecord);
      added++;
    }
  }
  if (!reconcile(state)) {
    toast('Those strokes couldn’t be added. Download them instead.', 6000);
    return false;
  }
  save();
  if (!(await settle())) {
    toast('This device couldn’t keep the added strokes. Download them before you close this page.', 8000);
    return false;
  }
  toast(`Added ${added} stroke${added === 1 ? '' : 's'} from your earlier visit.`);
  return true;
}

function download() {
  const file = {
    note: manifest.id,
    title: manifest.title,
    unsaved: stuck.map(r => ({
      drawing: r.generation,
      kept: new Date(r.updated).toISOString(),
      edits: JSON.parse(latest(r)),
    })),
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  a.download = `${manifest.title} unsaved edits.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

if (stuck.length) {
  const info: RecoveryInfo = { strokes: stuck.reduce((n, r) => n + unsavedInk(r).ink.length, 0) };
  document.getElementById('ui')!.setAttribute(RECOVERY, JSON.stringify(info));
  dispatchEvent(new Event(OPEN_RECOVERY));
  addEventListener(RECOVERY_CHOICE, async event => {
    const choice = (event as CustomEvent<string>).detail;
    if (choice === 'download') return download();
    // The dialog closed on the choice. If carrying failed, the earlier work stays and the dialog comes back.
    if (choice === 'carry' && !(await carry())) return dispatchEvent(new Event(OPEN_RECOVERY));
    for (const record of stuck) await deleteRecord(record.key).catch(() => {});
    stuck.length = 0;
    document.getElementById('ui')!.removeAttribute(RECOVERY);
  });
}
