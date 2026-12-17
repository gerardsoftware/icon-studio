'use client';

import { createContext, useContext } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { ToggleGroup as ToggleGroupPrimitive, Toggle as TogglePrimitive } from '@ui-sdk/react/toggle';
import type { VariantProps } from 'class-variance-authority';
import { cn } from 'cn';

import { toggleVariants } from '#components/ui/toggle';

const ToggleGroupContext = createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number;
    orientation?: 'horizontal' | 'vertical';
  }
>({
  size: 'default',
  variant: 'default',
  spacing: 2,
  orientation: 'horizontal',
});

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = 'horizontal',
  children,
  ...props
}: Omit<ComponentProps<typeof ToggleGroupPrimitive>, 'children'> & {
  children?: ReactNode;
} & VariantProps<typeof toggleVariants> & {
    spacing?: number;
    orientation?: 'horizontal' | 'vertical';
  }) {
  return (
    <ToggleGroupPrimitive
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      orientation={orientation}
      style={{ gap: `calc(var(--spacing) * ${spacing})` }}
      className={cn(
        'group/toggle-group flex w-fit flex-row items-center rounded-lg data-[size=sm]:rounded-[min(var(--radius-md),10px)] data-vertical:flex-col data-vertical:items-stretch',
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size, spacing, orientation }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  );
}

function ToggleGroupItem({
  className,
  children,
  variant = 'default',
  size = 'default',
  ...props
}: ComponentProps<typeof TogglePrimitive> & VariantProps<typeof toggleVariants>) {
  const context = useContext(ToggleGroupContext);

  return (
    <TogglePrimitive
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        'shrink-0 group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:px-2 focus:z-10 focus-visible:z-10 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-end]:pr-1.5 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-start]:pl-1.5',
        // Tooltips can add hidden siblings between toggles.
        'group-data-horizontal/toggle-group:data-[spacing=0]:nth-[1_of_[data-slot=toggle]]:rounded-l-lg group-data-horizontal/toggle-group:data-[spacing=0]:nth-last-[1_of_[data-slot=toggle]]:rounded-r-lg group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:border-l-0 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:nth-[1_of_[data-slot=toggle]]:border-l',
        'group-data-vertical/toggle-group:data-[spacing=0]:nth-[1_of_[data-slot=toggle]]:rounded-t-lg group-data-vertical/toggle-group:data-[spacing=0]:nth-last-[1_of_[data-slot=toggle]]:rounded-b-lg group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:border-t-0 group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:nth-[1_of_[data-slot=toggle]]:border-t',
        toggleVariants({
          variant: context.variant || variant,
          size: context.size || size,
        }),
        className,
      )}
      {...props}
    >
      {children}
    </TogglePrimitive>
  );
}

export { ToggleGroup, ToggleGroupItem };
