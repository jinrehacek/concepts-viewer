import { cn } from 'cn';
import { AlertDialog as AlertDialogPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { Button } from './button';

export const AlertDialog = AlertDialogPrimitive.Root;

/** The same card as Sheet in dialog.tsx. */
export function AlertDialogContent({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay className="fixed inset-0 z-10 bg-[#0005]" />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn(
          'fixed top-1/2 left-1/2 z-10 max-h-[calc(100dvh-80px)] w-[min(440px,100vw-12px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[16px] bg-popover px-[18px] py-[16px] text-popover-foreground shadow-(--shadow)',
          className,
        )}
        {...props}
      />
    </AlertDialogPrimitive.Portal>
  );
}

export function AlertDialogTitle({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      className={cn('mt-0 mb-[8px] text-[16px] [overflow-wrap:anywhere]', className)}
      {...props}
    />
  );
}

export function AlertDialogDescription({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      className={cn('mt-0 mb-[16px] text-[14px] text-muted-foreground', className)}
      {...props}
    />
  );
}

export function AlertDialogFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex justify-end gap-[8px]', className)} {...props} />;
}

export function AlertDialogCancel(props: ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return (
    <Button variant="ghost" asChild>
      <AlertDialogPrimitive.Cancel {...props} />
    </Button>
  );
}

export function AlertDialogAction(props: ComponentProps<typeof AlertDialogPrimitive.Action>) {
  return (
    <Button size="wide" asChild>
      <AlertDialogPrimitive.Action {...props} />
    </Button>
  );
}
