import { describe, expect, it } from 'vite-plus/test';

import { snapToLines } from '#studio/snap-lines';

// Left 0.3, center 0.4, right 0.5 across; top 0.1, bottom 0.3 down.
const box = { x: 0.3, y: 0.1, width: 0.2, height: 0.2 };

describe('snapToLines', () => {
  it('lands the nearest edge or center on a line, on the requested axis only', () => {
    expect(snapToLines(box, 'x', [0.41], 0.02)).toEqual({ shift: expect.closeTo(0.01), position: 0.41 });
    expect(snapToLines(box, 'x', [0.29, 0.515], 0.02)).toEqual({ shift: expect.closeTo(-0.01), position: 0.29 });
    expect(snapToLines(box, 'y', [0.305], 0.02)).toEqual({ shift: expect.closeTo(0.005), position: 0.305 });
    expect(snapToLines(box, 'y', [0.41], 0.02)).toBeNull();
  });

  it('ignores lines past the threshold and an empty set of lines', () => {
    expect(snapToLines(box, 'x', [0.5625], 0.0625)?.position).toBe(0.5625);
    expect(snapToLines(box, 'x', [0.6], 0.05)).toBeNull();
    expect(snapToLines(box, 'x', [], 0.05)).toBeNull();
  });

  it('snaps a single point, as a ruler guide being placed', () => {
    const point = { x: 0.502, y: 0, width: 0, height: 0 };
    expect(snapToLines(point, 'x', [0, 0.5, 1], 0.01)).toEqual({ shift: expect.closeTo(-0.002), position: 0.5 });
  });
});
