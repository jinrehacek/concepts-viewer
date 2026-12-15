import type { Box } from './types.js';
import { names, muted, opacity } from './layers.js';
import { manifest, $, canvas, view, gl, calm } from './boot.js';
import { MAX_PAL, strokeCount, hidden, identity, LOD_ZOOM, scaleOf } from './document.js';
import { boxes, passes, type Chunk } from './geometry.js';
import { images, hiddenImages, moveQuad } from './images.js';
import {
  sizeGlass,
  imgProg,
  emptyVao,
  U,
  inkProg,
  vao,
  inst,
  bindChunk,
  glassFbo,
  blitProg,
  glassTex,
} from './renderer.js';
import { drawPaper } from './paper.js';

// ---- View state
let W = 1,
  H = 1,
  dpr = 1,
  zMin = 0.02;
const Z_MAX = 40;
let bounds: Box = manifest.bounds;
const vis = new Float32Array(MAX_PAL).fill(1);
// "Show everything" frames the writing, not a lone speck far away from it. A stroke counts only when
// there is other writing near it: at least NEAR_MIN strokes within its cell and the eight around it.
const NEAR_CELL = 512,
  NEAR_MIN = 10;
const measureAll = () => {
  view.boundsDirty = false;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  const cell = (s: number) => [
    Math.floor((boxes[4 * s] + boxes[4 * s + 2]) / 2 / NEAR_CELL),
    Math.floor((boxes[4 * s + 1] + boxes[4 * s + 3]) / 2 / NEAR_CELL),
  ];
  const count = new Map(),
    live = [];
  for (let s = 0; s < strokeCount(); s++) {
    if (hidden.has(s)) continue;
    live.push(s);
    const k = cell(s).join();
    count.set(k, (count.get(k) || 0) + 1);
  }
  const crowded = (s: number) => {
    const [i, j] = cell(s);
    let n = 0;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) n += count.get(`${i + a},${j + b}`) || 0;
    return n >= NEAR_MIN;
  };
  const kept = live.length >= NEAR_MIN ? live.filter(crowded) : live;
  for (const s of kept.length ? kept : live) {
    x0 = Math.min(x0, boxes[4 * s]);
    y0 = Math.min(y0, boxes[4 * s + 1]);
    x1 = Math.max(x1, boxes[4 * s + 2]);
    y1 = Math.max(y1, boxes[4 * s + 3]);
  }
  images.forEach((im, i) => {
    if (hiddenImages.has(i)) return;
    x0 = Math.min(x0, im.x0);
    y0 = Math.min(y0, im.y0);
    x1 = Math.max(x1, im.x1);
    y1 = Math.max(y1, im.y1);
  });
  // A drawing started here keeps its sheet in view, so a first few words don't set how far out the view can zoom.
  if (manifest.blank) {
    const [a, b, c, d] = manifest.bounds;
    [x0, y0, x1, y1] = [Math.min(x0, a), Math.min(y0, b), Math.max(x1, c), Math.max(y1, d)];
  }
  if (x0 < x1) bounds = [x0, y0, x1, y1];
};
measureAll();
const sideOpen = () => (innerWidth >= 900 && (!$('sections').hidden || !$('focus').hidden) ? 314 : 0);
const fitView = () => {
  if (view.boundsDirty) measureAll();
  const [bx0, by0, bx1, by1] = bounds,
    side = sideOpen(),
    pad = 70,
    zf = Math.min((W - side - pad) / (bx1 - bx0), (H - pad * 1.6) / (by1 - by0));
  return { cx: (bx0 + bx1) / 2 - side / 2 / zf, cy: (by0 + by1) / 2 + 18 / zf, z: zf };
};
const clampZ = (v: number) => Math.min(Z_MAX, Math.max(zMin, v));
const resize = () => {
  dpr = Math.min(devicePixelRatio || 1, 2.5);
  W = innerWidth;
  H = innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  sizeGlass();
  zMin = fitView().z * 0.6;
  dirty();
};

let raf = 0;
function dirty() {
  if (!raf) raf = requestAnimationFrame(draw);
}
const liveM = () => (view.drag ? view.drag.m : identity);
function draw() {
  raf = 0;
  const dz = view.z * dpr,
    V = [canvas.width, canvas.height],
    paper = view.dark ? [0.086, 0.094, 0.11] : hexRgb(manifest.bg);
  gl.viewport(0, 0, V[0], V[1]);
  gl.clearColor(paper[0], paper[1], paper[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  drawPaper(dz, V[0], V[1], dpr);
  const hw = W / 2 / view.z,
    hh = H / 2 / view.z,
    l = view.cx - hw,
    r = view.cx + hw,
    t = view.cy - hh,
    b = view.cy + hh,
    live = liveM();

  const pictures = (id: string) => {
    if (!images.length || view.imageAlpha <= 0) return;
    gl.useProgram(imgProg);
    gl.bindVertexArray(emptyVao);
    gl.uniform2f(U.m.uC, view.cx, view.cy);
    gl.uniform2f(U.m.uV, V[0], V[1]);
    gl.uniform1f(U.m.uZ, dz);
    gl.uniform1f(U.m.uDark, view.dark ? 1 : 0);
    gl.uniform1f(U.m.uAlpha, view.imageAlpha * (opacity.get(id) ?? 1));
    images.forEach((im, i) => {
      if (im.layer !== id || !im.tex || im.rank > view.uTime || hiddenImages.has(i)) return;
      let f = im.flat;
      if (im.sel && view.drag) {
        f = f.slice();
        moveQuad(f, live);
      } else if (im.x1 < l || im.x0 > r || im.y1 < t || im.y0 > b) return;
      gl.uniform2fv(U.m.uQ, f);
      gl.uniform4fv(U.m.uUV, im.uv);
      gl.bindTexture(gl.TEXTURE_2D, im.tex);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
    });
  };
  const useLite = dz < LOD_ZOOM;
  const ink = (list: Chunk[], wash = 0) => {
    gl.useProgram(inkProg);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, inst);
    gl.uniform2f(U.i.uC, view.cx, view.cy);
    gl.uniform2f(U.i.uV, V[0], V[1]);
    gl.uniform1f(U.i.uZ, dz);
    gl.uniform1f(U.i.uTime, view.uTime);
    gl.uniform1f(U.i.uDark, view.dark ? 1 : 0);
    gl.uniform1f(U.i.uWash, wash);
    gl.uniform3f(U.i.uPaper, paper[0], paper[1], paper[2]);
    gl.uniform1fv(U.i.uVis, vis);
    gl.uniformMatrix2fv(U.i.uA, false, [live[0], live[1], live[2], live[3]]);
    gl.uniform2f(U.i.uB, live[4], live[5]);
    gl.uniform1f(U.i.uS, scaleOf(live));
    for (const c of list) {
      if (!c.sel && (c.x1 < l || c.x0 > r || c.y1 < t || c.y0 > b)) continue;
      bindChunk(useLite ? c.lite : c.start);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, useLite ? c.liteCount : c.count);
    }
  };
  for (const id of names.keys()) {
    if (muted.has(id)) continue;
    pictures(id);
    if (!passes.has(id)) continue;
    const { glass, chunks } = passes.get(id)!;
    // Markers and airbrush sit under the writing, as a flat wash of their colour.
    for (const list of glass.values()) {
      if (!list.some(c => c.sel || !(c.x1 < l || c.x0 > r || c.y1 < t || c.y0 > b))) continue;
      gl.bindFramebuffer(gl.FRAMEBUFFER, glassFbo);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);
      ink(list, 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(blitProg);
      gl.bindVertexArray(emptyVao);
      gl.bindTexture(gl.TEXTURE_2D, glassTex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    ink(chunks);
  }

  const box = $('box');
  if (view.selBox) {
    const pad = 8,
      x = (view.selBox[0] - view.cx) * view.z + W / 2 - pad,
      y = (view.selBox[1] - view.cy) * view.z + H / 2 - pad;
    box.style.display = 'block';
    box.style.transform = `translate(${x}px, ${y}px)`;
    box.style.width = (view.selBox[2] - view.selBox[0]) * view.z + 2 * pad + 'px';
    box.style.height = (view.selBox[3] - view.selBox[1]) * view.z + 2 * pad + 'px';
  } else box.style.display = 'none';
  $('pct').textContent = Math.round(view.z * 100) + '%';
  afterDraw?.();
}
const hexRgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

// ---- Motion
let anim = 0;
const stop = () => {
  cancelAnimationFrame(anim);
  cancelAnimationFrame(view.inertia);
  anim = view.inertia = 0;
};
// A view: centre and zoom.
interface Place {
  cx: number;
  cy: number;
  z: number;
}
const flyTo = (to: Place, ms = 340) => {
  stop();
  if (calm) {
    view.cx = to.cx;
    view.cy = to.cy;
    view.z = to.z;
    return dirty();
  }
  const from = { cx: view.cx, cy: view.cy, z: view.z },
    t0 = performance.now();
  const step = (now: number) => {
    const p = Math.min(1, (now - t0) / ms),
      k = p === 1 ? 1 : 1 - 2 ** (-10 * p);
    view.z = from.z * (to.z / from.z) ** k;
    view.cx = from.cx + (to.cx - from.cx) * k;
    view.cy = from.cy + (to.cy - from.cy) * k;
    draw();
    if (p < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
};
const toWorld = (sx: number, sy: number) => [view.cx + (sx - W / 2) / view.z, view.cy + (sy - H / 2) / view.z];
const zoomAt = (sx: number, sy: number, f: number) => {
  const nz = clampZ(view.z * f),
    [wx, wy] = toWorld(sx, sy);
  view.z = nz;
  view.cx = wx - (sx - W / 2) / view.z;
  view.cy = wy - (sy - H / 2) / view.z;
  dirty();
};
const zoomTarget = (sx: number, sy: number, f: number): Place => {
  const nz = clampZ(view.z * f),
    [wx, wy] = toWorld(sx, sy);
  return { z: nz, cx: wx - (sx - W / 2) / nz, cy: wy - (sy - H / 2) / nz };
};
canvas.addEventListener(
  'wheel',
  e => {
    e.preventDefault();
    stop();
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? H : 1,
      dy = e.deltaY * unit,
      dx = e.deltaX * unit;
    if (e.ctrlKey) zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.01));
    else if (e.deltaMode || (!dx && Math.abs(dy) >= 50 && Number.isInteger(dy)))
      zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.0022));
    else {
      view.cx += dx / view.z;
      view.cy += dy / view.z;
      dirty();
    }
  },
  { passive: false },
);

let afterDraw: (() => void) | undefined;
function onDraw(callback: () => void) {
  afterDraw = callback;
}

export {
  sideOpen,
  W,
  clampZ,
  flyTo,
  H,
  vis,
  dirty,
  anim,
  bounds,
  stop,
  draw,
  toWorld,
  measureAll,
  zoomAt,
  zoomTarget,
  fitView,
  onDraw,
  resize,
  dpr,
};
