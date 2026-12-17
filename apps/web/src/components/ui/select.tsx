import type { ComponentProps, ReactNode } from 'react';
import {
  Select,
  SelectContent as SelectContentPrimitive,
  SelectGroup as SelectGroupPrimitive,
  SelectGroupLabel,
  SelectItem as SelectItemPrimitive,
  SelectItemIndicator,
  SelectItemText,
  SelectSeparator as SelectSeparatorPrimitive,
  SelectTrigger as SelectTriggerPrimitive,
  SelectValue as SelectValuePrimitive,
} from '@ui-sdk/react/select';
import { cn } from 'cn';
import { ChevronsUpDownIcon, CheckIcon } from 'lucide-react';

function SelectGroup({ className, ...props }: ComponentProps<typeof SelectGroupPrimitive>) {
  return <SelectGroupPrimitive className={cn('scroll-my-1 p-1', className)} {...props} />;
}

function SelectValue({ className, ...props }: ComponentProps<typeof SelectValuePrimitive>) {
  return <SelectValuePrimitive className={cn('min-w-0 flex-1 truncate text-left', className)} {...props} />;
}

function SelectTrigger({
  className,
  size = 'default',
  children,
  ...props
}: Omit<ComponentProps<typeof SelectTriggerPrimitive>, 'children'> & {
  children?: ReactNode;
  size?: 'sm' | 'default';
}) {
  return (
    <SelectTriggerPrimitive
      data-size={size}
      className={cn(
        'flex w-fit cursor-pointer items-center justify-between gap-1.5 rounded-lg bg-control px-3 text-sm font-normal whitespace-nowrap shadow-xs ring ring-border transition-colors outline-none select-none hover:bg-accent focus-visible:ring-[1.5px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-destructive data-placeholder:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-6.5 data-[size=sm]:rounded-md data-[size=sm]:px-2 data-[size=sm]:text-xs [&_svg]:pointer-events-none [&_svg]:shrink-0',
        className,
      )}
      {...props}
    >
      {children}
      <ChevronsUpDownIcon className="pointer-events-none size-4 text-muted-foreground" />
    </SelectTriggerPrimitive>
  );
}

function SelectContent({
  className,
  side = 'bottom',
  sideOffset = 4,
  align = 'center',
  alignOffset = 0,
  alignItemWithTrigger = true,
  ...props
}: ComponentProps<typeof SelectContentPrimitive>) {
  return (
    <SelectContentPrimitive
      side={side}
      sideOffset={sideOffset}
      align={align}
      alignOffset={alignOffset}
      alignItemWithTrigger={alignItemWithTrigger}
      data-align-trigger={alignItemWithTrigger}
      className={cn(
        'relative max-h-(--available-height) min-w-[max(9rem,var(--anchor-width))] max-w-(--available-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover py-1.5 text-popover-foreground shadow-lg',
        className,
      )}
      {...props}
    />
  );
}

function SelectLabel({ className, ...props }: ComponentProps<typeof SelectGroupLabel>) {
  return <SelectGroupLabel className={cn('px-1.5 py-1 text-xs text-muted-foreground', className)} {...props} />;
}

function SelectItem({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof SelectItemPrimitive>, 'children'> & {
  children?: ReactNode;
}) {
  return (
    <SelectItemPrimitive
      className={cn(
        "relative flex mx-1.5 cursor-pointer items-center gap-2 rounded py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      <SelectItemText className="flex flex-1 shrink-0 gap-2 whitespace-nowrap">
        {/* SelectItemText renders text only. Pass anything else as a function so it renders as written. */}
        {typeof children === 'string' ? children : () => children}
      </SelectItemText>
      <SelectItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <CheckIcon className="pointer-events-none" />
      </SelectItemIndicator>
    </SelectItemPrimitive>
  );
}

function SelectSeparator({ className, ...props }: ComponentProps<typeof SelectSeparatorPrimitive>) {
  return (
    <SelectSeparatorPrimitive className={cn('pointer-events-none -mx-1 my-1 h-px bg-border', className)} {...props} />
  );
}

export { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue };
