import { names, imported, active, activate } from './layers.js';
import { $, view, manifest } from './boot.js';
import {
  N0,
  strokeCount,
  inkIds,
  cum,
  identity,
  asMatrix,
  scaleOf,
  file,
  offsets,
  counts,
  P,
  Q,
  widths,
  colors,
  dashes,
  straight,
  STRAIGHT,
  WASH,
  layer,
  originalLayer,
  assignments,
  overrides,
  recolored,
  removed,
  hidden,
  times,
  replayOrder,
  replaySource,
  setPoints,
} from './document.js';
import { images, removedImages, hiddenImages, moveQuad, imageBox } from './images.js';
import { appendStroke, redrawStrokes, setHidden, setSelection, renderLayers } from './editing.js';
import { rememberInk, snapshot } from './persistence.js';
import { renderFocus } from './panels.js';
import type { Edits, InkRecord, Matrix } from './types.js';
import { paper } from './paper.js';

// ---- Bring this tab to another editor's saved state in place. Stroke indices never change, so local undo still
// finds its strokes. Returns false when the state can't be reproduced here; the caller then reloads.
const sameMatrix = (a: Matrix, b: Matrix) => a.length === b.length && a.every((v, i) => v === b[i]);
const keysOf = (...maps: (Map<number, unknown> | Set<number> | Record<string, unknown>)[]) => {
  const out = new Set<number>();
  for (const m of maps) for (const k of m instanceof Map || m instanceof Set ? m.keys() : Object.keys(m)) out.add(+k);
  return out;
};
// Colours built with bit operations are signed. The server stores them unsigned.
const color32 = (c: number) => c >>> 0;

export function reconcile(state: Edits) {
  const selS = view.selS,
    selI = view.selI;
  setSelection([], []);
  if (!layerNames(state)) return false;
  const changed = new Set<number>(),
    show: number[] = [],
    hide: number[] = [],
    showImages: number[] = [],
    hideImages: number[] = [];
  if (!importedStrokes(state, changed)) return false;

  const hiddenIn = new Set(state.hidden || []);
  for (const s of hiddenIn) if (s >= 0 && s < N0 && !removed.has(s)) hide.push(s);
  for (const s of removed) if (s < N0 && !hiddenIn.has(s)) show.push(s);

  const placed = state.images || {};
  for (const i of keysOf(cum.images, placed)) {
    const im = images[i];
    if (!im) return false;
    const m = placed[i] ? asMatrix(placed[i]) : identity;
    if (sameMatrix(m, cum.images.get(i) || identity)) continue;
    im.flat.set(manifest.images[i].quad.flat());
    moveQuad(im.flat, m);
    imageBox(im);
    if (placed[i]) cum.images.set(i, m);
    else cum.images.delete(i);
  }
  const hiddenImagesIn = new Set(state.hiddenImages || []);
  for (const i of hiddenImagesIn) if (images[i] && !removedImages.has(i)) hideImages.push(i);
  for (const i of removedImages) if (!hiddenImagesIn.has(i)) showImages.push(i);

  const added = ink(state, changed, show, hide);
  if (!added) return false;
  redrawStrokes([...changed]);
  for (const i of added) if (!appendInk(i)) return false;
  if (hide.length || hideImages.length) setHidden(hide, hideImages, true);
  if (show.length || showImages.length) setHidden(show, showImages, false);
  setSelection(
    selS.filter(s => !hidden.has(s)),
    selI.filter(i => !hiddenImages.has(i)),
  );
  renderLayers();
  if (!$('focus').hidden) renderFocus();
  // The server keeps the paper when a save leaves it out, so a state without one changes nothing here.
  if (state.paper) paper.current = { ...state.paper };
  return matches(snapshot(), state);
}

function layerNames(state: Edits) {
  // A tab from before layers sends none. Keep what this tab knows.
  if (!state.layers) return true;
  const wanted = new Map(imported.map(({ id, name }) => [id, name]));
  wanted.set('notes', 'Annotations');
  for (const [id, name] of Object.entries(state.layers)) wanted.set(id, name);
  for (const { layer: id } of state.ink || []) if (id && !wanted.has(id)) wanted.set(id, id.slice(0, 64));
  for (const [id, name] of wanted) names.set(id, name);
  for (const id of [...names.keys()]) if (!wanted.has(id) && !layer.includes(id)) names.delete(id);
  if (!names.has(active)) activate('notes');
  return true;
}

// Imported strokes are rebuilt from the file and the incoming transform, never from accumulated moves.
function importedStrokes(state: Edits, changed: Set<number>) {
  const moves = state.strokes || {},
    widthsIn = state.widths || {},
    colorsIn = state.colors || {},
    groups = state.assignments || {};
  for (const s of keysOf(cum.strokes, moves, overrides, widthsIn, recolored, colorsIn, assignments, groups)) {
    if (!(s >= 0 && s < N0)) continue;
    const m = moves[s] ? asMatrix(moves[s]) : identity,
      k = scaleOf(m);
    if (!sameMatrix(m, cum.strokes.get(s) || identity)) {
      for (let i = offsets[s], end = i + counts[s]; i < end; i++) {
        const x = file.points[2 * i],
          y = file.points[2 * i + 1];
        P[2 * i] = m[0] * x + m[2] * y + m[4];
        P[2 * i + 1] = m[1] * x + m[3] * y + m[5];
      }
      dashes[s] = file.dashes[s] * k;
      if (moves[s]) cum.strokes.set(s, m);
      else cum.strokes.delete(s);
      changed.add(s);
    }
    const width = (widthsIn[s] ?? file.widths[s]) * k;
    if (widthsIn[s] !== undefined) overrides.set(s, widthsIn[s]);
    else overrides.delete(s);
    // Repeated local moves leave rounding differences. Those aren't edits.
    if (Math.abs(widths[s] - width) > 1e-7 * width) {
      widths[s] = width;
      changed.add(s);
    }
    const c = colorsIn[s] ?? file.colors[s];
    if (colorsIn[s] !== undefined) recolored.add(s);
    else recolored.delete(s);
    if (color32(colors[s]) !== color32(c)) {
      colors[s] = c;
      changed.add(s);
    }
    const group = groups[s] ?? originalLayer[s];
    if (!names.has(group)) return false;
    if (groups[s] !== undefined) assignments.set(s, group);
    else assignments.delete(s);
    if (layer[s] !== group) {
      layer[s] = group;
      changed.add(s);
    }
  }
  return true;
}

// Updates ink this tab already has and returns the strokes it lacks.
function ink(state: Edits, changed: Set<number>, show: number[], hide: number[]) {
  const index = new Map<string, number>(),
    seen = new Set<string>(),
    added: InkRecord[] = [];
  for (let s = N0; s < strokeCount(); s++) index.set(inkIds[s], s);
  for (const i of state.ink || []) {
    seen.add(i.id);
    const s = index.get(i.id);
    if (s === undefined) {
      added.push(i);
      continue;
    }
    const source = replaySource[s] !== inkIds[s] ? replaySource[s] : undefined;
    // Replay position is fixed when a stroke is made. A change means a different stroke.
    if (
      times[s] !== i.t ||
      source !== i.replaySource ||
      (i.replayOrder !== undefined && i.replayOrder !== replayOrder[s])
    )
      return null;
    rememberInk(i);
    if (removed.has(s)) show.push(s);
    const flags = (i.s ? STRAIGHT : 0) | (i.h ? WASH : 0),
      n = i.p.length / 2,
      o = offsets[s];
    let moved = n !== counts[s] || flags !== straight[s];
    for (let k = 0; !moved && k < 2 * n; k++) moved = Math.abs(P[2 * o + k] - i.p[k]) > 0.006;
    for (let k = 0; !moved && k < n; k++) moved = Q[o + k] !== (i.q ? i.q[k] : 128);
    if (moved) {
      setPoints(s, i.p, i.q);
      straight[s] = flags;
      changed.add(s);
    }
    if (widths[s] !== i.w) {
      widths[s] = i.w;
      changed.add(s);
    }
    if (color32(colors[s]) !== color32(i.c)) {
      colors[s] = i.c;
      changed.add(s);
    }
    const group = i.layer || 'notes';
    if (layer[s] !== group) {
      layer[s] = group;
      changed.add(s);
    }
  }
  for (let s = N0; s < strokeCount(); s++) if (!removed.has(s) && !seen.has(inkIds[s])) hide.push(s);
  return added;
}

function appendInk(i: InkRecord) {
  const flags = (i.s ? STRAIGHT : 0) | (i.h ? WASH : 0),
    group = i.layer || 'notes';
  // Eraser pieces replay where the stroke they were cut from does.
  if (i.replaySource !== undefined || i.replayOrder! < N0) {
    // Without a source, the order was just checked.
    const original = i.replaySource !== undefined ? inkIds.indexOf(i.replaySource, N0) : i.replayOrder!;
    if (original < 0) return false;
    rememberInk(i);
    appendStroke(i.p, i.w, i.c, flags, 0, i.q, { group, key: i.id, time: i.t, original });
  } else {
    rememberInk(i);
    appendStroke(i.p, i.w, i.c, flags, 0, i.q, { group, key: i.id, time: i.t, order: i.replayOrder });
  }
  return true;
}

// The patched tab must produce exactly the incoming state, or the next save would undo another editor's work.
function matches(local: ReturnType<typeof snapshot>, state: Edits) {
  const sameMap = <T>(a: Record<string, T> = {}, b: Record<string, T> = {}, f: (x: T) => unknown = x => x) => {
    const ka = Object.keys(a);
    return (
      ka.length === Object.keys(b).length &&
      ka.every(k => k in b && JSON.stringify(f(a[k])) === JSON.stringify(f(b[k])))
    );
  };
  const sameSet = (a: number[] = [], b: number[] = []) =>
    a.length === b.length && new Set([...a, ...b]).size === a.length;
  if (!sameMap(local.strokes, state.strokes, asMatrix) || !sameMap(local.images, state.images, asMatrix)) return false;
  if (
    !sameMap(local.colors, state.colors, color32) ||
    !sameSet(local.hidden, state.hidden) ||
    !sameSet(local.hiddenImages, state.hiddenImages)
  )
    return false;
  if (state.paper && (local.paper?.kind !== state.paper.kind || local.paper.spacing !== state.paper.spacing))
    return false;
  if (state.layers) {
    // Loading names a layer that only ink refers to, as layers.js does.
    const layers: Record<string, string> = { notes: 'Annotations', ...state.layers };
    for (const { layer: id } of state.ink || [])
      if (id && !(id in layers) && !imported.some(l => l.id === id)) layers[id] = id.slice(0, 64);
    if (
      !(
        sameMap(local.layers, layers) &&
        sameMap(local.assignments, state.assignments) &&
        sameMap(local.widths, state.widths)
      )
    )
      return false;
  }
  const mine = new Map(local.ink.map(i => [i.id, i])),
    theirs = state.ink || [];
  if (mine.size !== theirs.length) return false;
  for (const i of theirs) {
    const own = mine.get(i.id);
    if (!own) return false;
    for (const key of new Set([...Object.keys(own), ...Object.keys(i)])) {
      const a = own[key],
        b = i[key];
      if (key === 'replayOrder' && b === undefined) continue;
      if (
        key === 'p'
          ? (a as number[]).length !== (b as number[]).length ||
            (a as number[]).some((v, k) => Math.abs(v - (b as number[])[k]) > 0.011)
          : key === 'c'
            ? color32(a as number) !== color32(b as number)
            : JSON.stringify(a) !== JSON.stringify(b)
      )
        return false;
    }
  }
  return true;
}
