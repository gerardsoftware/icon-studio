// The browser entry: everything that runs without Node or sharp. Resolve a recipe from in-memory files, render
// it, and package every platform into a ZIP, in a window or a worker.

export * from './errors.ts';
export { configureSkia, loadSkia } from './renderer/skia.ts';
export { canImportVector, prepareVector } from './renderer/open-pencil.ts';

export {
  AllTargets,
  Appearances,
  BlendModes,
  EnclosurePolicies,
  GlassEffectDefaults,
  GlassEffectKeys,
  IconConfigV1Schema,
  IconOutputSchema,
  MaxLayers,
  MaxOutputs,
  NativeRecipeSchema,
  listLayerEntries,
} from './recipe/schema.ts';
export type {
  AppearanceMode,
  BackgroundSpec,
  BlendMode,
  EnclosurePolicy,
  FillSpec,
  GlassEffectKey,
  GlassSpec,
  GroupLayerSpec,
  IconAssets,
  IconConfigV1,
  IconOutput,
  ImageLayerSpec,
  LayerEntry,
  LayerOverride,
  LayerSpec,
  LayoutSpec,
  NativeRecipe,
  OutputSpec,
  ParsedRecipeDocument,
  TargetBackground,
  TargetName,
  TargetOverride,
} from './recipe/schema.ts';

export {
  CanvasSize,
  composeVectorFavicon,
  deriveMonochromeSvg,
  getBackgroundColors,
  ensureSvgDimensions,
  ensureSvgNamespace,
  getPlateColors,
  getSquirclePath,
  listSvgStyles,
  replaceSvgStyle,
  synthesizeBackgroundSvg,
  validateSvg,
} from './recipe/svg.ts';
export type { ComposedSvg, MonochromeOptions, MonochromeSvg, ValidatedSvg, ViewBox } from './recipe/svg.ts';

export {
  canonicalJson,
  deriveRenderVariant,
  exportNativeRecipe,
  stripArtwork,
  parseRecipeJson,
  resolveRecipe,
} from './recipe/resolve.ts';
export type {
  LayerAsset,
  RecipeSource,
  RenderVariant,
  ResolvedRecipe,
  SourceFile,
  VariantRequest,
} from './recipe/resolve.ts';
export { selectVariant, selectTargetDesign } from './recipe/variants.ts';
export { resolveRecipeFromMemory } from './recipe/memory.ts';
export type { MemoryRecipeOptions } from './recipe/memory.ts';
export { decodeDataUrl, digestSha256, encodeBase64 } from './recipe/encoding.ts';
export { readImageSize } from './recipe/image-size.ts';
export type { ImageSize } from './recipe/image-size.ts';

export {
  applyMonoLayers,
  getForegroundScale,
  isFallbackWarning,
  isTargetEnabled,
  planTarget,
  resolveTargetOverride,
} from './recipe/target.ts';
export type { ImageBox, PlanOptions, PlatePlan, TargetPlan } from './recipe/target.ts';

export { DefaultRenderer, createRendererSession, openRendererSession } from './renderer/session.ts';
export type { RenderedImage, RendererSession, RenderingOptions } from './renderer/session.ts';
export { exportAppleIconBundle } from './renderer/apple-icon.ts';
export type { AppleIconBundle, XcodeCompatibility } from './renderer/apple-icon.ts';
export {
  LiquidGlassRenderer,
  LiquidGlassSpecVersion,
  MinRenderSize,
  createIconPreviewRenderer,
  renderIconPng,
  renderIconSurface,
} from './renderer/icon-renderer.ts';
export { createPreviewRenderer } from './renderer/renderer.ts';
export type { IconRenderer, IconRenderOptions, PreviewRenderer, RendererInfo } from './renderer/renderer.ts';

export { encodeIco, decodeIco } from './packaging/ico.ts';
export type { IcoEntry, IcoEntryInfo } from './packaging/ico.ts';
export { IcnsChunkSizes, decodeIcns, encodeIcns } from './packaging/icns.ts';
export type { IcnsChunkType, IcnsEntry, IcnsEntryInfo } from './packaging/icns.ts';
export { decodePng, encodePng, inspectPng, readPngSize } from './packaging/png.ts';
export type { DecodedPng, PngEncodeOptions, PngInspection } from './packaging/png.ts';
export { createImageOps } from './image-engine.ts';
export type { DownsampleOptions, ImageEngine, ImageOps, Rasterizer, SvgRasterOptions } from './image-engine.ts';
export { applyCircleMaskInPlace, createPixelImageEngine, getContainedSvgSize } from './packaging/pixel-engine.ts';
export { createBrowserImageEngine, createBrowserRasterizer } from './browser-rasterizer.ts';
export type {
  AlphaPolicy,
  ArtifactFormat,
  PackagedFile,
  Packager,
  PackagerContext,
  PackagerResult,
  RenderedVariantRecord,
  Rgb,
} from './packaging/types.ts';
export { createPackagerContext } from './packaging/context.ts';
export type { BuildContext } from './packaging/context.ts';
export { MasterSize, verifyPackagedFile } from './packaging/files.ts';
export {
  AppleTouchIconSize,
  FaviconIcoSizes,
  MaskableForegroundScale,
  PwaIconSizes,
  createWebHead,
  hasEmbeddedRaster,
  packageFavicon,
  packagePwa,
} from './packaging/web.ts';
export { AdaptiveSafeZoneScale, AndroidDensities, getAndroidMonochrome, packageAndroid } from './packaging/android.ts';
export { AppleIconBundleName, packageAppleIconBundle } from './packaging/apple.ts';
export { IosIconSlots, packageIos } from './packaging/ios.ts';
export { WindowsIcoSizes, packageWindows } from './packaging/windows.ts';
export { MacosIcnsChunks, MacosInsetScale, packageMacos } from './packaging/macos.ts';
export { BuildManifestFileName, CompilerName, CompilerVersion, encodeManifest } from './packaging/build-manifest.ts';
export type { BuildArtifact, BuildManifest } from './packaging/build-manifest.ts';

export { validateResolvedRecipe } from './actions/validation.ts';
export type { TargetSummary, ValidationReport } from './actions/validation.ts';
export { canonicalColor, colorAlpha, backgroundAlpha, interpolateColor } from './recipe/color.ts';
export {
  DefaultDirectories,
  DefaultOutputRoot,
  outputDirectories,
  packageIcons,
  selectTargets,
} from './actions/package.ts';
export type { PackagedIcons } from './actions/package.ts';
export { buildIconsInMemory } from './actions/build-in-memory.ts';
export type { InMemoryBuildOptions, InMemoryBuildResult } from './actions/build-in-memory.ts';

export {
  deconstructSvgLayers,
  groupSvgSources,
  importSvgLayers,
  splitSvgLayers,
  splitSvgElements,
  splitAssetSource,
  extractSvgElement,
} from './recipe/svg-elements.ts';
export { shapeSvg } from './recipe/shapes.ts';
export type { Shape } from './recipe/shapes.ts';
export { IconDocumentSchema, IconDocumentVersion } from './recipe/document-schema.ts';
export type { IconDocument } from './recipe/document-schema.ts';
export { parseRecipeDocument } from './recipe/document.ts';
export { writeDocument } from './recipe/write-document.ts';
