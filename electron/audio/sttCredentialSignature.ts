/**
 * Which credentials a live speech-to-text provider was built with, so the app
 * can tell when the provider in memory no longer matches what is stored.
 *
 * WHY (2026-12-15). Speech-to-text providers are built once and reused for every
 * meeting of an app run (and pre-warmed at launch). Each one keeps the key it
 * was built with. Saving a Natively key rebuilt them only when the speech
 * PROVIDER changed. Going from the free trial to a bought key keeps the
 * provider on 'natively', so nothing was rebuilt: the providers kept the trial
 * sentinel, the purchase then cleared the trial token, and every connection
 * went out with no key at all. The server refused all of them (auth_required),
 * which the client treats as final, so a paying customer got no transcription
 * until they restarted the app (Railway, 14 Dec: 37 refusals in 32 minutes from
 * one buyer). The same held for a provider built with no key (pre-warmed before
 * the key was entered, or left keyless when a trial ran out).
 *
 * WHAT. A short signature of the provider choice plus, for Natively, the key in
 * use. A provider whose signature differs from the current one is stale and is
 * rebuilt. Other providers' keys are left to their own save handlers, which
 * already rebuild.
 *
 * Only a hash of the key is kept: the signature may sit in memory next to logs
 * and must never be the key itself. No Electron, no filesystem and no
 * process.platform, so it behaves the same on macOS and Windows.
 */
import { createHash } from 'node:crypto';

export function sttCredentialSignature(
  provider: string | null | undefined,
  nativelyKeyInUse: string | null | undefined,
): string {
  const p = provider || 'unset';
  if (p !== 'natively') return p;
  const key = typeof nativelyKeyInUse === 'string' ? nativelyKeyInUse.trim() : '';
  if (!key) return 'natively:nokey';
  return `natively:${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/**
 * True when any live provider was built for different credentials than the
 * current ones. A provider with no recorded signature (built before tracking
 * existed) counts as stale, so it is rebuilt rather than trusted. No live
 * providers: nothing is stale, the next meeting builds fresh ones.
 */
export function hasStaleSttProvider(
  builtSignatures: ReadonlyArray<string | null | undefined>,
  current: string,
): boolean {
  return builtSignatures.some((s) => s !== current);
}
