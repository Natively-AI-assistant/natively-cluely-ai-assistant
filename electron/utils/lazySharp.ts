// sharp, loaded for the first picture instead of at every launch: it brings
// libvips, 14 MB and 20 to 40 ms of main.js's load (measured 2026-12-25).
// Files that main.ts reaches import it from here.

import type { Sharp, SharpInput, SharpOptions } from 'sharp';

type MakeSharp = {
  (options?: SharpOptions): Sharp;
  (input?: SharpInput | Array<SharpInput>, options?: SharpOptions): Sharp;
};

let ready = false;

const sharp: MakeSharp = (...args: unknown[]) => {
  const loaded = require('sharp');
  const make = loaded.default ?? loaded;
  if (!ready) {
    ready = true;
    // libvips keeps a JPEG or WebP it opened by path open, for a next time. Windows does not delete an open file:
    // the pictures the app deletes after use (attached to the notes, the smaller copies for the AI) stayed on disk
    // until the next start. macOS deletes them all the same.
    if (process.platform === 'win32') make.cache(false);
  }
  return make(...args);
};

export default sharp;
