// Which files the renderer may ask main to delete as "screenshots"
// (audit 2026-12-02).
//
// 'delete-screenshot' only checked that the path started with the userData
// folder, so any renderer code (or an outside page that reached the preload)
// could delete natively.db, the credentials or the settings file. And on
// Windows the startsWith test was case-sensitive, so a real screenshot path
// whose drive letter or folder case differed from app.getPath('userData') was
// refused.
//
// Now only a file directly inside one of ScreenshotHelper's own folders
// (screenshots/, extra_screenshots/) can be deleted. Paths are compared with
// the platform's own path rules (path.win32 is case-insensitive and accepts
// both slash kinds), injected so both branches are tested on either OS.
import path from 'node:path';

export function isDeletableScreenshotPath(
  candidate: unknown,
  screenshotDirs: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.includes('\0')) return false;
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (!p.isAbsolute(candidate)) return false;
  const file = p.resolve(candidate);
  return screenshotDirs.some((dir) => {
    if (typeof dir !== 'string' || dir.length === 0) return false;
    const rel = p.relative(p.resolve(dir), file);
    // Exactly one segment: a file in the folder, not the folder itself, not a
    // subfolder, never outside it.
    return rel.length > 0 && !rel.startsWith('..') && !p.isAbsolute(rel) && !/[\\/]/.test(rel);
  });
}
