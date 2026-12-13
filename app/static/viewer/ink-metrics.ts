// Debug only. Keep timings in this tab, never coordinates or note content.
// A frame callback precedes presentation. It cannot measure pen-to-screen latency.
export function inkMetrics(mode: string) {
  const hud = document.body.appendChild(document.createElement('pre'));
  hud.id = 'inkHud';
  const oldest: number[] = [],
    latest: number[] = [],
    preview: number[] = [],
    frames: number[] = [],
    lifts: number[] = [];
  const rawDelay: number[] = [],
    rawLead: number[] = [],
    idle: number[] = [];
  let reports = 0,
    events = 0,
    rawEvents = 0,
    lastFrame: number | undefined,
    raf: number | undefined,
    refresh: number | undefined,
    kind: string | undefined;
  let moveTime: number | undefined,
    rawTime: number | undefined,
    baselineFrame: number | undefined,
    baselineId: number | undefined,
    idleTimer: number | undefined;

  function sample(list: number[], ms: number) {
    if (ms < 0 || !Number.isFinite(ms)) return;
    if (list.length === 512) list.shift();
    list.push(ms);
  }
  function summary(list: number[]) {
    if (!list.length) return '–';
    const sorted = list.slice().sort((a, b) => a - b);
    const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1].toFixed(1);
    return at(0.5) + '/' + at(0.95);
  }
  function show() {
    refresh = 0;
    hud.textContent = [
      `${kind} · ${events} moves · ${(reports / events || 0).toFixed(1)} reports/move`,
      `ms (median/p95) · preview ${((document.getElementById('inkC') as HTMLCanvasElement).width / innerWidth).toFixed(2)}×`,
      `oldest ${summary(oldest)} · latest ${summary(latest)}`,
      `preview ${summary(preview)} · pen up ${summary(lifts)}`,
      `frame gap ${summary(frames)} · idle ${summary(idle)}`,
      `raw ${rawEvents} · delay ${summary(rawDelay)}`,
      `raw lead at frame ${summary(rawLead)} · ${mode} tip`,
    ].join('\n');
  }
  // Sample a short baseline on the same board outside of strokes.
  function baseline(now: number) {
    if (baselineFrame !== undefined) sample(idle, now - baselineFrame);
    baselineFrame = now;
    if (idle.length < 60) baselineId = requestAnimationFrame(baseline);
    else if (kind && !refresh) show();
  }
  // Skip the initial board load and the delayed redraw after pen-up.
  function scheduleBaseline() {
    if (idle.length < 60)
      idleTimer = setTimeout(() => {
        baselineId = requestAnimationFrame(baseline);
      }, 750);
  }
  scheduleBaseline();
  function frame(now: number) {
    if (lastFrame !== undefined) sample(frames, now - lastFrame);
    lastFrame = now;
    // Compare the newest available report on each stream at the same callback.
    // Include ties so occasional early raw events don't inflate the benefit.
    if (rawTime !== undefined) sample(rawLead, Math.max(0, rawTime - moveTime!));
    raf = requestAnimationFrame(frame);
  }
  function cancel() {
    cancelAnimationFrame(raf!);
    raf = 0;
    lastFrame = rawTime = undefined;
    scheduleBaseline();
  }
  return {
    cancel,
    raw(e: { timeStamp: number }) {
      rawEvents++;
      rawTime = e.timeStamp;
      sample(rawDelay, performance.now() - rawTime);
    },
    input(e: PointerEvent, list: PointerEvent[], began: number) {
      kind = e.pointerType;
      moveTime = list.at(-1)!.timeStamp;
      if (e.type === 'pointerdown') {
        clearTimeout(idleTimer);
        cancelAnimationFrame(baselineId!);
        baselineFrame = undefined;
      } else {
        reports += list.length;
        events++;
        sample(oldest, began - list[0].timeStamp);
        sample(latest, began - moveTime);
        sample(preview, performance.now() - began);
      }
      if (!raf) raf = requestAnimationFrame(frame);
      if (!refresh) refresh = setTimeout(show, 500);
    },
    lift(began: number) {
      sample(lifts, performance.now() - began);
      cancel();
      if (!refresh) refresh = setTimeout(show, 500);
    },
  };
}
