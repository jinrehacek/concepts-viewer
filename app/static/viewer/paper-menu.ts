import { $, archived, manifest, toast } from './boot.js';
import { bounds, dirty, H, measureAll, W } from './camera.js';
import { hidden, strokeCount } from './document.js';
import { hiddenImages, images } from './images.js';
import { togglePanel } from './panels.js';
import { DEFAULT_SPACING, paper } from './paper.js';
import { save, saves } from './persistence.js';
import {
  OPEN_PAPER,
  OPEN_PDF,
  PDF_PLACED,
  type PaperSetting,
  type PdfPlaced,
  type PdfTarget,
  SET_PAPER,
  send,
} from '../bridge.js';

// ---- The More menu's paper and PDF rows. The dialogs are React (ui/paper.tsx, ui/pdf.tsx) and talk through bridge.ts.
$('mPaper').hidden = archived;
$('mPdf').hidden = archived || !manifest.blank;

$('mPaper').onclick = () => {
  togglePanel('menu');
  send<PaperSetting>(OPEN_PAPER, paper.current || { kind: 'plain', spacing: DEFAULT_SPACING });
};
addEventListener(SET_PAPER, event => {
  const { kind, spacing } = (event as CustomEvent<PaperSetting>).detail;
  paper.current = { kind, spacing };
  dirty();
  save();
});

const drawnSomething = () => {
  for (let s = 0; s < strokeCount(); s++) if (!hidden.has(s)) return true;
  return images.some((_, i) => !hiddenImages.has(i));
};
$('mPdf').onclick = () => {
  togglePanel('menu');
  measureAll();
  send<PdfTarget>(OPEN_PDF, { note: manifest.id, box: [...bounds], empty: !drawnSomething() });
};

// New pages are new images. Load them by reloading, framed on the first page, once any edit is saved.
addEventListener(PDF_PLACED, async event => {
  const [quad] = (event as CustomEvent<PdfPlaced>).detail.quads,
    xs = quad.map(p => p[0]),
    ys = quad.map(p => p[1]),
    w = Math.max(...xs) - Math.min(...xs),
    h = Math.max(...ys) - Math.min(...ys),
    z = Math.min(W / w, H / h) * 0.85;
  if (!(await saves.flush())) return toast('The pages were placed. Reload once your changes are saved.', 8000);
  const cx = Math.round(Math.min(...xs) + w / 2),
    cy = Math.round(Math.min(...ys) + h / 2);
  history.replaceState(null, '', `#${cx},${cy},${+z.toFixed(3)}`);
  location.reload();
});
