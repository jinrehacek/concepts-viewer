import type { ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';

/** A label that shows under its child on hover or keyboard focus. */
export function Tip({ label, delay, children }: { label: string; delay?: number; children: ReactNode }) {
  return (
    <Tooltip delayDuration={delay}>
      <TooltipTrigger
        asChild
        onFocus={event => {
          // Closing a dialog or menu hands focus back to its button. That alone shouldn't open the label.
          if (!event.currentTarget.matches(':focus-visible')) event.preventDefault();
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
