import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';

export const buttonVariants = cva(
  'inline-flex cursor-pointer items-center justify-center gap-[8px] rounded-[8px] disabled:cursor-default disabled:opacity-60',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground enabled:hover:bg-[#902115]',
        outline:
          'border border-border bg-background text-[14px] font-[550] text-primary hover:border-[#e4a494] hover:bg-[#ffe9df]',
        ghost: 'hover:bg-accent',
        // Sits on a drawing's preview. home.css gives its icon a round backing.
        overlay: 'text-muted-foreground',
      },
      size: {
        default: 'min-h-[42px] px-[10px]',
        wide: 'min-h-[42px] px-[16px]',
        icon: 'min-h-[42px] min-w-[42px] px-[10px]',
        overlay: 'min-h-[42px] w-[40px] shrink-0 max-[541px]:min-h-[36px] max-[541px]:w-[36px]',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button';
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
