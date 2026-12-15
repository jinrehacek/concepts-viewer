// Where the canvas viewer and the React UI meet. The viewer loads this file as its own module, and the React bundle
// gets an inlined copy, so it must hold names and stateless helpers only. Shared state would split in two.

/** Dispatched on window to open the keyboard shortcuts. */
export const OPEN_SHORTCUTS = 'viewer:shortcuts';
/** React dialogs carry this attribute. Viewer keys stay quiet while one is open. */
export const MODAL = 'data-ui-modal';

export const openShortcuts = () => dispatchEvent(new Event(OPEN_SHORTCUTS));
export const modalOpen = () => document.querySelector(`[${MODAL}]`) !== null;

/** The drawing's background pattern. spacing is in canvas units, which are millimetres. */
export interface PaperSetting {
  kind: 'plain' | 'dotted' | 'square' | 'ruled';
  spacing: number;
}
/** Viewer → UI: open the paper dialog, with the current setting as the event's detail. */
export const OPEN_PAPER = 'viewer:paper-open';
/** UI → viewer: show and save this paper. */
export const SET_PAPER = 'viewer:paper';
/** Viewer → UI: another tab changed the paper. The detail is the new setting. */
export const PAPER_CHANGED = 'viewer:paper-changed';
/** Where placed pages go: the note, and the box of what is drawn so far. Empty means nothing is drawn yet. */
export interface PdfTarget {
  note: string;
  box: [number, number, number, number];
  empty: boolean;
}
/** Viewer → UI: open the PDF dialog, with a PdfTarget as the detail. */
export const OPEN_PDF = 'viewer:pdf-open';
/** UI → viewer: pages were placed. The detail holds their corners, in canvas units. */
export const PDF_PLACED = 'viewer:pdf-placed';
export interface PdfPlaced {
  quads: number[][][];
}

export const send = <T>(name: string, detail: T) => dispatchEvent(new CustomEvent(name, { detail }));
/** Unsaved work from an earlier visit that this drawing can't take. The viewer writes a RecoveryInfo as JSON into
 * this attribute on #ui, since it may be found before React mounts, and dispatches OPEN_RECOVERY. */
export const RECOVERY = 'data-recovery';
export const OPEN_RECOVERY = 'viewer:recovery';
/** The reader's choice, as the event's detail: 'carry', 'download' or 'discard'. */
export const RECOVERY_CHOICE = 'viewer:recovery-choice';
export interface RecoveryInfo {
  strokes: number;
}
