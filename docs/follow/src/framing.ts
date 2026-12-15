// What the presenter shares. The presenter publishes a region of the board, not a camera: every follower
// fits that region to its own screen, so a phone in portrait and a laptop show the same writing at
// different zooms instead of the phone shrinking the tablet's whole landscape view.

import { atLeast, pad, type Rect, rect, union, type Vec, viewRect } from './geometry.ts';
import { LINE_SIZE, type Lesson, PRESENTER_VIEW } from './lesson.ts';
import { blockBounds, lineBounds, type PresenterState } from './timeline.ts';

export type Strategy = 'mirror' | 'pen' | 'line' | 'calculation';

/** The smallest region a calculation frame shows, so a first stroke doesn't fill the screen. */
const MIN_CALCULATION = { w: 640, h: 300 };
const PEN_REGION = { w: 560, h: 320 };
const MIN_LINE = { w: 440, h: LINE_SIZE * 2.6 };

export interface Shared {
  /** Lesson time, which stands still while playback is paused. */
  t: number;
  region: Rect;
  frozen: boolean;
  inkCount: number;
  pen: Vec | null;
  writing: boolean;
  /** Bounds of the newest stroke so far. */
  latest: Rect | null;
}

/** The region a strategy asks followers to show. */
export const regionFor = (strategy: Strategy, lesson: Lesson, state: PresenterState): Rect => {
  const screen = viewRect(state.camera, PRESENTER_VIEW);
  if (strategy === 'mirror' || !state.pen) return screen;
  if (strategy === 'pen') return atLeast(rect(state.pen.x, state.pen.y, state.pen.x, state.pen.y), PEN_REGION);
  if (strategy === 'line') {
    const ink = state.block && state.latest ? lineBounds(lesson, state.block, state.latest, state.t) : null;
    if (!ink) return screen;
    // Leave room to the right, where the line continues.
    return atLeast(pad(union(ink, rect(ink.x1, ink.y0, ink.x1 + LINE_SIZE * 2, ink.y0)), 20), MIN_LINE);
  }
  const ink = state.block ? blockBounds(lesson, state.block, state.t) : null;
  if (!ink) return screen;
  // Leave a line of room below the writing, where the next line usually goes.
  const ahead = union(ink, rect(ink.x0, ink.y1, ink.x0, ink.y1 + LINE_SIZE * 1.2));
  return atLeast(pad(ahead, 24), MIN_CALCULATION);
};

/** The signal followers receive. A frozen share keeps its region while the presenter writes elsewhere. */
export const share = (strategy: Strategy, lesson: Lesson, state: PresenterState, frozen: Rect | null): Shared => ({
  t: state.t,
  region: frozen ?? regionFor(strategy, lesson, state),
  frozen: frozen !== null,
  inkCount: state.inkCount,
  pen: state.pen,
  writing: state.writing,
  latest: state.latest,
});
