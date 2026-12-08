/**
 * The words the Profile Intelligence and Modes paywalls show when a Pro pack's
 * Pro is paused (2026-12-08).
 *
 * A pack includes Pro only while the AI model, Fast Response and speech-to-text
 * all run on Natively API (electron/services/packs/packProRule.ts). A customer
 * who bought a pack from the Profile Intelligence paywall, with their own AI
 * key saved, kept meeting "Unlock Pro" and the same $10 pack, ~15 times over two
 * days, and left a 1-star review. The paywall now says what holds Pro off.
 *
 * PURE: no React, no Electron, no process.platform. Same on macOS and Windows.
 * Type-erasable TypeScript only, so the test imports this file directly.
 */

/** Mirrors electron/services/packs/packProRule.ts PackProCauses. */
export interface PackProPausedBy {
  model: boolean;
  fast: boolean;
  stt: boolean;
}

/** Why Pro is paused, one sentence. Unknown causes get a general sentence, never a wrong one. */
export function packPauseReason(by: PackProPausedBy | null | undefined): string {
  if (by && by.fast && !by.model && !by.stt) {
    return 'Fast Response is answering with your own AI key, so Pro is paused.';
  }
  const parts: string[] = [];
  if (by?.model) parts.push('your AI model');
  if (by?.fast) parts.push('Fast Response');
  if (by?.stt) parts.push('transcription');
  if (parts.length === 0) return 'Part of your AI or transcription uses your own provider, so Pro is paused.';
  const list = parts.length === 1
    ? parts[0]
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  const sentence = `${list} ${parts.length === 1 ? 'uses' : 'use'} your own provider, so Pro is paused.`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The paywall's headline while a pack's Pro is paused. */
export const PACK_PAUSE_TITLE = 'Your pack includes Pro.';

/** What the button does, after the reason. */
export const PACK_PAUSE_ACTION = 'Switch to Natively API to turn it back on.';

/** Under the button: the switch remembers the user's own choices and puts them back when the pack ends. */
export const PACK_PAUSE_NOTE = 'Your own settings come back when the pack ends.';

/**
 * When the switch could not run here (a locked credential store, the AI still
 * starting): where to change it by hand, for the causes that hold Pro off.
 * Natively API is not an option in the Background Model picker, so Fast
 * Response is turned off rather than pointed at Natively API.
 */
export function packPauseFailed(by: PackProPausedBy | null | undefined): string {
  const steps: string[] = [];
  if (by?.model) steps.push('set the Active Model to Natively API in AI Providers');
  if (by?.fast) steps.push('turn Fast Response Mode off in AI Providers');
  if (by?.stt) steps.push('set transcription to Natively API in Audio');
  if (steps.length === 0) {
    return 'Could not switch it from here. In Settings, use Natively API in AI Providers and Audio, and turn Fast Response Mode off.';
  }
  const list = steps.length === 1 ? steps[0] : `${steps.slice(0, -1).join(', ')} and ${steps[steps.length - 1]}`;
  return `Could not switch it from here. In Settings, ${list}.`;
}

/** The button. */
export const PACK_PAUSE_BUTTON = 'Use Natively API';
