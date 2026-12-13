import { edits, manifest, archived } from './boot.js';

// Membership and names belong to the drawing. Visibility and locks belong to this reader.
// Old archives may have no layer table.
export const imported = manifest.layers || [{ id: 'source', name: 'Imported', visible: true }];
export const names = new Map(imported.map(({ id, name }) => [id, name]));
names.set('notes', 'Annotations');
for (const [id, name] of Object.entries(edits.layers || {})) names.set(id, name);
for (const { layer } of edits.ink || []) if (layer && !names.has(layer)) names.set(layer, layer.slice(0, 64));
export const opacity = new Map(imported.map(item => [item.id, item.opacity ?? 1]));
const key = 'layers:' + manifest.id + ':' + (manifest.generation || manifest.fingerprint);
let prefs;
try {
  prefs = JSON.parse(localStorage.getItem(key));
} catch {}
const defaults = test => imported.filter(test).map(item => item.id);
export const muted = new Set((!archived && prefs?.muted) || defaults(item => !item.visible));
export const locked = new Set(prefs?.locked || defaults(item => item.locked));
export let active = names.has(prefs?.active) ? prefs.active : 'notes';
export const writable = id => !muted.has(id) && !locked.has(id);
export function activate(id) {
  active = id;
  savePreferences();
}
export function savePreferences() {
  try {
    localStorage.setItem(key, JSON.stringify({ active, muted: [...muted], locked: [...locked] }));
  } catch {}
}
