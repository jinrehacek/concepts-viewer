// Intersect a stroke segment with a round eraser swept from a to b.
// In the eraser's coordinate system this is a rectangle and two circular caps.
type Point = number[];
interface Piece {
  p: number[];
  q: number[];
}

function cut(
  x: number,
  y: number,
  dx: number,
  dy: number,
  a: Point,
  b: Point,
  radius: number,
): [number, number] | null {
  const ux = b[0] - a[0],
    uy = b[1] - a[1],
    length = Math.hypot(ux, uy);
  let start = 1,
    end = 0;
  function include(lo: number, hi: number) {
    if (lo < hi) {
      start = Math.min(start, Math.max(0, lo));
      end = Math.max(end, Math.min(1, hi));
    }
  }
  function cap([cx, cy]: Point) {
    const px = cx - x,
      py = cy - y,
      square = dx * dx + dy * dy;
    if (!square) {
      if (px * px + py * py < radius * radius) include(0, 1);
      return;
    }
    const mid = (px * dx + py * dy) / square;
    const half = Math.sqrt(radius * radius * square - (px * dy - py * dx) ** 2) / square;
    include(mid - half, mid + half);
  }
  cap(a);
  if (length) {
    cap(b);
    const px = x - a[0],
      py = y - a[1];
    let lo = 0,
      hi = 1;
    function slab(p: number, d: number, min: number, max: number) {
      if (!d) {
        if (p < min || p > max) hi = -1;
        return;
      }
      const t = (min - p) / d,
        u = (max - p) / d;
      lo = Math.max(lo, Math.min(t, u));
      hi = Math.min(hi, Math.max(t, u));
    }
    slab(px * ux + py * uy, dx * ux + dy * uy, 0, length * length);
    slab(px * uy - py * ux, dx * uy - dy * ux, -radius * length, radius * length);
    include(lo, hi);
  }
  return start < end ? [start, end] : null;
}

// Cut the renderer's flattened curve once per gesture. A null result leaves the
// original untouched. New endpoints interpolate pressure along the same segment.
export function splitCurve(
  xs: number[],
  ys: number[],
  factors: number[],
  width: number,
  path: Point[],
  radius: number,
  whole = false,
): Piece[] | null {
  let part: Piece | null | undefined,
    hit = false;
  const pieces: Piece[] = [];
  for (let i = 0; i < Math.max(1, xs.length - 1); i++) {
    const j = Math.min(i + 1, xs.length - 1);
    const x = xs[i],
      y = ys[i],
      dx = xs[j] - x,
      dy = ys[j] - y;
    const reach = radius + (width * (factors[i] + factors[j])) / 4;
    const cuts: [number, number][] = [];
    for (let k = path.length === 1 ? 0 : 1; k < path.length; k++) {
      const a = path[k - 1] || path[k],
        b = path[k];
      if (
        Math.max(a[0], b[0]) < Math.min(x, xs[j]) - reach ||
        Math.min(a[0], b[0]) > Math.max(x, xs[j]) + reach ||
        Math.max(a[1], b[1]) < Math.min(y, ys[j]) - reach ||
        Math.min(a[1], b[1]) > Math.max(y, ys[j]) + reach
      )
        continue;
      const interval = cut(x, y, dx, dy, a, b, reach);
      if (!interval) continue;
      if (whole) return [];
      hit = true;
      cuts.push(interval);
    }
    function point(t: number) {
      part!.p.push(x + t * dx, y + t * dy);
      part!.q.push(Math.round(128 * (factors[i] + t * (factors[j] - factors[i]))));
    }
    function keep(from: number, to: number) {
      if (from >= to) return;
      if (!part) {
        part = { p: [], q: [] };
        pieces.push(part);
        point(from);
      }
      point(to);
    }
    let from = 0;
    for (const [lo, hi] of cuts.sort((a, b) => a[0] - b[0])) {
      keep(from, lo);
      part = null;
      from = Math.max(from, hi);
    }
    keep(from, 1);
  }
  return hit ? pieces : null;
}
