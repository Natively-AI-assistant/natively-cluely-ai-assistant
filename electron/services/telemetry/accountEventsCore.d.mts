export type CheckAt = 'entry' | 'startup' | 'periodic';
export type KeyCheckResult = 'ok' | 'no_pro' | 'invalid' | 'rate_limited' | 'error' | 'network';
export type KeyVerdict = 'ok' | 'invalid' | 'error' | 'network';
export type LicenceProvider = 'dodo' | 'gumroad' | 'none';
export type LicenceResult = 'valid' | 'invalid' | 'expired' | 'hwid_mismatch' | 'network_error' | 'not_found' | 'unreadable' | 'unavailable';
export type QuotaResource = 'ai' | 'voice' | 'knowledge' | 'research' | 'other';
export type UpdateCheckResult = 'available' | 'none' | 'error' | 'no_update_file';

/** What a licence check found: our enums only, never a key, a hardware id or a seller's words. */
export interface LicenceNote {
  provider?: LicenceProvider;
  result?: LicenceResult;
  code?: string;
  cause?: string;
  httpStatus?: number;
  /** errorFields(err) (scrubCore.mjs) for a failure thrown inside the app. */
  errorFields?: Record<string, unknown>;
}

export const CHECK_AT: readonly CheckAt[];
export const KEY_CHECK_RESULTS: readonly KeyCheckResult[];
export const KEY_SERVER_CODES: readonly string[];
export const LICENCE_PROVIDERS: readonly LicenceProvider[];
export const LICENCE_RESULTS: readonly LicenceResult[];
export const NETWORK_CAUSES: readonly string[];
export const QUOTA_RESOURCES: readonly QuotaResource[];
export const UPDATE_CHECK_RESULTS: readonly UpdateCheckResult[];
export const QUOTA_GAP_MS: number;
export const LICENCE_SENTENCES: Readonly<Record<string, string>>;
export const LICENCE_ERROR_CODES: readonly string[];

export function keyCheckProps(input: { status?: unknown; body?: unknown; at?: unknown }): Record<string, unknown> & { result: KeyCheckResult };
export function funnelVerdict(result: unknown): KeyVerdict | null;
export function usageVerdict(status: unknown): KeyVerdict | null;
export function keyEnteredFallback(result: unknown): KeyVerdict | null;
export interface KeyEnteredReporter {
  beginEntry(key: string): void;
  entered(key: string, verdict: KeyVerdict | null): void;
  noteCheck(key: string, verdict: KeyVerdict | null): void;
  verdictSince(key: string, since: number): KeyVerdict | null;
  debugState(): unknown;
}
export function createKeyEnteredReporter(deps: { send: (verdict: KeyVerdict) => void; hash: (key: string) => string; now?: () => number; max?: number }): KeyEnteredReporter;

export function networkCause(text: unknown): string;
export function dodoActivationNote(result: unknown): LicenceNote;
export function dodoValidateNote(result: unknown): LicenceNote;
export function gumroadNativeNote(result: unknown): LicenceNote;
export function gumroadStandingNote(standing: { verdict?: string; why?: string } | null | undefined): LicenceNote;
export function entryFailureNote(dodo: LicenceNote | null | undefined, gumroad: LicenceNote | null | undefined): LicenceNote;
export function licenceCheckProps(note: LicenceNote | null | undefined, at: unknown, pro: unknown): { status?: 'error'; properties: Record<string, unknown> };

export function quotaResource(code: unknown): QuotaResource | null;
export function createQuotaLimiter(deps?: { now?: () => number; gapMs?: number }): { take(resource: string): boolean };

export function versionValue(v: unknown): string | undefined;
export function appVersionChange(input: { stored?: unknown; previousRun?: unknown; current?: unknown; freshInstall?: boolean }): { change: { from: string; to: string } | null; store: boolean };
