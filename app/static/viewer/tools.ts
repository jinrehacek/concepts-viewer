import { $, view } from './boot.js';

// Tool settings belong to this device, like a pen case. They never go into the note's edits.
// JSON.parse(null) gives null, so a missing key falls back.
const read = (key: string, fallback?: unknown) => {
  try {
    return JSON.parse(localStorage.getItem(key) as string) ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

// The scale is nominal. One drawing unit is labelled one mm at every zoom.
const sizes: Record<string, number> = { pen: 5.2, marker: 15, eraser: 24 };
const limits: Record<string, number> = { pen: 20, marker: 80, eraser: 100 };
const MAX_PRESETS = 5;
const presets: Record<string, number[]> = { pen: [1.5, 3, 5.2], marker: [8, 15, 30] };
const size = $<HTMLInputElement>('size');
const strength = $<HTMLInputElement>('strength');
const savedSmooth = read('smooth', 0);
const response = $<HTMLInputElement>('response');
// Older versions stored a boolean for the handwriting filter. Numeric
// values from the first slider belong to the leash alone.
strength.value = String(read('leash', typeof savedSmooth === 'number' ? savedSmooth : 0));
response.value = String(read('penResponse', savedSmooth === true ? 72 : 30));
let tool: string,
  whole = false;
for (const name of Object.keys(sizes)) {
  const saved = read('width:' + name);
  if (saved >= 0.2 && saved <= limits[name]) sizes[name] = saved;
}
for (const name of Object.keys(presets)) {
  const saved = read('presets:' + name);
  if (Array.isArray(saved))
    presets[name] = saved.filter((w: number) => w >= 0.2 && w <= limits[name]).slice(0, MAX_PRESETS);
}
export const inkWidth = (name: string) => sizes[name];
export const wholeStroke = () => whole;
export const leashLength = () => strength.valueAsNumber;
export const streamlining = () => response.valueAsNumber / 100;
const showResponse = () => {
  $('responseValue').textContent = response.value + '%';
};
response.oninput = () => {
  write('penResponse', response.valueAsNumber);
  showResponse();
};
showResponse();
const round = (w: number) => Math.round(w * 10) / 10;
function showValue() {
  $<HTMLOutputElement>('sizeValue').value = tool === 'eraser' ? sizes[tool] + ' px' : sizes[tool].toFixed(1) + ' mm';
  renderPresets();
}
function renderPresets() {
  const list = presets[tool];
  $('presets').hidden = $('keepWidth').hidden = !list;
  if (!list) return;
  const current = round(sizes[tool]);
  $('presets').replaceChildren(
    ...list.map(w => {
      const b = document.createElement('button');
      b.className = 'preset' + (w === current ? ' on' : '');
      b.textContent = w.toFixed(1);
      b.title = b.ariaLabel = `Width ${w.toFixed(1)} mm`;
      b.onclick = () => setWidth(w);
      return b;
    }),
  );
  const kept = list.includes(current);
  $('keepWidth').classList.toggle('on', kept);
  $('keepWidth').title = $('keepWidth').ariaLabel = kept
    ? `Forget width ${current.toFixed(1)} mm`
    : `Save width ${current.toFixed(1)} mm`;
}
function setWidth(w: number) {
  sizes[tool] = w;
  size.value = String(w);
  showValue();
  write('width:' + tool, w);
}
// selectedWidth is the selection's common width, if it has one.
export function syncTools(name: string, selectedWidth?: number | null) {
  tool = name;
  $('rubModes').hidden = name !== 'eraser';
  $('swatches').hidden = name === 'eraser';
  if ((!view.editing || !presets[name]) && $('smoothing').matches(':popover-open')) $('smoothing').hidePopover();
  $('smooth').hidden = !presets[name];
  $('sizeControl').hidden = name === 'select' && selectedWidth == null;
  if ($('sizeControl').hidden) {
    $('presets').hidden = $('keepWidth').hidden = true;
    return;
  }
  // Only select has no limit, and its control shows only with a width.
  if (name === 'select') sizes.select = selectedWidth!;
  size.max = String(limits[name] || Math.max(80, selectedWidth!));
  size.min = String(name === 'eraser' ? 4 : 0.2);
  size.step = String(name === 'eraser' ? 1 : 0.1);
  size.value = String(sizes[name]);
  showValue();
}
size.oninput = () => {
  sizes[tool] = size.valueAsNumber;
  showValue();
  if (tool !== 'select') write('width:' + tool, sizes[tool]);
};
// One button saves the current width, or forgets it when it is already saved.
$('keepWidth').onclick = () => {
  const list = presets[tool],
    w = round(sizes[tool]),
    at = list.indexOf(w);
  if (at >= 0) list.splice(at, 1);
  else {
    if (list.length >= MAX_PRESETS) list.shift();
    list.push(w);
    list.sort((a, b) => a - b);
  }
  write('presets:' + tool, list);
  renderPresets();
};
const showSmooth = () => {
  const value = strength.value + '%';
  $('smooth').classList.toggle('on', leashLength() > 0);
  $('smooth').textContent = leashLength() ? 'Leash ' + value : 'Leash';
  $('smoothValue').textContent = value;
  strength.setAttribute('aria-valuetext', leashLength() === 100 ? '100%, straight line' : value);
};
strength.oninput = () => {
  write('leash', leashLength());
  showSmooth();
};
showSmooth();
for (const mode of ['partial', 'whole']) {
  $(mode).onclick = () => {
    whole = mode === 'whole';
    $('partial').classList.toggle('on', !whole);
    $('whole').classList.toggle('on', whole);
  };
}
