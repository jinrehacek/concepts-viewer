import * as Dialog from '@radix-ui/react-dialog';
import { CloudOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MODAL, OPEN_RECOVERY, RECOVERY, RECOVERY_CHOICE, type RecoveryInfo } from '../bridge';

const read = (): RecoveryInfo | null => {
  const raw = document.getElementById('ui')?.getAttribute(RECOVERY);
  return raw ? JSON.parse(raw) : null;
};
const choose = (choice: 'carry' | 'download' | 'discard') =>
  dispatchEvent(new CustomEvent(RECOVERY_CHOICE, { detail: choice }));

/** Asks what to do with unsaved work from an earlier visit that this version of the drawing can't take. */
export function Recovery() {
  const [info, setInfo] = useState(read);
  const [open, setOpen] = useState(() => info !== null);
  useEffect(() => {
    const show = () => {
      setInfo(read());
      setOpen(true);
    };
    addEventListener(OPEN_RECOVERY, show);
    return () => removeEventListener(OPEN_RECOVERY, show);
  }, []);
  if (!info) return null;
  const done = (choice: 'carry' | 'discard') => {
    choose(choice);
    setInfo(null);
    setOpen(false);
  };
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-10 bg-[#0005]" />
        <Dialog.Content
          {...{ [MODAL]: '' }}
          className="fixed top-1/2 left-1/2 z-10 w-max max-w-[min(440px,100vw-24px)] -translate-x-1/2 -translate-y-1/2 rounded-[16px] bg-(--surface) px-[20px] py-[18px] text-(--ink) shadow-(--shadow)"
        >
          <Dialog.Title className="mt-0 mb-[10px] flex items-center gap-[8px] text-[16px]">
            <CloudOff aria-hidden size={18} strokeWidth={1.75} className="text-(--muted)" />
            Unsaved changes from an earlier visit
          </Dialog.Title>
          <Dialog.Description className="m-0 mb-[14px] leading-[1.45]">
            This device kept changes that couldn’t be saved, because the drawing was replaced or the server refused
            them. {info.strokes ? `${info.strokes} new stroke${info.strokes === 1 ? '' : 's'} can be added here. ` : ''}
            Moves, deletions and colour changes made to the old version can’t be carried over.
          </Dialog.Description>
          <div className="flex flex-wrap gap-[8px]">
            {info.strokes > 0 && (
              <button type="button" className="text" onClick={() => done('carry')}>
                Add my strokes here
              </button>
            )}
            <button type="button" className="text" onClick={() => choose('download')}>
              Download
            </button>
            <button
              type="button"
              className="text"
              onClick={() => {
                if (confirm('Discard the changes this device kept? They can’t be recovered.')) done('discard');
              }}
            >
              Discard
            </button>
            <Dialog.Close className="text">Decide later</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
