// Streamlining adapted from perfect-freehand 1.x (MIT).
// https://github.com/steveruizok/perfect-freehand
/*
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
const SETTINGS = { streamline: .3, thinning: .12 };
// The smoothing toggle. The line trails the pen further, which irons out hand shake.
const SMOOTH = .72;

// Append once per report. The preview and the saved stroke share these arrays.
function startStroke({ streamline, thinning } = SETTINGS) {
  const pts = [], q = [];
  const t = .15 + (1 - streamline) * .85;
  let lastX, lastY, pressure = .5;
  const factor = () => Math.round(128 * (1 + thinning * (2 * pressure - 1)));
  function add(x, y, p) {
    if (x === lastX && y === lastY) return;
    lastX = x; lastY = y;
    if (p > 0) pressure = Math.min(1, p);
    const n = pts.length;
    if (n) {
      x = pts[n - 2] + (x - pts[n - 2]) * t;
      y = pts[n - 1] + (y - pts[n - 1]) * t;
    }
    pts.push(x, y);
    q.push(factor());
  }
  function finish() {
    // A heavily smoothed line lags behind the pen. Let it glide in instead of jumping to the last report.
    for (let k = 0; streamline > SETTINGS.streamline && k < 12 && pts.length > 2; k++) {
      const x = pts.at(-2), y = pts.at(-1);
      if (Math.hypot(lastX - x, lastY - y) < .05) break;
      pts.push(x + (lastX - x) * t, y + (lastY - y) * t);
      q.push(factor());
    }
    // End at contact, without appending a tapered tail.
    if (pts.length) { pts[pts.length - 2] = lastX; pts[pts.length - 1] = lastY; }
    return { pts, q };
  }
  return { pts, q, add, finish };
}

export { startStroke, SETTINGS, SMOOTH };

// Temporary screen-space tip only. Both event streams can carry the same report.
export function tipPredictor() {
  let prev, last, tip;
  return ({ clientX: x, clientY: y, timeStamp: t }) => {
    if (last && t <= last.t) return tip;
    tip = { clientX: x, clientY: y, timeStamp: t };
    if (prev && t - last.t <= 16 && last.t - prev.t <= 16) {
      const dx = x - last.x, dy = y - last.y, ax = last.x - prev.x, ay = last.y - prev.y;
      const d = Math.hypot(dx, dy), a = Math.hypot(ax, ay);
      // Back off on bends, reversals, near-stops and noisy short reports.
      if (d >= .5 && a >= .5 && dx * ax + dy * ay > .9 * d * a) {
        const speed = Math.min(d / (t - last.t), a / (last.t - prev.t));
        const lead = Math.min(10, speed * 8);
        tip.clientX += lead * dx / d;
        tip.clientY += lead * dy / d;
      }
    }
    prev = last;
    last = { x, y, t };
    return tip;
  };
}
