// The Node entry: the browser-safe API plus disk loading, sharp, the CLI actions and staged output.

export * from './browser.ts';

export { loadAndResolveRecipe } from './recipe/resolver.ts';
export { SharpImageEngine } from './packaging/sharp-engine.ts';
export {
  ContactSheetSizes,
  applyCircleMask,
  composeContactSheet,
  downsamplePng,
  renderSvgToPng,
} from './packaging/resample.ts';
export type { ContactSheetInput } from './packaging/resample.ts';
export { commitStagedOutput } from './packaging/manifest.ts';

export { RecipeFileName, initIconProject } from './actions/init.ts';
export type { InitOptions, InitResult } from './actions/init.ts';
export { validateIcon } from './actions/validate.ts';
export type { ValidateOptions } from './actions/validate.ts';
export { previewIcon } from './actions/preview.ts';
export type { PreviewOptions, PreviewResult } from './actions/preview.ts';
export type { IconDefinition } from './recipe/resolver.ts';
export { buildDefinition } from './actions/build.ts';
export type { BuildResult, IconBuildOptions } from './actions/build.ts';
export { runDoctor } from './actions/doctor.ts';
export type { CheckStatus, DoctorCheck, DoctorReport } from './actions/doctor.ts';
