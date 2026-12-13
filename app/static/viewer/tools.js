import { $ } from './boot.js';

// The scale is nominal. One drawing unit is labelled one mm at every zoom.
const sizes = { pen: 5.2, marker: 15, eraser: 24 };
const limits = { pen: 20, marker: 80, eraser: 100 };
let tool,
  whole = false;
for (const name of Object.keys(sizes)) {
  try {
    const saved = Number(localStorage.getItem('width:' + name));
    if (saved >= 0.2 && saved <= limits[name]) sizes[name] = saved;
  } catch {}
}
export const inkWidth = name => sizes[name];
export const wholeStroke = () => whole;
function showValue() {
  $('sizeValue').value = tool === 'eraser' ? sizes[tool] + ' px' : sizes[tool].toFixed(1) + ' mm';
}
export function syncTools(name, selectedWidth) {
  tool = name;
  $('rubModes').hidden = name !== 'eraser';
  $('swatches').hidden = name === 'eraser';
  $('sizeControl').hidden = name === 'select' && selectedWidth == null;
  if ($('sizeControl').hidden) return;
  if (name === 'select') sizes.select = selectedWidth;
  $('size').max = limits[name] || Math.max(80, selectedWidth);
  $('size').min = name === 'eraser' ? 4 : 0.2;
  $('size').step = name === 'eraser' ? 1 : 0.1;
  $('size').value = sizes[name];
  showValue();
}
$('size').oninput = () => {
  sizes[tool] = $('size').valueAsNumber;
  showValue();
  if (tool === 'select') return;
  try {
    localStorage.setItem('width:' + tool, sizes[tool]);
  } catch {}
};
for (const mode of ['partial', 'whole']) {
  $(mode).onclick = () => {
    whole = mode === 'whole';
    $('partial').classList.toggle('on', !whole);
    $('whole').classList.toggle('on', whole);
  };
}
