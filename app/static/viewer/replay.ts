import { $, manifest, view, toast, ptrs } from './boot.js';
import { byTime, times } from './document.js';
import { dirty, flyTo, anim, W, H } from './camera.js';
import { boxes } from './geometry.js';

// ---- Time machine: replays the notes in the order they were written.
const BASE_RATE = 36; // strokes a second at 1×
let cursor = 0,
  playing = false,
  speed = 4,
  following = true,
  playClock = 0,
  playRaf = 0;
const inTime = () => !$('time').hidden;
const scrub = $<HTMLInputElement>('scrub');
const stampOf = (r: number) => {
  const s = byTime[Math.min(byTime.length - 1, Math.max(0, r))];
  return s === undefined
    ? ''
    : new Date((manifest.t0 + times[s]) * 1000).toLocaleString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
};
const showCursor = () => {
  view.uTime = cursor;
  scrub.value = String(Math.round(cursor));
  $('when').textContent = stampOf(Math.round(cursor));
  dirty();
};
function drawTicks() {
  const c = $<HTMLCanvasElement>('ticks'),
    ctx = c.getContext('2d')!,
    w = c.clientWidth,
    ratio = Math.min(devicePixelRatio || 1, 2);
  c.width = w * ratio;
  c.height = 8 * ratio;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--blue');
  // Each tick is a new writing session, after a gap of two hours or more.
  for (let r = 1; r < byTime.length; r++)
    if (times[byTime[r]] - times[byTime[r - 1]] > 7200) ctx.fillRect(Math.round((r / byTime.length) * w), 0, 1.5, 8);
}
function enterTime() {
  if (view.editing) $('done').click();
  scrub.max = String(byTime.length);
  cursor = byTime.length;
  showCursor();
  drawTicks();
  toast('Drag the slider, or press play to watch the notes being written.');
}
function leaveTime() {
  pause();
  view.uTime = 1e9;
  dirty();
}
const playIcon = (on: boolean) => {
  $('play').innerHTML = on
    ? '<svg class="i" viewBox="0 0 20 20"><path d="M7 4v12M13 4v12"/></svg>'
    : '<svg class="i" viewBox="0 0 20 20"><path d="M6 4v12l10-6z"/></svg>';
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
};
function pause() {
  playing = false;
  cancelAnimationFrame(playRaf);
  playIcon(false);
}
function play() {
  if (cursor >= byTime.length) cursor = 0;
  playing = true;
  playIcon(true);
  playClock = performance.now();
  if (following && view.z < 0.55) {
    const s = byTime[Math.round(cursor)];
    flyTo({ z: 0.75, cx: (boxes[4 * s] + boxes[4 * s + 2]) / 2, cy: (boxes[4 * s + 1] + boxes[4 * s + 3]) / 2 }, 500);
  }
  const step = (now: number) => {
    const dt = Math.min(100, now - playClock);
    playClock = now;
    cursor = Math.min(byTime.length, cursor + (BASE_RATE * speed * dt) / 1000);
    if (following && !ptrs.size && !anim) {
      const s = byTime[Math.min(byTime.length - 1, Math.floor(cursor))],
        tx = (boxes[4 * s] + boxes[4 * s + 2]) / 2,
        ty = (boxes[4 * s + 1] + boxes[4 * s + 3]) / 2;
      const ex = (tx - view.cx) * view.z,
        ey = (ty - view.cy) * view.z;
      // The camera stays still until the pen nears the edge, then eases over.
      if (Math.abs(ex) > W * 0.22 || Math.abs(ey) > H * 0.22) {
        const k = 1 - Math.exp(-dt / 320);
        view.cx += (tx - view.cx) * k;
        view.cy += (ty - view.cy) * k;
      }
    }
    showCursor();
    if (cursor >= byTime.length) return pause();
    if (playing) playRaf = requestAnimationFrame(step);
  };
  playRaf = requestAnimationFrame(step);
}
$('play').onclick = () => (playing ? pause() : play());
scrub.oninput = () => {
  pause();
  cursor = +scrub.value;
  showCursor();
};
document.querySelectorAll<HTMLElement>('[data-speed]').forEach(b => {
  b.onclick = () => {
    speed = +b.dataset.speed!;
    for (const x of document.querySelectorAll('[data-speed]')) x.classList.toggle('on', x === b);
  };
});
$('follow').onclick = () => {
  following = !following;
  $('follow').classList.toggle('on', following);
};

export { leaveTime, enterTime, inTime, playing, pause, play, cursor };
