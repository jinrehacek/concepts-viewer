import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { MODAL } from '../bridge';

/** The viewer's dialog frame: a card on the surface colour, titled, closed by Esc or its Close button. A dialog that
 * isn't modal leaves the canvas visible and live behind it, so a change shows as it's made. */
export function Sheet({
  open,
  onOpenChange,
  title,
  icon,
  modal = true,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  icon: ReactNode;
  modal?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <Dialog.Portal>
        {modal && <Dialog.Overlay className="fixed inset-0 z-10 bg-[#0005]" />}
        <Dialog.Content
          {...{ [MODAL]: '' }}
          aria-describedby={undefined}
          onInteractOutside={modal ? undefined : event => event.preventDefault()}
          className={
            (modal
              ? 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 '
              : 'top-[64px] right-[max(6px,calc(50vw-260px))] ') +
            'fixed z-10 max-h-[calc(100dvh-80px)] w-[min(440px,100vw-12px)] overflow-y-auto rounded-[16px] bg-(--surface) px-[18px] py-[16px] text-(--ink) shadow-(--shadow)'
          }
        >
          <Dialog.Title className="mt-0 mb-[12px] flex items-center gap-[8px] text-[16px]">
            {icon}
            {title}
          </Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Buttons where one is chosen, such as the paper patterns. */
export function Choice<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="mb-[12px] flex flex-wrap gap-[4px]">
      {options.map(([key, text]) => (
        // biome-ignore lint/a11y/useSemanticElements: buttons styled as segments, as in the rest of the viewer
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          className={`text ${value === key ? 'on' : ''}`}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** A labelled slider with its value shown beside it. */
export function Slider({
  label,
  value,
  min,
  max,
  step,
  shown,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  shown: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="mb-[12px] flex items-center gap-[10px]">
      <span className="min-w-[110px] text-(--muted)">{label}</span>
      <input
        type="range"
        className="min-w-0 flex-1"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={event => onChange(+event.target.value)}
      />
      <output className="min-w-[64px] text-right tabular-nums">{shown}</output>
    </label>
  );
}
