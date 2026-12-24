// sharp, loaded for the first picture instead of at every launch: it brings
// libvips, 14 MB and 20 to 40 ms of main.js's load (measured 2026-12-25).
// Files that main.ts reaches import it from here.

import type { Sharp, SharpInput, SharpOptions } from 'sharp';

type MakeSharp = {
  (options?: SharpOptions): Sharp;
  (input?: SharpInput | Array<SharpInput>, options?: SharpOptions): Sharp;
};

const sharp: MakeSharp = (...args: unknown[]) => {
  const loaded = require('sharp');
  return (loaded.default ?? loaded)(...args);
};

export default sharp;
