// Canvas drawing. Every function draws in CSS pixels of the simulated screen; the caller scales the context.

import { type Camera, intersects, pad, type Rect, type Size, toScreen, type Vec, viewRect } from './geometry.ts';
import type { Lesson } from './lesson.ts';
import { drawnPoints, startedBy } from './timeline.ts';

export const COLORS = {
  paper: '#fbf9f4',
  grid: 'rgba(60, 80, 120, 0.09)',
  ink: '#1f2b47',
  mark: '#c2412d',
  presenter: '#2563eb',
  reader: '#b45309',
  share: '#0f766e',
};

const GRID = 40;

export interface Outline {
  rect: Rect;
  color: string;
  label: string;
  dashed?: boolean;
}

export const drawBoard = (ctx: CanvasRenderingContext2D, cam: Camera, view: Size, lesson: Lesson, t: number): void => {
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, view.w, view.h);
  const visible = viewRect(cam, view);
  drawGrid(ctx, cam, view, visible);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const count = startedBy(lesson.strokes, t),
    culled = pad(visible, 8);
  for (let i = 0; i < count; i++) {
    const s = lesson.strokes[i];
    if (!intersects(s.bounds, culled)) continue;
    const n = drawnPoints(s, t);
    if (!n) continue;
    ctx.strokeStyle = s.ink === 'ink' ? COLORS.ink : COLORS.mark;
    ctx.lineWidth = Math.max(0.75, (s.ink === 'ink' ? 3.4 : 3.8) * cam.scale);
    ctx.beginPath();
    const first = toScreen(cam, view, s.points[0]);
    ctx.moveTo(first.x, first.y);
    if (n === 1) ctx.lineTo(first.x + 0.01, first.y);
    for (let k = 1; k < n; k++) {
      const p = toScreen(cam, view, s.points[k]);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
};

const drawGrid = (ctx: CanvasRenderingContext2D, cam: Camera, view: Size, visible: Rect): void => {
  if (GRID * cam.scale < 8) return;
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = Math.ceil(visible.x0 / GRID) * GRID; x <= visible.x1; x += GRID) {
    const sx = Math.round(toScreen(cam, view, { x, y: 0 }).x) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, view.h);
  }
  for (let y = Math.ceil(visible.y0 / GRID) * GRID; y <= visible.y1; y += GRID) {
    const sy = Math.round(toScreen(cam, view, { x: 0, y }).y) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(view.w, sy);
  }
  ctx.stroke();
};

/** Outlines board regions, such as what each follower sees. `zoom` keeps labels readable on a scaled-down screen. */
export const drawOutlines = (
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  view: Size,
  outlines: readonly Outline[],
  zoom = 1,
) => {
  const px = 1 / Math.max(0.1, zoom);
  ctx.font = `600 ${12 * px}px system-ui, sans-serif`;
  for (const o of outlines) {
    const a = toScreen(cam, view, { x: o.rect.x0, y: o.rect.y0 }),
      b = toScreen(cam, view, { x: o.rect.x1, y: o.rect.y1 });
    ctx.setLineDash(o.dashed ? [6 * px, 5 * px] : []);
    ctx.strokeStyle = o.color;
    ctx.lineWidth = 1.5 * px;
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.setLineDash([]);
    const w = ctx.measureText(o.label).width + 10 * px;
    ctx.fillStyle = o.color;
    ctx.fillRect(a.x, a.y - 18 * px, w, 18 * px);
    ctx.fillStyle = '#fff';
    ctx.fillText(o.label, a.x + 5 * px, a.y - 5 * px);
  }
};

/** The presenter's pen tip, as a ring that is solid while the pen writes. */
export const drawPen = (ctx: CanvasRenderingContext2D, cam: Camera, view: Size, pen: Vec, writing: boolean) => {
  const p = toScreen(cam, view, pen);
  ctx.beginPath();
  ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = COLORS.presenter;
  ctx.globalAlpha = writing ? 0.9 : 0.4;
  ctx.stroke();
  ctx.globalAlpha = 1;
};

/** A small arrow on the screen edge pointing at an off-screen board point. Returns false if the point is visible. */
export const drawEdgeArrow = (
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  view: Size,
  target: Vec,
  avoid: Rect | null = null,
): boolean => {
  const p = toScreen(cam, view, target),
    inset = 22;
  if (p.x >= 0 && p.x <= view.w && p.y >= 0 && p.y <= view.h) return false;
  const cx = view.w / 2,
    cy = view.h / 2,
    dx = p.x - cx,
    dy = p.y - cy,
    k = Math.min((cx - inset) / Math.abs(dx || 1e-6), (cy - inset) / Math.abs(dy || 1e-6)),
    a = Math.atan2(dy, dx);
  let x = cx + dx * k,
    y = cy + dy * k;
  // Slide out from under the inset along the edge the arrow sits on.
  if (avoid && x >= avoid.x0 - 14 && x <= avoid.x1 + 14 && y >= avoid.y0 - 14 && y <= avoid.y1 + 14) {
    if (Math.abs(y - inset) < 1 || Math.abs(y - (view.h - inset)) < 1) x = avoid.x0 - 18;
    else y = avoid.y1 + 18;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.beginPath();
  ctx.moveTo(12, 0);
  ctx.lineTo(-8, -9);
  ctx.lineTo(-4, 0);
  ctx.lineTo(-8, 9);
  ctx.closePath();
  ctx.fillStyle = COLORS.presenter;
  ctx.globalAlpha = 0.85;
  ctx.fill();
  ctx.restore();
  return true;
};

/** Where the inset sits on a follower's screen, in that screen's pixels. */
export const insetRect = (view: Size): Rect => {
  const w = Math.round(Math.min(view.w * 0.4, 320)),
    h = Math.round(w * 0.62),
    m = 12;
  return { x0: view.w - w - m, y0: m, x1: view.w - m, y1: m + h };
};

/** A live picture of the shared view, in a rounded rectangle on the follower's screen. */
export const drawInset = (
  ctx: CanvasRenderingContext2D,
  where: Rect,
  cam: Camera,
  lesson: Lesson,
  t: number,
  pen: Vec | null,
): void => {
  const size = { w: where.x1 - where.x0, h: where.y1 - where.y0 };
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.25)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = COLORS.paper;
  roundRect(ctx, where, 8);
  ctx.fill();
  ctx.restore();
  ctx.save();
  roundRect(ctx, where, 8);
  ctx.clip();
  ctx.translate(where.x0, where.y0);
  drawBoard(ctx, cam, size, lesson, t);
  if (pen) drawPen(ctx, cam, size, pen, true);
  ctx.restore();
  ctx.save();
  roundRect(ctx, where, 8);
  ctx.lineWidth = 2;
  ctx.strokeStyle = COLORS.presenter;
  ctx.stroke();
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.fillStyle = COLORS.presenter;
  ctx.fillText('Presenter · tap to return', where.x0 + 8, where.y1 - 8);
  ctx.restore();
};

export const drawFade = (ctx: CanvasRenderingContext2D, view: Size, alpha: number): void => {
  if (alpha <= 0) return;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = COLORS.paper;
  ctx.fillRect(0, 0, view.w, view.h);
  ctx.globalAlpha = 1;
};

const roundRect = (ctx: CanvasRenderingContext2D, r: Rect, radius: number): void => {
  ctx.beginPath();
  ctx.roundRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, radius);
};
