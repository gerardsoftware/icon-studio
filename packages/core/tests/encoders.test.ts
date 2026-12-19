import {
  IcnsChunkSizes,
  decodeIco,
  decodeIcns,
  downsamplePng,
  encodeIco,
  encodeIcns,
  inspectPng,
  readPngSize,
  renderSvgToPng,
} from '@icon-studio/core';
import type { IcnsChunkType } from '@icon-studio/core';
import { Effect } from 'effect';
import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

import { runFailure } from './helpers.ts';

/** A square PNG: a translucent-cornered red disc, so alpha policies are observable. */
async function discPng(size: number) {
  const radius = size / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${radius}" cy="${radius}" r="${radius * 0.8}" fill="#ff0000"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

async function alphaAt(png: Uint8Array, x: number, y: number): Promise<number> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * 4 + 3] ?? 0;
}

describe('ico', () => {
  it('round-trips every size, storing 256 as 0 in the directory', async () => {
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    const entries = await Promise.all(sizes.map(async (size) => ({ size, png: await discPng(size) })));
    const ico = await Effect.runPromise(encodeIco(entries));

    const decoded = await Effect.runPromise(decodeIco(ico));
    expect(decoded.map((entry) => entry.width)).toEqual(sizes);
    expect(decoded.every((entry) => entry.width === entry.height && entry.bitCount === 32)).toBe(true);
    const view = new DataView(ico.buffer, ico.byteOffset, ico.byteLength);
    const lastEntry = 6 + 16 * (sizes.length - 1);
    expect([view.getUint8(lastEntry), view.getUint8(lastEntry + 1)]).toEqual([0, 0]);
    expect(decoded.map((entry) => ico.subarray(entry.offset, entry.offset + entry.byteLength))).toEqual(
      entries.map((entry) => entry.png),
    );
  });

  it('rejects a PNG whose pixels do not match the declared size', async () => {
    const error = await runFailure(encodeIco([{ size: 32, png: await discPng(16) }]));
    expect(error.message).toMatch(/16/);
  });

  it('detects a truncated file and a corrupt payload', async () => {
    const ico = await Effect.runPromise(encodeIco([{ size: 16, png: await discPng(16) }]));
    expect((await runFailure(decodeIco(ico.subarray(0, ico.length - 10))))._tag).toBe('PackageError');

    const corrupt = Uint8Array.from(ico);
    const offset = new DataView(corrupt.buffer).getUint32(6 + 12, true);
    corrupt[offset + 1] = 0;
    expect((await runFailure(decodeIco(corrupt)))._tag).toBe('PackageError');
  });
});

describe('icns', () => {
  it('round-trips every chunk type with its PNG size', async () => {
    const types = Object.keys(IcnsChunkSizes).filter((type): type is IcnsChunkType =>
      Object.hasOwn(IcnsChunkSizes, type),
    );
    const entries = await Promise.all(
      types.map(async (type) => ({ type, size: IcnsChunkSizes[type], png: await discPng(IcnsChunkSizes[type]) })),
    );
    const icns = await Effect.runPromise(encodeIcns(entries));

    expect(new TextDecoder().decode(icns.subarray(0, 4))).toBe('icns');
    expect(new DataView(icns.buffer, icns.byteOffset).getUint32(4)).toBe(icns.length);
    const decoded = await Effect.runPromise(decodeIcns(icns));
    expect(decoded.map((entry) => [entry.type, entry.width])).toEqual(
      types.map((type) => [type, IcnsChunkSizes[type]]),
    );
  });

  it('rejects a chunk whose PNG is the wrong size', async () => {
    const error = await runFailure(encodeIcns([{ type: 'ic07', size: 128, png: await discPng(64) }]));
    expect(error.message).toMatch(/64/);
  });

  it('detects a bad magic, a wrong total length and an unknown chunk type', async () => {
    const icns = await Effect.runPromise(encodeIcns([{ type: 'icp4', size: 16, png: await discPng(16) }]));

    const badMagic = Uint8Array.from(icns);
    badMagic[0] = 0x78;
    expect((await runFailure(decodeIcns(badMagic)))._tag).toBe('PackageError');

    expect((await runFailure(decodeIcns(icns.subarray(0, icns.length - 1))))._tag).toBe('PackageError');

    const unknownType = Uint8Array.from(icns);
    unknownType.set(new TextEncoder().encode('zzzz'), 8);
    expect((await runFailure(decodeIcns(unknownType))).message).toMatch(/zzzz/);
  });
});

describe('downsamplePng', () => {
  it('refuses to upscale', async () => {
    const error = await runFailure(downsamplePng(await discPng(64), 128, { alpha: 'preserve' }));
    expect(error.message).toMatch(/upscale/);
  });

  it('keeps transparency with preserve and removes it with opaque', async () => {
    const master = await discPng(256);
    const preserved = await Effect.runPromise(
      Effect.flatMap(downsamplePng(master, 32, { alpha: 'preserve' }), inspectPng),
    );
    expect(preserved).toMatchObject({ width: 32, height: 32, hasAlpha: true, isOpaque: false });
    expect(preserved.cornerAlpha).toEqual([0, 0, 0, 0]);

    const opaquePng = await Effect.runPromise(downsamplePng(master, 32, { alpha: 'opaque' }));
    const opaque = await Effect.runPromise(inspectPng(opaquePng));
    expect(opaque).toMatchObject({ width: 32, height: 32, hasAlpha: false, isOpaque: true });
    expect(readPngSize(opaquePng)).toEqual({ width: 32, height: 32 });
  });

  it('insets artwork on a transparent canvas', async () => {
    const square = new Uint8Array(
      await sharp({ create: { width: 1024, height: 1024, channels: 4, background: '#00ff00ff' } })
        .png()
        .toBuffer(),
    );
    const inset = await Effect.runPromise(
      Effect.flatMap(downsamplePng(square, 512, { alpha: 'preserve', insetScale: 824 / 1024 }), inspectPng),
    );
    expect(inset).toMatchObject({ width: 512, isOpaque: false });
    expect(inset.cornerAlpha).toEqual([0, 0, 0, 0]);
  });

  it('blends the inset shadow behind translucent artwork before packing the canvas', async () => {
    const master = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ff000080' } })
      .png()
      .toBuffer();
    const png = await Effect.runPromise(
      downsamplePng(master, 64, { alpha: 'preserve', insetScale: 0.5, dropShadow: true }),
    );
    const rgba = await sharp(png).raw().toBuffer();
    const center = (32 * 64 + 32) * 4;
    // Black at 30% of the artwork's alpha adds coverage without contributing red.
    expect([...rgba.subarray(center, center + 4)]).toEqual([222, 0, 0, 147]);
    expect(await alphaAt(png, 32, 48)).toBeGreaterThan(0);
    expect(await alphaAt(png, 0, 0)).toBe(0);
  });

  it('center-crops oversized rasterized SVGs when scale exceeds 1', async () => {
    // At scale 1 a 50%-wide centered square spans [25%, 75%] (pixels 27..81 in a 108px canvas);
    // at scale 1.2 it expands symmetrically to [20%, 80%] (pixels 22..86), lighting up x=23 and x=84.
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="25" y="25" width="50" height="50" fill="#ffffff"/></svg>';
    const unscaled = await Effect.runPromise(renderSvgToPng(svg, 108, { alpha: 'preserve', scale: 1 }));
    const scaled = await Effect.runPromise(renderSvgToPng(svg, 108, { alpha: 'preserve', scale: 1.2 }));

    expect(await Effect.runPromise(inspectPng(scaled))).toMatchObject({ width: 108, height: 108, hasAlpha: true });
    expect(await alphaAt(unscaled, 23, 54)).toBe(0);
    expect(await alphaAt(unscaled, 84, 54)).toBe(0);
    expect(await alphaAt(scaled, 23, 54)).toBe(255);
    expect(await alphaAt(scaled, 84, 54)).toBe(255);
    expect(await alphaAt(scaled, 0, 0)).toBe(0);
  });
});
