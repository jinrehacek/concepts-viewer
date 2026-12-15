// Three-way merge of edit states, as merge_edits in app/edits.py does it: what `mine` changed since `base`, applied
// on top of `theirs`. Where both sides changed the same item, mine wins. The server merges saves that crossed; this
// copy merges a save kept offline when the server no longer has its base. Pure, so it runs in tests/merge.mjs.

type State = Record<string, unknown>;
type Ink = { id: string; [field: string]: unknown };

const MAPS = ['strokes', 'images', 'colors', 'layers', 'assignments', 'widths'];
const ALWAYS = ['strokes', 'images', 'colors'];
const SETS = ['hidden', 'hiddenImages'];
// Equality as Python's ==: arrays in order, objects whatever order their keys were written in. Records saved by
// other clients keep their own key order, and the viewer rebuilds its own.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]));
  const ka = Object.keys(a),
    kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every(k => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}
const map = (state: State, kind: string) => (state[kind] || {}) as Record<string, unknown>;

export function mergeEdits(base: State, mine: State, theirs: State): State {
  const out: State = {};
  for (const kind of MAPS) {
    const b = map(base, kind),
      m = map(mine, kind),
      merged = { ...map(theirs, kind) };
    for (const k of new Set([...Object.keys(b), ...Object.keys(m)])) {
      if (same(m[k], b[k])) continue;
      if (k in m) merged[k] = m[k];
      else delete merged[k];
    }
    if (ALWAYS.includes(kind) || Object.keys(merged).length || kind in mine) out[kind] = merged;
  }
  for (const kind of SETS) {
    const [b, m, t] = [base, mine, theirs].map(s => new Set((s[kind] || []) as number[]));
    const kept = [...t, ...[...m].filter(x => !b.has(x))].filter(x => !(b.has(x) && !m.has(x)));
    out[kind] = [...new Set(kept)].sort((x, y) => x - y);
  }
  const [before, after, merged] = [base, mine, theirs].map(s => new Map(((s.ink || []) as Ink[]).map(i => [i.id, i])));
  for (const id of before.keys()) if (!after.has(id)) merged.delete(id);
  for (const [id, stroke] of after) if (!same(before.get(id), stroke)) merged.set(id, stroke);
  out.ink = [...merged.values()];
  // Fields this file doesn't know, such as ones newer viewers add, merge as single values.
  const known = new Set([...MAPS, ...SETS, 'ink', 'rev', 'save']);
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(base)])) {
    if (known.has(k)) continue;
    const value = same(mine[k], base[k]) ? theirs[k] : mine[k];
    if (value !== undefined) out[k] = value;
  }
  return out;
}
