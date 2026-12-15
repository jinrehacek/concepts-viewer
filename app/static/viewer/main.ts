import { boardDrawn } from './pointers.js';
import { onDraw, resize, fitView, draw, W, H, dpr, stop, dirty } from './camera.js';
import { drawMiniView } from './minimap.js';
import { queueHash, readHash } from './menu.js';
import { canvas, fail, view, statusEl, manifest, toast } from './boot.js';
import { used, prepMs, passes } from './geometry.js';
import { STRIDE, paletteNames } from './document.js';
import { images, failedImages, loadImage } from './images.js';
import { sections } from './panels.js';
import { snapshot, saves, REJOIN } from './persistence.js';
import { cursor } from './replay.js';
import { startLive, positionInk, announce } from './live.js';
import { checkFollow } from './presence.js';
import { setEditing, setTool } from './editing.js';
import './paper-menu.js';
import './stuck.js';

onDraw(() => {
  checkFollow();
  boardDrawn();
  positionInk();
  drawMiniView();
  queueHash();
  announce();
});
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  fail('Graphics were reset. Reloading…');
});
canvas.addEventListener('webglcontextrestored', () => location.reload());

addEventListener('resize', () => {
  resize();
  view.miniDirty = true;
});
resize();
const start = readHash() || fitView();
view.cx = start.cx;
view.cy = start.cy;
view.z = start.z;
draw();
statusEl.hidden = true;
canvas.classList.add('ready');
declare global {
  // Read by tests/browser.py and when debugging.
  interface Window {
    __viewer: object;
  }
}

window.__viewer = {
  instanceCount: () => used / STRIDE,
  prepMs,
  images: images.length,
  palette: () => paletteNames.slice(),
  get loaded() {
    return images.filter(i => i.tex).length;
  },
  get failed() {
    return failedImages;
  },
  get view() {
    return { cx: view.cx, cy: view.cy, z: view.z, W, H, dpr };
  },
  get selected() {
    return { strokes: view.selS.length, images: view.selI.length };
  },
  get sections() {
    return sections.map(h => ({
      level: h.level,
      n: h.strokes.length,
      x: Math.round(h.x0),
      y: Math.round(h.y0),
      w: Math.round(h.x1 - h.x0),
      h: Math.round(h.y1 - h.y0),
    }));
  },
  state: () => {
    const e = snapshot();
    return {
      moved: Object.keys(e.strokes).length,
      images: Object.keys(e.images).length,
      hidden: e.hidden.length,
      hiddenImages: e.hiddenImages.length,
      colors: Object.keys(e.colors).length,
      ink: e.ink.length,
    };
  },
  edits: () => snapshot(),
  rev: () => saves.revision,
  stats: {
    glassPasses: () => [...passes.values()].reduce((n, pass) => n + pass.glass.size, 0),
    uTime: () => view.uTime,
    cursor: () => cursor,
  },
  jump: (x: number, y: number, zz: number) => {
    stop();
    view.cx = x;
    view.cy = y;
    view.z = zz;
    draw();
  },
};
let rejoin: { id: string; editing: boolean; tool?: string } | null = null;
try {
  // A missing entry parses as null.
  rejoin = JSON.parse(sessionStorage.getItem(REJOIN) as string);
  sessionStorage.removeItem(REJOIN);
} catch {}
if (rejoin && rejoin.id === manifest.id && rejoin.editing) {
  setEditing(true);
  setTool(rejoin.tool || 'select');
}
startLive();
for (const im of images) {
  await loadImage(im);
  dirty();
}
const { skipped, pdfMissing = 0, hiddenLayers } = manifest.stats,
  missing = skipped + pdfMissing + failedImages;
if (rejoin && rejoin.id === manifest.id) toast('Updated to show another editor’s changes.', 6000);
else if (missing) toast(`${missing} item${missing > 1 ? 's' : ''} from this file can’t be shown yet`);
else if (hiddenLayers && !manifest.layers) toast(`${hiddenLayers} hidden layer${hiddenLayers > 1 ? 's' : ''} left out`);

if (new URLSearchParams(location.search).get('ink') === 'bench') {
  const { runInkBench } = await import('./ink-bench.js');
  if (!view.editing) runInkBench(dpr);
}
