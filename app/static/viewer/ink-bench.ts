// Device-side rendering probe. Separate overlays, no pointer dispatch, edits or saves.
import { startStroke } from './ink.js';

export async function runInkBench(ratio: number) {
  const layer = document.createElement('canvas'),
    hud = document.createElement('pre');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const line = document.createElementNS(svg.namespaceURI!, 'line') as SVGLineElement;
  for (const el of [layer, svg]) {
    el.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none';
  }
  line.setAttribute('stroke-linecap', 'round');
  line.setAttribute('stroke-width', '3');
  line.setAttribute('stroke', '#e15137');
  svg.append(line);
  hud.id = 'inkHud';
  hud.style.zIndex = '5';
  document.body.append(layer, svg, hud);
  const ctx = layer.getContext('2d')!,
    frame = () => new Promise<number>(requestAnimationFrame);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  for (const event of ['pointerdown', 'keydown', 'resize', 'visibilitychange', 'wheel']) {
    window.addEventListener(event, cancel, { capture: true, signal: controller.signal });
  }
  const modes = ['Idle', 'Tip only', 'Canvas only', 'Both', 'Both at 1×'];
  const times = modes.map((): number[] => []);
  const order = [0, 3, 1, 2, 4, 2, 4, 1, 3, 0];
  try {
    for (const [run, mode] of order.entries()) {
      if (controller.signal.aborted) break;
      hud.textContent = `Preview test ${run + 1}/${order.length} · ${modes[mode]}\nKeep this tab visible. Tap to stop.`;
      const scale = mode === 4 ? 1 : ratio;
      layer.width = Math.round(innerWidth * scale);
      layer.height = Math.round(innerHeight * scale);
      ctx.scale(scale, scale);
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#e15137';
      line.style.display = mode === 0 || mode === 2 ? 'none' : '';
      const stroke = startStroke();
      let previous = await frame();
      for (let n = 0; n < 54; n++) {
        if (controller.signal.aborted) break;
        // Six reports per update, matching the tablet's observed batching.
        for (let j = 0; j < 6; j++) {
          const i = n * 6 + j,
            t = i / 324;
          const x = innerWidth * (0.16 + 0.68 * t) + 18 * Math.sin(t * 60);
          const y = innerHeight * 0.42 + 55 * Math.cos(t * 60);
          stroke.add(x, y, 0.5 + 0.35 * Math.sin(t * 20));
          if (i < 2) continue;
          const p = stroke.pts,
            k = i * 2;
          const mx = (p[k - 2] + p[k]) / 2,
            my = (p[k - 1] + p[k + 1]) / 2;
          if (mode >= 2) {
            ctx.beginPath();
            ctx.lineWidth = (3 * stroke.q[i - 1]) / 128;
            ctx.moveTo((p[k - 4] + p[k - 2]) / 2, (p[k - 3] + p[k - 1]) / 2);
            ctx.quadraticCurveTo(p[k - 2], p[k - 1], mx, my);
            ctx.stroke();
          }
          if (j === 5 && (mode === 1 || mode >= 3)) {
            line.setAttribute('x1', String(mx));
            line.setAttribute('y1', String(my));
            line.setAttribute('x2', String(x));
            line.setAttribute('y2', String(y));
          }
        }
        const now = await frame();
        if (n >= 6) times[mode].push(now - previous);
        previous = now;
      }
    }
    if (controller.signal.aborted) {
      hud.remove();
      return;
    }
    hud.textContent = [
      `Done · ${innerWidth}×${innerHeight} · ${ratio.toFixed(2)}×`,
      'Frame gap in ms · median / p95',
      ...times.map((values, i) => {
        values.sort((a, b) => a - b);
        return `${modes[i].padEnd(13)} ${values[47].toFixed(1)} / ${values[91].toFixed(1)}`;
      }),
    ].join('\n');
    window.addEventListener('pointerdown', () => hud.remove(), { once: true });
  } finally {
    cancel();
    layer.remove();
    svg.remove();
  }
}
