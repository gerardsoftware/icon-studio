import { useLiveQuery } from '@tanstack/react-db';
import { Link } from '@tanstack/react-router';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import {
  Clock3Icon,
  DownloadIcon,
  EllipsisIcon,
  FolderIcon,
  HardDriveIcon,
  ImageIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from 'lucide-react';
import { useState } from 'react';

import { Appearance, OpenMenu } from '#components/header';
import type { FileActions } from '#components/header';
import { layerMenuItem, menuSurface } from '#components/layer-menu';
import { PresetPreview } from '#components/new-icon-dialog';
import { StackMark } from '#components/stack-mark';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import type { StudioEngine } from '#engine/studio-engine';
import { Presets } from '#presets/presets';
import type { Preset } from '#presets/presets';
import { downloadFile } from '#studio/files';
import type { Project, ProjectLibrary } from '#studio/projects';

interface LibraryProps {
  readonly engine: StudioEngine;
  readonly library: ProjectLibrary;
  readonly onPreset: (preset: Preset) => void;
  readonly onError: (message: string) => void;
}

export function ProjectHome(
  props: FileActions & Omit<LibraryProps, 'library'> & { readonly library: ProjectLibrary | null },
) {
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-canvas">
      <header className="flex h-14 items-center justify-between border-b bg-background px-4 sm:px-6">
        <div className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <StackMark size={28} />
          Icon Studio
        </div>
        <Appearance />
      </header>
      <main className="mx-auto max-w-5xl space-y-9 px-4 py-7 sm:px-8 sm:py-12">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Projects</h1>
            <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-muted-foreground">
              <HardDriveIcon className="size-4" />
              Saved in this browser
            </p>
          </div>
          <div className="flex items-center gap-2">
            <OpenMenu {...props} home />
            <Button onClick={props.onNew}>
              <PlusIcon aria-hidden="true" />
              New
            </Button>
          </div>
        </div>
        {props.library && <LibraryContents {...props} library={props.library} />}
      </main>
    </div>
  );
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ProjectImage({ project, large }: { readonly project: Project; readonly large?: boolean }) {
  const size = large ? 'size-20 drop-shadow-sm' : 'size-9';
  return project.thumbnail ? (
    <img src={project.thumbnail} className={size} alt="" />
  ) : (
    <ImageIcon className={size} aria-hidden="true" />
  );
}

function LibraryContents({ library, engine, onPreset, onError }: LibraryProps) {
  const { projects } = library;
  const { data, isLoading } = useLiveQuery(projects);
  const [search, setSearch] = useState('');
  const [removing, setRemoving] = useState<Project | null>(null);
  const recent = data.toSorted((a, b) => b.opened - a.opened).slice(0, 4);
  const query = search.trim().toLowerCase();
  const matches = data
    .filter((project) => project.name.toLowerCase().includes(query))
    .sort((a, b) => b.modified - a.modified);

  async function download(project: Project) {
    try {
      downloadFile('icon.json', await library.read(project.id), 'application/json');
    } catch (error) {
      onError(String(error));
    }
  }

  async function remove(project: Project) {
    try {
      await library.remove(project.id);
      setRemoving(null);
    } catch (error) {
      setRemoving(null);
      onError(String(error));
    }
  }

  if (isLoading) {
    return <p role="status">Loading projects…</p>;
  }
  return (
    <>
      {recent.length ? (
        <section aria-label="Recents" className="space-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Clock3Icon className="size-4 text-muted-foreground" />
            Recents
          </h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
            {recent.map((project) => (
              <Link
                key={project.id}
                to="/{-$view}/{-$id}"
                params={{ view: 'design', id: project.id }}
                className="overflow-hidden rounded-xl border bg-background shadow-xs transition-colors hover:border-primary/60"
              >
                <div
                  className="grid h-32 place-items-center border-b bg-muted/40 sm:h-40"
                  style={{
                    backgroundImage: 'radial-gradient(var(--canvas-dot) 0.8px, transparent 1px)',
                    backgroundSize: '14px 14px',
                  }}
                >
                  <ProjectImage project={project} large />
                </div>
                <div className="truncate px-3 py-2.5 font-medium">{project.name}</div>
              </Link>
            ))}
          </div>
        </section>
      ) : (
        <section className="space-y-3">
          <h2 className="text-base font-semibold">Start With a Preset</h2>
          <div className="grid grid-cols-2 gap-3 min-[368px]:grid-cols-3 md:grid-cols-6">
            {Presets.map((preset) => (
              <Button
                key={preset.id}
                variant="outline"
                className="h-auto min-w-0 flex-col gap-3 px-1 py-5 text-xs hover:ring-primary/60 sm:text-[13px]"
                onClick={() => onPreset(preset)}
              >
                <PresetPreview preset={preset} engine={engine} />
                {preset.label}
              </Button>
            ))}
          </div>
        </section>
      )}
      <section aria-label="All Projects" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="shrink-0 text-base font-semibold">All Projects</h2>
          {data.length > 0 && (
            <div className="relative w-56">
              <SearchIcon aria-hidden="true" className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                type="search"
                className="pl-8"
                placeholder="Search projects"
                aria-label="Search projects"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          )}
        </div>
        <div className="divide-y rounded-xl border bg-background">
          {!matches.length && (
            <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
              <FolderIcon className="mb-1 size-7 text-muted-foreground" strokeWidth={1.5} />
              <p className="font-medium">{data.length ? 'No matching projects' : 'No saved projects yet'}</p>
              <p className="text-[13px] text-muted-foreground">
                {data.length ? 'Try another name.' : 'Choose Save in the studio to keep your work here.'}
              </p>
            </div>
          )}
          {matches.map((project) => (
            <div key={project.id} className="flex items-center gap-3 px-4">
              <Link
                to="/{-$view}/{-$id}"
                params={{ view: 'design', id: project.id }}
                className="group flex min-w-0 flex-1 items-center gap-3 py-3"
              >
                <ProjectImage project={project} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium group-hover:text-primary">{project.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {project.layers} {project.layers === 1 ? 'layer' : 'layers'}
                  </p>
                </div>
                <time
                  className="hidden text-[13px] text-muted-foreground sm:block"
                  dateTime={new Date(project.modified).toISOString()}
                >
                  Edited {dateFormat.format(project.modified)}
                </time>
              </Link>
              <Menu>
                <MenuTrigger render={<Button variant="ghost" size="icon" aria-label={`Actions for ${project.name}`} />}>
                  <EllipsisIcon />
                </MenuTrigger>
                <MenuContent align="end" sideOffset={4} className={menuSurface}>
                  <MenuItem className={layerMenuItem} onSelect={() => void download(project)}>
                    <DownloadIcon />
                    Download icon.json
                  </MenuItem>
                  <MenuItem className={layerMenuItem + ' text-destructive'} onSelect={() => setRemoving(project)}>
                    <Trash2Icon />
                    Delete
                  </MenuItem>
                </MenuContent>
              </Menu>
            </div>
          ))}
        </div>
      </section>
      <Dialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Project?</DialogTitle>
            <DialogDescription className="break-words">
              This permanently removes “{removing?.name}” from this browser.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button variant="destructive" onClick={() => removing && void remove(removing)}>
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
