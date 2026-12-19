import { join } from 'node:path';

export const OpenPencilModules = /^@open-pencil\/(core|scene-graph)(\/|$)/;
export const RendererAliases = {
  unifont: join(import.meta.dirname, '../../packages/core/src/renderer/no-web-fonts.ts'),
};

// SVG stylesheets use the complex SVG renderer. OpenPencil's unused HTML
// importer would otherwise pull an entire DOM and CSS parser into Node.
export function rendererSideEffects(id: string) {
  return id.includes('@open-pencil/html-engine/') ? false : undefined;
}
