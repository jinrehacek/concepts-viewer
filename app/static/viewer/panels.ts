import { $, view, toast } from './boot.js';
import { leaveTime, enterTime } from './replay.js';
import { detectSections } from './sections.js';
import { offsets, counts, P, colors, widths, paletteNames, paletteTotal, paletteSwatch } from './document.js';
import { sideOpen, W, clampZ, flyTo, H, vis, dirty } from './camera.js';
import { images } from './images.js';
import type { Section } from './sections.js';

// Each panel and the button that opens it.
const panels: Record<string, string> = { sections: 'bSections', focus: 'bFocus', time: 'bTime', menu: 'bMore' };
const closePanels = (except?: string) => {
  for (const [p, b] of Object.entries(panels))
    if (p !== except) {
      if (p === 'time' && !$('time').hidden) leaveTime();
      $(p).hidden = true;
      $(b).classList.remove('on');
    }
};
const togglePanel = (id: string) => {
  const open = $(id).hidden as boolean;
  closePanels(id);
  $(id).hidden = !open;
  $(panels[id]).classList.toggle('on', open);
  if (open) {
    if (id === 'sections') renderSections();
    if (id === 'focus') renderFocus();
    if (id === 'time') enterTime();
  } else if (id === 'time') leaveTime();
};
for (const [p, b] of Object.entries(panels)) $(b).onclick = () => togglePanel(p);
document.querySelectorAll<HTMLElement>('[data-close]').forEach(el => {
  el.onclick = () => togglePanel(el.closest('.panel')!.id);
});

let sections = detectSections();
const inkFor = (c: number) => {
  const r = c & 255,
    g = (c >> 8) & 255,
    b = (c >> 16) & 255;
  return view.dark && r < 90 && g < 90 && b < 90 ? '#e8e9eb' : `rgb(${r},${g},${b})`;
};
const strokePath = (ctx: CanvasRenderingContext2D, s: number, sx: number, ox: number, oy: number) => {
  const o = offsets[s],
    n = counts[s];
  ctx.moveTo((P[2 * o] - ox) * sx, (P[2 * o + 1] - oy) * sx);
  for (let i = 1; i < n; i++) ctx.lineTo((P[2 * (o + i)] - ox) * sx, (P[2 * (o + i) + 1] - oy) * sx);
};
const snippet = (h: Section, maxW: number, maxH: number) => {
  const c = document.createElement('canvas'),
    ctx = c.getContext('2d')!,
    w = h.x1 - h.x0 + 4,
    ht = h.y1 - h.y0 + 4,
    sx = Math.min(maxW / w, maxH / ht),
    ratio = Math.min(devicePixelRatio || 1, 2);
  c.width = Math.ceil(w * sx * ratio);
  c.height = Math.ceil(ht * sx * ratio);
  c.style.width = w * sx + 'px';
  c.style.height = ht * sx + 'px';
  ctx.scale(ratio, ratio);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const s of h.strokes) {
    ctx.beginPath();
    strokePath(ctx, s, sx, h.x0 - 2, h.y0 - 2);
    ctx.strokeStyle = inkFor(colors[s]);
    ctx.lineWidth = Math.max(widths[s] * sx, 0.9);
    ctx.stroke();
  }
  return c;
};
function renderSections() {
  if (view.sectionsStale) {
    sections = detectSections();
    view.sectionsStale = false;
  }
  const list = $('sectionList');
  if (!sections.length) {
    list.innerHTML = '<p class="empty">No headings found. Underlined or larger writing shows up here.</p>';
    return;
  }
  list.replaceChildren(
    ...sections.map((h, i) => {
      const row = document.createElement('button');
      row.className = 'row' + (h.level === 2 ? ' sub' : '') + (i === view.currentSection ? ' here' : '');
      row.setAttribute('aria-label', `Section ${i + 1}`);
      row.append(snippet(h, h.level === 2 ? 210 : 240, h.level === 2 ? 26 : 34));
      row.onclick = () => {
        goSection(i);
        if (innerWidth < 900) togglePanel('sections');
      };
      return row;
    }),
  );
}
function goSection(i: number) {
  if (view.sectionsStale) {
    sections = detectSections();
    view.sectionsStale = false;
  }
  if (!sections.length) return toast('No headings found in this file.');
  i = (i + sections.length) % sections.length;
  const h = sections[i],
    side = sideOpen(),
    room = W - side,
    nz = clampZ(Math.min((room * 0.92) / Math.max((h.x1 - h.x0) * 1.15, 760), 1.5));
  view.currentSection = i;
  flyTo({ z: nz, cx: h.x0 - 24 / nz + (W / 2 - side) / nz, cy: h.y0 - 56 / nz + H / 2 / nz }, 520);
  document.querySelectorAll('#sectionList .row').forEach((r, k) => {
    r.classList.toggle('here', k === i);
    if (k === i) r.scrollIntoView({ block: 'nearest' });
  });
}
$('prevS').onclick = () => goSection(view.currentSection - 1);
$('nextS').onclick = () => goSection(view.currentSection + 1);

// ---- Focus: show and hide by colour
const DIM = 0.1;
function renderFocus() {
  const rows = paletteNames.map((name, i) => ({ name, i, n: paletteTotal[i] })).sort((a, b) => b.n - a.n);
  const list = $('focusList'),
    make = (label: string, swatch: string, n: number, off: boolean, toggle: () => void, only: () => void) => {
      const row = document.createElement('div'),
        main = document.createElement('button'),
        chip = document.createElement('span'),
        text = document.createElement('span'),
        count = document.createElement('span'),
        solo = document.createElement('button');
      row.style.cssText = 'display:flex;align-items:center;gap:2px';
      main.className = 'row' + (off ? ' off' : '');
      main.style.flex = '1';
      main.setAttribute('aria-pressed', String(!off));
      chip.className = 'chip';
      chip.style.background = swatch;
      text.className = 'label';
      text.textContent = label;
      count.className = 'count';
      count.textContent = n.toLocaleString('en-US');
      main.append(chip, text, count);
      main.onclick = toggle;
      solo.className = 'only';
      solo.textContent = 'Only';
      solo.setAttribute('aria-label', `Only ${label}`);
      solo.onclick = only;
      row.append(main, solo);
      return row;
    };
  const refresh = () => {
    renderFocus();
    markFocused();
    dirty();
  };
  const nodes = rows
    .filter(r => r.n)
    .map(r =>
      make(
        r.name,
        inkFor(paletteSwatch(r.i) | 0xff000000),
        r.n,
        vis[r.i] < 0.5,
        () => {
          vis[r.i] = vis[r.i] > 0.5 ? 0 : 1;
          refresh();
        },
        () => {
          vis.fill(DIM);
          vis[r.i] = 1;
          view.imageAlpha = DIM;
          refresh();
        },
      ),
    );
  if (images.length)
    nodes.push(
      make(
        'Pasted images',
        'linear-gradient(135deg,#9aa,#dde)',
        images.length,
        view.imageAlpha < 0.5,
        () => {
          view.imageAlpha = view.imageAlpha > 0.5 ? 0 : 1;
          refresh();
        },
        () => {
          vis.fill(DIM);
          view.imageAlpha = 1;
          refresh();
        },
      ),
    );
  list.replaceChildren(...nodes);
}
const markFocused = () =>
  $('bFocus').classList.toggle('on', !$('focus').hidden || view.imageAlpha < 1 || vis.some(v => v < 1));
$('showAll').onclick = () => {
  vis.fill(1);
  view.imageAlpha = 1;
  renderFocus();
  markFocused();
  dirty();
};

export { inkFor, renderSections, renderFocus, togglePanel, sections, closePanels, goSection, panels };
