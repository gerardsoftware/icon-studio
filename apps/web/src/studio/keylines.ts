// Positions are fractions of the editable frame. The overlay and snap targets use the same coordinates.
export interface Keylines {
  readonly x: ReadonlyArray<number>;
  readonly y: ReadonlyArray<number>;
  readonly radii: ReadonlyArray<number>;
  readonly diagonals: boolean;
  readonly frame: number;
}

export const PresetNames = ['Basic', 'Apple', 'Android', 'PWA', 'Favicon', 'Custom'] as const;
export type KeylinePreset = (typeof PresetNames)[number];

function divisions(count: number) {
  return Array.from({ length: count - 1 }, (_, index) => (index + 1) / count);
}

function grid(count: number, radii: ReadonlyArray<number> = [], diagonals = false): Keylines {
  const lines = divisions(count);
  return { x: lines, y: lines, radii, diagonals, frame: 1 };
}

const Presets = {
  Basic: grid(2, [], true),
  // Apple Design Resources, App Icon Template.ai, 1024 pt square construction grid.
  Apple: grid(8, [410 / 1024, 256 / 1024, 102 / 1024], true),
  // 18 dp per division. The central four divisions cover the 72 dp launcher viewport.
  Android: grid(6, [33 / 108]),
  PWA: grid(2, [0.4]),
  Favicon: grid(16),
};

function margins(percent: number) {
  return percent ? [percent / 100, 0.5, 1 - percent / 100] : [0.5];
}

export function getKeylines(preset: KeylinePreset, horizontal = 0, vertical = 0, androidFrame = 1): Keylines {
  if (preset === 'Custom') {
    return { x: margins(horizontal), y: margins(vertical), radii: [], diagonals: false, frame: 1 };
  }
  if (preset === 'Android' && androidFrame !== 1) {
    // Mono displays a launcher crop. Map the full 108 dp layer into editable coordinates.
    const project = (position: number) => 0.5 + (position - 0.5) * androidFrame;
    const lines = Presets.Android.x.map(project);
    return {
      x: lines,
      y: lines,
      radii: Presets.Android.radii.map((r) => r * androidFrame),
      frame: androidFrame,
      diagonals: false,
    };
  }
  return Presets[preset];
}
