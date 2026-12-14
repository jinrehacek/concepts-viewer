import { grey, neutral, spokes } from './copic.js';

const turn = Math.PI * 2;
const blue = spokes.findIndex(row => row[0].code === 'B29');
const reach = 313 + 58 * Math.max(...spokes.map(row => row.length));

// Paint and hit-test the same annular sectors, including the uneven ends of the spokes.
function sector(chip: (typeof neutral)[number], index: number, count: number, radius: number, width: number) {
  const rgb = parseInt(chip.hex.slice(1), 16);
  const light = 0.3 * (rgb >> 16) + 0.59 * ((rgb >> 8) & 255) + 0.11 * (rgb & 255);
  return {
    ...chip,
    angle: (index * turn) / count,
    half: Math.PI / count,
    radius,
    width,
    ink: light > 145 ? '#131726' : 'white',
  };
}
export const chips = [
  ...neutral.map((chip, i) => sector(chip, i - 6, neutral.length, 227, 48)),
  ...grey.map((chip, i) => sector(chip, i - 6, grey.length, 283, 50)),
  ...spokes.flatMap((row, i) => row.map((chip, j) => sector(chip, i - blue, spokes.length, 342 + j * 58, 58))),
];

export function createFan(canvas: HTMLCanvasElement, choose: (hex: string) => void, dismiss: () => void) {
  const ctx = canvas.getContext('2d')!;
  let rotation = 0,
    selected = '',
    frame = 0;
  function layout() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    const portrait = h >= w;
    // Leave room inside the inner ring for the two control bars on narrow screens.
    const inset = Math.max(w, h) < 880 ? 120 : 70;
    const scale = Math.min(1, (Math.max(w, h) - inset - 8) / reach);
    return { w, h, scale, x: portrait ? w / 2 : inset, y: portrait ? inset : h / 2, axis: portrait ? Math.PI / 2 : 0 };
  }
  function draw() {
    frame = 0;
    const { w, h, x, y, axis, scale } = layout();
    if (!w || !h) return;
    const dpr = Math.min(2, devicePixelRatio);
    const width = Math.round(w * dpr),
      height = Math.round(h * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.resetTransform();
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 13px system-ui';
    for (const { hex, code, angle, radius, width, half, ink } of chips) {
      const a = axis + rotation + angle;
      const cx = radius * Math.cos(a),
        cy = radius * Math.sin(a);
      if (Math.abs(x + cx * scale - w / 2) > w / 2 + 65 || Math.abs(y + cy * scale - h / 2) > h / 2 + 65) continue;
      ctx.beginPath();
      ctx.arc(0, 0, radius, a - half - 0.0006, a + half + 0.0006);
      ctx.strokeStyle = hex;
      ctx.lineWidth = width + 0.45;
      ctx.stroke();
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a - axis);
      ctx.fillStyle = ink;
      ctx.fillText(code, 0, 0, axis ? 2 * radius * half - 6 : width - 10);
      if (hex === selected) {
        ctx.lineWidth = 2;
        for (const inset of [2, 4]) {
          ctx.strokeStyle = inset === 2 ? '#111' : 'white';
          const dx = (axis ? radius * half - 1 : width / 2) - inset;
          const dy = (axis ? width / 2 : radius * half - 1) - inset;
          ctx.strokeRect(-dx, -dy, 2 * dx, 2 * dy);
        }
      }
      ctx.restore();
    }
  }
  function repaint() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  new ResizeObserver(repaint).observe(canvas);
  function polar(e: PointerEvent) {
    const { x, y, axis, scale } = layout();
    return {
      angle: Math.atan2(e.clientY - y, e.clientX - x) - axis,
      radius: Math.hypot(e.clientX - x, e.clientY - y) / scale,
    };
  }
  let drag: { id: number; x: number; y: number; start: number; turned: boolean } | undefined;
  canvas.onpointerdown = e => {
    if (drag || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: polar(e).angle - rotation, turned: false };
  };
  function move(e: PointerEvent) {
    if (!drag || drag.id !== e.pointerId) return;
    if (!drag.turned && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.turned = true;
    rotation = polar(e).angle - drag.start;
    repaint();
  }
  canvas.onpointermove = move;
  canvas.onlostpointercapture = e => {
    if (drag?.id === e.pointerId) drag = undefined;
  };
  canvas.onpointerup = e => {
    if (!drag || drag.id !== e.pointerId) return;
    move(e);
    const tap = !drag.turned;
    drag = undefined;
    if (!tap) return;
    const { angle, radius } = polar(e);
    const hit = chips.find(
      c => Math.abs(radius - c.radius) <= c.width / 2 && Math.cos(angle - rotation - c.angle) >= Math.cos(c.half),
    );
    if (hit) choose(hit.hex);
    else dismiss();
  };
  canvas.onwheel = e => {
    e.preventDefault();
    rotation += (e.deltaY || e.deltaX) * 0.002;
    repaint();
  };
  return (hex: string, center: boolean) => {
    selected = hex;
    const chip = center && chips.find(c => c.hex === hex);
    if (chip) rotation = -chip.angle;
    repaint();
  };
}
