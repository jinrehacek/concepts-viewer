import { $ } from './boot.js';
import { rings } from './copic.js';

// Colours are 0xAABBGGRR, like the stroke data.
const MAX_SAVED = 6,
  SIZE = 400,
  MID = SIZE / 2,
  TAU = 2 * Math.PI;
const chips = rings.flat();
const HUB = 32,
  BAND = 23,
  INNER = 164,
  OUTER = 195;
const HEIGHT = 222,
  HALF = HEIGHT / Math.sqrt(3),
  TOP = -148;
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
  copic = true,
  mode: 'hue' | 'shade' | 'swatch' | null = null,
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

function knob(x: number, y: number) {
  ctx.beginPath();
  ctx.arc(x, y, 7, 0, TAU);
  ctx.strokeStyle = '#000b';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function drawSwatches() {
  let selected: [number, number] | undefined;
  const color = hex(current());
  for (const [i, ring] of rings.entries()) {
    const radius = HUB + (i + 0.5) * BAND,
      step = TAU / ring.length;
    ctx.lineWidth = BAND - 1;
    for (const [j, chip] of ring.entries()) {
      const start = step * j - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(0, 0, radius, start + 0.5 / radius, start + step - 0.5 / radius);
      ctx.strokeStyle = chip.hex;
      ctx.stroke();
      if (chip.hex === color) {
        const angle = start + step / 2;
        selected = [radius * Math.cos(angle), radius * Math.sin(angle)];
      }
    }
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, HUB - 5, 0, TAU);
  ctx.fill();
  if (selected) knob(...selected);
}

function drawTriangle() {
  const ring = ctx.createConicGradient(0, 0, 0);
  for (let i = 0; i <= 6; i++) ring.addColorStop(i / 6, `hsl(${i * 60} 100% 50%)`);
  ctx.strokeStyle = ring;
  ctx.lineWidth = OUTER - INNER;
  const r = (OUTER + INNER) / 2;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();

  // Each row mixes a fixed amount of pure hue with white on the left
  // and black on the right. The triangle's corners are hue, white, black.
  const pure = `hsl(${hue} 100% 50%)`;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, TOP);
  ctx.lineTo(-HALF, TOP + HEIGHT);
  ctx.lineTo(HALF, TOP + HEIGHT);
  ctx.closePath();
  ctx.clip();
  const pigment = ctx.createLinearGradient(0, TOP, 0, TOP + HEIGHT);
  pigment.addColorStop(0, pure);
  pigment.addColorStop(1, 'black');
  ctx.fillStyle = pigment;
  ctx.fillRect(-HALF, TOP, 2 * HALF, HEIGHT);
  // White increases perpendicular to the edge joining pure hue and black.
  const white = ctx.createLinearGradient(HALF / 2, TOP + HEIGHT / 2, -HALF, TOP + HEIGHT);
  white.addColorStop(0, 'black');
  white.addColorStop(1, 'white');
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = white;
  ctx.fillRect(-HALF, TOP, 2 * HALF, HEIGHT);
  ctx.restore();
  const a = (hue * Math.PI) / 180;
  knob(r * Math.cos(a), r * Math.sin(a));
  knob(HALF * (1 - 2 * val + val * sat), TOP + HEIGHT * (1 - val * sat));
}

function render() {
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(SIZE * dpr)) canvas.width = canvas.height = Math.round(SIZE * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, MID * dpr, MID * dpr);
  ctx.clearRect(-MID, -MID, SIZE, SIZE);
  if (copic) drawSwatches();
  else drawTriangle();
  const c = current();
  const value = hex(c);
  const chip = copic ? chips.find(v => v.hex === value) : undefined;
  const light = val * (1 - sat / 2);
  $('colorCode').textContent = copic
    ? (chip?.code ?? 'Custom')
    : `${Math.round(hue)}° ${Math.round((100 * (val - light)) / (Math.min(light, 1 - light) || 1))}% ${Math.round(light * 100)}%`;
  $('colorNow').style.background = toCss(c);
  if (document.activeElement !== $('hex')) $<HTMLInputElement>('hex').value = value;
  $('keepColor').textContent = saved[kind].includes(c) ? 'Forget' : 'Save';
}

function point(e: PointerEvent) {
  const box = canvas.getBoundingClientRect();
  return [((e.clientX - box.left) * SIZE) / box.width - MID, ((e.clientY - box.top) * SIZE) / box.height - MID];
}
function track(e: PointerEvent) {
  const [x, y] = point(e);
  if (mode === 'swatch') {
    const i = Math.floor((Math.hypot(x, y) - HUB) / BAND);
    const ring = rings[i];
    if (!ring) return;
    const turn = (Math.atan2(y, x) / TAU + 1.25) % 1;
    setHex(ring[Math.floor(turn * ring.length)].hex);
  } else if (mode === 'hue') {
    hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    if (sat < 0.15 || val < 0.15) sat = val = 1;
  } else {
    const row = Math.max(0, Math.min(1, (y - TOP) / HEIGHT));
    const white = Math.max(0, Math.min(row, (row - x / HALF) / 2));
    val = 1 - row + white;
    sat = val ? (1 - row) / val : 0;
  }
  render();
}
let pointer: number | undefined;
canvas.addEventListener('pointerdown', e => {
  if (mode) return;
  const [x, y] = point(e),
    d = Math.hypot(x, y);
  if (copic) {
    if (d < HUB || d >= HUB + rings.length * BAND) return;
    mode = 'swatch';
  } else if (d >= INNER - 5 && d <= OUTER + 5) mode = 'hue';
  else if (y <= TOP + HEIGHT + 8 && Math.abs(x) <= (y - TOP) / Math.sqrt(3) + 8) mode = 'shade';
  else return;
  pointer = e.pointerId;
  canvas.setPointerCapture(pointer);
  track(e);
});
canvas.addEventListener('pointermove', e => {
  if (e.pointerId === pointer) track(e);
});
// A drag across shades recolours a selection in one undo step.
canvas.addEventListener('pointerup', e => {
  if (e.pointerId !== pointer) return;
  track(e);
  pointer = undefined;
  mode = null;
  pick(current());
});
canvas.addEventListener('lostpointercapture', e => {
  if (e.pointerId !== pointer) return;
  pointer = undefined;
  mode = null;
  setFrom(source()[1]);
  render();
});
function setHex(value: string) {
  const n = parseInt(value.slice(1), 16);
  setFrom((0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0);
}
function selectMode(useCopic: boolean) {
  copic = useCopic;
  $('copic').setAttribute('aria-pressed', String(copic));
  $('hsl').setAttribute('aria-pressed', String(!copic));
  canvas.ariaLabel = copic ? 'Copic swatches' : 'Hue ring and shade triangle';
  render();
}
$('copic').onclick = () => selectMode(true);
$('hsl').onclick = () => selectMode(false);
$('hex').addEventListener('change', () => {
  const input = $<HTMLInputElement>('hex');
  const value = input.value.trim();
  const chip = chips.find(v => v.code === value.toUpperCase());
  if (chip) setHex(chip.hex);
  else if (/^#?[0-9a-f]{6}$/i.test(value)) setHex('#' + value.slice(-6));
  else {
    input.value = hex(current());
    return;
  }
  input.value = hex(current());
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
  selectMode(copic);
});
