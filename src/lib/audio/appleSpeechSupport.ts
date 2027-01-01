/** Apple's on-device transcription, and the helper that runs it, need macOS 26. */
const FIRST_MACOS = 26;

/**
 * Whether Settings offers Apple Speech, from get-os-version's "macOS 15". A
 * version that is not known (yet) counts as new enough: the main process checks
 * again before it starts anything.
 */
export function macRunsAppleSpeech(osVersion: string | null | undefined): boolean {
  const major = /^macOS (\d+)/.exec(osVersion ?? '')?.[1];
  return !major || Number(major) >= FIRST_MACOS;
}
