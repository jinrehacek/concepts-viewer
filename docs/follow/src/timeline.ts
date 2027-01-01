// What the presenter has written by a given lesson time. Followers only ever see this, never the script.

import { type Camera, type Rect, rect, union, type Vec } from './geometry.ts';
import type { Stroke } from './handwriting.ts';
import { LINE_SIZE, type Lesson, presenterCamera } from './lesson.ts';

/** The pen counts as writing for this long after its last movement. */
export const WRITING_GRACE_MS = 600;

export interface PresenterState {
  t: number;
  /** The presenter's own view on the tablet. */
  camera: Camera;
  /** Where the pen last touched the board. */
  pen: Vec | null;
  writing: boolean;
  /** The calculation of the latest stroke. */
  block: string | null;
  /** Strokes started so far. It only grows, so followers use it to notice new ink. */
  inkCount: number;
  /** Bounds of the latest stroke, as far as it is drawn. */
  latest: Rect | null;
}

/** How many strokes have started by time t. */
export const startedBy = (strokes: readonly Stroke[], t: number): number => {
  let lo = 0,
    hi = strokes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (strokes[mid].t0 <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** How many of a stroke's points are drawn by time t. */
export const drawnPoints = (stroke: Stroke, t: number): number => {
  if (t >= stroke.t1) return stroke.points.length;
  let lo = 0,
    hi = stroke.points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (stroke.points[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const boundsOf = (stroke: Stroke, n: number): Rect => {
  if (n >= stroke.points.length) return stroke.bounds;
  let r = rect(stroke.points[0].x, stroke.points[0].y, stroke.points[0].x, stroke.points[0].y);
  for (let i = 1; i < n; i++)
    r = union(r, rect(stroke.points[i].x, stroke.points[i].y, stroke.points[i].x, stroke.points[i].y));
  return r;
};

export const presenterAt = (lesson: Lesson, t: number): PresenterState => {
  const count = startedBy(lesson.strokes, t),
    camera = presenterCamera(lesson, t);
  if (!count) return { t, camera, pen: null, writing: false, block: null, inkCount: 0, latest: null };
  const last = lesson.strokes[count - 1],
    n = Math.max(1, drawnPoints(last, t)),
    tip = last.points[n - 1];
  return {
    t,
    camera,
    pen: { x: tip.x, y: tip.y },
    writing: t - Math.min(t, last.t1) < WRITING_GRACE_MS,
    block: last.block,
    inkCount: count,
    latest: boundsOf(last, n),
  };
};

/** Bounds of the ink written in `block` by time t, or null before the block starts. */
export const blockBounds = (lesson: Lesson, block: string, t: number): Rect | null => {
  const count = startedBy(lesson.strokes, t);
  let r: Rect | null = null;
  for (let i = 0; i < count; i++) {
    const s = lesson.strokes[i];
    if (s.block !== block) continue;
    const b = boundsOf(s, Math.max(1, drawnPoints(s, t)));
    r = r ? union(r, b) : b;
  }
  return r;
};

/** Bounds of the ink written between t0 and t1. */
export const inkBetween = (lesson: Lesson, t0: number, t1: number): Rect | null => {
  const count = startedBy(lesson.strokes, t1);
  let r: Rect | null = null;
  for (let i = 0; i < count; i++) {
    const s = lesson.strokes[i];
    if (s.t1 < t0) continue;
    const b = boundsOf(s, Math.max(1, drawnPoints(s, t1)));
    r = r ? union(r, b) : b;
  }
  return r;
};

/**
 * Bounds of the line being written: strokes of the same calculation whose middle is within a line height
 * of the newest stroke's middle.
 */
export const lineBounds = (lesson: Lesson, block: string, latest: Rect, t: number): Rect | null => {
  const count = startedBy(lesson.strokes, t),
    mid = (latest.y0 + latest.y1) / 2;
  let r: Rect | null = null;
  for (let i = 0; i < count; i++) {
    const s = lesson.strokes[i];
    if (s.block !== block || Math.abs((s.bounds.y0 + s.bounds.y1) / 2 - mid) > LINE_SIZE) continue;
    const b = boundsOf(s, Math.max(1, drawnPoints(s, t)));
    r = r ? union(r, b) : b;
  }
  return r;
};
