import { $ } from './boot.js';

// The scale is nominal. One drawing unit is labelled one mm at every zoom.
const sizes: Record<string, number> = { pen: 5.2, marker: 15, eraser: 24 };
const limits: Record<string, number> = { pen: 20, marker: 80, eraser: 100 };
const size = $<HTMLInputElement>('size');
let tool: string,
  whole = false;
for (const name of Object.keys(sizes)) {
  try {
    const saved = Number(localStorage.getItem('width:' + name));
    if (saved >= 0.2 && saved <= limits[name]) sizes[name] = saved;
  } catch {}
}
export const inkWidth = (name: string) => sizes[name];
export const wholeStroke = () => whole;
function showValue() {
  $<HTMLOutputElement>('sizeValue').value = tool === 'eraser' ? sizes[tool] + ' px' : sizes[tool].toFixed(1) + ' mm';
}
// selectedWidth is the selection's common width, if it has one.
export function syncTools(name: string, selectedWidth?: number | null) {
  tool = name;
  $('rubModes').hidden = name !== 'eraser';
  $('swatches').hidden = name === 'eraser';
  $('sizeControl').hidden = name === 'select' && selectedWidth == null;
  if ($('sizeControl').hidden) return;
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
  if (tool === 'select') return;
  try {
    localStorage.setItem('width:' + tool, String(sizes[tool]));
  } catch {}
};
for (const mode of ['partial', 'whole']) {
  $(mode).onclick = () => {
    whole = mode === 'whole';
    $('partial').classList.toggle('on', !whole);
    $('whole').classList.toggle('on', whole);
  };
}
