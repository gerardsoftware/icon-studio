import { PipetteIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';

import { Button } from '#components/ui/button';
import { LensPixels, sampleCanvas } from '#studio/canvas-color';

const PreviewSelector = '[role="application"] canvas[aria-label$="Preview"]';
const Cell = 10;
const Diameter = LensPixels * Cell;
const Margin = Diameter / 2 + 6;

function sample(x: number, y: number, touch = false) {
  for (const canvas of Array.from(document.querySelectorAll<HTMLCanvasElement>(PreviewSelector)).reverse()) {
    const result = sampleCanvas(canvas, x, y);
    if (result) {
      return { ...result, x, y, touch };
    }
  }
  return null;
}

type Sample = NonNullable<ReturnType<typeof sample>>;

function Lens({ pixel }: { readonly pixel: Sample }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    ref.current?.getContext('2d')?.putImageData(pixel.image, 0, 0);
  }, [pixel.image]);
  const { x, y, hex, touch } = pixel;
  // Keep the lens clear of a fingertip and the screen edges. Mark the exact point if offset.
  const offset = touch || x < Margin || x > window.innerWidth - Margin || y < Margin || y > window.innerHeight - Margin;
  const left = Math.max(Margin, Math.min(window.innerWidth - Margin, x));
  const top = offset ? y + (y >= 2 * Margin + 30 ? -1 : 1) * (Margin + 30) : y;
  return (
    <>
      {offset && (
        <span
          className="absolute size-3 -translate-1/2 rounded-full border-2 border-white ring-1 ring-black"
          style={{ left: x, top: y, backgroundColor: hex ?? 'transparent' }}
        />
      )}
      <span
        className="absolute grid -translate-1/2 place-items-center overflow-hidden rounded-full bg-checker-a bg-[conic-gradient(var(--color-checker-b)_25%,transparent_0_50%,var(--color-checker-b)_0_75%,transparent_0)] bg-size-[20px_20px] shadow-lg ring-1 ring-black/80 outline-1 outline-offset-1 outline-white/80"
        style={{ left, top, width: Diameter, height: Diameter }}
      >
        <canvas
          aria-hidden="true"
          width={LensPixels}
          height={LensPixels}
          ref={ref}
          className="size-full [image-rendering:pixelated]"
        />
        <span
          className="absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(to right, #80808066 1px, transparent 1px), linear-gradient(to bottom, #80808066 1px, transparent 1px)',
            backgroundSize: Cell + 'px ' + Cell + 'px',
          }}
        />
        <span
          className="absolute border border-black ring-1 ring-white"
          style={{ width: Cell + 2, height: Cell + 2 }}
        />
        <span className="absolute bottom-4 min-w-20 rounded-full bg-black/80 px-3 py-1 text-center font-mono text-xs font-medium text-white">
          {hex ?? 'Transparent'}
        </span>
      </span>
    </>
  );
}

export function CanvasEyedropper({ onPick }: { readonly onPick: (hex: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pixel, setPixel] = useState<Sample | null>(null);
  if (typeof document === 'undefined' || !document.querySelector(PreviewSelector)) {
    return null;
  }
  function finish(result: Sample | null) {
    dialog.current?.close();
    if (result?.hex) {
      onPick(result.hex);
    }
  }
  function preview(event: PointerEvent<HTMLButtonElement>) {
    if (event.isPrimary) {
      setPixel(sample(event.clientX, event.clientY, event.pointerType === 'touch'));
    }
  }
  function center() {
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>(PreviewSelector)) {
      const bounds = canvas.getBoundingClientRect();
      const clip = (
        canvas.closest('[data-preview-clip]') ?? canvas.closest('[role="application"]')
      )?.getBoundingClientRect();
      if (!clip || !bounds.width || !bounds.height) {
        continue;
      }
      const x = (Math.max(bounds.left, clip.left) + Math.min(bounds.right, clip.right)) / 2;
      const y = (Math.max(bounds.top, clip.top) + Math.min(bounds.bottom, clip.bottom)) / 2;
      const point = sample(x, y);
      if (point) {
        return point;
      }
    }
    return null;
  }
  return (
    <>
      <Button
        variant="outline"
        size="icon"
        className="size-8 text-muted-foreground hover:text-foreground"
        aria-label="Pick Color From Canvas"
        title="Pick Color From Canvas"
        onClick={(event) => {
          setPixel(event.detail === 0 ? center() : null);
          dialog.current?.showModal();
        }}
      >
        <PipetteIcon aria-hidden="true" />
      </Button>
      {/* The top layer stays visible while the picker is hidden and blocks canvas gestures. */}
      <dialog
        ref={dialog}
        aria-label="Canvas Eyedropper"
        className="fixed inset-0 m-0 size-full max-h-none max-w-none overflow-hidden bg-transparent p-0 text-foreground backdrop:bg-transparent"
      >
        <button
          type="button"
          aria-label="Pick a color on the icon. Use arrow keys to move by one pixel, Enter to apply, or Escape to cancel."
          className="flex size-full touch-none items-start justify-center pt-3 outline-none select-none"
          style={{ cursor: pixel ? 'none' : 'crosshair' }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') {
              event.preventDefault();
              finish(null);
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              if (pixel?.hex) {
                finish(pixel);
              }
            } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
              event.preventDefault();
              const current = pixel ?? center();
              if (current) {
                const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
                const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
                setPixel(sample(current.centerX + dx * current.stepX, current.centerY + dy * current.stepY) ?? current);
              }
            }
          }}
          onPointerDown={preview}
          onPointerMove={preview}
          onPointerUp={(event) => {
            if (event.isPrimary && event.button === 0) {
              const samePoint = pixel?.x === event.clientX && pixel.y === event.clientY;
              finish(samePoint ? pixel : sample(event.clientX, event.clientY));
            }
          }}
          onPointerCancel={() => finish(null)}
          onPointerLeave={() => setPixel(null)}
          onContextMenu={(event) => {
            event.preventDefault();
            finish(null);
          }}
        >
          <span className="pointer-events-none">
            {pixel ? (
              <Lens pixel={pixel} />
            ) : (
              <span className="rounded-lg border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-sm">
                Pick a color on the icon · Esc to cancel
              </span>
            )}
          </span>
        </button>
      </dialog>
    </>
  );
}
