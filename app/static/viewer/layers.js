import { edits, manifest, archived } from './boot.js';

// Membership and names belong to the drawing. Visibility and locks belong to this reader.
export const names = new Map([['source', 'Imported'], ['notes', 'Annotations'], ...Object.entries(edits.layers || {})]);
const key = 'layers:' + manifest.id + ':' + (manifest.generation || manifest.fingerprint);
let prefs;
try { prefs = JSON.parse(localStorage.getItem(key)); } catch {}
export const muted = new Set(archived ? [] : prefs?.muted);
export const locked = new Set(prefs?.locked);
export let active = names.has(prefs?.active) ? prefs.active : 'notes';
export const writable = id => !muted.has(id) && !locked.has(id);
export function activate(id) {
  active = id;
  savePreferences();
}
export function savePreferences() {
  try { localStorage.setItem(key, JSON.stringify({ active, muted: [...muted], locked: [...locked] })); } catch {}
}
