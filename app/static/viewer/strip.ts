import { $, view } from './boot.js';
import { colors, widths } from './document.js';
import { syncTools } from './tools.js';
import { toCss } from './color.js';

// The writing tools strip: the colour in hand for each tool and what the strip shows.
const SWATCHES = [0xff000000, 0xffbd5e18, 0xff46b045, 0xff2233ff];
const MARKERS = [0xff28eaff, 0xff63ec7b, 0xffffce46, 0xffbd76ff];
// The colour in hand stays across visits, like the width.
const remembered = (kind: string, fallback: number) => {
  try {
    const c = Number(localStorage.getItem('color:' + kind));
    return c ? c >>> 0 : fallback;
  } catch {
    return fallback;
  }
};
let penColor = remembered('pen', SWATCHES[0]),
  markerColor = remembered('marker', MARKERS[0]);
const inkColor = () => (view.tool === 'marker' ? markerColor : penColor);
const syncStrip = () => {
  syncTools(view.tool, widths[view.selS[0]]);
  const hasSel = !!view.selBox,
    pen = view.tool !== 'select';
  $('strip').hidden = !view.editing || !(hasSel || pen);
  $('selTools').hidden = !hasSel;
  $('toLayer').hidden = !view.selS.length;
  const shown = shownColor();
  let match = false;
  for (const b of document.querySelectorAll<HTMLElement>('.swatch[data-c]')) {
    const on = (+b.dataset.c! & 0xffffff) === (shown & 0xffffff);
    b.classList.toggle('on', on);
    match ||= on;
  }
  // The wheel stands for any colour the swatches don't have.
  const wheel = $('wheelButton');
  wheel.classList.toggle('on', !match);
  wheel.style.setProperty('--now', toCss(shown));
};
const shownColor = () => (view.selS.length ? colors[view.selS[0]] : inkColor());
const paletteKind = () => (view.tool === 'marker' ? 'marker' : 'pen');
// The tool's colour for new ink, when nothing is selected.
const keepInkColor = (c: number) => {
  if (view.tool === 'marker') markerColor = c;
  else penColor = c;
  try {
    localStorage.setItem('color:' + paletteKind(), String(c >>> 0));
  } catch {}
};

export { SWATCHES, MARKERS, inkColor, shownColor, paletteKind, keepInkColor, syncStrip };
