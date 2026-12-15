// Wires the simulated lesson, the presenter's tablet and two followers to the page.
// Add ?manual to the URL to stop the animation loop; window.__follow.step(ms) then advances time, for tests.

import { DEVICES, device } from './devices.ts';
import type { Mode } from './follow.ts';
import { type Shared, type Strategy, share } from './framing.ts';
import { containsPoint, fit, type Rect, viewRect } from './geometry.ts';
import { DEFAULT_SETTINGS, Follower, type FollowSettings, MAX_AUTO_SCALE, MIN_SCALE } from './follower.ts';
import { attach } from './input.ts';
import { buildLesson, PRESENTER_VIEW } from './lesson.ts';
import type { MotionStyle } from './motion.ts';
import {
  COLORS,
  drawBoard,
  drawEdgeArrow,
  drawFade,
  drawInset,
  drawOutlines,
  drawPen,
  insetRect,
  type Outline,
} from './render.ts';
import { Screen } from './screen.ts';
import { presenterAt } from './timeline.ts';
import { $, checkbox, clock, numbersTable, radios, range, seconds, select } from './ui.ts';

type InsetMode = 'away' | 'always' | 'off';

const lesson = buildLesson(),
  manual = new URLSearchParams(location.search).has('manual'),
  reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

let realNow = manual ? 0 : performance.now(),
  t = 0,
  playing = true,
  speed = 1,
  strategy: Strategy = 'calculation',
  frozen: Rect | null = null,
  inset: InsetMode = 'away',
  edgeArrow = true;
const settings: FollowSettings = {
  ...DEFAULT_SETTINGS,
  policy: { ...DEFAULT_SETTINGS.policy },
  limits: { ...DEFAULT_SETTINGS.limits },
};

const now = () => realNow;
const presenterState = () => presenterAt(lesson, t);
const shared = (): Shared => share(strategy, lesson, presenterState(), frozen);

// ---- Screens
const presenter = new Screen($<HTMLCanvasElement>('#presenter canvas'), PRESENTER_VIEW);

interface Seat {
  follower: Follower;
  screen: Screen;
  chip: HTMLElement;
  chipText: HTMLElement;
  chipButton: HTMLButtonElement;
  label: string;
}

const seats: Seat[] = [
  { id: 'call', label: 'Laptop' },
  { id: 'phone', label: 'Reader' },
].map(({ id, label }, i) => {
  const section = $(`[data-follower="${i}"]`),
    picker = $<HTMLSelectElement>('select', section),
    start = device(id),
    follower = new Follower(start, fit(shared().region, start, 16, MIN_SCALE, MAX_AUTO_SCALE)),
    seat: Seat = {
      follower,
      screen: new Screen($<HTMLCanvasElement>('canvas', section), start),
      chip: $('.chip', section),
      chipText: $('.chip span', section),
      chipButton: $<HTMLButtonElement>('.chip button', section),
      label,
    };
  for (const d of DEVICES) picker.add(new Option(d.label, d.id, false, d.id === id));
  const actual = $<HTMLButtonElement>('.actual', section);
  actual.addEventListener('click', () => {
    const on = actual.getAttribute('aria-pressed') !== 'true';
    actual.setAttribute('aria-pressed', String(on));
    section.toggleAttribute('data-actual', on);
  });
  picker.addEventListener('change', () => {
    const d = device(picker.value);
    seat.follower.setDevice(d);
    seat.screen.setDevice(d);
  });
  return seat;
});

const insetShown = (f: Follower) => inset === 'always' || (inset === 'away' && f.mode !== 'following');

for (const seat of seats) {
  const f = () => seat.follower;
  attach(seat.screen.canvas, {
    view: () => f().device,
    camera: () => f().camera,
    steer: camera => f().steer(now(), camera, shared()),
    press: () => f().press(now(), shared()),
    release: () => f().release(now()),
    tappable: at => insetShown(f()) && containsPoint(insetRect(f().device), at),
    tap: at => {
      if (!insetShown(f()) || !containsPoint(insetRect(f().device), at)) return false;
      f().returnNow();
      return true;
    },
    home: () => f().returnNow(),
  });
  seat.chipButton.addEventListener('click', () => f().returnNow());
}

// ---- Controls
const playButton = $<HTMLButtonElement>('#play'),
  timeInput = $<HTMLInputElement>('#time'),
  freezeButton = $<HTMLButtonElement>('#freeze');
timeInput.max = String(Math.ceil(lesson.duration));

const setPlaying = (on: boolean) => {
  playing = on;
  playButton.textContent = on ? 'Pause' : 'Play';
};
playButton.addEventListener('click', () => {
  if (!playing && t >= lesson.duration) t = 0;
  setPlaying(!playing);
});
$('#restart').addEventListener('click', () => restart());
timeInput.addEventListener('input', () => {
  t = Number(timeInput.value);
});
select<string>('speed', v => {
  speed = Number(v);
});

const setFrozen = (on: boolean) => {
  frozen = on ? shared().region : null;
  freezeButton.setAttribute('aria-pressed', String(on));
  freezeButton.textContent = on ? 'Unfreeze shared view' : 'Freeze shared view';
};
freezeButton.addEventListener('click', () => setFrozen(frozen === null));

radios<Strategy>('strategy', v => {
  strategy = v;
});
checkbox('autoReturn', on => {
  settings.policy.autoReturn = on;
});
range('delay', seconds, v => {
  settings.policy.delayMs = v;
});
checkbox('stayIfVisible', on => {
  settings.policy.stayIfVisible = on;
});
select<InsetMode>('inset', v => {
  inset = v;
});
checkbox('edgeArrow', on => {
  edgeArrow = on;
});
const styleSelect = $<HTMLSelectElement>('#style');
if (reducedMotion) styleSelect.value = 'cut';
select<MotionStyle>('style', v => {
  settings.style = v;
});
range(
  'maxPan',
  v => `${v.toFixed(1)} screens/s`,
  v => {
    settings.limits.maxPan = v;
  },
);
range(
  'rho',
  v => (v ? v.toFixed(1) : 'off'),
  v => {
    settings.limits.rho = v;
  },
);
range(
  'slack',
  v => `${Math.round(v * 100)}%`,
  v => {
    settings.slack = v;
  },
);

const showNumbers = numbersTable(
  $('#numbers tbody'),
  ['State', 'Writing height', 'New writing on screen', 'Automatic moves', 'Automatic travel', 'Fastest pan'],
  seats.length,
);

const restart = () => {
  t = 0;
  setFrozen(false);
  for (const seat of seats) {
    const d = seat.follower.device;
    seat.follower = new Follower(d, fit(shared().region, d, 16, MIN_SCALE, MAX_AUTO_SCALE));
  }
  setPlaying(true);
};

// ---- Frame
const CHIP: Record<Mode, string> = {
  following: 'Following',
  free: 'Looking around',
  pending: 'Returning',
  returning: 'Returning · touch to stay',
};

const drawPresenter = (s: Shared) => {
  const ctx = presenter.begin(),
    state = presenterState(),
    outlines: Outline[] = [
      { rect: s.region, color: COLORS.share, label: s.frozen ? 'Shared · frozen' : 'Shared', dashed: true },
      ...seats.map(seat => ({
        rect: viewRect(seat.follower.camera, seat.follower.device),
        color: COLORS.reader,
        label: seat.label,
      })),
    ];
  drawBoard(ctx, state.camera, PRESENTER_VIEW, lesson, t);
  drawOutlines(ctx, state.camera, PRESENTER_VIEW, outlines, presenter.zoom);
  if (state.pen) drawPen(ctx, state.camera, PRESENTER_VIEW, state.pen, state.writing);
};

const drawFollower = (seat: Seat, s: Shared) => {
  const f = seat.follower,
    ctx = seat.screen.begin(),
    view = f.device;
  drawBoard(ctx, f.camera, view, lesson, t);
  if (s.pen) drawPen(ctx, f.camera, view, s.pen, s.writing);
  const away = f.mode !== 'following';
  if (edgeArrow && away && s.pen) drawEdgeArrow(ctx, f.camera, view, s.pen, insetShown(f) ? insetRect(view) : null);
  if (insetShown(f)) {
    const where = insetRect(view),
      size = { w: where.x1 - where.x0, h: where.y1 - where.y0 };
    drawInset(ctx, where, fit(s.region, size, 6, MIN_SCALE, MAX_AUTO_SCALE), lesson, t, s.pen);
  }
  drawFade(ctx, view, f.fade(now()));
};

const updateChip = (seat: Seat) => {
  const f = seat.follower,
    wait = f.follow.returnIn(now(), settings.policy),
    text = wait === null ? CHIP[f.mode] : `Returning in ${seconds(wait)} · touch to stay`;
  seat.chip.dataset.mode = f.mode;
  // Only the text changes, so the Return button keeps focus and a press in progress keeps its target.
  if (seat.chipText.textContent !== text) seat.chipText.textContent = text;
  seat.chipButton.hidden = f.mode !== 'free' && f.mode !== 'pending';
};

let lastNumbers = Number.NEGATIVE_INFINITY;
const updatePanel = () => {
  timeInput.value = String(Math.round(t));
  $('#timeOut').textContent = `${clock(t)} / ${clock(lesson.duration)}`;
  if (playing && t >= lesson.duration) setPlaying(false);
  if (now() - lastNumbers < 200) return;
  lastNumbers = now();
  showNumbers(
    seats.map(({ follower: f }) => [
      CHIP[f.mode],
      `${Math.round(f.metrics.textPx)} px`,
      `${Math.round(f.metrics.seen * 100)}%`,
      String(f.metrics.moves),
      `${f.metrics.travel.toFixed(1)} screens`,
      `${f.metrics.peakPan.toFixed(2)} screens/s`,
    ]),
  );
};

let lastReal = realNow;
const frame = () => {
  const dt = realNow - lastReal;
  lastReal = realNow;
  if (playing) t = Math.min(lesson.duration, t + dt * speed);
  const s = shared();
  for (const seat of seats) seat.follower.tick(realNow, s, settings);
  drawPresenter(s);
  for (const seat of seats) {
    drawFollower(seat, s);
    updateChip(seat);
  }
  updatePanel();
};

const loop = (time: number) => {
  realNow = time;
  frame();
  requestAnimationFrame(loop);
};

// ---- Test hooks
const snapshot = () => ({
  t,
  duration: lesson.duration,
  playing,
  strategy,
  frozen: frozen !== null,
  region: shared().region,
  settings,
  followers: seats.map(({ follower: f }) => ({
    mode: f.mode,
    device: f.device.id,
    camera: f.camera,
    goal: f.goal,
    moving: f.moving,
    moveKind: f.moveKind,
    holding: f.follow.holding,
    returnIn: f.follow.returnIn(now(), settings.policy),
    view: viewRect(f.camera, f.device),
    inset: insetShown(f) ? insetRect(f.device) : null,
    metrics: {
      moves: f.metrics.moves,
      travel: f.metrics.travel,
      peakPan: f.metrics.peakPan,
      peakZoom: f.metrics.peakZoom,
      seen: f.metrics.seen,
      textPx: f.metrics.textPx,
    },
  })),
});

declare global {
  interface Window {
    __follow: {
      state: typeof snapshot;
      step: (ms: number) => void;
      seek: (ms: number) => void;
      play: (on: boolean) => void;
      lesson: typeof lesson;
    };
  }
}

window.__follow = {
  state: snapshot,
  step: ms => {
    for (let left = ms; left > 0; left -= 16) {
      realNow += Math.min(16, left);
      frame();
    }
  },
  seek: ms => {
    t = ms;
    frame();
  },
  play: setPlaying,
  lesson,
};

document.body.dataset.ready = 'true';
if (manual) frame();
else requestAnimationFrame(loop);
