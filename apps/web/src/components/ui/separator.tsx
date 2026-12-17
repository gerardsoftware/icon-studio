'use client';

import type { ComponentProps } from 'react';
import { Separator as SeparatorPrimitive } from '@ui-sdk/react/separator';
import { cn } from 'cn';

function Separator({ className, orientation = 'horizontal', ...props }: ComponentProps<typeof SeparatorPrimitive>) {
  return (
    <SeparatorPrimitive
      orientation={orientation}
      className={cn(
        'shrink-0 bg-border data-horizontal:h-px data-horizontal:w-full data-vertical:w-px data-vertical:self-stretch',
        className,
      )}
      {...props}
    />
  );
}

export { Separator };
