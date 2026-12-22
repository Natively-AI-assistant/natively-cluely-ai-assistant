/**
 * The Intel build on an Apple Silicon Mac (2026-12-22).
 *
 * It runs (under Rosetta) and now starts: the boot gate used to refuse it,
 * which turned a slower app into one that would not open (42 installs in 21
 * days, 9 never came back; lib/nativeArch.cjs verifyAll). It is still the
 * wrong download for the Mac, so once per app version it offers the Apple
 * Silicon build, after start-up, when no meeting is running, and never while
 * Undetectable is on (a system dialog shows in a screen share).
 *
 * macOS only: Windows ships x64 only (package.json build.win), so an x64 build
 * under Windows on Arm emulation has no better download to offer.
 */
import fs from 'node:fs';
import path from 'node:path';

export const APPLE_SILICON_NOTICE_FILE = 'apple-silicon-notice.json';
export const RELEASES_URL = 'https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest';
/** After start-up, so the first window is up and settled first. */
export const APPLE_SILICON_NOTICE_DELAY_MS = 4_000;

export const APPLE_SILICON_NOTICE_TEXT = Object.freeze({
  message: 'Get Natively for Apple Silicon',
  detail:
    'This copy of Natively is the Intel version, so your Mac runs it through Rosetta. ' +
    'The Apple Silicon version starts faster and uses less battery. Download the file with ' +
    '"arm64" in its name and install it over this one: your meetings and settings stay.',
  buttons: ['Download', 'Not now'] as const,
});

export function appleSiliconNoticePath(userDataDir: string): string {
  return path.join(userDataDir, APPLE_SILICON_NOTICE_FILE);
}

/** Whether this platform has a better build to offer a translated run. */
export function appleSiliconNoticeSupported(platform: NodeJS.Platform): boolean {
  switch (platform) {
    case 'darwin':
      return true;
    case 'win32':
      // No Arm64 Windows build exists (see the header).
      return false;
    default:
      return false;
  }
}

export interface AppleSiliconNoticeInput {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  /** app.runningUnderARM64Translation */
  translated: boolean;
  undetectableOn: boolean;
  meetingActive: boolean;
  currentVersion: string;
  /** The app version it was last shown for, or null. */
  shownForVersion: string | null;
}

export type AppleSiliconNoticeDecision =
  | 'show'
  | 'not_on_this_platform'
  | 'not_packaged'
  | 'not_translated'
  | 'already_shown'
  | 'undetectable'
  | 'meeting';

export function decideAppleSiliconNotice(input: AppleSiliconNoticeInput): AppleSiliconNoticeDecision {
  if (!appleSiliconNoticeSupported(input.platform)) return 'not_on_this_platform';
  if (!input.isPackaged) return 'not_packaged';
  if (!input.translated) return 'not_translated';
  if (input.shownForVersion === input.currentVersion) return 'already_shown';
  // These two skip this launch only: a later one still shows it.
  if (input.undetectableOn) return 'undetectable';
  if (input.meetingActive) return 'meeting';
  return 'show';
}

export function readShownForVersion(file: string): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v.version === 'string' && v.version ? v.version : null;
  } catch {
    return null;
  }
}

export function writeShownForVersion(file: string, version: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version, at: new Date().toISOString() }));
  } catch { /* best-effort: worst case it shows again next launch */ }
}

export interface AppleSiliconNoticeDeps {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  translated: () => boolean;
  undetectableOn: () => boolean;
  meetingActive: () => boolean;
  currentVersion: string;
  userDataDir: string;
  showMessageBox: (opts: { type: 'info'; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }) => Promise<{ response: number }>;
  openExternal: (url: string) => unknown;
  log?: (line: string) => void;
}

/**
 * Decides at the moment it runs (call it after start-up); records the version
 * once shown, whatever the answer. Never throws.
 */
export async function maybeShowAppleSiliconNotice(deps: AppleSiliconNoticeDeps): Promise<AppleSiliconNoticeDecision | 'error'> {
  try {
    const file = appleSiliconNoticePath(deps.userDataDir);
    const decision = decideAppleSiliconNotice({
      platform: deps.platform,
      isPackaged: deps.isPackaged,
      translated: deps.translated(),
      undetectableOn: deps.undetectableOn(),
      meetingActive: deps.meetingActive(),
      currentVersion: deps.currentVersion,
      shownForVersion: readShownForVersion(file),
    });
    if (decision !== 'show') {
      if (decision === 'undetectable' || decision === 'meeting') deps.log?.(`[AppleSiliconNotice] skipped this launch: ${decision}`);
      return decision;
    }
    writeShownForVersion(file, deps.currentVersion);
    deps.log?.('[AppleSiliconNotice] Intel build running under Rosetta: offering the Apple Silicon build');
    const { response } = await deps.showMessageBox({
      type: 'info',
      message: APPLE_SILICON_NOTICE_TEXT.message,
      detail: APPLE_SILICON_NOTICE_TEXT.detail,
      buttons: [...APPLE_SILICON_NOTICE_TEXT.buttons],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) deps.openExternal(RELEASES_URL);
    return 'show';
  } catch (err) {
    deps.log?.(`[AppleSiliconNotice] failed: ${(err as Error)?.message ?? err}`);
    return 'error';
  }
}
