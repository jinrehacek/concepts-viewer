import { $, view } from './boot.js';
import { colors, colorName } from './document.js';
import { savedColors, setupPicker, toCss } from './color.js';
import { run } from './history.js';
import { paint } from './strokes.js';
import { SWATCHES, MARKERS, paletteKind, shownColor, keepInkColor, syncStrip } from './strip.js';

// The colour swatches on the strip and the custom colour picker.
const chooseColor = (c: number) => {
  if (view.selS.length) {
    const list = view.selS.slice(),
      old = list.map(s => colors[s]),
      next = list.map((_s, i) => (c & 0xffffff) | (old[i] & 0xff000000));
    run({ do: () => paint(list, next), undo: () => paint(list, old) });
  } else {
    keepInkColor(c);
  }
  syncStrip();
};
function showSwatches() {
  const kind = paletteKind(),
    builtIn = kind === 'marker' ? MARKERS : SWATCHES;
  const own = savedColors(kind).filter(c => !builtIn.some(b => (b & 0xffffff) === (c & 0xffffff)));
  const wheel = document.createElement('button'),
    ring = document.createElement('i');
  wheel.id = 'wheelButton';
  wheel.className = 'swatch wheel';
  wheel.title = 'Custom colour';
  wheel.setAttribute('aria-label', 'Custom colour');
  wheel.append(ring);
  wheel.popoverTargetElement = $('colors');
  $('swatches').replaceChildren(
    ...[...builtIn, ...own].map(c => {
      const b = document.createElement('button'),
        dot = document.createElement('i');
      b.className = 'swatch';
      b.dataset.c = String(c);
      b.setAttribute('aria-label', colorName(c & 0xffffff));
      dot.style.background = toCss(c);
      b.append(dot);
      b.onclick = () => chooseColor(c);
      return b;
    }),
    wheel,
  );
}
showSwatches();
setupPicker({
  pick: chooseColor,
  changed: () => {
    showSwatches();
    syncStrip();
  },
  source: () => [paletteKind(), shownColor()],
});

export { showSwatches };
