const $ = id => document.getElementById(id);
const canvas = $('c'),
  statusEl = $('status');
const fail = msg => {
  statusEl.hidden = false;
  statusEl.textContent = msg;
  return msg;
};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
if (!gl)
  throw new Error(
    fail(
      'This browser can’t show these notes because WebGL 2 is turned off or unavailable. Try a current version of Chrome, Safari or Firefox.',
    ),
  );

let manifest,
  buf,
  edits,
  profile = {};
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
  if (p && p.ok) profile = await p.json().catch(() => ({}));
} catch (e) {
  throw new Error(fail('The notes didn’t load. Check your connection and reload the page.'));
}
document.title = manifest.title;
$('name').textContent = manifest.title;

let toastTimer = 0;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
const ptrs = new Map();

const archived = location.pathname.startsWith('/archive/');
if (archived) {
  $('pick').hidden = true;
  $('home').href = '/archive/';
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
  selS: [],
  selI: [],
  selBox: null,
  drag: null,
  sectionsStale: false,
  currentSection: -1,
  miniDirty: true,
  stylusSeen: false,
  spaceHeld: false,
};

export { buf, edits, gl, canvas, manifest, $, view, calm, profile, toast, ptrs, archived, fail, statusEl };
