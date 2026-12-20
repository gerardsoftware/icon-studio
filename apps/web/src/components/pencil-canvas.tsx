import { useLayoutEffect, useRef } from 'react';

import type { PreviewResult } from '#engine/protocol';

interface PencilCanvasProps {
  readonly result: PreviewResult | null | undefined;
  readonly className: string;
  readonly label?: string;
}

/** Present the worker's finished Skia frame without loading a second renderer or reinterpreting the scene. */
export function PencilCanvas({ result, className, label = 'Icon Preview' }: PencilCanvasProps) {
  const element = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (result) {
      const frame = new ImageData(result.rgba, result.size, result.size);
      element.current?.getContext('2d')?.putImageData(frame, 0, 0);
    }
  }, [result]);
  return (
    <canvas
      ref={element}
      className={className}
      data-pencil-canvas={result ? 'skia' : 'empty'}
      role="img"
      aria-label={label}
      width={result?.size ?? 0}
      height={result?.size ?? 0}
      hidden={!result}
    />
  );
}
