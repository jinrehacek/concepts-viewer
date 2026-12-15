// The viewer's React UI. esbuild bundles this file with React into viewer-ui.js, which loads beside the canvas
// modules in viewer/. It never imports them: the two sides talk only through bridge.ts.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PaperDialog } from './ui/paper';
import { PdfDialog } from './ui/pdf';
import { Recovery } from './ui/recovery';
import { Shortcuts } from './ui/shortcuts';

createRoot(document.getElementById('ui')!).render(
  <StrictMode>
    <Shortcuts />
    <PaperDialog />
    <PdfDialog />
    <Recovery />
  </StrictMode>,
);
