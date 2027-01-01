import { cn } from 'cn';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={6}
        className={cn(
          'pointer-events-none z-50 w-fit max-w-[min(280px,100vw-12px)] origin-(--radix-tooltip-content-transform-origin) animate-in rounded-[6px] bg-foreground px-[10px] py-[5px] text-[13px] text-balance text-background duration-100 fade-in-0 zoom-in-95 motion-reduce:animate-none',
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="h-[5px] w-[10px] fill-foreground stroke-none" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
