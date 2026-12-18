// Sends what permissions, keys, licences, plan limits and updates say
// (permissionsCore.mjs and accountEventsCore.mjs decide what goes and why). One
// call per event with its name written out, so the catalogue test can read what
// is sent.
//
// Every diagnostic here obeys the Usage statistics switch (TelemetryService.track
// returns when it is off) and is held during a meeting by the relay. key_entered
// is the funnel's: it goes through the sender ipcHandlers.ts sets
// (FunnelTelemetry.keyEntered), which follows the funnel's own switch.
//
// Never a key, a licence key, its hash, a hardware id or an email in any field.
// Keys come in only to be hashed in memory (the funnel verdict per key); the
// hash never leaves this process.
//
// State is on globalThis, not in module variables: the build makes every .ts
// file its own bundle with its imports inlined, and the premium LicenseManager,
// ipcHandlers.ts and main.ts must reach the same watcher and reporter.
//
// No electron import: systemPreferences comes in as an argument. Nothing here
// throws into its caller.

import { createHash } from 'crypto';
import { telemetryService } from './TelemetryService';
import { errorFields } from './scrubCore.mjs';
import {
  createPermissionWatcher,
  type PermissionApi,
  type PermissionCheckReason,
} from './permissionsCore.mjs';
import {
  appVersionChange,
  createKeyEnteredReporter,
  createQuotaLimiter,
  dodoActivationNote,
  dodoValidateNote,
  entryFailureNote,
  funnelVerdict,
  gumroadNativeNote,
  gumroadStandingNote,
  keyCheckProps,
  keyEnteredFallback,
  licenceCheckProps,
  quotaResource,
  usageVerdict,
  versionValue,
  type CheckAt,
  type KeyEnteredReporter,
  type KeyVerdict,
  type LicenceNote,
  type UpdateCheckResult,
} from './accountEventsCore.mjs';

export type { CheckAt, KeyVerdict, LicenceNote };
export { dodoActivationNote, dodoValidateNote, entryFailureNote, gumroadNativeNote, gumroadStandingNote, keyEnteredFallback };

interface Holder {
  permissions: { check(reason: PermissionCheckReason): number } | null;
  keySender: ((verdict: KeyVerdict) => void) | null;
  reporter: KeyEnteredReporter;
  quota: { take(resource: string): boolean };
}

const SLOT = Symbol.for('natively.accountEvents');
const g = globalThis as unknown as Record<symbol, Holder | undefined>;

function fresh(): Holder {
  const holder: Holder = {
    permissions: null,
    keySender: null,
    reporter: createKeyEnteredReporter({
      send: (verdict) => { holder.keySender?.(verdict); },
      hash: (key) => createHash('sha256').update(key).digest('hex').slice(0, 32),
    }),
    quota: createQuotaLimiter(),
  };
  return holder;
}

function state(): Holder {
  return g[SLOT] ?? (g[SLOT] = fresh());
}

/** Tests only: forget the watcher, the funnel sender, the verdicts and the hourly limits. */
export function resetAccountEventsForTests(): void {
  g[SLOT] = fresh();
}

// ── Permissions ──────────────────────────────────────────────────────────────

/** Once at launch: the platform and systemPreferences. Does not read anything yet. */
export function startPermissionWatch(platform: NodeJS.Platform | string, api: PermissionApi, now?: () => number): void {
  try {
    state().permissions = createPermissionWatcher({
      platform,
      api,
      emit: (properties) => telemetryService.track({ name: 'permission_state', properties }),
      ...(now ? { now } : {}),
    });
  } catch { /* never into the launch */ }
}

/**
 * Read the permissions and send what changed: 'launch' (the first read sends
 * every kind), 'focus' (at most once every 10 s), 'meeting_start', 'request'
 * (right after the app asked the user). Synchronous and cheap; never prompts.
 */
export function checkPermissions(reason: PermissionCheckReason): void {
  try { state().permissions?.check(reason); } catch { /* never */ }
}

// ── Keys ─────────────────────────────────────────────────────────────────────

/** The funnel's key_entered sender (ipcHandlers.ts: funnelTelemetry.keyEntered('api_key', verdict)). */
export function setKeyEnteredSender(send: ((verdict: KeyVerdict) => void) | null): void {
  try { state().keySender = send; } catch { /* never */ }
}

/** A key save starts: returns the time, for keyVerdictSince. This save reports the key, not an older wait. */
export function beginKeyEntry(apiKey: string): number {
  const since = Date.now();
  try { state().reporter.beginEntry(apiKey); } catch { /* never */ }
  return since;
}

/**
 * One real check of a Natively key (/v1/pro/verify): `key_check`, and the
 * verdict for the funnel. `reply.status` 0: no reply came. Called by the premium
 * LicenseManager once per request it makes, never per AI request.
 */
export function reportKeyCheck(apiKey: string, reply: { status?: number; body?: unknown }, at: CheckAt): void {
  try {
    const properties = keyCheckProps({ status: reply?.status, body: reply?.body, at });
    telemetryService.track({ name: 'key_check', properties });
    state().reporter.noteCheck(apiKey, funnelVerdict(properties.result));
  } catch { /* never into the licence code */ }
}

/** A /v1/usage reply for a key: a verdict for the funnel only (a request, not a key check: no event). */
export function observeKeyUsage(apiKey: string, status: number): void {
  try { state().reporter.noteCheck(apiKey, usageVerdict(status)); } catch { /* never */ }
}

/** The latest verdict on this key made at or after `since`, or null when none was. */
export function keyVerdictSince(apiKey: string, since: number): KeyVerdict | null {
  try { return state().reporter.verdictSince(apiKey, since); } catch { return null; }
}

/** key_entered for an API key: the verdict; null sends nothing until a check gives one. */
export function apiKeyEntered(apiKey: string, verdict: KeyVerdict | null): void {
  try { state().reporter.entered(apiKey, verdict); } catch { /* never into the save */ }
}

// ── Licences ─────────────────────────────────────────────────────────────────

/**
 * One licence check (Dodo or Gumroad, or no licence found): `licence_check`.
 * Nothing when the note is empty (no check ran: an empty key, a Natively key
 * handed to the key check, an activation already running).
 */
export function reportLicenceCheck(note: LicenceNote, at: CheckAt, pro: boolean): void {
  try {
    if (!note || !note.result) return;
    const { status, properties } = licenceCheckProps(note, at, pro);
    if (status === 'error') telemetryService.track({ name: 'licence_check', status: 'error', properties });
    else telemetryService.track({ name: 'licence_check', properties });
  } catch { /* never into the licence code */ }
}

/**
 * A failure thrown inside the app during a licence check: its scrubbed error
 * fields (scrubCore.mjs). `secrets` (the key as typed and as normalized): the
 * scrubber knows the shapes of our own keys, not every seller's, so a field that
 * still holds one of them is dropped for our fixed sentence.
 */
export function licenceErrorFields(err: unknown, secrets: Array<string | undefined> = []): Record<string, unknown> {
  try {
    const fields = errorFields(err) as Record<string, unknown>;
    const held = secrets.filter((x): x is string => typeof x === 'string' && x.trim().length >= 6).map((x) => x.trim().toLowerCase());
    for (const [name, value] of Object.entries(fields)) {
      if (typeof value === 'string' && held.some((x) => value.toLowerCase().includes(x))) {
        if (name === 'error_message') fields.error_message = 'The licence check failed in the app (activation_error)';
        else delete fields[name];
      }
    }
    return fields;
  } catch {
    return { error_type: 'unknown', error_message: '' };
  }
}

// ── Plan limits ──────────────────────────────────────────────────────────────

/** A plan allowance used up (a server code such as ai_quota_exceeded): at most one per resource per hour. */
export function reportQuotaExhausted(code: string, onTrial: boolean): void {
  try {
    const resource = quotaResource(code);
    if (!resource || !state().quota.take(resource)) return;
    telemetryService.track({ name: 'quota_exhausted', properties: { resource, on_trial: onTrial === true } });
  } catch { /* never into a request */ }
}

// ── Updates ──────────────────────────────────────────────────────────────────

export function reportUpdateCheck(result: UpdateCheckResult): void {
  try {
    if (result !== 'available' && result !== 'none' && result !== 'error') return;
    telemetryService.track({ name: 'update_check', properties: { result } });
  } catch { /* never into the updater */ }
}

export function reportUpdateDownloaded(version: unknown): void {
  try {
    const v = versionValue(version);
    if (v) telemetryService.track({ name: 'update_downloaded', properties: { version: v } });
  } catch { /* never into the updater */ }
}

/**
 * Once per launch, after telemetry is configured: `app_updated` at the first
 * launch on a new version. `store` saves the version (SettingsManager); a store
 * that refuses the write sends nothing, or it would repeat every launch.
 */
export function reportAppVersion(deps: { current: string; stored: unknown; previousRun: unknown; freshInstall: boolean; store(version: string): boolean }): void {
  try {
    const { change, store } = appVersionChange({ stored: deps.stored, previousRun: deps.previousRun, current: deps.current, freshInstall: deps.freshInstall });
    if (!store) return;
    const saved = deps.store(versionValue(deps.current) as string) === true;
    if (change && saved) telemetryService.track({ name: 'app_updated', properties: { from: change.from, to: change.to } });
  } catch { /* never into the launch */ }
}
