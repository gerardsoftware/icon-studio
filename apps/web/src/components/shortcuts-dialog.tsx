// The keyboard shortcuts cheatsheet, listed from the same registry the studio binds, grouped by area.

import { useFormatForDisplay } from '@tanstack/react-hotkeys';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/ui/dialog';
import { Kbd, KbdGroup } from '#components/ui/kbd';
import { ScrollArea } from '#components/ui/scroll-area';
import { Separator } from '#components/ui/separator';
import { StudioHotkeyGroups, listStudioHotkeys } from '#studio/hotkeys';
import type { StudioHotkey } from '#studio/hotkeys';

export function ShortcutsDialog(props: { readonly isOpen: boolean; readonly onOpenChange: (isOpen: boolean) => void }) {
  return (
    <Dialog open={props.isOpen} onOpenChange={(open) => props.onOpenChange(open)}>
      <DialogContent className="flex max-h-[calc(100dvh-4rem)] w-[min(46rem,calc(100vw-2rem))] flex-col sm:max-w-none">
        <DialogHeader>
          <DialogTitle>Keyboard Shortcuts</DialogTitle>
          <DialogDescription>Single keys work while no text field has focus.</DialogDescription>
        </DialogHeader>
        <Separator />
        <ScrollArea className="min-h-0 flex-1">
          <div className="grid grid-cols-1 gap-5 pr-3 sm:grid-cols-2">
            {StudioHotkeyGroups.map((group) => (
              <section key={group} className="flex flex-col gap-1.5">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">{group}</h3>
                <ul className="flex flex-col">
                  {listStudioHotkeys(group).map((hotkey) => (
                    <ShortcutRow key={hotkey.label} hotkey={hotkey} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

function ShortcutRow(props: { readonly hotkey: StudioHotkey }) {
  const format = useFormatForDisplay();
  return (
    <li className="flex items-center justify-between gap-3 border-b py-1.5 last:border-b-0">
      <span className="text-sm text-foreground">{props.hotkey.label}</span>
      <KbdGroup className="flex-wrap justify-end">
        {props.hotkey.keys.map((key) => (
          <Kbd key={key} dir="ltr" className="font-mono">
            {format(key)}
          </Kbd>
        ))}
      </KbdGroup>
    </li>
  );
}
