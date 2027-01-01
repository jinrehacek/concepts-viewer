// One reader's screen: their camera, whether it follows the presenter, and the automatic move in progress.

import type { Device } from './devices.ts';
import { DEFAULT_POLICY, type FollowPolicy, FollowState, type Mode } from './follow.ts';
import type { Shared } from './framing.ts';
import { type Camera, clamp, contains, fit, height, rect, viewRect, width } from './geometry.ts';
import { Metrics } from './metrics.ts';
import { DEFAULT_LIMITS, type MotionLimits, type MotionStyle, type Move, plan } from './motion.ts';

export const MIN_SCALE = 0.08;
export const MAX_SCALE = 6;
/** Automatic framing never zooms in further than this, so a short line doesn't fill a phone. */
export const MAX_AUTO_SCALE = 1.6;
/** Pixels kept free around a framed region. */
const MARGIN = 16;

export interface FollowSettings {
  policy: FollowPolicy;
  limits: MotionLimits;
  style: MotionStyle;
  /**
   * Room left around the region when the camera frames it, as a share of the region's size, from 0 to 1.
   * The camera then stays put until the region leaves the screen, so more slack means fewer moves and
   * smaller writing. Zero re-frames on every change, which chases the pen.
   */
  slack: number;
}

export const DEFAULT_SETTINGS: FollowSettings = {
  policy: DEFAULT_POLICY,
  limits: DEFAULT_LIMITS,
  style: 'glide',
  slack: 0.25,
};

/** The framed zoom has to change by more than this factor before the camera zooms in again. */
const ZOOM_IN_HYSTERESIS = 1.4;

export class Follower {
  device: Device;
  camera: Camera;
  readonly follow = new FollowState();
  readonly metrics = new Metrics();
  /** Where the camera is headed, while it follows. */
  goal: Camera | null = null;
  private move: { plan: Move; start: number } | null = null;
  private last: number | null = null;
  private lastLesson: number | null = null;

  constructor(device: Device, camera: Camera) {
    this.device = device;
    this.camera = camera;
  }

  get mode(): Mode {
    return this.follow.mode;
  }

  /** How much of the view a cut is currently covering, from 0 to 1. */
  fade(now: number): number {
    return this.move ? this.move.plan.fade(now - this.move.start) : 0;
  }

  get moving(): boolean {
    return this.move !== null;
  }

  /** Whether the automatic move in progress glides or cuts. */
  get moveKind(): MotionStyle | null {
    return this.move?.plan.kind ?? null;
  }

  setDevice(device: Device): void {
    this.device = device;
    this.goal = null;
    this.move = null;
  }

  /** The reader changed the view. Their camera is applied as is and any automatic move stops. */
  steer(now: number, camera: Camera, shared: Shared): void {
    this.move = null;
    this.goal = null;
    this.camera = { ...camera, scale: clamp(camera.scale, MIN_SCALE, MAX_SCALE) };
    this.follow.input(now, shared.inkCount);
  }

  press(now: number, shared: Shared): void {
    this.move = null;
    this.goal = null;
    this.follow.input(now, shared.inkCount, true);
  }

  release(now: number): void {
    this.follow.release(now);
  }

  returnNow(): void {
    this.goal = null;
    this.follow.returnNow();
  }

  /** The camera that frames the shared region on this screen, with `slack` room around it. */
  framing(shared: Shared, slack = 0): Camera {
    const r = shared.region,
      dx = (width(r) * slack) / 2,
      dy = (height(r) * slack) / 2;
    return fit(rect(r.x0 - dx, r.y0 - dy, r.x1 + dx, r.y1 + dy), this.device, MARGIN, MIN_SCALE, MAX_AUTO_SCALE);
  }

  tick(now: number, shared: Shared, settings: FollowSettings): void {
    const dt = this.last === null ? 0 : now - this.last,
      // Writing is measured in lesson time, so a pause or a scrub backwards adds nothing.
      lessonDt = this.lastLesson === null ? 0 : Math.max(0, shared.t - this.lastLesson);
    this.last = now;
    this.lastLesson = shared.t;
    const before = this.camera,
      view = this.device,
      mode = this.follow.update(now, shared, settings.policy, r => contains(viewRect(this.camera, view), r));
    if (mode === 'following' || mode === 'returning') this.aim(now, shared, settings);
    const cut = this.move?.plan.kind === 'cut';
    if (this.move) {
      const elapsed = now - this.move.start;
      this.camera = this.move.plan.at(elapsed);
      if (elapsed >= this.move.plan.duration) {
        this.move = null;
        this.follow.arrived();
      }
    } else if (mode === 'returning') this.follow.arrived();
    this.metrics.step(dt, before, this.camera, view, cut);
    this.metrics.watch(lessonDt, this.camera, view, shared.writing, shared.latest);
  }

  /** Starts a move when the region leaves the screen, or when it has shrunk enough to zoom in. */
  private aim(now: number, shared: Shared, settings: FollowSettings): void {
    const slack = clamp(settings.slack, 0, 1),
      target = this.framing(shared, slack),
      goal = this.goal;
    if (goal && sameCamera(goal, target)) return;
    if (goal && slack > 0) {
      const onScreen = contains(viewRect(goal, this.device), shared.region),
        tooSmall = target.scale > goal.scale * ZOOM_IN_HYSTERESIS;
      if (onScreen && !tooSmall) return;
    }
    // Without slack the camera re-frames as soon as its previous move ends, so it hops after the pen.
    if (goal && slack === 0 && this.move) return;
    this.goal = target;
    if (sameCamera(this.camera, target)) return;
    this.move = { plan: plan(this.camera, target, this.device, settings.limits, settings.style), start: now };
    this.metrics.moves++;
    if (this.move.plan.kind === 'cut') this.metrics.cuts++;
  }
}

const sameCamera = (a: Camera, b: Camera): boolean =>
  Math.abs(a.cx - b.cx) < 0.5 && Math.abs(a.cy - b.cy) < 0.5 && Math.abs(a.scale / b.scale - 1) < 1e-3;
