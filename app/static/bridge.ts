// Where the canvas viewer and the React UI meet. The viewer loads this file as its own module, and the React bundle
// gets an inlined copy, so it must hold names and stateless helpers only. Shared state would split in two.

/** Dispatched on window to open the keyboard shortcuts. */
export const OPEN_SHORTCUTS = 'viewer:shortcuts';
/** React dialogs carry this attribute. Viewer keys stay quiet while one is open. */
export const MODAL = 'data-ui-modal';

export const openShortcuts = () => dispatchEvent(new Event(OPEN_SHORTCUTS));
export const modalOpen = () => document.querySelector(`[${MODAL}]`) !== null;

/** Unsaved work from an earlier visit that this drawing can't take. The viewer writes a RecoveryInfo as JSON into
 * this attribute on #ui, since it may be found before React mounts, and dispatches OPEN_RECOVERY. */
export const RECOVERY = 'data-recovery';
export const OPEN_RECOVERY = 'viewer:recovery';
/** The reader's choice, as the event's detail: 'carry', 'download' or 'discard'. */
export const RECOVERY_CHOICE = 'viewer:recovery-choice';
export interface RecoveryInfo {
  strokes: number;
}
