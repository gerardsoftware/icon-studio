import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { Dispatch, PointerEvent as ReactPointerEvent } from 'react';
import type { VectorNetwork } from '@open-pencil/scene-graph';
import type { Vector } from '@open-pencil/scene-graph/primitives';
import { vectorNetworkToSVGPaths } from '@open-pencil/scene-graph/vector-network';
import { cn } from '#lib/utils';
import { CanvasPoints } from '#studio/canvas-geometry';
import {
  beginPointEdit,
  matchesScene,
  moveHandle,
  placeNetwork,
  readPathModel,
  readSceneNetwork,
  toPathDelta,
} from '#studio/pencil-points';
import type { PathHandle, PathModel } from '#studio/pencil-points';
import type { PencilScene } from '#studio/pencil-scene';
import type { StudioAction, StudioState } from '#studio/state';

export { canEditPoints } from '#studio/pencil-points';

export interface PencilPointsProps {
  readonly scene: PencilScene;
  readonly index: number;
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly onPreview: (recipe: StudioState['config']['recipe'] | undefined) => void;
  readonly onClose: () => void;
}

interface Drag {
  readonly edit: NonNullable<ReturnType<typeof beginPointEdit>>;
  readonly pointerId: number;
  readonly handle: PathHandle;
  readonly start: Vector;
  readonly model: PathModel;
}

interface Preview {
  readonly model: PathModel;
  readonly world: VectorNetwork;
}

/**
 * The points of a native path layer, drawn over the artboard where OpenPencil places them. Dragging a point or a
 * curve handle previews the path live and commits one undoable edit when the pointer is released.
 */
export function PencilPoints({ scene, index, state, dispatch, onPreview, onClose }: PencilPointsProps) {
  const layer = state.config.recipe.layers?.[index];
  const model = useMemo(() => readPathModel(layer, state.files), [layer, state.files]);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const close = useEffectEvent(onClose);

  const reset = useEffectEvent(() => {
    dragRef.current?.edit.cancel();
    dragRef.current = null;
    onPreview(undefined);
  });
  useEffect(() => () => reset(), [scene, index, model]);

  // Check that the imported path and its editable representation agree.
  // Leave point editing rather than move points that are not where the layer appears.
  useEffect(() => {
    const world = model && readSceneNetwork(scene, index);
    if (!model || !world || !matchesScene(model, world)) {
      close();
    }
  }, [scene, index, model]);

  if (!model) {
    return null;
  }
  const world = preview?.model === model ? preview.world : placeNetwork(model.placement, model.network);
  const outline = vectorNetworkToSVGPaths(world, 2).join('');
  const vertex = selected !== null && selected < world.vertices.length ? selected : null;
  const tangents = vertex === null ? [] : listTangents(world, vertex);

  function toArtboard(event: ReactPointerEvent): Vector | undefined {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) {
      return undefined;
    }
    return {
      x: ((event.clientX - rect.left) / rect.width) * CanvasPoints,
      y: ((event.clientY - rect.top) / rect.height) * CanvasPoints,
    };
  }

  function dragged(event: ReactPointerEvent, drag: Drag) {
    const point = toArtboard(event);
    const delta = point && toPathDelta(drag.model.placement, { x: point.x - drag.start.x, y: point.y - drag.start.y });
    return delta && drag.edit.update(moveHandle(drag.model.network, drag.handle, delta));
  }

  function onPointerDown(event: ReactPointerEvent<HTMLElement>, handle: PathHandle) {
    // The canvas leaves point editing on any other press.
    event.stopPropagation();
    if (event.button !== 0 || !model || dragRef.current) {
      return;
    }
    const start = toArtboard(event);
    const edit = beginPointEdit(scene, index, model, state.files);
    if (!start || !edit) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { edit, pointerId: event.pointerId, handle, start, model };
    if (handle.kind === 'vertex') {
      setSelected(handle.vertex);
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) {
      return;
    }
    const next = dragged(event, drag);
    if (next) {
      setPreview({ model: drag.model, world: next.world });
      onPreview(scene.project(state.config.recipe));
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLElement>) {
    event.stopPropagation();
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    const next = dragged(event, drag);
    // The edit replaces the layer, so its new model takes over from the preview in the same render.
    setPreview(null);
    const d = next?.d;
    drag.edit.cancel();
    onPreview(undefined);
    if (d !== undefined && d !== drag.model.shape.d) {
      dispatch({ type: 'edit-path', index, d });
    }
  }

  function onCancel(event: ReactPointerEvent<HTMLElement>) {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current.edit.cancel();
      dragRef.current = null;
      onPreview(undefined);
      setPreview(null);
    }
  }

  function handleProps(handle: PathHandle, point: Vector, label: string) {
    return {
      role: 'button',
      'aria-label': label,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => onPointerDown(event, handle),
      onPointerMove,
      onPointerUp,
      onPointerCancel: onCancel,
      onLostPointerCapture: onCancel,
      onClick: stop,
      onDoubleClick: stop,
      style: { left: `${(point.x / CanvasPoints) * 100}%`, top: `${(point.y / CanvasPoints) * 100}%` },
    } as const;
  }

  return (
    <div ref={overlayRef} className="pointer-events-none absolute inset-0 size-full">
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${CanvasPoints} ${CanvasPoints}`}
        preserveAspectRatio="none"
        className="absolute inset-0 size-full overflow-visible"
      >
        <path d={outline} className="fill-none stroke-brand" vectorEffect="non-scaling-stroke" />
        {tangents.map(({ key, from, to }) => (
          <line
            key={key}
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            className="stroke-brand/70"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      {tangents.map(({ key, handle, to }) => (
        <div
          key={key}
          {...handleProps(handle, to, 'Curve handle')}
          className={cn(Handle, 'size-2 cursor-grab rounded-full active:cursor-grabbing')}
        />
      ))}
      {world.vertices.map((point, i) => (
        <div
          key={i}
          {...handleProps({ kind: 'vertex', vertex: i }, point, `Point ${i + 1}`)}
          aria-pressed={i === vertex}
          className={cn(Handle, 'size-2.5 cursor-move rounded-[2px]', i === vertex ? 'bg-brand' : 'bg-white')}
        />
      ))}
    </div>
  );
}

const Handle =
  'pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 touch-none border-[1.5px] border-brand shadow-xs';

function stop(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

/** The curve handles at a vertex, in artboard points. A straight segment has none. */
function listTangents(world: VectorNetwork, vertex: number) {
  const origin = world.vertices[vertex];
  if (!origin) {
    return [];
  }
  return world.segments.flatMap((segment, i) => {
    const ends = [
      { end: 'start', at: segment.start, tangent: segment.tangentStart },
      { end: 'end', at: segment.end, tangent: segment.tangentEnd },
    ] as const;
    return ends.flatMap(({ end, at, tangent }) =>
      at === vertex && (tangent.x !== 0 || tangent.y !== 0)
        ? [
            {
              key: `${i}-${end}`,
              handle: { kind: 'tangent', segment: i, end } as const,
              from: origin,
              to: { x: origin.x + tangent.x, y: origin.y + tangent.y },
            },
          ]
        : [],
    );
  });
}
