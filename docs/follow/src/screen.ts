// A canvas that stands for a device screen. It keeps the device's aspect ratio, is drawn at the page's
// pixel density, and lets callers draw in the device's own CSS pixels.

import type { Size } from './geometry.ts';

export class Screen {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  private readonly box: HTMLElement;
  private device: Size;

  constructor(canvas: HTMLCanvasElement, device: Size) {
    this.canvas = canvas;
    this.box = canvas.parentElement ?? canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas');
    this.ctx = ctx;
    this.device = device;
    this.setDevice(device);
  }

  setDevice(device: Size): void {
    this.device = device;
    this.box.style.aspectRatio = `${device.w} / ${device.h}`;
    this.box.style.setProperty('--ratio', String(device.w / device.h));
    this.box.style.setProperty('--device-w', `${device.w}px`);
    this.box.dataset.shape = device.w >= device.h ? 'wide' : 'tall';
  }

  /** Page CSS pixels per device pixel, for marks that should read at page size whatever the device. */
  get zoom(): number {
    return (this.canvas.clientWidth || this.device.w) / this.device.w;
  }

  /** Sizes the backing store and returns a context scaled to device pixels. */
  begin(): CanvasRenderingContext2D {
    const css = this.canvas.clientWidth || 1,
      dpr = window.devicePixelRatio || 1,
      w = Math.round(css * dpr),
      h = Math.round(((css * this.device.h) / this.device.w) * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const k = w / this.device.w;
    this.ctx.setTransform(k, 0, 0, k, 0, 0);
    return this.ctx;
  }
}
