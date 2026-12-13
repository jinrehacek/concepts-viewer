import { view, $ } from './boot.js';
import { measureAll, bounds, W, H, stop, dirty } from './camera.js';
import { images, hiddenImages } from './images.js';
import { strokeCount, hidden, colors, offsets, counts, P } from './document.js';
import { inkFor } from './panels.js';

// ---- Minimap
const miniW = 190;
let miniScale = 1,
  miniOn = true;
function drawMini() {
  if (view.boundsDirty) measureAll();
  view.miniDirty = false;
  const c = $<HTMLCanvasElement>('miniC'),
    [x0, y0, x1, y1] = bounds,
    s = miniW / (x1 - x0),
    h = Math.max(40, Math.min(190, (y1 - y0) * s)),
    ratio = Math.min(devicePixelRatio || 1, 2);
  miniScale = s;
  c.width = miniW * ratio;
  c.height = h * ratio;
  c.style.width = miniW + 'px';
  c.style.height = h + 'px';
  const ctx = c.getContext('2d')!;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = view.dark ? '#2a2d33' : '#dfe1e5';
  images.forEach((im, i) => {
    if (!hiddenImages.has(i))
      ctx.fillRect((im.x0 - x0) * s, (im.y0 - y0) * s, (im.x1 - im.x0) * s, (im.y1 - im.y0) * s);
  });
  const byColor = new Map();
  for (let i = 0; i < strokeCount(); i++) {
    if (hidden.has(i)) continue;
    const k = colors[i] & 0xffffff;
    if (!byColor.has(k)) byColor.set(k, []);
    byColor.get(k).push(i);
  }
  ctx.lineWidth = 0.4;
  for (const [k, list] of byColor) {
    ctx.strokeStyle = inkFor(k | 0xff000000);
    ctx.beginPath();
    for (const i of list) {
      const o = offsets[i],
        n = counts[i];
      ctx.moveTo((P[2 * o] - x0) * s, (P[2 * o + 1] - y0) * s);
      ctx.lineTo((P[2 * (o + n - 1)] - x0) * s, (P[2 * (o + n - 1) + 1] - y0) * s);
    }
    ctx.stroke();
  }
}
function drawMiniView() {
  if (!miniOn || innerWidth < 900) return;
  if (view.miniDirty) drawMini();
  const [x0, y0] = bounds,
    v = $('mview'),
    s = miniScale,
    l = (view.cx - W / 2 / view.z - x0) * s,
    t = (view.cy - H / 2 / view.z - y0) * s,
    r = l + (W / view.z) * s,
    b = t + (H / view.z) * s;
  const cw = miniW,
    ch = $('miniC').clientHeight,
    a = Math.max(0, l),
    e = Math.max(0, t);
  v.style.transform = `translate(${a}px, ${e}px)`;
  v.style.width = Math.max(3, Math.min(cw, r) - a) + 'px';
  v.style.height = Math.max(3, Math.min(ch, b) - e) + 'px';
}
{
  const jump = (e: PointerEvent) => {
    const r = $('miniC').getBoundingClientRect();
    stop();
    view.cx = bounds[0] + (e.clientX - r.left) / miniScale;
    view.cy = bounds[1] + (e.clientY - r.top) / miniScale;
    dirty();
  };
  const m = $('mini');
  m.addEventListener('pointerdown', e => {
    m.setPointerCapture(e.pointerId);
    m.dataset.drag = '1';
    jump(e);
  });
  m.addEventListener('pointermove', e => {
    if (m.dataset.drag) jump(e);
  });
  m.addEventListener('pointerup', () => {
    delete m.dataset.drag;
  });
}
const toggleMini = () => {
  miniOn = !miniOn;
  $('mini').hidden = !miniOn;
  dirty();
};

export { toggleMini, drawMiniView };
