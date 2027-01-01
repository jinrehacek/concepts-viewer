// Automatic camera moves. A glide follows van Wijk and Nuij's smooth zoom-and-pan path, which zooms out on
// long trips so the reader keeps their bearings, and takes as long as it must to stay under a speed cap.
// A move too long to glide comfortably becomes a cut: the view dips to paper and comes back at the target.

import { type Camera, type Size, smoothstep } from './geometry.ts';

export type MotionStyle = 'glide' | 'cut';

export interface MotionLimits {
  /** The fastest pan, in screen widths per second. */
  maxPan: number;
  /** The fastest zoom, in factors of e per second. */
  maxZoom: number;
  /** How much a long glide zooms out. Van Wijk and Nuij suggest √2; 0 keeps the zoom straight. */
  rho: number;
  /** Glides shorter than this are stretched to it, so small moves don't snap. */
  minMs: number;
  /** Glides that would take longer than this become cuts. */
  maxMs: number;
}

export const DEFAULT_LIMITS: MotionLimits = { maxPan: 1, maxZoom: 0.9, rho: 1.2, minMs: 280, maxMs: 3000 };

/** How long the paper dip of a cut lasts. */
export const CUT_MS = 240;

export interface Move {
  duration: number;
  kind: MotionStyle;
  /** The camera `ms` after the move started. */
  at(ms: number): Camera;
  /** How strongly to cover the view with paper, from 0 to 1. */
  fade(ms: number): number;
}

/** Smoothstep's peak speed is 1.5 times its average. */
const PEAK = 1.5;
const SAMPLES = 64;

type Path = (p: number) => Camera;

/** The van Wijk–Nuij path between two cameras on a viewport of width `w` pixels, by fraction of its length. */
const zoomPath = (from: Camera, to: Camera, viewW: number, rho: number): Path => {
  const w0 = viewW / from.scale,
    w1 = viewW / to.scale,
    dx = to.cx - from.cx,
    dy = to.cy - from.cy,
    d = Math.hypot(dx, dy),
    camera = (u: number, w: number): Camera => ({
      cx: from.cx + (d ? (dx * u) / d : 0),
      cy: from.cy + (d ? (dy * u) / d : 0),
      scale: viewW / w,
    });
  // Short hops and rho near zero: pan straight and zoom exponentially.
  if (rho < 1e-3 || d < 1e-6 * Math.max(w0, w1)) return p => camera(d * p, w0 * (w1 / w0) ** p);
  const r2 = rho * rho,
    b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d * d) / (2 * w0 * r2 * d),
    b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d * d) / (2 * w1 * r2 * d),
    r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0),
    r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1),
    length = (r1 - r0) / rho;
  return p => {
    const s = p * length,
      u = (w0 / r2) * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0)),
      w = (w0 * Math.cosh(r0)) / Math.cosh(rho * s + r0);
    return camera(u, w);
  };
};

/** The shortest duration that keeps a path under the limits once eased, in milliseconds. */
const durationFor = (path: Path, viewW: number, limits: MotionLimits): number => {
  let pan = 0,
    zoom = 0,
    prev = path(0);
  for (let i = 1; i <= SAMPLES; i++) {
    const next = path(i / SAMPLES),
      w = viewW / Math.max(prev.scale, next.scale);
    // Pan speed is judged against the narrower of the two views, which is the one that feels faster.
    pan = Math.max(pan, (Math.hypot(next.cx - prev.cx, next.cy - prev.cy) / w) * SAMPLES);
    zoom = Math.max(zoom, Math.abs(Math.log(next.scale / prev.scale)) * SAMPLES);
    prev = next;
  }
  return 1000 * PEAK * Math.max(pan / limits.maxPan, zoom / limits.maxZoom);
};

export const plan = (from: Camera, to: Camera, view: Size, limits: MotionLimits, style: MotionStyle): Move => {
  const path = zoomPath(from, to, view.w, limits.rho),
    needed = durationFor(path, view.w, limits);
  if (needed < 1) return still(to);
  if (style === 'cut' || needed > limits.maxMs) return cut(to);
  const duration = Math.max(limits.minMs, needed);
  return {
    duration,
    kind: 'glide',
    at: ms => path(smoothstep(ms / duration)),
    fade: () => 0,
  };
};

const still = (to: Camera): Move => ({ duration: 0, kind: 'glide', at: () => to, fade: () => 0 });

/** Jumps to the target behind a short dip to paper, which reads as a scene change rather than motion. */
const cut = (to: Camera): Move => ({
  duration: CUT_MS,
  kind: 'cut',
  at: () => to,
  fade: ms => Math.max(0, 1 - ms / CUT_MS) * 0.85,
});
