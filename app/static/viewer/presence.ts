import { $, view, ptrs, toast, calm } from './boot.js';
import { W, H, clampZ, draw, stop, flyTo } from './camera.js';
import type { Box, PeerView } from './types.js';

// ---- Who else has this drawing open, and following one of them. Each tab is one viewer.
const ua = navigator.userAgent;
const device = /Android/.test(ua)
  ? /Mobile/.test(ua)
    ? 'Android phone'
    : 'Android tablet'
  : /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
      ? 'iPad'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac/.test(ua)
          ? 'Mac'
          : /Linux|X11|CrOS/.test(ua)
            ? 'Linux'
            : 'Browser';
const browser = /Firefox\//.test(ua)
  ? 'Firefox'
  : /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Safari\//.test(ua)
        ? 'Safari'
        : '';
const stored = (store: Storage, key: string, make: () => string) => {
  try {
    const v = store.getItem(key);
    if (v) return v;
    const made = make();
    store.setItem(key, made);
    return made;
  } catch {
    return make();
  }
};
// Session storage keeps the id across reloads of this tab. A duplicated tab copies it, and the server asks for a new one.
// The secret lives only in this page, so a reconnect can take the id back but a duplicated tab can't.
let me = stored(sessionStorage, 'viewer-id', () => crypto.randomUUID());
const secret = crypto.randomUUID();
// Views sent before the first reply arrive each get one. Renew once.
export function renewViewer(taken: string) {
  if (taken !== me) return false;
  me = crypto.randomUUID();
  try {
    sessionStorage.setItem('viewer-id', me);
  } catch {}
  return true;
}
let myName = stored(localStorage, 'viewer-name', () => '') || [device, browser].filter(Boolean).join(' · ');

const peers = new Map<string, PeerView>(); // server peer id -> { viewer, name, view, follow }
let leader: string | null = null,
  leaderName = '',
  goal: { cx: number; cy: number; z: number } | null = null,
  expected: { cx: number; cy: number; z: number } | null = null,
  raf = 0,
  last = 0,
  lostTimer = 0;

export function viewMessage() {
  const r = (v: number) => Math.round(v * 10) / 10;
  return {
    view: [r(view.cx), r(view.cy), r(W / view.z), r(H / view.z)],
    viewer: me,
    name: myName.slice(0, 40),
    follow: leader,
    secret,
  };
}
export function seen(data: PeerView) {
  const before = peers.get(data.peer);
  peers.set(data.peer, data);
  if (data.viewer === leader) {
    clearTimeout(lostTimer);
    leaderName = data.name;
  }
  // Viewers following each other in a circle would zoom each other out. The lowest id in the circle lets go.
  // Ids are never empty, so this is null or a chain.
  const circle = (leader && chain(leader)) as string[] | null;
  if (circle?.at(-1) === me && circle.every(v => me <= v))
    unfollow(`${leaderName} ends up following you, so you stopped following them.`);
  else if (data.viewer === leader) lead(data.view);
  // Views arrive many times a second. The list only shows names and who follows whom.
  if (!before || before.name !== data.name || before.follow !== data.follow) render();
}
export function gone(peer: string) {
  const left = peers.get(peer);
  peers.delete(peer);
  // A reconnect brings the same viewer back under a new peer id.
  if (left && left.viewer === leader && ![...peers.values()].some(p => p.viewer === leader)) {
    clearTimeout(lostTimer);
    lostTimer = setTimeout(() => unfollow(`${leaderName} left.`), 10000);
  }
  render();
}
export function resetPresence() {
  peers.clear();
  render();
}

// Who a viewer follows, who that one follows, and so on.
function chain(viewer: string) {
  const next = new Map([...peers.values()].map(p => [p.viewer, p.follow]));
  const seen = [viewer];
  for (let v = next.get(viewer); v && seen.length <= next.size; v = next.get(v)) {
    seen.push(v);
    if (v === me) break;
  }
  return seen;
}
const followsMe = (viewer: string) => chain(viewer).at(-1) === me;
// Fit the leader's whole view on this screen, whatever its size.
function lead([cx, cy, w, h]: Box) {
  goal = { cx, cy, z: clampZ(Math.min(W / w, H / h)) };
  if (!raf) raf = requestAnimationFrame(step);
}
const moved = () => expected && (view.cx !== expected.cx || view.cy !== expected.cy || view.z !== expected.z);
function step(now: number) {
  raf = 0;
  if (!leader || !goal) return;
  if (moved()) return unfollow('Stopped following.');
  // Never move the page under a pen that is writing.
  if (ptrs.size) {
    last = 0;
    raf = requestAnimationFrame(step);
    return;
  }
  const k = calm ? 1 : 1 - Math.exp(-Math.min(64, last ? now - last : 16) / 90);
  last = now;
  view.z *= (goal.z / view.z) ** k;
  view.cx += (goal.cx - view.cx) * k;
  view.cy += (goal.cy - view.cy) * k;
  const done =
    Math.abs(goal.cx - view.cx) * view.z < 0.5 &&
    Math.abs(goal.cy - view.cy) * view.z < 0.5 &&
    Math.abs(goal.z / view.z - 1) < 0.002;
  if (done) {
    view.cx = goal.cx;
    view.cy = goal.cy;
    view.z = goal.z;
    last = 0;
  }
  expected = { cx: view.cx, cy: view.cy, z: view.z };
  draw();
  if (!done) raf = requestAnimationFrame(step);
}
// Any other camera move, by hand or by a button, means the reader went their own way.
export function checkFollow() {
  if (leader && moved()) unfollow('Stopped following.');
}
function follow(peer: PeerView) {
  stop();
  leader = peer.viewer;
  leaderName = peer.name;
  expected = { cx: view.cx, cy: view.cy, z: view.z };
  toast(`Following ${peer.name}. Move the view to stop.`, 4000);
  lead(peer.view);
  render();
  announceNow();
}
function unfollow(message?: string) {
  if (!leader) return;
  leader = goal = expected = null;
  clearTimeout(lostTimer);
  cancelAnimationFrame(raf);
  raf = 0;
  last = 0;
  if (message) toast(message, 4000);
  render();
  announceNow();
}
addEventListener('resize', () => {
  if (leader) {
    const p = [...peers.values()].find(p => p.viewer === leader);
    if (p) lead(p.view);
  }
});

let announceNow = () => {};
export function onPresence(send: (force: boolean) => void) {
  announceNow = () => send(true);
}

function render() {
  const others = [...peers.values()];
  for (const b of document.querySelectorAll<HTMLElement>('.people')) {
    b.hidden = !others.length;
    b.classList.toggle('on', !!leader);
    b.querySelector('.n')!.textContent = String(others.length + 1);
    b.title = `${others.length + 1} viewing now` + (leader ? ` · following ${leaderName}` : '');
  }
  if (!others.length && $('peers').matches(':popover-open')) $('peers').hidePopover();
  const rows = others
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(p => {
      const row = document.createElement('div'),
        go = document.createElement('button'),
        main = document.createElement('button'),
        label = document.createElement('span');
      row.className = 'layerRow';
      main.className = 'row' + (p.viewer === leader ? ' here' : '');
      label.className = 'label';
      label.textContent = p.name;
      const note = document.createElement('span');
      note.className = 'count';
      const circle = followsMe(p.viewer);
      note.textContent =
        p.viewer === leader
          ? 'Following'
          : p.follow === me
            ? 'Follows you'
            : circle
              ? 'Follows you indirectly'
              : p.follow
                ? 'Following someone'
                : 'Follow';
      main.append(label, note);
      main.setAttribute('aria-pressed', String(p.viewer === leader));
      // Viewers following each other would chase each other's zoom.
      main.disabled = p.viewer !== leader && circle;
      main.onclick = () => {
        p.viewer === leader ? unfollow() : follow(p);
        $('peers').hidePopover();
      };
      go.className = 'only';
      go.textContent = 'Go to';
      go.setAttribute('aria-label', 'Go to ' + p.name + '’s view');
      go.onclick = () => {
        unfollow();
        const [cx, cy, w, h] = p.view;
        flyTo({ cx, cy, z: clampZ(Math.min(W / w, H / h)) }, 420);
        $('peers').hidePopover();
      };
      row.append(main, go);
      return row;
    });
  $('peerList').replaceChildren(...rows);
  $('myName').textContent = myName;
}
$('rename').onclick = () => {
  const name = prompt('Name others see for this device', myName)?.trim();
  if (!name) return;
  myName = name.slice(0, 40);
  try {
    localStorage.setItem('viewer-name', myName);
  } catch {}
  render();
  announceNow();
};
render();
