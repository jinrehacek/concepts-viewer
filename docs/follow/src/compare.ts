// Plays the whole lesson without a browser for every sharing strategy and screen, with a follower that
// never touches its view, and prints a Markdown table. Run: node docs/follow/src/compare.ts

import { DEVICES } from './devices.ts';
import { type Strategy, share } from './framing.ts';
import { fit } from './geometry.ts';
import { DEFAULT_SETTINGS, Follower, type FollowSettings, MAX_AUTO_SCALE, MIN_SCALE } from './follower.ts';
import { buildLesson, type Lesson } from './lesson.ts';
import type { Metrics } from './metrics.ts';
import { presenterAt } from './timeline.ts';

const FRAME_MS = 1000 / 60;

export const simulate = (
  lesson: Lesson,
  strategy: Strategy,
  deviceId: string,
  settings: FollowSettings = DEFAULT_SETTINGS,
): Metrics => {
  const device = DEVICES.find(d => d.id === deviceId);
  if (!device) throw new Error(`Unknown device ${deviceId}`);
  const first = share(strategy, lesson, presenterAt(lesson, 0), null),
    follower = new Follower(device, fit(first.region, device, 16, MIN_SCALE, MAX_AUTO_SCALE));
  for (let t = 0; t <= lesson.duration; t += FRAME_MS) {
    follower.tick(t, share(strategy, lesson, presenterAt(lesson, t), null), settings);
  }
  return follower.metrics;
};

const HEADER =
  '| Shared region | Screen | Slack | Fastest pan allowed | Moves | Cuts | Glide travel (screens) | Fastest pan seen | Newest stroke on screen | Writing height |\n' +
  '|---|---|--:|--:|--:|--:|--:|--:|--:|--:|';

const row = (lesson: Lesson, strategy: Strategy, id: string, slack: number, maxPan: number): string => {
  const settings = { ...DEFAULT_SETTINGS, slack, limits: { ...DEFAULT_SETTINGS.limits, maxPan } },
    m = simulate(lesson, strategy, id, settings),
    label = DEVICES.find(d => d.id === id)?.label ?? id;
  return [
    strategy,
    label,
    `${Math.round(slack * 100)}%`,
    `${maxPan}/s`,
    m.moves,
    m.cuts,
    m.travel.toFixed(1),
    `${m.peakPan.toFixed(2)}/s`,
    `${Math.round(m.seen * 100)}%`,
    `${Math.round(m.textPx)} px`,
  ].join(' | ');
};

const main = () => {
  const lesson = buildLesson(),
    { slack, limits } = DEFAULT_SETTINGS,
    table = (rows: string[]) => [HEADER, ...rows.map(r => `| ${r} |`)].join('\n');
  console.log(`Lesson: ${lesson.strokes.length} strokes over ${(lesson.duration / 1000).toFixed(0)} s.\n`);
  console.log('Sharing strategies, with the default slack and speed:\n');
  const strategies: Strategy[] = ['mirror', 'calculation', 'line', 'pen'];
  console.log(
    table(
      strategies.flatMap(s => ['call', 'phone', 'phone-landscape'].map(id => row(lesson, s, id, slack, limits.maxPan))),
    ),
  );
  console.log('\nSlack and speed, framing the calculation:\n');
  console.log(
    table([
      ...[0, 0.25, 0.5, 1].flatMap(k => ['call', 'phone'].map(id => row(lesson, 'calculation', id, k, limits.maxPan))),
      ...[0.5, 2].flatMap(v => ['call', 'phone'].map(id => row(lesson, 'calculation', id, slack, v))),
    ]),
  );
};

if (import.meta.url === `file://${process.argv[1]}`) main();

declare const process: { argv: string[] };
