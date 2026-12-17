// Whether this copy is a development build or a release, for the diagnostics
// batch (2026-12-17). An unpackaged run is 'dev'. A package is 'dev' only when
// it was built with NATIVELY_DEV_BUILD=1, which scripts/write-build-info.mjs
// records at build time; a missing or unreadable record means 'release', so a
// release can never be hidden as a development copy by mistake.
//
// The record is dist-electron/build-info.json, inside app.asar in both the
// macOS and the Windows package. It is found through app.getAppPath() and not
// __dirname: esbuild bundles this file into others, each with its own folder.

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export type BuildKind = 'dev' | 'release';

export interface BuildInfoSource {
  isPackaged: boolean;
  /** The app's root: the app.asar file in a package. */
  appPath: string;
  readFile: (file: string) => string;
}

export function readBuildKind({ isPackaged, appPath, readFile }: BuildInfoSource): BuildKind {
  if (!isPackaged) return 'dev';
  try {
    return JSON.parse(readFile(path.join(appPath, 'dist-electron', 'build-info.json')))?.dev === true ? 'dev' : 'release';
  } catch {
    return 'release';
  }
}

export function buildKind(): BuildKind {
  return readBuildKind({ isPackaged: app.isPackaged, appPath: app.getAppPath(), readFile: (file) => fs.readFileSync(file, 'utf8') });
}
