// Numbers for comparing follow settings: how much the camera moved by itself, how fast, and whether
// the reader could see the presenter's newest writing.

import { type Camera, contains, type Rect, type Size, viewRect } from './geometry.ts';
import { LINE_SIZE } from './lesson.ts';

export class Metrics {
  /** Automatic moves started, glides and cuts together. */
  moves = 0;
  /** Automatic moves that jumped behind a fade instead of gliding. */
  cuts = 0;
  /** Automatic camera travel, in screen widths. */
  travel = 0;
  /** Fastest automatic pan, in screen widths per second. */
  peakPan = 0;
  /** Fastest automatic zoom, in factors of e per second. */
  peakZoom = 0;
  /** Time the presenter was writing, and how much of it the newest stroke was fully on screen. */
  writingMs = 0;
  seenMs = 0;
  /** Sum of on-screen line heights over writing time, for an average. */
  private textSum = 0;

  /** Records one frame of automatic camera motion. A cut's jump isn't motion the reader sees, so it doesn't count. */
  step(dtMs: number, before: Camera, after: Camera, view: Size, cut: boolean): void {
    if (dtMs <= 0 || cut) return;
    const w = view.w / Math.max(before.scale, after.scale),
      pan = Math.hypot(after.cx - before.cx, after.cy - before.cy) / w,
      zoom = Math.abs(Math.log(after.scale / before.scale));
    this.travel += pan;
    this.peakPan = Math.max(this.peakPan, (pan * 1000) / dtMs);
    this.peakZoom = Math.max(this.peakZoom, (zoom * 1000) / dtMs);
  }

  /** Records whether the reader could see the newest writing during `dtMs` of lesson time. */
  watch(dtMs: number, camera: Camera, view: Size, writing: boolean, latest: Rect | null): void {
    if (!writing || !latest || dtMs <= 0) return;
    this.writingMs += dtMs;
    this.textSum += dtMs * LINE_SIZE * camera.scale;
    if (contains(viewRect(camera, view), latest)) this.seenMs += dtMs;
  }

  /** The share of writing time the newest stroke was on screen, from 0 to 1. */
  get seen(): number {
    return this.writingMs ? this.seenMs / this.writingMs : 1;
  }

  /** Average height of a line of writing on screen while the presenter wrote, in CSS pixels. */
  get textPx(): number {
    return this.writingMs ? this.textSum / this.writingMs : 0;
  }
}
