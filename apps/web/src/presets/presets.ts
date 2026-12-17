// Starter recipes for the studio. Glass Layers and Minimal mirror `examples/`; the rest are single-shape starters.

import { shapeSvg } from '@icon-studio/core/browser';
import type { IconConfigV1, Shape } from '@icon-studio/core/browser';

export interface Preset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** Whether `icon.json` was written as a wrapper (`schemaVersion: 1`) or a bare native recipe. */
  readonly format: 'wrapped' | 'native';
  readonly config: IconConfigV1;
  /** Files the recipe references, keyed by path relative to `icon.json`. */
  readonly files: Readonly<Record<string, string>>;
}

const DropPath = 'M512 176 C512 176 768 456 768 616 A256 256 0 0 1 256 616 C256 456 512 176 512 176 Z';

const DropSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <path fill="#FFFFFF" d="${DropPath}"/>
</svg>
`;

const GlassLayers: Preset = {
  id: 'glass-layers',
  label: 'Glass Layers',
  description: 'Two glass layers with dedicated assets and target overrides.',
  format: 'wrapped',
  config: {
    schemaVersion: 1,
    recipe: {
      name: 'Glass Layers',
      appearance: 'default',
      background: { colors: ['#16A085', '#0B4F6C'] },
      layers: [
        {
          name: 'Accent',
          src: 'accent.svg',
          opacity: 90,
          liquidGlass: {
            enabled: true,
            specular: 'inside',
            specularIntensity: 70,
            refraction: { enabled: true },
            blur: { enabled: true, value: 40 },
            translucency: { enabled: true, value: 55 },
            shadow: { enabled: true, value: 40 },
          },
        },
        {
          name: 'Symbol',
          src: 'symbol.svg',
          liquidGlass: {
            enabled: true,
            specular: true,
            specularIntensity: 60,
            refraction: { enabled: true },
            blur: { enabled: true, value: 25 },
            translucency: { enabled: true, value: 30 },
            shadow: { enabled: true, value: 60 },
          },
        },
      ],
    },
    assets: {
      foregroundLayer: 'Symbol',
    },
    targets: {
      pwa: { padding: 6 },
      windows: { enclosure: 'square' },
    },
  },
  files: {
    'accent.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <circle cx="700" cy="300" r="120" fill="#FFD166"/>
</svg>
`,
    'symbol.svg': DropSvg,
  },
};

const Minimal: Preset = {
  id: 'minimal',
  label: 'Minimal',
  description: 'A native recipe with one glass star.',
  format: 'native',
  config: {
    schemaVersion: 1,
    recipe: {
      name: 'Minimal',
      background: { colors: ['#4F8EF7', '#2346B8'] },
      layers: [
        {
          name: 'Symbol',
          src: 'symbol.svg',
          layout: { scale: 100 },
          liquidGlass: {
            enabled: true,
            specular: true,
            specularIntensity: 35,
            shadow: { enabled: true, value: 20 },
          },
        },
      ],
    },
  },
  files: {
    'symbol.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <path fill="#FFFFFF" d="M512 192 L604 420 L848 432 L656 586 L722 824 L512 690 L302 824 L368 586 L176 432 L420 420 Z" stroke="#FFFFFF" stroke-width="40" stroke-linejoin="round"/>
</svg>
`,
  },
};

/** Vector shapes that start a layer: drawn white on a 1024 canvas so fills and glass tint them. */
export const Shapes = {
  circle: { type: 'ellipse', width: 600, height: 600 },
  'rounded-square': { type: 'rectangle', width: 560, height: 560, radius: 140 },
  spark: {
    type: 'path',
    d: 'M512 160 C540 400 624 484 864 512 C624 540 540 624 512 864 C484 624 400 540 160 512 C400 484 484 400 512 160 Z',
  },
} as const satisfies Record<string, Shape>;
export const ShapeSvgs = {
  circle: shapeSvg(Shapes.circle),
  'rounded-square': shapeSvg(Shapes['rounded-square']),
  spark: shapeSvg(Shapes.spark),
};

export type ShapeKind = keyof typeof ShapeSvgs;

export const ShapeLabels: Readonly<Record<ShapeKind, string>> = {
  circle: 'Circle',
  'rounded-square': 'Rounded Square',
  spark: 'Star / Spark',
};

function createShapePreset(
  kind: ShapeKind,
  options: { readonly colors: readonly [string, string]; readonly fill: string },
): Preset {
  const label = ShapeLabels[kind];
  return {
    id: kind,
    label,
    description: `A ${label.toLowerCase()} starter on a gradient plate.`,
    format: 'wrapped',
    config: {
      schemaVersion: 1,
      recipe: {
        name: label,
        background: { colors: options.colors },
        layers: [
          {
            name: label,
            src: `${kind}.svg`,
            artwork: { shape: Shapes[kind] },
            liquidGlass: {
              enabled: true,
              specular: true,
              specularIntensity: 50,
              refraction: { enabled: true },
              translucency: { enabled: true, value: 30 },
              shadow: { enabled: true, value: 40 },
            },
          },
        ],
      },
      assets: { foregroundLayer: label },
    },
    files: { [`${kind}.svg`]: ShapeSvgs[kind].replace('#FFFFFF', options.fill) },
  };
}

export const DefaultPreset: Preset = {
  id: 'blank',
  label: 'Blank',
  description: 'An empty icon with a solid background.',
  format: 'wrapped',
  config: {
    schemaVersion: 1,
    recipe: { name: 'App Icon', background: { colors: ['#315BDB', '#315BDB'] }, layers: [] },
    androidThemed: 'off',
  },
  files: {},
};

export const Presets: ReadonlyArray<Preset> = [
  DefaultPreset,
  GlassLayers,
  Minimal,
  createShapePreset('circle', { colors: ['#FF8A5B', '#C2185B'], fill: '#FFFFFF' }),
  createShapePreset('rounded-square', { colors: ['#7F7FD5', '#3A1C71'], fill: '#F4F1FF' }),
  createShapePreset('spark', { colors: ['#232526', '#0F2027'], fill: '#FFD166' }),
];

export function getPreset(id: string): Preset | undefined {
  return Presets.find((preset) => preset.id === id);
}
