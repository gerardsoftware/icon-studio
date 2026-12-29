import { RefreshCwIcon, XIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '#components/ui/button';

const EditorLock = 'icon-studio-editor';
const CheckInterval = 60 * 60 * 1000;

function watchUpdates(
  registration: ServiceWorkerRegistration,
  offer: (worker: ServiceWorker) => void,
  signal: AbortSignal,
) {
  function watchInstall() {
    const worker = registration.installing;
    if (!worker || !registration.active) {
      return;
    }
    worker.addEventListener(
      'statechange',
      () => {
        if (worker.state === 'installed') {
          offer(worker);
        }
      },
      { signal },
    );
  }

  if (registration.waiting && registration.active) {
    offer(registration.waiting);
  }
  watchInstall();
  registration.addEventListener('updatefound', watchInstall, { signal });

  function check() {
    if (document.visibilityState === 'visible' && !registration.installing && !registration.waiting) {
      // An offline session can keep using the cached editor until the next check.
      void registration.update().catch(() => {});
    }
  }
  document.addEventListener('visibilitychange', check, { signal });
  window.addEventListener('online', check, { signal });
  const timer = window.setInterval(check, CheckInterval);
  signal.addEventListener('abort', () => window.clearInterval(timer));
}

interface UpdateToastProps {
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onError: (message: string) => void;
}

export function UpdateToast({ dirty, busy, onError }: UpdateToastProps) {
  const [worker, setWorker] = useState<ServiceWorker | null>(null);
  const [requested, setRequested] = useState<ServiceWorker | null>(null);
  const [otherTabs, setOtherTabs] = useState(false);
  const updating = worker !== null && worker === requested;
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    // Activation removes the previous build's lazy chunks. Keep them until this is the last tab.
    const closed = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve());
    });
    void navigator.locks?.request(EditorLock, { mode: 'shared' }, () => closed).catch(() => {});
    void navigator.serviceWorker.register('/sw.js').then(
      (registration) => {
        if (!signal.aborted) {
          watchUpdates(registration, setWorker, signal);
        }
      },
      (error: unknown) => {
        if (!signal.aborted) {
          onError('Offline access unavailable. ' + String(error));
        }
      },
    );
    return () => controller.abort();
  }, [onError]);

  useEffect(() => {
    if (!updating || !worker) {
      return;
    }
    // Only the tab that accepted the update may reload. Edits during activation cancel that request.
    function activate() {
      if (dirty || busy) {
        setRequested(null);
      } else if (worker?.state === 'activated') {
        window.location.reload();
      } else if (worker?.state === 'redundant') {
        setRequested(null);
        setWorker(null);
        onError('Could not apply the update. Reload to check again.');
      }
    }
    worker.addEventListener('statechange', activate);
    activate();
    return () => worker.removeEventListener('statechange', activate);
  }, [worker, updating, dirty, busy, onError]);

  if (!worker) {
    return null;
  }

  async function update() {
    if (worker?.state === 'installed') {
      const locks = await navigator.locks?.query().catch(() => undefined);
      const tabs = locks?.held?.filter((lock) => lock.name === EditorLock).length;
      if (!tabs) {
        onError('Save your work and reopen Studio to apply the update.');
        return;
      }
      if (tabs > 1) {
        setOtherTabs(true);
        return;
      }
      setOtherTabs(false);
      worker.postMessage({ type: 'SKIP_WAITING' });
    }
    setRequested(worker);
  }

  return (
    <div className="fixed inset-x-3 bottom-[max(4rem,env(safe-area-inset-bottom))] z-40 mx-auto w-fit max-w-[calc(100%-1.5rem)] rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg">
      <div className="grid grid-cols-[1fr_auto] items-center gap-2 min-[380px]:flex">
        <div role="status" className="flex items-center gap-2 pl-1 text-xs font-medium">
          <RefreshCwIcon aria-hidden="true" className="size-4 text-link" />
          Update Available
        </div>
        <Button
          size="sm"
          className="max-[380px]:col-span-2 max-[380px]:row-start-2"
          disabled={dirty || busy || updating}
          onClick={() => void update()}
        >
          {updating ? 'Updating…' : 'Reload and Update'}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Dismiss Update"
          disabled={updating}
          onClick={() => setWorker(null)}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      {otherTabs && !dirty && (
        <p className="mt-1 px-1 text-xs text-muted-foreground">Close other Studio tabs, then try again.</p>
      )}
      {dirty && <p className="mt-1 px-1 text-xs text-muted-foreground">Save your changes before reloading.</p>}
    </div>
  );
}
