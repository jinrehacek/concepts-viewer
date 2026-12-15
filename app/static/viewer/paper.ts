import { edits, gl, view } from './boot.js';
import { PAPER_CHANGED, type PaperSetting, send } from '../bridge.js';
import { emptyVao, program } from './renderer.js';
import type { Paper } from './types.js';

// ---- The drawing's background pattern. Lines sit at multiples of the spacing in canvas units, so they stay put on
// the canvas while the view pans and zooms. Plain paper draws nothing.
export const PAPER_KINDS = ['plain', 'dotted', 'square', 'ruled'] as const;
export const DEFAULT_SPACING = 5;
// A stored setting is the drawing's. Without one the paper is plain and nothing is sent with the edits.
export const paper: { current: Paper | null } = { current: edits.paper ? { ...edits.paper } : null };
/** Take another tab's paper, and tell an open paper dialog so its next change starts from it. */
export function adoptPaper(next: PaperSetting) {
  if (paper.current?.kind === next.kind && paper.current.spacing === next.spacing) return;
  paper.current = { ...next };
  send(PAPER_CHANGED, paper.current);
}
const KIND = { plain: 0, dotted: 1, square: 2, ruled: 3 };

const prog = program(
  `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1), 0, 1); }`,
  `#version 300 es
precision highp float;
// uOff is where a line crosses the screen, in device pixels from the top left; uS the spacing in device pixels.
uniform vec2 uOff; uniform float uS, uH, uW, uKind, uAlpha; uniform vec3 uCol; out vec4 o;
void main() {
  vec2 p = vec2(gl_FragCoord.x, uH - gl_FragCoord.y) - uOff;
  vec2 f = mod(p, uS), d = min(f, uS - f);
  float cov;
  if (uKind < 1.5) cov = clamp(uW + .5 - length(d), 0., 1.);
  else if (uKind < 2.5) cov = clamp(uW * .5 + .5 - min(d.x, d.y), 0., 1.);
  else cov = clamp(uW * .5 + .5 - d.y, 0., 1.);
  float a = cov * uAlpha;
  if (a <= 0.) discard;
  o = vec4(uCol * a, a);
}`,
);
const U = Object.fromEntries(
  ['uOff', 'uS', 'uH', 'uW', 'uKind', 'uAlpha', 'uCol'].map(n => [n, gl.getUniformLocation(prog, n)]),
);

// Lines are one CSS pixel wide, so density is judged in CSS pixels: closer than FADE_TO the pattern fades, and by
// FADE_FROM it's gone, instead of turning into moiré.
const FADE_FROM = 5,
  FADE_TO = 12;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// Phase on the CPU in double precision: canvas coordinates reach far enough that float32 would make lines shake.
const phase = (centre: number, half: number, s: number, dz: number) => {
  const at = -centre * dz + half;
  return ((at % s) + s) % s;
};

/** Draw the pattern over the cleared canvas. dz is the zoom in device pixels per canvas unit. */
export function drawPaper(dz: number, width: number, height: number, dpr: number) {
  const p = paper.current;
  if (!p || p.kind === 'plain') return;
  const s = p.spacing * dz,
    alpha = (view.dark ? 0.2 : 0.3) * smooth(FADE_FROM * dpr, FADE_TO * dpr, s);
  if (alpha <= 0) return;
  gl.useProgram(prog);
  gl.bindVertexArray(emptyVao);
  gl.uniform2f(U.uOff, phase(view.cx, width / 2, s, dz), phase(view.cy, height / 2, s, dz));
  gl.uniform1f(U.uS, s);
  gl.uniform1f(U.uH, height);
  gl.uniform1f(U.uW, (p.kind === 'dotted' ? 1.4 : 1) * dpr);
  gl.uniform1f(U.uKind, KIND[p.kind]);
  gl.uniform1f(U.uAlpha, alpha);
  if (view.dark) gl.uniform3f(U.uCol, 0.78, 0.82, 0.9);
  else gl.uniform3f(U.uCol, 0.25, 0.42, 0.66);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
