// Pictures of the screen are temporary: the queued screenshots, the crops made
// from them, and the smaller copies written for the AI. A clean exit deletes its
// own. After a crash, a kill or a "Restart now" they stayed on disk for good
// (review 2026-12-24: 413 of them on one Mac), so each launch removes what an
// earlier run left.
import fs from 'node:fs';
import path from 'node:path';

/** The names this app gives such a picture: a UUID, with an optional prefix ("selective-", "phone-") or "-page" at the end. */
const OUR_PICTURE = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:-page)?\.(?:png|jpe?g|webp)$/i;

/** The copy of a picture attached to the notes: "<time>-<its name>". Up to 3.3.3 it stayed after it had been described. */
const ATTACHED_COPY = /^\d{13}-/;

/** When this process started, on the clock file times use. */
export const processStartedAt = (): number => Date.now() - process.uptime() * 1000;

/**
 * Delete our pictures directly inside `dir` that are older than `before` (this
 * process's start, so nothing the running app wrote). Never throws; a folder
 * that is not there and a file Windows holds open are skipped.
 */
export async function removeLeftoverPictures(dir: string, before: number = processStartedAt(), ours: RegExp = OUR_PICTURE): Promise<number> {
  let names: string[];
  try { names = await fs.promises.readdir(dir); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!ours.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.promises.lstat(file);
      // The time in an attached copy's name counts too: Windows gives a copy the file time of its source.
      if (!stat.isFile() || Math.max(stat.mtimeMs, Number(/^\d{13}(?=-)/.exec(name)?.[0] ?? 0)) >= before) continue;
      await fs.promises.unlink(file);
      removed += 1;
    } catch { /* gone already, or open elsewhere: the next launch tries again */ }
  }
  return removed;
}

/** The copies of attached pictures an earlier run left; the user's own files are elsewhere. */
export const removeLeftoverAttachedCopies = (userData: string): Promise<number> =>
  removeLeftoverPictures(path.join(userData, 'meeting-attachments'), undefined, ATTACHED_COPY);

/** Delete these files now, before the process can end. Missing or locked files are skipped. */
export function deletePicturesNow(files: Iterable<string>): void {
  for (const file of files) {
    try { fs.unlinkSync(file); } catch { /* gone already, or open elsewhere (swept at the next launch) */ }
  }
}
