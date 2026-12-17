import type { ComponentProps } from 'react';
import { Input as InputPrimitive } from '@ui-sdk/react/input';
import { cn } from 'cn';

function Input({ className, type, ...props }: ComponentProps<typeof InputPrimitive>) {
  return (
    <InputPrimitive
      type={type}
      className={cn(
        'h-9 w-full min-w-0 rounded-lg bg-control px-3 text-sm ring ring-border transition-shadow outline-none placeholder:text-muted-foreground focus-visible:ring-[1.5px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-destructive',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
