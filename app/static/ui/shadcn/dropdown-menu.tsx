import { cn } from 'cn';
import { ChevronRight } from 'lucide-react';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuSub = DropdownMenuPrimitive.Sub;

// Shared with the context menu.
export const panel =
  'z-50 animate-in overflow-y-auto rounded-[12px] border border-border bg-popover p-[5px] text-popover-foreground shadow-[0_4px_18px_#28334a30] duration-100 fade-in-0 zoom-in-95 motion-reduce:animate-none';
export const row =
  'flex min-h-[42px] cursor-pointer items-center gap-[8px] rounded-[8px] px-[10px] outline-hidden select-none focus:bg-accent data-[state=open]:bg-accent';

const size =
  'max-h-(--radix-dropdown-menu-content-available-height) origin-(--radix-dropdown-menu-content-transform-origin)';

export function DropdownMenuContent({ className, ...props }: ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        collisionPadding={4}
        className={cn(panel, size, className)}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({
  className,
  variant = 'default',
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item> & { variant?: 'default' | 'destructive' }) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(row, variant === 'destructive' && 'text-destructive', className)}
      {...props}
    />
  );
}

export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubTrigger>) {
  return (
    <DropdownMenuPrimitive.SubTrigger data-slot="dropdown-menu-sub-trigger" className={cn(row, className)} {...props}>
      {children}
      <ChevronRight className="ml-auto size-[16px]" />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

export function DropdownMenuSubContent({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        collisionPadding={4}
        className={cn(panel, size, 'max-w-[min(230px,var(--radix-dropdown-menu-content-available-width))]', className)}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}
