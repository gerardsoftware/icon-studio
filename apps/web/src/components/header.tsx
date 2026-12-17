import {
  CircleXIcon,
  FolderOpenIcon,
  MonitorIcon,
  Settings2Icon,
  Share2Icon,
  MoonIcon,
  SunIcon,
  TriangleAlertIcon,
  FileJsonIcon,
  FilePlus2Icon,
  ChevronDownIcon,
  LayersIcon,
  SaveIcon,
  LoaderCircleIcon,
  CheckIcon,
  HouseIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import { layerMenuItem, menuSurface, MenuKey } from '#components/layer-menu';
import { StackMark } from '#components/stack-mark';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover';
import { TabsList, TabsTrigger } from '#components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '#components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip';
import { ThemePreferences, isThemePreference, useTheme } from '#studio/theme';
import type { ThemePreference } from '#studio/theme';
import type { RecipeCheck } from '#studio/validation';

const fileAction = 'size-9 gap-1.5 rounded-lg p-0 text-[13px] lg:w-auto lg:px-2';
const toolbarIcon =
  'size-4.5 text-foreground/50 transition-colors group-hover/button:text-foreground/75 group-aria-expanded/button:text-foreground/75 lg:size-4 dark:text-muted-foreground';

const mobileItem = layerMenuItem + ' min-h-11 [&>svg]:text-foreground/50 dark:[&>svg]:text-muted-foreground';

const ThemeLabels: Readonly<Record<ThemePreference, string>> = {
  light: 'Light Theme',
  dark: 'Dark Theme',
  system: 'Match System Theme',
};

const ThemeIcons: Readonly<Record<ThemePreference, ReactNode>> = {
  light: <SunIcon aria-hidden="true" />,
  dark: <MoonIcon aria-hidden="true" />,
  system: <MonitorIcon aria-hidden="true" />,
};

export interface FileActions {
  readonly onNew: () => void;
  readonly onImport: () => void;
  readonly onOpenApple: () => void;
  readonly onImportFolder: () => void;
}

function SaveStatus({ label, mobile = false }: { label: string; mobile?: boolean }) {
  return (
    <span className="grid items-center justify-items-start" aria-live="polite">
      {!mobile && (
        <span className="action-state" aria-hidden={label !== 'Save'}>
          <SaveIcon aria-hidden="true" className={toolbarIcon} />
          <span className="sr-only lg:not-sr-only">Save</span>
        </span>
      )}
      <span className="action-state" aria-hidden={label !== 'Saving…'}>
        {!mobile && (
          <LoaderCircleIcon
            aria-hidden="true"
            className={label === 'Saving…' ? 'motion-safe:animate-spin' : undefined}
          />
        )}
        <span className={mobile ? undefined : 'sr-only lg:not-sr-only'}>Saving…</span>
      </span>
      <span className="action-state" aria-hidden={label !== 'Saved'}>
        {!mobile && <CheckIcon aria-hidden="true" className="size-4 text-success" />}
        <span className={mobile ? undefined : 'sr-only lg:not-sr-only'}>Saved</span>
      </span>
    </span>
  );
}

export function Header(
  props: FileActions & {
    readonly check: RecipeCheck | null;
    readonly onHome: () => void;
    readonly onSave: () => void;
    readonly onShare: () => void;
    readonly saveLabel: string;
    readonly onShowRecipe: () => void;
  },
) {
  return (
    <header className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 border-b bg-background md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <div className="flex items-center gap-1 pl-1.5 md:hidden">
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" aria-label="Icon Studio File Menu" className="h-11 gap-1 px-1.5" />}
          >
            <StackMark size={30} />
            <ChevronDownIcon aria-hidden="true" className="size-3.5 text-foreground/50" />
          </MenuTrigger>
          <MenuContent align="start" sideOffset={4} className={menuSurface}>
            <MenuItem className={mobileItem} onSelect={props.onHome}>
              <HouseIcon aria-hidden="true" /> Projects
            </MenuItem>
            <MenuItem className={mobileItem} onSelect={props.onNew}>
              <FilePlus2Icon aria-hidden="true" /> New
            </MenuItem>
            <MenuItem className={mobileItem} onSelect={props.onImport}>
              <FileJsonIcon aria-hidden="true" /> Open icon.json or ZIP
            </MenuItem>
            <MenuItem className={mobileItem} onSelect={props.onOpenApple}>
              <LayersIcon aria-hidden="true" /> Open app-icon.icon
            </MenuItem>
            <MenuItem className={mobileItem} onSelect={props.onImportFolder}>
              <FolderOpenIcon aria-hidden="true" /> Import Folder
            </MenuItem>
            <MenuItem className={mobileItem} disabled={props.saveLabel === 'Saving…'} onSelect={props.onSave}>
              <SaveIcon aria-hidden="true" /> Save
            </MenuItem>
          </MenuContent>
        </Menu>
        <span className="text-xs text-muted-foreground">
          <SaveStatus label={props.saveLabel} mobile />
        </span>
      </div>
      <div className="hidden items-center gap-1 md:flex">
        <button
          type="button"
          className="mr-1 grid size-14 shrink-0 cursor-pointer place-items-center border-r hover:bg-accent"
          aria-label="Projects"
          title="Projects"
          onClick={props.onHome}
        >
          <StackMark size={30} />
        </button>
        <Button size="sm" variant="ghost" className={fileAction} onClick={props.onNew} title="New">
          <FilePlus2Icon aria-hidden="true" className={toolbarIcon} />
          <span className="sr-only lg:not-sr-only">New</span>
        </Button>
        <OpenMenu {...props} />
        <Button
          size="sm"
          variant="ghost"
          className={fileAction + ' disabled:opacity-100'}
          onClick={props.onSave}
          title={props.saveLabel}
          aria-label="Save"
          disabled={props.saveLabel === 'Saving…'}
        >
          <SaveStatus label={props.saveLabel} />
        </Button>
      </div>
      <TabsList
        aria-label="Stage"
        className="col-span-2 row-start-2 mx-3 mb-2 w-auto md:col-span-1 md:col-start-2 md:row-start-1 md:m-0 md:w-fit"
      >
        <TabsTrigger value="design">Design</TabsTrigger>
        <TabsTrigger value="build">Build</TabsTrigger>
        <TabsTrigger value="recipe">Recipe</TabsTrigger>
      </TabsList>
      <div className="flex items-center justify-end gap-2 py-2.5 pr-3 md:py-0 md:pr-4">
        <ValidationBadge check={props.check} onClick={props.onShowRecipe} />
        <Button
          variant="ghost"
          size="icon"
          aria-label="Share"
          title="Share"
          aria-haspopup="dialog"
          onClick={props.onShare}
        >
          <Share2Icon aria-hidden="true" className={toolbarIcon} />
        </Button>
        <Appearance />
      </div>
    </header>
  );
}

/** Light, dark or follow the OS, using a stock shadcn outline ToggleGroup. */
function ThemeSwitcher() {
  const theme = useTheme();
  return (
    <ToggleGroup
      aria-label="Theme"
      variant="outline"
      spacing={0}
      deselectable={false}
      value={[theme.preference]}
      onValueChange={(value) => {
        const preference = value.find(isThemePreference);
        if (preference) {
          theme.setPreference(preference);
        }
      }}
    >
      {ThemePreferences.map((preference) => (
        <Tooltip key={preference}>
          <TooltipTrigger render={<ToggleGroupItem value={preference} aria-label={ThemeLabels[preference]} />}>
            {ThemeIcons[preference]}
          </TooltipTrigger>
          <TooltipContent>{ThemeLabels[preference]}</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}

function ValidationBadge(props: { readonly check: RecipeCheck | null; readonly onClick: () => void }) {
  const { check } = props;
  if (!check || (check.ok && check.report.warnings.length === 0)) {
    return null;
  }
  if (!check.ok) {
    return (
      <Badge
        variant="destructive"
        className="cursor-pointer max-sm:px-1.5"
        render={<button type="button" onClick={props.onClick} />}
      >
        <CircleXIcon aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">
          {check.issues.length > 0 ? `${check.issues.length} errors` : 'Invalid'}
        </span>
      </Badge>
    );
  }
  const warnings = check.report.warnings.length;
  return (
    <Badge
      variant="outline"
      className="cursor-pointer max-sm:px-1.5"
      render={<button type="button" onClick={props.onClick} />}
    >
      <TriangleAlertIcon aria-hidden="true" className="text-warning" />
      {warnings}
      <span className="sr-only sm:not-sr-only">{warnings === 1 ? 'warning' : 'warnings'}</span>
    </Badge>
  );
}

export function OpenMenu(props: FileActions & { readonly home?: boolean }) {
  return (
    <Menu>
      <MenuTrigger
        render={
          props.home ? (
            <Button variant="outline" />
          ) : (
            <Button size="sm" variant="ghost" className={fileAction} title="Open" />
          )
        }
      >
        <FolderOpenIcon aria-hidden="true" className={toolbarIcon} />
        <span className={props.home ? undefined : 'sr-only lg:not-sr-only'}>Open</span>
        <ChevronDownIcon
          aria-hidden="true"
          className={props.home ? 'size-3.5 text-muted-foreground' : 'hidden size-3.5 text-foreground/50 lg:block'}
        />
      </MenuTrigger>
      <MenuContent align="start" sideOffset={5} className={menuSurface}>
        <MenuItem className={layerMenuItem} onSelect={props.onImport}>
          <FileJsonIcon aria-hidden="true" className="text-muted-foreground" /> From icon.json or ZIP{' '}
          <MenuKey action="openImport" />
        </MenuItem>
        <MenuItem className={layerMenuItem} onSelect={props.onOpenApple}>
          <LayersIcon aria-hidden="true" className="text-muted-foreground" /> From app-icon.icon
        </MenuItem>
        <MenuItem className={layerMenuItem} onSelect={props.onImportFolder}>
          <FolderOpenIcon aria-hidden="true" className="text-muted-foreground" /> Import Folder
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

export function Appearance() {
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="icon" aria-label="Appearance" title="Appearance" />}>
        <Settings2Icon aria-hidden="true" className={toolbarIcon} />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="z-50 flex items-center gap-6 rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg outline-none"
      >
        <PopoverTitle className="text-sm font-medium">Studio Theme</PopoverTitle>
        <ThemeSwitcher />
      </PopoverContent>
    </Popover>
  );
}
