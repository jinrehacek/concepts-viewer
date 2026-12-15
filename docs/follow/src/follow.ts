// When a follower's camera belongs to the reader and when it goes back to the presenter. Pure logic with
// times passed in, so tests can step through it.
//
//   following ──input──▶ free ──new ink──▶ pending ──delay over──▶ returning ──arrived──▶ following
//        ▲                 ▲                  │                        │
//        └──── return ─────┴──── input ───────┴──────── input ─────────┘
//
// Any input wins at once: it stops a return mid-move and restarts the wait.

import type { Rect } from './geometry.ts';

export type Mode = 'following' | 'free' | 'pending' | 'returning';

export interface FollowPolicy {
  /** Go back to the presenter by itself when new ink appears. Off means only the reader brings it back. */
  autoReturn: boolean;
  /** How long the reader must leave the view alone before an automatic return. */
  delayMs: number;
  /** Warn this long before moving, even if the reader has been idle for longer. */
  noticeMs: number;
  /** Stay put while the newest ink is already on the reader's screen. */
  stayIfVisible: boolean;
}

export const DEFAULT_POLICY: FollowPolicy = { autoReturn: true, delayMs: 4000, noticeMs: 1200, stayIfVisible: true };

export interface Signal {
  inkCount: number;
  frozen: boolean;
  /** Bounds of the newest stroke. */
  latest: Rect | null;
}

export class FollowState {
  mode: Mode = 'following';
  /** Real time of the reader's latest input. */
  lastInput = Number.NEGATIVE_INFINITY;
  /** Strokes the presenter had started when the reader last touched the view. */
  inkSeen = 0;
  /** Real time new ink was first noticed after the reader's input. */
  inkNoticed: number | null = null;
  /** A finger or the mouse is on the view. Nothing moves the camera while it is. */
  holding = false;

  /** The reader panned, zoomed or touched the view. */
  input(now: number, inkCount: number, holding = this.holding): void {
    this.mode = 'free';
    this.lastInput = now;
    this.inkSeen = inkCount;
    this.inkNoticed = null;
    this.holding = holding;
  }

  release(now: number): void {
    this.holding = false;
    this.lastInput = now;
  }

  /** The reader asked to go back: the button, the inset or the keyboard. */
  returnNow(): void {
    this.mode = 'returning';
    this.holding = false;
    this.inkNoticed = null;
  }

  arrived(): void {
    if (this.mode === 'returning') this.mode = 'following';
  }

  /** Moves between free, pending and returning. `visible` says whether a board rect is on the reader's screen. */
  update(now: number, signal: Signal, policy: FollowPolicy, visible: (r: Rect) => boolean): Mode {
    // Scrubbing the lesson backwards can remove ink.
    if (signal.inkCount < this.inkSeen) this.inkSeen = signal.inkCount;
    if (this.mode !== 'free' && this.mode !== 'pending') return this.mode;
    const fresh = signal.inkCount > this.inkSeen,
      // A frozen share is the presenter saying "look here and stay"; new ink elsewhere isn't a cue to move.
      cue = fresh && !signal.frozen && !(policy.stayIfVisible && signal.latest && visible(signal.latest));
    if (!policy.autoReturn || this.holding || !cue) {
      this.mode = 'free';
      if (!cue) this.inkNoticed = null;
      return this.mode;
    }
    this.inkNoticed ??= now;
    this.mode = now >= this.returnAt(policy) ? 'returning' : 'pending';
    if (this.mode === 'returning') this.inkNoticed = null;
    return this.mode;
  }

  /** Milliseconds until an automatic return, or null if none is coming. */
  returnIn(now: number, policy: FollowPolicy): number | null {
    return this.mode === 'pending' ? Math.max(0, this.returnAt(policy) - now) : null;
  }

  private returnAt(policy: FollowPolicy): number {
    return Math.max(this.lastInput + policy.delayMs, (this.inkNoticed ?? 0) + policy.noticeMs);
  }
}
