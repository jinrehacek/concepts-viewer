// A reader's hands on a simulated screen: drag to pan, pinch or wheel to zoom, arrow keys, and taps.
// The canvas is drawn smaller than the screen it simulates, so pointer positions are scaled back up.

import { type Camera, type Size, type Vec, zoomAt } from './geometry.ts';

export interface Hands {
  /** The simulated screen, in its own CSS pixels. */
  view(): Size;
  camera(): Camera;
  /** The reader moved the view to `camera`. */
  steer(camera: Camera): void;
  /** A finger or button went down on the view, outside anything tappable. */
  press(): void;
  release(): void;
  /** A tap that didn't move. Returns true when something on the screen took it. */
  tap(at: Vec): boolean;
  /** Takes a screen point and says whether a tap there would be taken, so pressing it doesn't count as input. */
  tappable(at: Vec): boolean;
  /** The keyboard's return shortcut. */
  home(): void;
}

const SLOP = 6,
  MIN = 0.08,
  MAX = 6;

export const attach = (el: HTMLElement, hands: Hands): void => {
  const pointers = new Map<number, Vec>();
  let start: Vec | null = null,
    moved = false,
    onTappable = false,
    pinch: { mid: Vec; d: number } | null = null;

  const local = (e: { clientX: number; clientY: number }): Vec => {
    const box = el.getBoundingClientRect(),
      view = hands.view();
    return { x: ((e.clientX - box.left) * view.w) / box.width, y: ((e.clientY - box.top) * view.h) / box.height };
  };

  el.addEventListener('pointerdown', e => {
    el.setPointerCapture(e.pointerId);
    el.focus({ preventScroll: true });
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      start = p;
      moved = false;
      onTappable = hands.tappable(p);
      if (!onTappable) hands.press();
    } else {
      // A second finger always means a gesture.
      if (onTappable) hands.press();
      onTappable = false;
      moved = true;
      pinch = null;
    }
  });

  el.addEventListener('pointermove', e => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()],
        mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) {
        const cam = hands.camera(),
          panned = {
            ...cam,
            cx: cam.cx - (mid.x - pinch.mid.x) / cam.scale,
            cy: cam.cy - (mid.y - pinch.mid.y) / cam.scale,
          };
        hands.steer(zoomAt(panned, hands.view(), mid, d / Math.max(1, pinch.d), MIN, MAX));
      }
      pinch = { mid, d };
      return;
    }
    if (start && !moved && Math.hypot(p.x - start.x, p.y - start.y) < SLOP) return;
    if (!moved && onTappable) hands.press();
    moved = true;
    onTappable = false;
    const cam = hands.camera();
    hands.steer({ ...cam, cx: cam.cx - (p.x - prev.x) / cam.scale, cy: cam.cy - (p.y - prev.y) / cam.scale });
  });

  const end = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    pinch = null;
    if (pointers.size) return;
    const taken = !moved && start !== null && hands.tap(local(e));
    if (!taken) hands.release();
    start = null;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);

  el.addEventListener(
    'wheel',
    e => {
      e.preventDefault();
      const view = hands.view(),
        unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? view.h : 1,
        dx = e.deltaX * unit,
        dy = e.deltaY * unit,
        at = local(e),
        cam = hands.camera();
      // The viewer's rules: pinch on a trackpad and mouse wheels zoom, two-finger scrolling pans.
      if (e.ctrlKey) hands.steer(zoomAt(cam, view, at, Math.exp(-dy * 0.01), MIN, MAX));
      else if (e.deltaMode || (!dx && Math.abs(dy) >= 50 && Number.isInteger(dy)))
        hands.steer(zoomAt(cam, view, at, Math.exp(-dy * 0.0022), MIN, MAX));
      else hands.steer({ ...cam, cx: cam.cx + dx / cam.scale, cy: cam.cy + dy / cam.scale });
      // A button still held on the view keeps the hold.
      if (!pointers.size) hands.release();
    },
    { passive: false },
  );

  el.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const view = hands.view(),
      cam = hands.camera(),
      step = 80 / cam.scale,
      middle = { x: view.w / 2, y: view.h / 2 };
    const moves: Record<string, () => Camera> = {
      ArrowLeft: () => ({ ...cam, cx: cam.cx - step }),
      ArrowRight: () => ({ ...cam, cx: cam.cx + step }),
      ArrowUp: () => ({ ...cam, cy: cam.cy - step }),
      ArrowDown: () => ({ ...cam, cy: cam.cy + step }),
      '+': () => zoomAt(cam, view, middle, 1.25, MIN, MAX),
      '=': () => zoomAt(cam, view, middle, 1.25, MIN, MAX),
      '-': () => zoomAt(cam, view, middle, 0.8, MIN, MAX),
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      hands.steer(move());
      if (!pointers.size) hands.release();
    } else if (e.key === 'r' || e.key === 'Enter') {
      e.preventDefault();
      hands.home();
    }
  });
};
