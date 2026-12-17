import type { FillSpec } from '#recipe/schema';

export type LinearGradient = Extract<FillSpec, { type: 'gradient' }>;

/** CSS angles start upwards and increase clockwise. Project the square's corners onto the axis
 * so the first and last colors always reach the corners, even at oblique angles. */
export function gradientLine(angle = 180) {
  const radians = ((angle % 360) * Math.PI) / 180;
  const x = Math.sin(radians);
  const y = -Math.cos(radians);
  const span = Math.abs(x) + Math.abs(y);
  // Remove trigonometric noise at right angles, including at coincident hard stops.
  const dx = Number((x * span).toFixed(12));
  const dy = Number((y * span).toFixed(12));
  return {
    start: { x: (1 - dx) / 2, y: (1 - dy) / 2 },
    stop: { x: (1 + dx) / 2, y: (1 + dy) / 2 },
  };
}

export function verticalGradient([top, bottom]: readonly [string, string]): LinearGradient {
  return {
    type: 'gradient',
    stops: [
      { offset: 0, color: top },
      { offset: 1, color: bottom },
    ],
  };
}
