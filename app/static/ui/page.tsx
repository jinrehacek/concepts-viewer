import type { ReactNode } from 'react';
import { TooltipProvider } from './shadcn/tooltip';

/** The frame the library and the archive share: the brand, links on the right and the page below. */
export function Page({ links, children }: { links: ReactNode; children: ReactNode }) {
  return (
    <TooltipProvider delayDuration={300} disableHoverableContent>
      <header>
        <a className="brand" href="/">
          <img src="/favicon.svg" width="34" height="34" alt="" />
          Penrelay
        </a>
        {links}
      </header>
      <main>{children}</main>
    </TooltipProvider>
  );
}
