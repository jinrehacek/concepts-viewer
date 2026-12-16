import type { Box, Edits, Manifest, Matrix, Profile } from './types.js';
import { type Recovery, recover } from './recover.js';

// Elements the pages are built with. The caller names the element type it expects.
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const canvas = $<HTMLCanvasElement>('c'),
  statusEl = $('status');
const fail = (msg: string) => {
  statusEl.hidden = false;
  statusEl.textContent = msg;
  return msg;
};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const context = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
if (!context)
  throw new Error(
    fail(
      'This browser can’t show these notes because WebGL 2 is turned off or unavailable. Try a current version of Chrome, Safari or Firefox.',
    ),
  );
const gl: WebGL2RenderingContext = context;

const archived = location.pathname.startsWith('/archive/');
let manifest!: Manifest,
  buf!: ArrayBuffer,
  edits!: Edits,
  profile: Profile = {},
  recovery: Recovery | null = null,
  // The service worker answered from this device's copy: the server is out of reach.
  offlineCopy = false;
try {
  const [m, b, e, p] = await Promise.all([
    fetch('notes.json'),
    fetch('notes.bin'),
    fetch('edits.json'),
    fetch('profile.json').catch(() => null),
  ]);
  if (!m.ok || !b.ok || !e.ok) throw new Error(`HTTP ${m.status}/${b.status}/${e.status}`);
  manifest = await m.json();
  const drawing = e.headers.get('X-Concepts-Drawing');
  if (drawing && drawing !== (manifest.generation || manifest.fingerprint)) throw Error('replaced');
  buf = await b.arrayBuffer();
  edits = await e.json();
  // Optional, hand-written per note. See README: heading colours and section fixes.
  if (p?.ok) profile = await p.json().catch(() => ({}));
  offlineCopy = m.headers.has('X-Concepts-Offline');
} catch {
  throw new Error(
    fail(
      navigator.onLine
        ? 'The notes didn’t load. Check your connection and reload the page.'
        : 'You’re offline, and this note hasn’t been opened on this device before. Connect and open it once to keep a copy.',
    ),
  );
}
if (!archived) {
  // Unsaved edits from an earlier visit go out first, or are shown again when offline. See docs/offline.md.
  recovery = await recover(manifest.id, manifest.generation || manifest.fingerprint, edits, async signal => {
    const response = await fetch('edits.json', { cache: 'no-store', signal });
    if (!response.ok) throw new Error();
    // The drawing may have been replaced since this page loaded it.
    const drawing = response.headers.get('X-Concepts-Drawing');
    if (drawing && drawing !== (manifest.generation || manifest.fingerprint)) throw Error('replaced');
    return response.json();
  });
  edits = recovery.edits;
}
document.title = `${manifest.title} · Penrelay`;
$('name').textContent = manifest.title;

let toastTimer = 0;
function toast(msg: string, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
// Pointers down on the canvas, by pointer id.
const ptrs = new Map<number, { x: number; y: number }>();

if (archived) {
  $('pick').hidden = true;
  $<HTMLAnchorElement>('home').href = '/archive/';
  $('name').textContent += ' (archived)';
}
const view = {
  cx: 0,
  cy: 0,
  z: 1,
  dark: false,
  uTime: 1e9,
  imageAlpha: 1,
  inertia: 0,
  editing: false,
  tool: 'select',
  selS: [] as number[],
  selI: [] as number[],
  selBox: null as Box | null,
  // The transform applied to the selection while it is dragged.
  drag: null as { m: Matrix } | null,
  boundsDirty: false,
  sectionsStale: false,
  currentSection: -1,
  miniDirty: true,
  stylusSeen: false,
  spaceHeld: false,
};

export {
  buf,
  edits,
  gl,
  canvas,
  manifest,
  $,
  view,
  calm,
  profile,
  toast,
  ptrs,
  archived,
  fail,
  statusEl,
  recovery,
  offlineCopy,
};
