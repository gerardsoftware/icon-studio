import { ImageOffIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { StudioEngine } from '#engine/studio-engine';
import type { StudioState } from '#studio/state';
import { cn } from '#lib/utils';

const ThumbnailSize = 128;

export function IconThumbnail({
  engine,
  config,
  files,
  compact,
  className,
  size = ThumbnailSize,
}: Pick<StudioState, 'config' | 'files'> & {
  readonly engine: StudioEngine;
  readonly compact?: boolean;
  readonly className?: string;
  readonly size?: number;
}) {
  const sizeClass = compact ? 'size-10 rounded-[22%]' : 'size-16 rounded-2xl';
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let active = true;
    const frame = requestAnimationFrame(() => {
      void engine.renderThumbnail(config, files, size).then(
        ({ rgba, size }) => {
          if (active) {
            canvas.current?.getContext('2d')?.putImageData(new ImageData(rgba, size, size), 0, 0);
            setStatus('ready');
          }
        },
        () => {
          if (active) {
            setStatus('failed');
          }
        },
      );
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [engine, config, files, size]);

  return (
    <>
      {status === 'failed' && (
        <span
          role="img"
          aria-label="Preview unavailable"
          title="Preview unavailable"
          className={cn('grid shrink-0 place-items-center bg-muted text-muted-foreground', sizeClass, className)}
        >
          <ImageOffIcon aria-hidden="true" className="size-4" />
        </span>
      )}
      <canvas
        ref={canvas}
        hidden={status === 'failed'}
        aria-hidden="true"
        width={size}
        height={size}
        data-loading={status === 'loading'}
        className={cn('shrink-0 data-[loading=true]:bg-muted', sizeClass, className)}
      />
    </>
  );
}
