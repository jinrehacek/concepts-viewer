import { names, active, activate, savePreferences, muted, locked, writable } from './layers.js';
import { $, view, toast } from './boot.js';
import { save } from './persistence.js';
import { buildChunks, used } from './geometry.js';
import { originalLayer, assignments, layer, removed, STRIDE, strokeCount, N0, HIDDEN } from './document.js';
import { uploadSpan } from './renderer.js';
import { flagAll, layoutChanged } from './strokes.js';
import { setSelection, onSelectionShown } from './selection.js';
import { run } from './history.js';

// The layers panel: choose the layer for new ink, move strokes between layers, hide, lock and rename them.
export function renderLayers() {
  $('layersButton').title = 'Layers · ' + names.get(active);
  const n = view.selS.length;
  $('layers').querySelector('.phead span')!.textContent = n ? `Move ${n} stroke${n > 1 ? 's' : ''} to…` : 'Layers';
  $('layerList').replaceChildren(
    ...Array.from(names, ([id, name]) => {
      const row = document.createElement('div');
      row.className = 'layerRow';
      const button = (label: string, action: () => void) => {
        const b = document.createElement('button');
        b.className = 'only';
        b.textContent = label;
        b.setAttribute('aria-label', label + ' ' + name);
        b.onclick = action;
        row.append(b);
        return b;
      };
      // With strokes selected, tapping a layer moves them there.
      const choose = button('Use', () => {
        if (view.selS.length) return moveToLayer(id);
        activate(id);
        renderLayers();
        $('layers').hidePopover();
      });
      choose.className = 'row' + (id === active ? ' here' : '');
      choose.setAttribute('aria-pressed', String(id === active));
      choose.disabled = !writable(id);
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = name;
      choose.replaceChildren(label);
      if (view.selS.length) {
        button('Move to', () => moveToLayer(id)).disabled = !writable(id);
      }
      button(muted.has(id) ? 'Show' : 'Hide', () => toggleLayer(id, muted));
      button(locked.has(id) ? 'Unlock' : 'Lock', () => toggleLayer(id, locked));
      button('Rename', () => nameLayer(id));
      return row;
    }).reverse(),
  );
}
function toggleLayer(id: string, setting: Set<string>) {
  setSelection([], []);
  if (setting.has(id)) setting.delete(id);
  else setting.add(id);
  if (setting === muted) {
    const list: number[] = [];
    for (let s = 0; s < strokeCount(); s++) if (layer[s] === id && !removed.has(s)) list.push(s);
    flagAll(list, muted.has(id) ? HIDDEN : 0);
    layoutChanged();
  }
  savePreferences();
  renderLayers();
}
// Without an id, this makes a new layer.
function nameLayer(id?: string) {
  const name = prompt('Layer name', names.get(id as string) || 'Layer ' + names.size)?.trim();
  if (!name) return;
  if (name.length > 64) return toast('Use up to 64 characters.');
  const key = id || crypto.randomUUID();
  names.set(key, name);
  if (!id) activate(key);
  renderLayers();
  save();
}
$('layers').addEventListener('beforetoggle', e => {
  if (e.newState === 'open') renderLayers();
});
$('addLayer').onclick = () => nameLayer();
renderLayers();

function moveToLayer(id: string) {
  const list = view.selS.slice(),
    before = list.map(s => layer[s]);
  const assign = (ids: string[]) => {
    list.forEach((s, i) => {
      layer[s] = ids[i];
      if (s < N0) {
        if (ids[i] === originalLayer[s]) assignments.delete(s);
        else assignments.set(s, ids[i]);
      }
    });
    buildChunks();
    uploadSpan(0, used / STRIDE);
    layoutChanged();
  };
  setSelection([], []);
  run({ do: () => assign(list.map(() => id)), undo: () => assign(before) });
  activate(id);
  renderLayers();
  $('layers').hidePopover();
}
onSelectionShown(renderLayers);
