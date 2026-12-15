import * as Dialog from '@radix-ui/react-dialog';
import { Keyboard } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MODAL, OPEN_SHORTCUTS } from '../bridge';

const keys: [string[], string][] = [
  [['+', '−', '0'], 'Zoom, show everything'],
  [['[', ']'], 'Previous and next section'],
  [['S', 'C', 'T'], 'Sections, colours, time machine'],
  [['K'], 'Play or pause the replay'],
  [['D', 'F', 'N'], 'Dark paper, full screen, minimap'],
  [['E'], 'Edit'],
  [['V', 'P', 'M', 'R'], 'Select, pen, marker, eraser'],
  [[], 'Hold to erase while writing'],
  [['Shift'], 'Add to the selection'],
  [['Space'], 'Hold to drag the view while editing'],
  [['Del', 'Ctrl+D'], 'Delete, duplicate'],
  [['Ctrl+Z'], 'Undo. Add Shift to redo'],
  [['Esc'], 'Close what’s open, or go back to all notes'],
];

/** The keyboard shortcuts dialog. The viewer opens it with the ? key or from the More menu. */
export function Shortcuts() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => {
      // Native popovers sit in the top layer, above any React dialog. showModal() used to hide them, so do the same.
      for (const el of document.querySelectorAll<HTMLElement>(':popover-open')) el.hidePopover();
      setOpen(true);
    };
    addEventListener(OPEN_SHORTCUTS, show);
    return () => removeEventListener(OPEN_SHORTCUTS, show);
  }, []);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-10 bg-[#0005]" />
        <Dialog.Content
          {...{ [MODAL]: '' }}
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-10 max-h-[calc(100dvh-24px)] w-max max-w-[min(520px,100vw-24px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[16px] bg-(--surface) px-[20px] py-[18px] text-(--ink) shadow-(--shadow)"
        >
          <Dialog.Title className="mt-0 mb-[10px] flex items-center gap-[8px] text-[16px]">
            <Keyboard aria-hidden size={18} strokeWidth={1.75} className="text-(--muted)" />
            Keyboard shortcuts
          </Dialog.Title>
          <dl className="m-0 mb-[14px] grid grid-cols-[auto_1fr] gap-x-[14px] gap-y-[6px]">
            {keys.map(([combo, action]) => (
              <div key={action} className="contents">
                <dt className="text-(--muted) tabular-nums">
                  {combo.length
                    ? combo.map((k, i) => (
                        <span key={k}>
                          {i > 0 && ' '}
                          <kbd className="font-[inherit] font-[650] text-(--ink)">{k}</kbd>
                        </span>
                      ))
                    : 'S Pen button'}
                </dt>
                <dd className="m-0">{action}</dd>
              </div>
            ))}
          </dl>
          <Dialog.Close className="text">Close</Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
