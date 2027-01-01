import { cn } from 'cn';
import { ChevronRight } from 'lucide-react';
import { ContextMenu as ContextMenuPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { panel, row } from './dropdown-menu';

export const ContextMenu = ContextMenuPrimitive.Root;
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger;
export const ContextMenuSub = ContextMenuPrimitive.Sub;

const size =
  'max-h-(--radix-context-menu-content-available-height) origin-(--radix-context-menu-content-transform-origin)';

export function ContextMenuContent({ className, ...props }: ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        collisionPadding={4}
        className={cn(panel, size, className)}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  variant = 'default',
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Item> & { variant?: 'default' | 'destructive' }) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      className={cn(row, variant === 'destructive' && 'text-destructive', className)}
      onPointerUp={event => {
        // The menu opens while the right button is still down. Letting go over an item, after a small slip of the
        // hand, would choose it. macOS opens it on Ctrl-click, with the same problem.
        if (event.button === 2 || event.ctrlKey) event.preventDefault();
      }}
      {...props}
    />
  );
}

export function ContextMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.SubTrigger>) {
  return (
    <ContextMenuPrimitive.SubTrigger data-slot="context-menu-sub-trigger" className={cn(row, className)} {...props}>
      {children}
      <ChevronRight className="ml-auto size-[16px]" />
    </ContextMenuPrimitive.SubTrigger>
  );
}

export function ContextMenuSubContent({ className, ...props }: ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        data-slot="context-menu-sub-content"
        collisionPadding={4}
        className={cn(panel, size, 'max-w-[min(230px,var(--radix-context-menu-content-available-width))]', className)}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}
