// Node image operations over sharp: the packagers' resampling as standalone effects, and the contact sheet.

import { Effect } from 'effect';
import sharp from 'sharp';

import { createImageOps } from '#image-engine';
import { PackageError } from '#errors';
import { getSquirclePath } from '#recipe/svg';
import { Lanczos, SharpImageEngine, circleShape, maskWithShape } from './sharp-engine.ts';

const SharpOps = createImageOps(SharpImageEngine);

/** Reduces a square master to `targetSize` with Lanczos3. Never upscales: a smaller master is an error. */
export const downsamplePng = SharpOps.downsamplePng;

/** Rasterizes vector artwork at a multiple of `size`, then reduces it with Lanczos3 to `size` × `size`. */
export const renderSvgToPng = SharpOps.renderSvgToPng;

/** Clips a square image to an antialiased circle, as Android launchers expect of `ic_launcher_round.png`. */
export const applyCircleMask = SharpOps.applyCircleMask;

/** The four masters a contact sheet previews, each a square PNG of at least 512px. */
export interface ContactSheetInput {
  readonly title?: string;
  /** The icon shown on the 16..512px light and dark size panels. */
  readonly squircle: Uint8Array;
  /** The Apple squircle platform tile (defaults to `squircle`). */
  readonly appleSquircle?: Uint8Array;
  /** Full-bleed opaque square, as iOS and legacy launchers receive it. */
  readonly square: Uint8Array;
  /** Full-bleed square with the foreground inside the PWA maskable safe circle. */
  readonly maskable: Uint8Array;
  /** Full-bleed square with the foreground inside the Android adaptive 66/108 dp safe zone. */
  readonly adaptive: Uint8Array;
}

/** Sizes shown on the light and dark panels. */
export const ContactSheetSizes = [16, 32, 48, 192, 512] as const;
const LightPanel = '#F5F5F7';
const DarkPanel = '#1C1C1E';
const SheetWidth = 1280;
const Margin = 40;
const PanelTop = 100;
const PanelHeight = 620;
const PanelGap = 20;
const SizeGap = 56;
const TileSize = 240;
const TileGap = 40;
const TileColumns = 4;
const TileRowHeight = TileSize + 56;
// Android shows the middle 72 dp of the 108 dp adaptive layers; its 66 dp safe zone is a circle inside them.
const AdaptiveViewport = 72 / 108;
const AdaptiveSafeRadius = 33 / 72;
// The PWA maskable safe zone is a circle with a radius of 40% of the icon.
const MaskableSafeRadius = 0.4;

/** Builds a PNG sheet of the icon at real sizes on light and dark backgrounds, plus each platform's mask. */
export const composeContactSheet = Effect.fn('composeContactSheet')(function* (
  input: ContactSheetInput,
): Effect.fn.Return<Uint8Array, PackageError> {
  const resize = (png: Uint8Array, size: number) =>
    tryImage(`Cannot resize to ${size}px`, () => sharp(png).resize(size, size, Lanczos).png().toBuffer());
  const shaped = (png: Uint8Array, shape: string) =>
    Effect.flatMap(resize(png, TileSize), (tile) =>
      tryImage('Cannot mask a preview', () => maskWithShape(tile, TileSize, shape)),
    );
  const adaptive = yield* tryImage('Cannot crop the adaptive preview', async () => {
    const { width } = await sharp(input.adaptive).metadata();
    const viewport = Math.round(width * AdaptiveViewport);
    const offset = Math.round((width - viewport) / 2);
    return sharp(input.adaptive)
      .extract({ left: offset, top: offset, width: viewport, height: viewport })
      .png()
      .toBuffer();
  });

  const sizesTop = PanelTop + 60;
  const sizeLayers = yield* Effect.forEach(ContactSheetSizes, (size, index) =>
    Effect.map(resize(input.squircle, size), (png) => {
      const left = Margin * 2 + ContactSheetSizes.slice(0, index).reduce((sum, s) => sum + s + SizeGap, 0);
      const top = sizesTop + (ContactSheetSizes.at(-1) ?? size) - size;
      return [
        { input: png, left, top },
        { input: png, left, top: top + PanelHeight + PanelGap },
      ];
    }),
  );
  const sizeLabels = ContactSheetSizes.map((size, index) => {
    const left = Margin * 2 + ContactSheetSizes.slice(0, index).reduce((sum, s) => sum + s + SizeGap, 0);
    const y = sizesTop + (ContactSheetSizes.at(-1) ?? size) + 32;
    return [
      label(left, y, `${size}px`, '#3A3A3C', 16),
      label(left, y + PanelHeight + PanelGap, `${size}px`, '#D1D1D6', 16),
    ].join('');
  }).join('');

  const tiles = [
    { name: 'Apple squircle', image: yield* resize(input.appleSquircle ?? input.squircle, TileSize), guide: '' },
    { name: 'Unmasked square', image: yield* resize(input.square, TileSize), guide: '' },
    {
      name: 'PWA maskable',
      image: yield* shaped(input.maskable, circleShape(TileSize)),
      guide: dashedCircle(TileSize * MaskableSafeRadius),
    },
    {
      name: 'Android circle',
      image: yield* shaped(adaptive, circleShape(TileSize)),
      guide: dashedCircle(TileSize * AdaptiveSafeRadius),
    },
    {
      name: 'Android rounded square',
      image: yield* shaped(adaptive, roundedSquareShape(TileSize)),
      guide: dashedCircle(TileSize * AdaptiveSafeRadius),
    },
    {
      name: 'Android squircle',
      image: yield* shaped(adaptive, `<path d="${getSquirclePath(TileSize)}"/>`),
      guide: dashedCircle(TileSize * AdaptiveSafeRadius),
    },
    {
      name: 'Android teardrop',
      image: yield* shaped(adaptive, teardropShape(TileSize)),
      guide: dashedCircle(TileSize * AdaptiveSafeRadius),
    },
  ];
  const masksTop = PanelTop + 2 * PanelHeight + PanelGap + 80;
  const tileLayout = tiles.map((tile, index) => ({
    ...tile,
    left: Margin + TileGap + (index % TileColumns) * (TileSize + TileGap),
    top: masksTop + Math.floor(index / TileColumns) * TileRowHeight,
  }));
  const height = masksTop + Math.ceil(tiles.length / TileColumns) * TileRowHeight + Margin;

  const backdrop = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SheetWidth}" height="${height}" viewBox="0 0 ${SheetWidth} ${height}" font-family="-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif">`,
    `<rect width="${SheetWidth}" height="${height}" fill="#FFFFFF"/>`,
    label(Margin, 64, escapeText(input.title ?? 'Icon contact sheet'), '#1C1C1E', 28, 600),
    `<rect x="${Margin}" y="${PanelTop}" width="${SheetWidth - 2 * Margin}" height="${PanelHeight}" rx="24" fill="${LightPanel}"/>`,
    `<rect x="${Margin}" y="${PanelTop + PanelHeight + PanelGap}" width="${SheetWidth - 2 * Margin}" height="${PanelHeight}" rx="24" fill="${DarkPanel}"/>`,
    label(Margin * 2, PanelTop + 40, `Light ${LightPanel}`, '#6E6E73', 16),
    label(Margin * 2, PanelTop + PanelHeight + PanelGap + 40, `Dark ${DarkPanel}`, '#AEAEB2', 16),
    sizeLabels,
    label(Margin, masksTop - 24, 'Platform masks', '#1C1C1E', 22, 600),
    ...tileLayout.map((tile) =>
      [
        `<rect x="${tile.left - 8}" y="${tile.top - 8}" width="${TileSize + 16}" height="${TileSize + 16}" rx="16" fill="${LightPanel}"/>`,
        label(tile.left, tile.top + TileSize + 36, tile.name, '#3A3A3C', 15),
      ].join(''),
    ),
    '</svg>',
  ].join('');
  const guides = tileLayout.flatMap((tile) =>
    tile.guide === '' ? [] : [{ input: Buffer.from(guideSvg(tile.guide)), left: tile.left, top: tile.top }],
  );

  return yield* tryImage(
    'Cannot compose the contact sheet',
    async () =>
      new Uint8Array(
        await sharp(Buffer.from(backdrop))
          .composite([
            ...sizeLayers.flat(),
            ...tileLayout.map((tile) => ({ input: Buffer.from(tile.image), left: tile.left, top: tile.top })),
            ...guides,
          ])
          .png()
          .toBuffer(),
      ),
  );
});

// Android's rounded-square mask has corners of about 18% of the icon.
const RoundedSquareRadius = 0.18;

function roundedSquareShape(size: number) {
  const radius = size * RoundedSquareRadius;
  return `<rect width="${size}" height="${size}" rx="${radius}" ry="${radius}"/>`;
}

/** A circle whose bottom-right quarter is a rounded square corner. */
function teardropShape(size: number) {
  const half = size / 2;
  const corner = size * 0.15;
  return `<path d="M${half} 0A${half} ${half} 0 0 1 ${size} ${half}L${size} ${size - corner}A${corner} ${corner} 0 0 1 ${size - corner} ${size}L${half} ${size}A${half} ${half} 0 0 1 0 ${half}A${half} ${half} 0 0 1 ${half} 0Z"/>`;
}

function dashedCircle(radius: number) {
  const center = TileSize / 2;
  return `<circle cx="${center}" cy="${center}" r="${radius}" fill="none" stroke="#FF375F" stroke-width="2" stroke-dasharray="6 5"/>`;
}

function guideSvg(markup: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${TileSize}" height="${TileSize}" viewBox="0 0 ${TileSize} ${TileSize}">${markup}</svg>`;
}

function label(x: number, y: number, text: string, color: string, size: number, weight = 400) {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}">${text}</text>`;
}

function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function tryImage<A>(message: string, run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new PackageError({
        target: 'image',
        message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });
}
