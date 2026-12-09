'use strict';
/**
 * The macOS DMG window layout, in Finder points. ONE source for both
 * scripts/dmg-background/generate.mjs (draws the heading + arrow to fit these
 * numbers) and scripts/afterAllArtifactBuild.cjs (passes them to create-dmg), so
 * the artwork and the icon positions cannot drift apart.
 *
 * The background is a multi-resolution TIFF (1x + 2x) at exactly WINDOW points,
 * so Finder shows it at the right scale on normal and Retina screens. It lives
 * in build/ (electron-builder's buildResources, not copied into the app), not
 * assets/ (copied into every macOS AND Windows install).
 */
const path = require('path');

const DMG_LAYOUT = Object.freeze({
  window: Object.freeze({ width: 660, height: 460 }),
  iconSize: 128,
  // Icon centres. Finder draws the app icon, the Applications link and their labels.
  app: Object.freeze({ x: 180, y: 300 }),
  applicationsLink: Object.freeze({ x: 480, y: 300 }),
});

const DMG_BACKGROUND = path.resolve(__dirname, '..', '..', 'build', 'dmg-background.tiff');

module.exports = { DMG_LAYOUT, DMG_BACKGROUND };
