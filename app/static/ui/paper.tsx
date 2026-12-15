import { Grid3x3 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { OPEN_PAPER, PAPER_CHANGED, type PaperSetting, SET_PAPER, send } from '../bridge';
import { Choice, Sheet, Slider } from './dialog';

const kinds: [PaperSetting['kind'], string][] = [
  ['plain', 'Plain'],
  ['dotted', 'Dotted'],
  ['square', 'Squared'],
  ['ruled', 'Ruled'],
];

/** The paper dialog. It stays beside the canvas, which shows each change straight away; the viewer saves it. */
export function PaperDialog() {
  const [open, setOpen] = useState(false);
  const [paper, setPaper] = useState<PaperSetting>({ kind: 'plain', spacing: 5 });
  useEffect(() => {
    const show = (event: Event) => {
      for (const el of document.querySelectorAll<HTMLElement>(':popover-open')) el.hidePopover();
      setPaper((event as CustomEvent<PaperSetting>).detail);
      setOpen(true);
    };
    const follow = (event: Event) => setPaper((event as CustomEvent<PaperSetting>).detail);
    addEventListener(OPEN_PAPER, show);
    addEventListener(PAPER_CHANGED, follow);
    return () => {
      removeEventListener(OPEN_PAPER, show);
      removeEventListener(PAPER_CHANGED, follow);
    };
  }, []);
  const change = (next: PaperSetting) => {
    setPaper(next);
    send(SET_PAPER, next);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={setOpen}
      modal={false}
      title="Paper"
      icon={<Grid3x3 aria-hidden size={18} strokeWidth={1.75} className="text-(--muted)" />}
    >
      <Choice label="Pattern" value={paper.kind} options={kinds} onChange={kind => change({ ...paper, kind })} />
      {paper.kind !== 'plain' && (
        <Slider
          label="Spacing"
          min={2}
          max={30}
          step={0.5}
          value={paper.spacing}
          shown={`${paper.spacing} mm`}
          onChange={spacing => change({ ...paper, spacing })}
        />
      )}
      <p className="mt-0 mb-[12px] text-(--muted)">
        Saved with this drawing. The pattern stays fixed to the canvas as you move and zoom.
      </p>
      <button type="button" className="text" onClick={() => setOpen(false)}>
        Close
      </button>
    </Sheet>
  );
}
