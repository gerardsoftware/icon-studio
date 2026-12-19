// Snapping a box to straight lines with OpenPencil's smart-guide matcher. Every target the canvas snaps to (an
// artboard edge, a sibling's edge or center, a ruler, a keyline) is a line, so each becomes a layer of no size at
// that position: its edges and center all sit on the line, and OpenPencil matches the box's edges and center to it.

import { createDefaultNode } from '@open-pencil/scene-graph/node-defaults';
import type { Rect } from '@open-pencil/scene-graph/primitives';
import { computeSnap } from '@open-pencil/scene-graph/snap';

export type LineAxis = 'x' | 'y';

/** The shift that puts the box's nearest edge or center on a line, and the line it lands on. */
export interface LineSnap {
  readonly shift: number;
  readonly position: number;
}

// Reuse the zero-size targets across pointer moves. A scene node has many style fields
// that don't change when its guide moves.
const LineNodes: Array<ReturnType<typeof createDefaultNode>> = [];

/**
 * The nearest contact between `bounds`' edges or center on `axis` and `positions`, within `threshold`, or
 * `null`. `bounds` of no size snaps a single point, as placing a ruler guide does.
 */
export function snapToLines(
  bounds: Rect,
  axis: LineAxis,
  positions: ReadonlyArray<number>,
  threshold: number,
): LineSnap | null {
  if (!positions.length) {
    return null;
  }
  const lines = positions.map((position, index) => {
    const line = (LineNodes[index] ??= createDefaultNode(() => `snap-line:${index}`, 'RECTANGLE', {
      width: 0,
      height: 0,
    }));
    line.x = axis === 'x' ? position : 0;
    line.y = axis === 'y' ? position : 0;
    return line;
  });
  // OpenPencil uses a strict comparison. Include the boundary of the editor's six-pixel tolerance.
  const result = computeSnap(new Set(), bounds, lines, threshold + Number.EPSILON);
  const guide = result.guides.find((candidate) => candidate.axis === axis);
  if (!guide) {
    return null;
  }
  return { shift: axis === 'x' ? result.dx : result.dy, position: guide.position };
}
