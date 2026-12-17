import { useEffect, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/** Portaled controls and canvas shortcuts need to agree on the current input method. */
export function useStudioInput() {
  useEffect(() => {
    const root = document.documentElement;
    function keyboard() {
      root.dataset.studioInput = 'keyboard';
    }
    function pointer() {
      if (root.dataset.studioInput !== 'pointer') {
        root.dataset.studioInput = 'pointer';
      }
    }
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('pointermove', pointer, true);
    document.addEventListener('drop', pointer, true);
    return () => {
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('pointermove', pointer, true);
      document.removeEventListener('drop', pointer, true);
      delete root.dataset.studioInput;
    };
  }, []);
}

/** Apply the same opt-in to imperative animations as to CSS transitions. */
export function canAnimate() {
  return (
    document.documentElement.dataset.studioInput === 'pointer' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

type CanvasMode = 'edit' | 'sizes' | 'compare';

// Measure only on an explicit mode change. Zoom, pan and artwork edits remain one-to-one.
export function useCanvasModes(viewport: RefObject<HTMLDivElement | null>) {
  const [mode, setMode] = useState<CanvasMode>('edit');
  const origin = useRef<DOMRect | undefined>(undefined);
  const motion = useRef<Animation | undefined>(undefined);
  const stopMotion = useCallback(() => {
    motion.current?.cancel();
    motion.current = undefined;
  }, []);

  function switchMode(next: CanvasMode) {
    const from = viewport.current?.querySelector<HTMLElement>(ArtworkSelector);
    origin.current = canAnimate() ? from?.getBoundingClientRect() : undefined;
    stopMotion();
    setMode(next);
  }

  useLayoutEffect(() => {
    const before = origin.current;
    origin.current = undefined;
    const artwork = viewport.current?.querySelector<HTMLElement>(ArtworkSelector);
    if (!before?.width || !artwork) {
      return;
    }
    const after = artwork.getBoundingClientRect();
    if (!after.width) {
      return;
    }
    const dx = before.left - after.left + (before.width - after.width) / 2;
    const dy = before.top - after.top + (before.height - after.height) / 2;
    // Compose with the artboard's own centering transform and start at its previous screen bounds.
    motion.current = artwork.animate(
      [{ transform: `translate(${dx}px, ${dy}px) scale(${before.width / after.width})` }, { transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', composite: 'add' },
    );
    return stopMotion;
  }, [mode, stopMotion, viewport]);
  return { comparing: mode === 'compare', showSizes: mode === 'sizes', switchMode, stopMotion };
}

const ArtworkSelector = '[data-artwork]:not([hidden]),[aria-pressed="true"] > [data-preview-clip]';
