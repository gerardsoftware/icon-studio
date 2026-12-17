import type { ComponentProps } from 'react';
import { Switch as SwitchPrimitive, SwitchThumb } from '@ui-sdk/react/switch';
import { cn } from 'cn';

function Switch({
  className,
  size = 'default',
  ...props
}: ComponentProps<typeof SwitchPrimitive> & {
  size?: 'sm' | 'default';
}) {
  return (
    <SwitchPrimitive
      data-size={size}
      className={cn(
        'peer group/switch relative inline-flex shrink-0 cursor-pointer items-center rounded-[5px] ring outline-none after:absolute after:-inset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary supports-[corner-shape:squircle]:rounded-[10px] supports-[corner-shape:squircle]:[corner-shape:squircle] motion-reduce:transition-none aria-invalid:ring-destructive data-[size=default]:h-4.5 data-[size=default]:w-9 data-[size=sm]:h-4 data-[size=sm]:w-8 data-checked:bg-blue-500 data-checked:ring-blue-600 data-unchecked:bg-neutral-200 data-unchecked:ring-neutral-300 dark:data-checked:bg-blue-600 dark:data-checked:ring-blue-500 dark:data-unchecked:bg-neutral-700 dark:data-unchecked:ring-neutral-600 data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <SwitchThumb className="pointer-events-none aspect-square h-full rounded-[inherit] bg-white shadow-[0_0_1px_0.5px_var(--shadow-edge),0_1px_2px_var(--shadow-drop)] [corner-shape:inherit] group-data-checked/switch:translate-x-full motion-reduce:transition-none dark:bg-neutral-800 dark:group-data-checked/switch:bg-blue-300" />
    </SwitchPrimitive>
  );
}

export { Switch };
