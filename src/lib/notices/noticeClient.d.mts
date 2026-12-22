import type { NoticePayload } from './noticeSchema.mjs';
import type { NoticeEnvelope, VerifyFn } from './noticeEnvelope.mjs';
import type { NoticeKeyEntry } from './noticeKeys.mjs';

export const CHECK_MIN_S: 3600;
export const CHECK_MAX_S: 604800;
export const DEFAULT_CHECK_S: 86400;
export const ERROR_RETRY_MS: 3600000;
export const SERVER_VERSION_FORCE_MS: 600000;
export const DEFAULT_GLOBAL_GAP_HOURS: 24;
export const OUTBOX_MAX: 500;
export const EVENT_BATCH_MAX: 50;
export const MAX_IMAGE_BYTES: 1048576;
export const HISTORY_MARGIN_MS: 86400000;
export const DEAD_HISTORY_KEEP_MS: 7776000000;
export const HISTORY_MAX: 1000;

export type NoticeEventName = 'received' | 'shown' | 'clicked' | 'closed' | 'retired' | 'render_failed' | 'signature_failed';

/** Body item of POST /v1/notices/events. */
export interface NoticeEvent {
  campaign_id: string;
  event: NoticeEventName;
  button_id?: string;
  /** ISO time from deps.now() */
  occurred_at: string;
}

export type NoticeCheckResponse =
  /** body: the parsed (or raw JSON text) `{ v: 1, campaigns: NoticeEnvelope[], next_check_after_s, global_gap_hours }` */
  | { status: 200; etag: string | null; body: unknown }
  | { status: 304; nextCheckAfterS?: number; globalGapHours?: number }
  | { status: 'error' };

export interface NoticeHeld {
  envelope: NoticeEnvelope;
  payload: NoticePayload;
  keyId: string;
  receivedAt: number | null;
}

export interface NoticeHistory {
  shows: number;
  lastShownAt: number | null;
  retired: boolean;
  /** `received` was queued once for this campaign id */
  received: boolean;
  /** ends_at (ms) of the held message; the entry is pruned a day after it. Absent on legacy entries (kept). */
  endsAt?: number;
  /** last listed in an answer or recorded (ms); a shown or retired entry is kept 90 days past it */
  touchedAt?: number;
}

export interface NoticeState {
  etag: string | null;
  nextCheckAt: number | null;
  /** last applied (clamped) interval, reused by a 304 without x-next-check-after */
  intervalMs: number;
  lastForcedAt: number | null;
  serverVersion: string | null;
  globalGapMs: number;
  revokedKeyIds: string[];
  held: Record<string, NoticeHeld>;
  /** sha256 hex → base64 picture bytes */
  images: Record<string, string>;
  /** by campaign id; a test campaign's by `<campaign id>#t:<first 16 signature characters>` (one entry per signed version) */
  history: Record<string, NoticeHistory>;
  lastServerNoticeAt: number | null;
  outbox: NoticeEvent[];
}

export interface NoticeClientDeps {
  now(): number;
  request(opts: { etag: string | null }): Promise<NoticeCheckResponse>;
  postEvents(events: NoticeEvent[]): Promise<boolean>;
  fetchImage(url: string): Promise<Uint8Array | null>;
  sha256Hex(bytes: Uint8Array): string;
  verify: VerifyFn;
  keys: readonly NoticeKeyEntry[];
  /** The one folder pictures may come from (noticeImageBase.mjs); NOTICE_IMAGE_BASE when absent. */
  imageBase?: string;
  /** null or anything malformed starts from a fresh state */
  load(): unknown;
  save(state: NoticeState): void;
  /** null when Usage statistics is off; test campaigns are then never held */
  installId(): string | null;
  telemetryOn(): boolean;
  /** the held set changed (check result, revocation, ended campaign) */
  onChange(): void;
}

export type NoticeCheckReason = 'launch' | 'launcher_shown' | 'identity_changed' | 'server_version';
export type NoticeRecordEvent = 'shown' | 'clicked' | 'closed' | 'render_failed';

export interface CurrentNotice {
  campaignId: string;
  /** changes with every signed version of the campaign (the first 16 signature characters) */
  version: string;
  payload: NoticePayload;
  /** picture bytes by image id (copies) */
  images: Record<string, Uint8Array>;
}

export interface NoticeClient {
  checkIfDue(reason: NoticeCheckReason, opts?: { force?: boolean }): Promise<void>;
  noteServerVersion(version: string): void;
  current(nowMs?: number): CurrentNotice | null;
  /**
   * Ignored (false) for campaign ids this device does not hold or unknown events; true when recorded.
   * `meta.version` (CurrentNotice.version of what was drawn) counts the event against that version,
   * even if an edited version arrived meanwhile; an unknown version is ignored (false).
   */
  record(campaignId: string, event: NoticeRecordEvent, meta?: { buttonId?: string; version?: string }): boolean;
  /** Whether that showing (same resolution as record) is a test campaign's. */
  isTestShowing(campaignId: string, meta?: { version?: string }): boolean;
  /** Sends queued events (batches of 50, one flush at a time). Joins a flush already running. */
  flush(): Promise<void>;
}

export function createNoticeClient(deps: NoticeClientDeps): NoticeClient;
