import { view, $, manifest, archived, canvas, toast } from './boot.js';
import { renderSections, renderFocus, togglePanel, sections } from './panels.js';
import { dirty, draw, toWorld, sideOpen, clampZ, flyTo } from './camera.js';
import { settle } from './persistence.js';
import { openShortcuts } from '../bridge.js';

// ---- Dark paper
const setDark = (on: boolean) => {
  view.dark = on;
  document.documentElement.classList.toggle('dark', on);
  try {
    localStorage.setItem('notes-dark', on ? '1' : '');
  } catch {}
  view.miniDirty = true;
  if (!$('sections').hidden) renderSections();
  if (!$('focus').hidden) renderFocus();
  dirty();
};
document.documentElement.style.setProperty('--paper', manifest.bg);
try {
  if (localStorage.getItem('notes-dark')) setDark(true);
} catch {}
$('mDark').onclick = () => {
  setDark(!view.dark);
  togglePanel('menu');
};
// Flush an edit that is still waiting to be saved, so leaving never drops it. Offline, it is kept on the device.
const home = $<HTMLAnchorElement>('home');
if (!archived) {
  try {
    const [path, folder] = (sessionStorage.getItem('library-return') || '').split('#');
    if (path === location.pathname && folder) home.href = '/#' + folder;
  } catch {}
}
const leaveToList = async () => {
  if (await settle()) location.assign(home.href);
};
$('home').onclick = event => {
  event.preventDefault();
  leaveToList();
};
const fullScreen = () =>
  document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
$('mFull').onclick = () => {
  fullScreen();
  togglePanel('menu');
};
$('mKeys').onclick = () => {
  togglePanel('menu');
  openShortcuts();
};
$('mPic').onclick = () => {
  togglePanel('menu');
  draw();
  canvas.toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob!);
    a.download = `${manifest.title}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Picture saved');
  });
};
const copyLink = async () => {
  const url = location.href.split('#')[0] + hashNow();
  try {
    await navigator.clipboard.writeText(url);
    toast('Link to this view copied');
  } catch {
    prompt('Copy this link:', url);
  }
};
$('mLink').onclick = () => {
  togglePanel('menu');
  copyLink();
};

// ---- Links to a view: #x,y,zoom
let hashTimer = 0;
const hashNow = () => `#${Math.round(view.cx)},${Math.round(view.cy)},${+view.z.toFixed(3)}`;
function queueHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    history.replaceState(null, '', hashNow());
    if (!$('sections').hidden && sections.length) {
      const [x, y] = toWorld(sideOpen() + 40, 60);
      let best = -1,
        bestD = Infinity;
      sections.forEach((h, i) => {
        const d = Math.hypot(h.x0 - x, (h.y0 - y) * 0.6);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      if (best !== view.currentSection) {
        view.currentSection = best;
        document.querySelectorAll('#sectionList .row').forEach((r, k) => {
          r.classList.toggle('here', k === best);
        });
      }
    }
  }, 300);
}
const readHash = () => {
  const m = location.hash.match(/^#(-?[\d.]+),(-?[\d.]+),([\d.]+)$/);
  return m ? { cx: +m[1], cy: +m[2], z: clampZ(+m[3]) } : null;
};
addEventListener('hashchange', () => {
  const v = readHash();
  if (v) flyTo(v);
});

export { setDark, fullScreen, leaveToList, queueHash, readHash };
