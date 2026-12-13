import { $ } from './boot.js';

// Tool settings belong to this device, like a pen case. They never go into the note's edits.
const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const write = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
};

// The scale is nominal. One drawing unit is labelled one mm at every zoom.
const sizes = { pen: 5.2, marker: 15, eraser: 24 };
const limits = { pen: 20, marker: 80, eraser: 100 };
const MAX_PRESETS = 5;
const presets = { pen: [1.5, 3, 5.2], marker: [8, 15, 30] };
let tool, whole = false, smooth = !!read('smooth', false);
for (const name of Object.keys(sizes)) {
  const saved = read('width:' + name);
  if (saved >= .2 && saved <= limits[name]) sizes[name] = saved;
}
for (const name of Object.keys(presets)) {
  const saved = read('presets:' + name);
  if (Array.isArray(saved)) presets[name] = saved.filter(w => w >= .2 && w <= limits[name]).slice(0, MAX_PRESETS);
}
export const inkWidth = name => sizes[name];
export const wholeStroke = () => whole;
export const smoothing = () => smooth;
const round = w => Math.round(w * 10) / 10;
function showValue() {
  $('sizeValue').value = tool === 'eraser' ? sizes[tool] + ' px' : sizes[tool].toFixed(1) + ' mm';
  renderPresets();
}
function renderPresets() {
  const list = presets[tool];
  $('presets').hidden = $('keepWidth').hidden = !list;
  if (!list) return;
  const current = round(sizes[tool]);
  $('presets').replaceChildren(...list.map(w => {
    const b = document.createElement('button');
    b.className = 'preset' + (w === current ? ' on' : '');
    b.textContent = w.toFixed(1);
    b.title = b.ariaLabel = `Width ${w.toFixed(1)} mm`;
    b.onclick = () => setWidth(w);
    return b;
  }));
  const kept = list.includes(current);
  $('keepWidth').classList.toggle('on', kept);
  $('keepWidth').title = $('keepWidth').ariaLabel = kept ? `Forget width ${current.toFixed(1)} mm` : `Save width ${current.toFixed(1)} mm`;
}
function setWidth(w) {
  sizes[tool] = w;
  $('size').value = w;
  showValue();
  write('width:' + tool, w);
}
export function syncTools(name, selectedWidth) {
  tool = name;
  $('rubModes').hidden = name !== 'eraser';
  $('swatches').hidden = name === 'eraser';
  $('smooth').hidden = !presets[name];
  $('sizeControl').hidden = name === 'select' && selectedWidth == null;
  if ($('sizeControl').hidden) { $('presets').hidden = $('keepWidth').hidden = true; return; }
  if (name === 'select') sizes.select = selectedWidth;
  $('size').max = limits[name] || Math.max(80, selectedWidth);
  $('size').min = name === 'eraser' ? 4 : .2;
  $('size').step = name === 'eraser' ? 1 : .1;
  $('size').value = sizes[name];
  showValue();
}
$('size').oninput = () => {
  sizes[tool] = $('size').valueAsNumber;
  showValue();
  if (tool !== 'select') write('width:' + tool, sizes[tool]);
};
// One button saves the current width, or forgets it when it is already saved.
$('keepWidth').onclick = () => {
  const list = presets[tool], w = round(sizes[tool]), at = list.indexOf(w);
  if (at >= 0) list.splice(at, 1);
  else {
    if (list.length >= MAX_PRESETS) list.shift();
    list.push(w); list.sort((a, b) => a - b);
  }
  write('presets:' + tool, list);
  renderPresets();
};
const showSmooth = () => {
  $('smooth').classList.toggle('on', smooth);
  $('smooth').setAttribute('aria-pressed', smooth);
};
$('smooth').onclick = () => { smooth = !smooth; write('smooth', smooth); showSmooth(); };
showSmooth();
for (const mode of ['partial', 'whole']) {
  $(mode).onclick = () => {
    whole = mode === 'whole';
    $('partial').classList.toggle('on', !whole);
    $('whole').classList.toggle('on', whole);
  };
}
