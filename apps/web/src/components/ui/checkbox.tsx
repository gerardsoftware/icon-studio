import type { ComponentProps } from 'react';
import { CheckboxIndicator, Checkbox as CheckboxPrimitive } from '@ui-sdk/react/checkbox';
import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';

function Checkbox({ className, ...props }: ComponentProps<typeof CheckboxPrimitive>) {
  return (
    <CheckboxPrimitive
      className={cn(
        'peer relative flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm bg-background ring ring-input transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-destructive data-checked:bg-contrast data-checked:text-background data-checked:ring-contrast',
        className,
      )}
      {...props}
    >
      <CheckboxIndicator className="grid place-content-center text-current [&>svg]:size-3.5">
        <CheckIcon />
      </CheckboxIndicator>
    </CheckboxPrimitive>
  );
}

export { Checkbox };
