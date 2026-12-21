// The two identity headers for a request to the Natively API
// (nativelyIdentityCore.mjs). Every call site spreads
// `nativelyIdentityHeaders()` next to its own auth header; nativelyIdentityWiring.ts
// supplies the values at launch.
//
// They go whether Usage statistics is on or off: they say who is calling, on a
// request the app makes anyway. They go to our server only: a call site whose
// address can be another server's passes the address, and gets nothing for one
// that is not ours.
//
// Loads nothing but the pure half, so any module may import it (the audio and
// embedding code, the premium folder). Each main-process file is its own
// bundle, so the state is on globalThis: a module variable would be one copy per
// bundle, set in one and empty in the rest.

import { isSameServer } from './nativelyIdentityCore.mjs';
import { DEFAULT_NATIVELY_API_URL, nativelyApiBase } from './nativelyApiBase';
import { noticeCredentialsChanged } from './notices/noticeHooks';

export type StoredLicence = { key?: string; provider?: string } | null;

export interface NativelyIdentitySource {
  headers(): Record<string, string>;
  setLicence(licence: StoredLicence): void;
  gumroadConfirmed(key: string): void;
  licenceActivated(licence: StoredLicence): void;
}

const SLOT = Symbol.for('natively.identity');
const holder = globalThis as unknown as Record<symbol, NativelyIdentitySource | undefined>;

export function getNativelyIdentitySource(): NativelyIdentitySource | undefined {
  return holder[SLOT];
}
export function setNativelyIdentitySource(source: NativelyIdentitySource): void {
  holder[SLOT] = source;
}

/**
 * Answers from memory, at once, and never throws: `{}` when the values are not
 * read yet or there are none. With `url`, also `{}` unless it is our server:
 * the one NATIVELY_API_URL names, or production (search and speech always use
 * production).
 */
export function nativelyIdentityHeaders(url?: string): Record<string, string> {
  try {
    if (url !== undefined && !isSameServer(url, [nativelyApiBase(), DEFAULT_NATIVELY_API_URL])) return {};
    return holder[SLOT]?.headers() ?? {};
  } catch { return {}; }
}

/**
 * LicenseManager wrote this licence to disk, or removed the one that was there
 * (null). Every write and removal of the stored licence comes through here
 * (activation, a rewrite, removal on deactivation or revocation), so this is
 * also where server notices learn that who is calling may have changed: a
 * purchase must stop the offer it bought straight away (noticeHooks.ts; the
 * service checks again only if its identity fingerprint moved).
 */
export function storedLicenceChanged(licence: StoredLicence): void {
  try { holder[SLOT]?.setLicence(licence); } catch { /* the header is best effort */ }
  noticeCredentialsChanged();
}

/** Gumroad just said this licence is valid. Returns at once; the licence check never waits for it. */
export function gumroadLicenceConfirmed(key: string): void {
  try { holder[SLOT]?.gumroadConfirmed(key); } catch { /* best effort */ }
}

/**
 * LicenseManager just activated this licence (not a rewrite of the stored one).
 * Reported to our server as purchase evidence (evidencePresenceCore.mjs).
 * Returns at once.
 */
export function licenceActivated(licence: StoredLicence): void {
  try { holder[SLOT]?.licenceActivated(licence); } catch { /* best effort */ }
}
