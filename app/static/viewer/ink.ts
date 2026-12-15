// Streamlining adapted from perfect-freehand 1.x (MIT).
// https://github.com/steveruizok/perfect-freehand
/*!
MIT License

Copyright (c) 2021 Stephen Ruiz Ltd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Store the same width factors as imported strokes. 128 means nominal width.
interface StrokeOptions {
  zoom?: number;
  leash?: number;
  streamline?: number;
  thinning?: number;
}
function startStroke({ zoom = 1, leash = 0, streamline = 0.3, thinning = 0.12 }: StrokeOptions = {}) {
  const pts: number[] = [],
    q: number[] = [];
  // A soft leash in screen pixels. Small corrections still move the stroke.
  // At 100% only the contact endpoints survive.
  const length = leash / 100;
  const radius = leash === 100 ? 0 : (24 * length ** 2) / (1 - length) / zoom;
  const t = 0.15 + (1 - streamline) * 0.85;
  let lastX: number | undefined,
    lastY: number | undefined,
    pressure = 0.5;
  const factor = () => Math.round(128 * (1 + thinning * (2 * pressure - 1)));
  function add(x: number, y: number, p: number) {
    if (x === lastX && y === lastY) return;
    lastX = x;
    lastY = y;
    if (p > 0) pressure = Math.min(1, p);
    const n = pts.length;
    if (n && leash === 100) return;
    if (n) {
      const dx = x - pts[n - 2],
        dy = y - pts[n - 1];
      let step = t;
      if (radius) {
        const distance = Math.hypot(dx, dy);
        step *= distance / (distance + radius);
      }
      x = pts[n - 2] + dx * step;
      y = pts[n - 1] + dy * step;
    }
    pts.push(x, y);
    q.push(factor());
  }
  function finish() {
    // Finish the same quadratic the tip displayed, without saving prediction.
    if (lastX !== undefined && lastY !== undefined && (pts.at(-2) !== lastX || pts.at(-1) !== lastY)) {
      pts.push(lastX, lastY);
      q.push(factor());
    }
    return { pts, q };
  }
  return { pts, q, add, finish };
}

export { startStroke };

// Temporary screen-space tip only. Both event streams can carry the same report.
interface Report {
  clientX: number;
  clientY: number;
  timeStamp: number;
}

export function tipPredictor() {
  let prev: { x: number; y: number; t: number } | undefined,
    last: { x: number; y: number; t: number } | undefined,
    tip!: Report;
  return ({ clientX: x, clientY: y, timeStamp: t }: Report) => {
    if (last && t <= last.t) return tip;
    tip = { clientX: x, clientY: y, timeStamp: t };
    // A previous report means there is a last one, so checking last only narrows the type.
    if (prev && last && t - last.t <= 16 && last.t - prev.t <= 16) {
      const dx = x - last.x,
        dy = y - last.y,
        ax = last.x - prev.x,
        ay = last.y - prev.y;
      const d = Math.hypot(dx, dy),
        a = Math.hypot(ax, ay);
      // Back off on bends, reversals, near-stops and noisy short reports.
      if (d >= 0.5 && a >= 0.5 && dx * ax + dy * ay > 0.9 * d * a) {
        const speed = Math.min(d / (t - last.t), a / (last.t - prev.t));
        const lead = Math.min(10, speed * 8);
        tip.clientX += (lead * dx) / d;
        tip.clientY += (lead * dy) / d;
      }
    }
    prev = last;
    last = { x, y, t };
    return tip;
  };
}
