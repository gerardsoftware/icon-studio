import type { ComponentProps } from 'react';
import { Button as ButtonPrimitive } from '@ui-sdk/react/button';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from 'cn';

const buttonVariants = cva(
  "group/button inline-flex shrink-0 cursor-pointer items-center justify-center font-medium whitespace-nowrap transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50 aria-invalid:ring-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'button-emphasis text-primary-foreground shadow-xs inset-shadow-[0_1px_0_#ffffff4d]',
        outline: 'bg-background text-foreground shadow-xs ring ring-border hover:bg-accent aria-expanded:bg-accent',
        secondary: 'bg-transparent text-foreground ring ring-border hover:ring-ring/25',
        ghost: 'hover:bg-accent aria-expanded:bg-accent',
        destructive: 'bg-background text-destructive shadow-xs ring ring-border hover:ring-destructive/30',
        link: 'text-link underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 gap-1.5 rounded-lg px-3 text-sm',
        xs: 'h-5 gap-1 rounded-sm px-1.5 text-xs',
        sm: 'h-6.5 gap-1 rounded-md px-2 text-xs',
        lg: 'h-10 gap-2 rounded-lg px-4 text-sm',
        icon: 'size-9 rounded-lg',
        'icon-xs': 'size-5 rounded-sm',
        'icon-sm': 'size-6.5 rounded-md',
        'icon-lg': 'size-10 rounded-lg',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ComponentProps<typeof ButtonPrimitive> & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
