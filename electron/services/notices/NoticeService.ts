// Server notices (2026-12-20): the Electron side of the pure notice client
// (src/lib/notices/noticeClient.mjs). It supplies the client's deps: requests
// to natively-api, the picture downloads, the file in userData, the identity
// and Usage statistics answers. The renderer never sees an envelope, only a
// RendererNotice whose pictures are data: URLs.
//
// Cross-platform: no platform branches. The platform is sent as data in a
// header; the file path comes from app.getPath + path.join; all network goes
// through the global fetch; nothing here spawns a process.
//
// Development and agent launches (!app.isPackaged) never call the production
// /v1/notices: they call NATIVELY_NOTICES_URL (the full .../v1/notices URL of a
// local server) when it is set, and do nothing otherwise.
//
// A build with no public keys (NOTICE_PUBLIC_KEYS empty, and no development
// test keys) could verify nothing, so it makes no checks and sends nothing.

import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { createNoticeClient, MAX_IMAGE_BYTES } from '../../../src/lib/notices/noticeClient.mjs';
import type {
  NoticeCheckReason,
  NoticeCheckResponse,
  NoticeClient,
  NoticeEvent,
  NoticeRecordEvent,
  NoticeState,
} from '../../../src/lib/notices/noticeClient.d.mts';
import { verifyEd25519 } from '../../../src/lib/notices/ed25519Node.mjs';
import { NOTICE_PUBLIC_KEYS, type NoticeKeyEntry } from '../../../src/lib/notices/noticeKeys.mjs';
import { noticeImageBase } from '../../../src/lib/notices/noticeImageBase.mjs';
import { RENDERER_SCHEMA_VERSION, type NoticePayload } from '../../../src/lib/notices/noticeSchema.mjs';
import { hasOwnAiKey } from '../../../src/lib/trialPolicy.mjs';
import { nativelyApiBase } from '../nativelyApiBase';
import { nativelyIdentityHeaders } from '../nativelyIdentity';
import { buildKind, type BuildKind } from '../telemetry/buildInfo';
import { isCoreOnlyBuild } from '../coreBuild';
import { SettingsManager } from '../SettingsManager';
import { TRIAL_SENTINEL_KEY } from '../../config/constants';
import { NOTICE_SERVICE_SLOT } from './noticeHooks';

export interface RendererNotice {
  campaignId: string;
  /** changes with every signed version of the campaign (an edit keeps the campaign id) */
  version: string;
  payload: NoticePayload;
  /** image id → data: URL (png, jpeg or webp only) */
  images: Record<string, string>;
}

export const REQUEST_TIMEOUT_MS = 10_000;
export const IMAGE_TIMEOUT_MS = 15_000;
export const SAVE_DEBOUNCE_MS = 500;
export const SAVE_RETRY_MS = 5_000;
const SAVE_RETRY_MAX_MS = 5 * 60_000;
const FILE_NAME = 'server-notices.json';
// The check answer carries signed JSON only (pictures come separately), so the
// picture cap is ample; a larger answer is treated as a server error.
const MAX_RESPONSE_BYTES = MAX_IMAGE_BYTES;
const RECORDABLE: readonly NoticeRecordEvent[] = ['shown', 'clicked', 'closed', 'render_failed'];
/**
 * The identity headers the check sends: only those the server's caller profile
 * reads (natively-api lib/notices/callerProfile.js, through funnelIdentity:
 * x-natively-key, x-trial-token, x-natively-licence). The key and trial token
 * are added on their own below; of nativelyIdentityHeaders() only the licence
 * hash goes. Never x-natively-device (the hardware id): the profile does not
 * use it, and the check goes daily whether Usage statistics is on or off.
 */
export const NOTICE_IDENTITY_HEADERS: readonly string[] = Object.freeze(['x-natively-licence']);

export type NoticeBuild = 'dev' | 'release' | 'unofficial';

/**
 * x-natively-build: 'dev' for a development build, 'unofficial' for a package
 * built without premium/ (no Pro feature can be used in it, so it must not get
 * Pro offers; the server's default audience leaves it out), else 'release'.
 */
export function noticeBuild(kind: BuildKind, coreOnly: boolean): NoticeBuild {
  if (kind === 'dev') return 'dev';
  return coreOnly ? 'unofficial' : 'release';
}

const MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
});

export interface NoticeServiceOptions {
  /** true for an unpackaged (development or agent) run; default !app.isPackaged */
  dev?: boolean;
  env?: NodeJS.ProcessEnv;
  /** default app.getPath('userData') */
  dir?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Usage statistics on; default SettingsManager telemetryEnabled !== false */
  telemetryOn?: () => boolean;
  /** asked only while Usage statistics is on; default getOrCreateInstallId() */
  installId?: () => string | null;
  /** asked only while Usage statistics is on; default funnelTelemetry.installToken */
  installToken?: (installId: string) => Promise<string | undefined>;
  /** default: CredentialsManager (Natively key, trial token, own AI keys) */
  credentials?: () => NoticeCredentials;
  /** first retry after a failed save; doubles up to 5 minutes */
  saveRetryMs?: number;
  /** the public keys a packaged run trusts; default NOTICE_PUBLIC_KEYS (tests only) */
  keys?: readonly NoticeKeyEntry[];
  /** default nativelyIdentityHeaders(url); only NOTICE_IDENTITY_HEADERS of it are sent */
  identityHeaders?: (url?: string) => Record<string, string>;
  /** default noticeBuild(buildKind(), isCoreOnlyBuild()) */
  build?: () => NoticeBuild;
}

export interface NoticeCredentials {
  key: string | null;
  trial: string | null;
  ownKeys: boolean;
}

type Timed = { signal: AbortSignal; abort: () => void; done: () => void };
function timed(ms: number): Timed {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  (timer as { unref?: () => void }).unref?.();
  return { signal: controller.signal, abort: () => controller.abort(), done: () => clearTimeout(timer) };
}

/** Reads a body, aborting past `cap` bytes. null on overflow or failure. */
async function readCapped(res: Response, cap: number, t: Timed): Promise<Uint8Array | null> {
  const declared = finiteNumber(res.headers.get('content-length'));
  if (declared !== undefined && declared > cap) { t.abort(); return null; }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > cap) {
      t.abort();
      try { await reader.cancel(); } catch { /* already aborted */ }
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/** Whether a development server may receive the Natively key or trial token: https, or this machine. */
export function devServerTrusted(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

function finiteNumber(v: string | null): number | undefined {
  if (v === null || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function isKeyEntry(v: unknown): v is NoticeKeyEntry {
  const k = v as NoticeKeyEntry;
  return !!k && typeof k === 'object' && typeof k.id === 'string' && typeof k.x === 'string'
    && typeof k.rank === 'number' && Number.isFinite(k.rank);
}

/** The picture's type from its URL's file extension; null for anything else. */
export function mimeForImageUrl(url: string): string | null {
  try {
    const ext = new URL(url).pathname.split('.').pop()?.toLowerCase() ?? '';
    return Object.prototype.hasOwnProperty.call(MIME_BY_EXT, ext) ? MIME_BY_EXT[ext] : null;
  } catch {
    return null;
  }
}

// Each main-process file is its own esbuild bundle, so a module-level singleton
// could exist once per bundle (main.ts starts it, ipcHandlers.ts reads it). The
// one instance lives on globalThis instead, as nativelyIdentity.ts does; the
// hooks other modules call (noticeHooks.ts) find it there.
const SLOT = NOTICE_SERVICE_SLOT;
const holder = globalThis as unknown as Record<symbol, NoticeService | undefined>;

export class NoticeService {
  static getInstance(): NoticeService {
    if (!holder[SLOT]) holder[SLOT] = new NoticeService();
    return holder[SLOT];
  }

  private readonly dev: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly dirOverride: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;
  private readonly opts: NoticeServiceOptions;
  private readonly saveRetryMs: number;
  private client: NoticeClient | null = null;
  private started = false;
  private onChangeFn: (() => void) | null = null;
  private lastIdentity: string | null = null;

  // storage
  private readOnly = false;
  private pending: NoticeState | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** An async write was queued and has not finished: quit must write the latest state itself. */
  private writeInFlight = false;
  /** the client's state object (mutated in place): the newest state to write */
  private lastState: NoticeState | null = null;
  private saveFailures = 0;
  /** Bumped by each synchronous (quit) write; an async write begun before it does not replace it. */
  private syncGen = 0;

  constructor(opts: NoticeServiceOptions = {}) {
    this.dev = opts.dev ?? !app.isPackaged;
    this.env = opts.env ?? process.env;
    this.dirOverride = opts.dir;
    this.fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    this.nowFn = opts.now ?? (() => Date.now());
    this.opts = opts;
    this.saveRetryMs = opts.saveRetryMs ?? SAVE_RETRY_MS;
  }

  /** Called when the held set changes (ipcHandlers sends notices:changed to the launcher). */
  setOnChange(fn: () => void): void {
    this.onChangeFn = fn;
  }

  /** Off when no endpoint applies (an unpackaged run without NATIVELY_NOTICES_URL). */
  enabled(): boolean {
    return this.endpoint() !== null;
  }

  start(): void {
    if (this.started) return;
    if (!this.enabled()) {
      console.log('[Notices] off: an unpackaged run calls only NATIVELY_NOTICES_URL, and it is not set');
      return;
    }
    this.started = true;
    const keys = this.loadKeys();
    if (keys.length === 0) {
      // Nothing could verify: every campaign would come back signature_failed,
      // every day. No checks, no events, nothing sent.
      console.log('[Notices] off: no public keys in this build, so nothing could verify');
      return;
    }
    try {
      this.client = createNoticeClient({
        now: () => this.nowFn(),
        request: (o) => this.request(o),
        postEvents: (events) => this.postEvents(events),
        fetchImage: (url) => this.fetchImage(url),
        sha256Hex: (bytes) => createHash('sha256').update(bytes).digest('hex'),
        verify: verifyEd25519,
        keys,
        imageBase: this.imageBase(),
        load: () => this.load(),
        save: (state) => this.scheduleSave(state),
        installId: () => this.installId(),
        telemetryOn: () => this.telemetryOn(),
        onChange: () => this.emitChange(),
      });
    } catch (e: any) {
      console.warn('[Notices] could not start:', e?.message);
      this.client = null;
      return;
    }
    this.lastIdentity = this.identityFingerprint();
    // The launcher asked for the current notice before the service started (it
    // starts 5 s after launch) and got nothing. A notice held from an earlier
    // run is in the loaded state now, and a 304 or an unchanged answer reports
    // no change, so the launcher is told to read again: now, and once the
    // launch check is through (it may have brought back missing pictures).
    this.emitChange();
    void this.checkIfDue('launch').then(() => this.emitChange());
  }

  private emitChange(): void {
    try { this.onChangeFn?.(); } catch { /* a closed window */ }
  }

  async checkIfDue(reason: NoticeCheckReason, opts?: { force?: boolean }): Promise<void> {
    if (!this.client) return;
    try { await this.client.checkIfDue(reason, opts); } catch { /* the client never throws; belt and braces */ }
  }

  /** The x-natively-notices header of another answer (the usage poll). */
  noteServerVersion(v: string): void {
    if (!this.client) return;
    try { this.client.noteServerVersion(v); } catch { /* never in the caller's way */ }
  }

  /**
   * Credentials were saved (key, trial, provider keys, speech settings...).
   * Cheap: forces a check only when who is calling actually changed.
   */
  noteCredentialsChanged(): void {
    if (!this.client) return;
    const fp = this.identityFingerprint();
    if (fp === this.lastIdentity) return;
    this.lastIdentity = fp;
    void this.checkIfDue('identity_changed', { force: true });
  }

  current(): RendererNotice | null {
    if (!this.client) return null;
    // The state file could not be read: the per-device history (shows, gaps,
    // retirements) is unknown this session, so nothing is shown. Checks go on.
    if (this.readOnly) return null;
    try {
      const c = this.client.current();
      if (!c) return null;
      const images: Record<string, string> = {};
      for (const ref of c.payload.images) {
        const bytes = c.images[ref.id];
        const mime = mimeForImageUrl(ref.url);
        if (!bytes || !mime) continue;
        images[ref.id] = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      }
      return { campaignId: c.campaignId, version: typeof c.version === 'string' ? c.version : '', payload: c.payload, images };
    } catch {
      return null;
    }
  }

  /**
   * True when the client accepted it (a campaign this device holds, a known
   * event). `meta.version` is the version the renderer drew: the event counts
   * against it even if an edited version arrived while the card was open.
   */
  record(campaignId: string, event: NoticeRecordEvent, meta?: { buttonId?: string; version?: string }): boolean {
    if (!this.client || !RECORDABLE.includes(event)) return false;
    try { return this.client.record(campaignId, event, meta) === true; } catch { return false; }
  }

  /** Whether that showing (the drawn version) is a test campaign's, shown on the tester's install only. */
  isTestShowing(campaignId: string, meta?: { version?: string }): boolean {
    if (!this.client) return false;
    try { return this.client.isTestShowing(campaignId, meta) === true; } catch { return false; }
  }

  /**
   * App quit (before-quit, and process exit for the paths that skip it): write
   * what is pending now, and send queued events if the network allows. Safe to
   * call more than once, and harmless if the quit is cancelled: later saves
   * are debounced again as usual.
   */
  shutdown(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    // Nothing pending but an async write still running: the process may exit
    // before its rename, so the newest state is written here (the async write
    // then sees the newer sync generation and keeps this copy).
    const s = this.pending ?? (this.writeInFlight ? this.lastState : null);
    this.pending = null;
    // a failed write keeps it pending, for the process-exit call or a cancelled quit
    if (s && !this.writeSync(s)) this.pending = s;
    try { void this.client?.flush(); } catch { /* quitting */ }
  }

  // ---------- endpoint, keys, identity ----------

  private endpoint(): string | null {
    if (this.dev) {
      // never production from an unpackaged run
      const url = (this.env.NATIVELY_NOTICES_URL || '').trim();
      return /^https?:\/\//i.test(url) ? url.replace(/\/+$/, '') : null;
    }
    return `${nativelyApiBase(this.env)}/v1/notices`;
  }

  /**
   * The one folder pictures may come from: NOTICE_IMAGE_BASE in a packaged
   * app, always. A development run may set NATIVELY_NOTICES_IMAGE_BASE (https,
   * or http on this machine, e.g. the mock server's --images folder).
   */
  private imageBase(): string {
    return noticeImageBase({ packaged: !this.dev, env: this.env as Record<string, string | undefined> });
  }

  private loadKeys(): readonly NoticeKeyEntry[] {
    const compiled = this.opts.keys ?? NOTICE_PUBLIC_KEYS;
    if (!this.dev) return compiled;
    const file = this.env.NATIVELY_NOTICES_TEST_KEYS;
    if (!file) return compiled;
    try {
      const raw = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
      const list = (Array.isArray(raw) ? raw : [raw]).filter(isKeyEntry);
      console.log(`[Notices] development run: ${list.length} test key(s) from NATIVELY_NOTICES_TEST_KEYS`);
      return Object.freeze(list.map((k) => Object.freeze({ id: k.id, rank: k.rank, x: k.x })));
    } catch (e: any) {
      console.warn('[Notices] NATIVELY_NOTICES_TEST_KEYS unreadable, nothing will verify:', e?.message);
      return Object.freeze([]);
    }
  }

  private telemetryOn(): boolean {
    try {
      if (this.opts.telemetryOn) return this.opts.telemetryOn() === true;
      return SettingsManager.getInstance().get('telemetryEnabled') !== false;
    } catch { return false; }
  }

  private installId(): string | null {
    if (!this.telemetryOn()) return null;
    try {
      const id = this.opts.installId
        ? this.opts.installId()
        : (require('../InstallPingManager') as typeof import('../InstallPingManager')).getOrCreateInstallId();
      return typeof id === 'string' && id.length > 0 ? id : null;
    } catch { return null; }
  }

  /** The Natively key, trial token and own-keys flag; the trial placeholder key is no key. */
  private credentials(): NoticeCredentials {
    const c = this.rawCredentials();
    // During a trial the store holds TRIAL_SENTINEL_KEY as the key; the server
    // knows the caller by the trial token instead (as LLMHelper sends it).
    if (c.key === TRIAL_SENTINEL_KEY) return { ...c, key: null };
    return c;
  }

  private rawCredentials(): NoticeCredentials {
    if (this.opts.credentials) {
      try {
        const c = this.opts.credentials();
        return { key: c?.key || null, trial: c?.trial || null, ownKeys: c?.ownKeys === true };
      } catch { return { key: null, trial: null, ownKeys: false }; }
    }
    try {
      const { CredentialsManager } = require('../CredentialsManager') as typeof import('../CredentialsManager');
      const cm = CredentialsManager.getInstance();
      const key = cm.getNativelyApiKey() || null;
      const trial = cm.getTrialToken?.() || null;
      let ownKeys = false;
      // the same stored provider fields Settings → AI providers shows; the Natively key is not one of them
      try { ownKeys = hasOwnAiKey(cm.getAllCredentials() as unknown as Record<string, unknown>); } catch { ownKeys = false; }
      return { key, trial, ownKeys };
    } catch {
      return { key: null, trial: null, ownKeys: false };
    }
  }

  /** Who is calling, hashed: the Natively key, the trial token and the licence header the check sends. */
  private identityFingerprint(): string {
    const { key, trial } = this.credentials();
    const licence = this.identityHeaders();
    const lic = Object.keys(licence).sort().map((k) => `${k}=${licence[k]}`).join('&');
    return createHash('sha256').update(`${key ?? ''}\n${trial ?? ''}\n${lic}`).digest('hex');
  }

  /** NOTICE_IDENTITY_HEADERS of nativelyIdentityHeaders(url), nothing else (never the device id). */
  private identityHeaders(url?: string): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      const all = (this.opts.identityHeaders ?? nativelyIdentityHeaders)(url) ?? {};
      for (const name of NOTICE_IDENTITY_HEADERS) {
        const v = all[name];
        if (typeof v === 'string' && v) out[name] = v;
      }
    } catch { /* best effort */ }
    return out;
  }

  private build(): NoticeBuild {
    try {
      if (this.opts.build) return this.opts.build();
      return noticeBuild(buildKind(), isCoreOnlyBuild());
    } catch { return 'release'; }
  }

  private async headers(url: string): Promise<Record<string, string>> {
    const h: Record<string, string> = { ...this.identityHeaders(url) };
    const { key, trial, ownKeys } = this.credentials();
    // a development server gets the key or trial token only over https or on this machine
    const mayAuth = !this.dev || devServerTrusted(url);
    if (mayAuth && key) h['x-natively-key'] = key;
    else if (mayAuth && trial) h['x-trial-token'] = trial;
    const id = this.installId(); // null while Usage statistics is off
    if (id) {
      h['x-install-id'] = id;
      const token = await this.installToken(id);
      if (token) h['x-install-token'] = token;
    }
    try { h['x-natively-app-version'] = app.getVersion(); } catch { /* unknown */ }
    h['x-natively-platform'] = process.platform;
    h['x-natively-build'] = this.build();
    if (ownKeys) h['x-natively-own-keys'] = '1';
    h['x-natively-notice-schema'] = String(RENDERER_SCHEMA_VERSION);
    return h;
  }

  private async installToken(id: string): Promise<string | undefined> {
    if (!this.telemetryOn()) return undefined;
    try {
      const get = this.opts.installToken
        ?? ((installId: string) => (require('../FunnelTelemetry') as typeof import('../FunnelTelemetry')).funnelTelemetry.installToken(installId));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), REQUEST_TIMEOUT_MS);
        (timer as { unref?: () => void }).unref?.();
      });
      try {
        return await Promise.race([Promise.resolve().then(() => get(id)).catch(() => undefined), timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch { return undefined; }
  }

  // ---------- network ----------

  private async request({ etag }: { etag: string | null }): Promise<NoticeCheckResponse> {
    const url = this.endpoint();
    if (!url) return { status: 'error' };
    let t: Timed | null = null;
    try {
      const headers = await this.headers(url);
      if (etag) headers['If-None-Match'] = etag;
      t = timed(REQUEST_TIMEOUT_MS);
      // a 3xx is a failure (retried on the next check), never followed with the key on
      const res = await this.fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: t.signal });
      if (res.status === 304) {
        return {
          status: 304,
          nextCheckAfterS: finiteNumber(res.headers.get('x-next-check-after')),
          globalGapHours: finiteNumber(res.headers.get('x-global-gap-hours')),
        };
      }
      if (res.status !== 200) return { status: 'error' }; // 503 + Retry-After and the rest
      const bytes = await readCapped(res, MAX_RESPONSE_BYTES, t);
      if (!bytes) return { status: 'error' };
      return { status: 200, etag: res.headers.get('etag'), body: new TextDecoder().decode(bytes) };
    } catch {
      return { status: 'error' };
    } finally {
      t?.done();
    }
  }

  private async postEvents(events: NoticeEvent[]): Promise<boolean> {
    if (!this.telemetryOn()) return false; // the client empties its outbox itself
    const base = this.endpoint();
    if (!base) return false;
    const url = `${base}/events`;
    let t: Timed | null = null;
    try {
      const headers = await this.headers(url);
      headers['content-type'] = 'application/json';
      t = timed(REQUEST_TIMEOUT_MS);
      const res = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ events }), redirect: 'error', signal: t.signal });
      if (res.ok) return true;
      // 400: a batch the server will never take; drop it rather than block the queue
      if (res.status === 400) {
        console.warn('[Notices] events refused as malformed (400); dropped');
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      t?.done();
    }
  }

  private async fetchImage(url: string): Promise<Uint8Array | null> {
    const base = this.imageBase();
    if (typeof url !== 'string' || !url.startsWith(base)) return null;
    const t = timed(IMAGE_TIMEOUT_MS);
    try {
      // a redirect could lead off the one allowed origin: refused
      const res = await this.fetchImpl(url, { method: 'GET', redirect: 'error', signal: t.signal });
      if (!res.ok) return null;
      if (res.url && !res.url.startsWith(base)) { t.abort(); return null; }
      const bytes = await readCapped(res, MAX_IMAGE_BYTES, t);
      return bytes && bytes.length > 0 ? bytes : null;
    } catch {
      return null;
    } finally {
      t.done();
    }
  }

  // ---------- storage ----------

  private filePath(): string {
    return path.join(this.dirOverride ?? app.getPath('userData'), FILE_NAME);
  }

  private load(): unknown {
    const file = this.filePath();
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e: any) {
      if (e?.code === 'ENOENT') return null;
      // Held by another process (an antivirus scanner on Windows): keep the
      // file as it is and work from memory this session, so the per-device
      // limits it holds are not overwritten with a fresh state.
      console.warn(`[Notices] could not read ${FILE_NAME} (${e?.code || e?.message}); not saving this session`);
      this.readOnly = true;
      return null;
    }
    try { return JSON.parse(raw); } catch { return null; }
  }

  private scheduleSave(state: NoticeState): void {
    if (this.readOnly) return;
    this.pending = state;
    this.lastState = state;
    this.armSave(SAVE_DEBOUNCE_MS);
  }

  private armSave(ms: number): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const s = this.pending;
      this.pending = null;
      if (!s) return;
      let json: string;
      try { json = JSON.stringify(s); } catch { return; }
      const gen = this.syncGen;
      this.writeInFlight = true;
      const p = this.writing.then(() => this.writeAsync(s, json, gen)).catch(() => { /* handled inside */ });
      this.writing = p;
      void p.finally(() => { if (this.writing === p) this.writeInFlight = false; });
    }, ms);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }

  private async writeAsync(state: NoticeState, json: string, gen: number): Promise<void> {
    const file = this.filePath();
    const tmp = `${file}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(tmp, json);
      // the quit path has written a newer copy synchronously; keep that one
      if (gen !== this.syncGen) { await fs.promises.unlink(tmp).catch(() => {}); return; }
      await fs.promises.rename(tmp, file);
      this.saveFailures = 0;
      // a quit write landed while the rename ran: the newer state wins
      if (gen !== this.syncGen && this.lastState) this.writeSync(this.lastState);
    } catch (e: any) {
      // Nothing is lost: the state goes back to pending (unless a newer one is
      // already waiting) and the save is retried, with a growing delay.
      console.warn(`[Notices] could not save ${FILE_NAME}:`, e?.message);
      if (!this.pending) this.pending = state;
      const delay = Math.min(SAVE_RETRY_MAX_MS, this.saveRetryMs * 2 ** Math.min(this.saveFailures, 10));
      this.saveFailures += 1;
      this.armSave(delay);
    }
  }

  /** True when written. */
  private writeSync(state: NoticeState): boolean {
    if (this.readOnly) return true;
    const file = this.filePath();
    const tmp = `${file}.quit.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
      this.syncGen += 1;
      return true;
    } catch (e: any) {
      console.warn(`[Notices] could not save ${FILE_NAME} on quit:`, e?.message);
      return false;
    }
  }
}
