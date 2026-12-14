import { $ } from './boot.js';

// A hue ring around a shade square. Colours are 0xAABBGGRR, like the stroke data.
// Saved colours belong to this device and sit after the built-in swatches.
const MAX_SAVED = 6,
  SIZE = 232,
  OUTER = 114,
  INNER = 92,
  HALF = Math.floor((INNER - 6) / Math.SQRT2);
const saved: Record<string, number[]> = {};
for (const kind of ['pen', 'marker']) {
  try {
    saved[kind] = (JSON.parse(localStorage.getItem('colors:' + kind) as string) || [])
      .filter(Number.isInteger)
      .slice(0, MAX_SAVED);
  } catch {
    saved[kind] = [];
  }
}
export const savedColors = (kind: string) => saved[kind];

let kind = 'pen',
  hue = 0,
  sat = 1,
  val = 1,
  mode: 'hue' | 'shade' | null = null,
  pick: (c: number) => void,
  changed: () => void,
  source: () => [string, number];
const canvas = $<HTMLCanvasElement>('wheel'),
  ctx = canvas.getContext('2d')!;

export const toCss = (c: number) => `rgb(${c & 255},${(c >> 8) & 255},${(c >> 16) & 255})`;
function current() {
  const f = (n: number) => {
    const k = (n + hue / 60) % 6;
    return Math.round(255 * (val - val * sat * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return (0xff000000 | (f(1) << 16) | (f(3) << 8) | f(5)) >>> 0;
}
function setFrom(c: number) {
  const r = (c & 255) / 255,
    g = ((c >> 8) & 255) / 255,
    b = ((c >> 16) & 255) / 255;
  const mx = Math.max(r, g, b),
    d = mx - Math.min(r, g, b);
  val = mx;
  sat = mx ? d / mx : 0;
  if (d) hue = 60 * (mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4);
}
const hex = (c: number) =>
  '#' + [c & 255, (c >> 8) & 255, (c >> 16) & 255].map(v => v.toString(16).padStart(2, '0')).join('');

function render() {
  const dpr = devicePixelRatio || 1,
    mid = SIZE / 2;
  if (canvas.width !== Math.round(SIZE * dpr)) {
    canvas.width = canvas.height = Math.round(SIZE * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, SIZE, SIZE);
  const ring = ctx.createConicGradient(0, mid, mid);
  for (let i = 0; i <= 6; i++) ring.addColorStop(i / 6, `hsl(${i * 60} 100% 50%)`);
  ctx.fillStyle = ring;
  ctx.beginPath();
  ctx.arc(mid, mid, OUTER, 0, 2 * Math.PI);
  ctx.arc(mid, mid, INNER, 0, 2 * Math.PI, true);
  ctx.fill();
  const x0 = mid - HALF,
    side = 2 * HALF;
  ctx.fillStyle = `hsl(${hue} 100% 50%)`;
  ctx.fillRect(x0, x0, side, side);
  const white = ctx.createLinearGradient(x0, 0, x0 + side, 0);
  white.addColorStop(0, '#fff');
  white.addColorStop(1, '#fff0');
  ctx.fillStyle = white;
  ctx.fillRect(x0, x0, side, side);
  const black = ctx.createLinearGradient(0, x0, 0, x0 + side);
  black.addColorStop(0, '#0000');
  black.addColorStop(1, '#000');
  ctx.fillStyle = black;
  ctx.fillRect(x0, x0, side, side);
  const knob = (x: number, y: number) => {
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#000a';
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, 2 * Math.PI);
    ctx.stroke();
  };
  const a = (hue * Math.PI) / 180,
    r = (OUTER + INNER) / 2;
  knob(mid + r * Math.cos(a), mid + r * Math.sin(a));
  knob(x0 + sat * side, x0 + (1 - val) * side);
  const c = current();
  $('colorNow').style.background = toCss(c);
  if (document.activeElement !== $('hex')) $<HTMLInputElement>('hex').value = hex(c);
  $('keepColor').textContent = saved[kind].includes(c) ? 'Forget' : 'Save';
}

function track(e: PointerEvent) {
  const box = canvas.getBoundingClientRect(),
    k = SIZE / box.width;
  const dx = (e.clientX - box.left) * k - SIZE / 2,
    dy = (e.clientY - box.top) * k - SIZE / 2;
  if (mode === 'hue') {
    hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    // From black, white or grey a hue alone changes nothing visible, so go to the full colour.
    if (sat < 0.15 || val < 0.15) sat = val = 1;
  } else if (mode === 'shade') {
    sat = Math.max(0, Math.min(1, (dx + HALF) / (2 * HALF)));
    val = Math.max(0, Math.min(1, 1 - (dy + HALF) / (2 * HALF)));
  }
  render();
}
canvas.addEventListener('pointerdown', e => {
  const box = canvas.getBoundingClientRect(),
    k = SIZE / box.width;
  const dx = (e.clientX - box.left) * k - SIZE / 2,
    dy = (e.clientY - box.top) * k - SIZE / 2,
    d = Math.hypot(dx, dy);
  mode = d >= INNER - 4 && d <= OUTER + 6 ? 'hue' : Math.max(Math.abs(dx), Math.abs(dy)) <= HALF + 8 ? 'shade' : null;
  if (!mode) return;
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {}
  track(e);
});
canvas.addEventListener('pointermove', e => {
  if (mode) track(e);
});
// Choosing happens on release, so recolouring a selection makes one undo step.
const release = () => {
  if (!mode) return;
  mode = null;
  pick(current());
  render();
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
$('hex').addEventListener('change', () => {
  const m = $<HTMLInputElement>('hex')
    .value.trim()
    .match(/^#?([0-9a-f]{6})$/i);
  if (!m) {
    render();
    return;
  }
  const n = parseInt(m[1], 16);
  setFrom((0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0);
  render();
  pick(current());
});
$('keepColor').onclick = () => {
  const list = saved[kind],
    c = current(),
    at = list.indexOf(c);
  if (at >= 0) list.splice(at, 1);
  else {
    if (list.length >= MAX_SAVED) list.shift();
    list.push(c);
  }
  try {
    localStorage.setItem('colors:' + kind, JSON.stringify(list));
  } catch {}
  render();
  changed();
};

// The swatch strip owns the button, so the popover toggles natively, even after light dismiss.
export function setupPicker(callbacks: { pick: typeof pick; changed: typeof changed; source: typeof source }) {
  ({ pick, changed, source } = callbacks);
}
$('colors').addEventListener('beforetoggle', e => {
  if (e.newState !== 'open') return;
  let color: number;
  [kind, color] = source();
  setFrom(color);
  render();
});
