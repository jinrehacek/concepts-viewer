// Board coordinates: x right, y down, one unit is one pixel at scale 1.

export interface Vec {
  x: number;
  y: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A view of the board: the board point at the viewport centre, and device pixels per board unit. */
export interface Camera {
  cx: number;
  cy: number;
  scale: number;
}

export interface Size {
  w: number;
  h: number;
}

export const rect = (x0: number, y0: number, x1: number, y1: number): Rect => ({ x0, y0, x1, y1 });

export const width = (r: Rect): number => r.x1 - r.x0;
export const height = (r: Rect): number => r.y1 - r.y0;
export const center = (r: Rect): Vec => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

export const union = (a: Rect, b: Rect): Rect =>
  rect(Math.min(a.x0, b.x0), Math.min(a.y0, b.y0), Math.max(a.x1, b.x1), Math.max(a.y1, b.y1));

export const pad = (r: Rect, by: number): Rect => rect(r.x0 - by, r.y0 - by, r.x1 + by, r.y1 + by);

/** Shrinks a rect towards its centre to `fraction` of its width and height. */
export const shrink = (r: Rect, fraction: number): Rect => {
  const c = center(r),
    hw = (width(r) * fraction) / 2,
    hh = (height(r) * fraction) / 2;
  return rect(c.x - hw, c.y - hh, c.x + hw, c.y + hh);
};

/** Grows a rect around its centre until it is at least `min` wide and tall. */
export const atLeast = (r: Rect, min: Size): Rect => {
  const c = center(r),
    hw = Math.max(width(r), min.w) / 2,
    hh = Math.max(height(r), min.h) / 2;
  return rect(c.x - hw, c.y - hh, c.x + hw, c.y + hh);
};

export const contains = (outer: Rect, inner: Rect): boolean =>
  inner.x0 >= outer.x0 && inner.y0 >= outer.y0 && inner.x1 <= outer.x1 && inner.y1 <= outer.y1;

export const intersects = (a: Rect, b: Rect): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export const containsPoint = (r: Rect, p: Vec): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

/** The board rect a camera shows in a viewport. */
export const viewRect = (cam: Camera, view: Size): Rect => {
  const hw = view.w / cam.scale / 2,
    hh = view.h / cam.scale / 2;
  return rect(cam.cx - hw, cam.cy - hh, cam.cx + hw, cam.cy + hh);
};

/** The camera that shows all of `r` inside `view`, leaving `margin` device pixels on every side. */
export const fit = (r: Rect, view: Size, margin: number, minScale: number, maxScale: number): Camera => {
  const c = center(r),
    sx = Math.max(1, view.w - 2 * margin) / Math.max(1e-6, width(r)),
    sy = Math.max(1, view.h - 2 * margin) / Math.max(1e-6, height(r));
  return { cx: c.x, cy: c.y, scale: clamp(Math.min(sx, sy), minScale, maxScale) };
};

export const toScreen = (cam: Camera, view: Size, p: Vec): Vec => ({
  x: (p.x - cam.cx) * cam.scale + view.w / 2,
  y: (p.y - cam.cy) * cam.scale + view.h / 2,
});

export const toBoard = (cam: Camera, view: Size, p: Vec): Vec => ({
  x: (p.x - view.w / 2) / cam.scale + cam.cx,
  y: (p.y - view.h / 2) / cam.scale + cam.cy,
});

/** Zooms by `factor` and keeps the board point under the screen point `at` where it is. */
export const zoomAt = (
  cam: Camera,
  view: Size,
  at: Vec,
  factor: number,
  minScale: number,
  maxScale: number,
): Camera => {
  const before = toBoard(cam, view, at),
    scale = clamp(cam.scale * factor, minScale, maxScale),
    next = { ...cam, scale },
    after = toBoard(next, view, at);
  return { cx: cam.cx + before.x - after.x, cy: cam.cy + before.y - after.y, scale };
};

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Eases 0 to 1 with zero speed at both ends. */
export const smoothstep = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export const distance = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
