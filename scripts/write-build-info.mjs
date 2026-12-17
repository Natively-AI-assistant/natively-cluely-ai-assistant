/**
 * Records whether this build is a development build, for the app to report with
 * its diagnostics (electron/services/telemetry/buildInfo.ts).
 *
 * `dev: true` only when NATIVELY_DEV_BUILD is exactly '1'. scripts/build-electron.js
 * runs this on every build, not only when packaging: the file is replaced each
 * time, so an earlier development build can never leave `dev: true` behind for a
 * release. Plain Node, the same on macOS and Windows.
 *
 * By hand: node scripts/write-build-info.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isEntryScript } from './lib/is-entry-script.mjs'

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist-electron')

export function writeBuildInfo({ outDir = DIST, env = process.env } = {}) {
  const info = { v: 1, dev: env.NATIVELY_DEV_BUILD === '1' }
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'build-info.json'), `${JSON.stringify(info)}\n`)
  return info
}

if (isEntryScript(import.meta.url)) console.log('[build-info]', JSON.stringify(writeBuildInfo()))
