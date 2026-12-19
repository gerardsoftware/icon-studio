// Icon Studio accepts outlined text only. OpenPencil also imports a Node font downloader
// for live text. Keep its HTTP client out of the renderer, CLI and browser workers.
function unsupported(): never {
  throw new Error('Convert text to outlines before importing SVG artwork.');
}

export const createUnifont = unsupported;
export const providers = {
  google: unsupported,
  googleicons: unsupported,
  fontsource: unsupported,
  bunny: unsupported,
  fontshare: unsupported,
};
