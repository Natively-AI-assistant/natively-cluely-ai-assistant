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
import { NOTICE_IMAGE_BASE, NOTICE_PUBLIC_KEYS, type NoticeKeyEntry } from '../../../src/lib/notices/noticeKeys.mjs';
import { RENDERER_SCHEMA_VERSION, type NoticePayload } from '../../../src/lib/notices/noticeSchema.mjs';
import { hasOwnAiKey } from '../../../src/lib/trialPolicy.mjs';
import { nativelyApiBase } from '../nativelyApiBase';
import { nativelyIdentityHeaders } from '../nativelyIdentity';
import { buildKind } from '../telemetry/buildInfo';
import { SettingsManager } from '../SettingsManager';

export interface RendererNotice {
  campaignId: string;
  payload: NoticePayload;
  /** image id → data: URL (png, jpeg or webp only) */
  images: Record<string, string>;
}

export const REQUEST_TIMEOUT_MS = 10_000;
export const IMAGE_TIMEOUT_MS = 15_000;
export const SAVE_DEBOUNCE_MS = 500;
const FILE_NAME = 'server-notices.json';
// Several campaigns of up to 4 × 1 MiB pictures fit well inside this; a larger
// answer is treated as a server error.
const MAX_RESPONSE_CHARS = 16 * 1024 * 1024;
const RECORDABLE: readonly NoticeRecordEvent[] = ['shown', 'clicked', 'closed', 'render_failed'];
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
}

type Timed = { signal: AbortSignal; abort: () => void; done: () => void };
function timed(ms: number): Timed {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  (timer as { unref?: () => void }).unref?.();
  return { signal: controller.signal, abort: () => controller.abort(), done: () => clearTimeout(timer) };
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
// one instance lives on globalThis instead, as nativelyIdentity.ts does.
const SLOT = Symbol.for('natively.notices.service');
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
  private client: NoticeClient | null = null;
  private started = false;
  private onChangeFn: (() => void) | null = null;
  private lastIdentity: string | null = null;

  // storage
  private readOnly = false;
  private pending: NoticeState | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** Bumped by each synchronous (quit) write; an async write begun before it does not replace it. */
  private syncGen = 0;

  constructor(opts: NoticeServiceOptions = {}) {
    this.dev = opts.dev ?? !app.isPackaged;
    this.env = opts.env ?? process.env;
    this.dirOverride = opts.dir;
    this.fetchImpl = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    this.nowFn = opts.now ?? (() => Date.now());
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
    try {
      this.client = createNoticeClient({
        now: () => this.nowFn(),
        request: (o) => this.request(o),
        postEvents: (events) => this.postEvents(events),
        fetchImage: (url) => this.fetchImage(url),
        sha256Hex: (bytes) => createHash('sha256').update(bytes).digest('hex'),
        verify: verifyEd25519,
        keys: this.loadKeys(),
        load: () => this.load(),
        save: (state) => this.scheduleSave(state),
        installId: () => this.installId(),
        telemetryOn: () => this.telemetryOn(),
        onChange: () => {
          try { this.onChangeFn?.(); } catch { /* a closed window */ }
        },
      });
    } catch (e: any) {
      console.warn('[Notices] could not start:', e?.message);
      this.client = null;
      return;
    }
    this.lastIdentity = this.identityFingerprint();
    void this.checkIfDue('launch');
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
      return { campaignId: c.campaignId, payload: c.payload, images };
    } catch {
      return null;
    }
  }

  record(campaignId: string, event: NoticeRecordEvent, meta?: { buttonId?: string }): void {
    if (!this.client || !RECORDABLE.includes(event)) return;
    try { this.client.record(campaignId, event, meta); } catch { /* never throws into IPC */ }
  }

  /**
   * App quit (before-quit, and process exit for the paths that skip it): write
   * what is pending now, and send queued events if the network allows. Safe to
   * call more than once, and harmless if the quit is cancelled: later saves
   * are debounced again as usual.
   */
  shutdown(): void {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const s = this.pending;
    this.pending = null;
    if (s) this.writeSync(s);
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

  private loadKeys(): readonly NoticeKeyEntry[] {
    if (!this.dev) return NOTICE_PUBLIC_KEYS;
    const file = this.env.NATIVELY_NOTICES_TEST_KEYS;
    if (!file) return NOTICE_PUBLIC_KEYS;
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
    try { return SettingsManager.getInstance().get('telemetryEnabled') !== false; } catch { return false; }
  }

  private installId(): string | null {
    if (!this.telemetryOn()) return null;
    try {
      const id = (require('../InstallPingManager') as typeof import('../InstallPingManager')).getOrCreateInstallId();
      return typeof id === 'string' && id.length > 0 ? id : null;
    } catch { return null; }
  }

  private credentials(): { key: string | null; trial: string | null; ownKeys: boolean } {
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

  /** Who is calling, hashed: the Natively key, the trial token and the licence headers. */
  private identityFingerprint(): string {
    const { key, trial } = this.credentials();
    let licence: Record<string, string> = {};
    try { licence = nativelyIdentityHeaders(); } catch { licence = {}; }
    const lic = Object.keys(licence).sort().map((k) => `${k}=${licence[k]}`).join('&');
    return createHash('sha256').update(`${key ?? ''}\n${trial ?? ''}\n${lic}`).digest('hex');
  }

  private async headers(url: string): Promise<Record<string, string>> {
    const h: Record<string, string> = {};
    try { Object.assign(h, nativelyIdentityHeaders(url)); } catch { /* best effort */ }
    const { key, trial, ownKeys } = this.credentials();
    if (key) h['x-natively-key'] = key;
    else if (trial) h['x-trial-token'] = trial;
    const id = this.installId(); // null while Usage statistics is off
    if (id) {
      h['x-install-id'] = id;
      const token = await this.installToken(id);
      if (token) h['x-install-token'] = token;
    }
    try { h['x-natively-app-version'] = app.getVersion(); } catch { /* unknown */ }
    h['x-natively-platform'] = process.platform;
    try { h['x-natively-build'] = buildKind() === 'dev' ? 'dev' : 'release'; } catch { h['x-natively-build'] = 'release'; }
    if (ownKeys) h['x-natively-own-keys'] = '1';
    h['x-natively-notice-schema'] = String(RENDERER_SCHEMA_VERSION);
    return h;
  }

  private async installToken(id: string): Promise<string | undefined> {
    if (SettingsManager.getInstance().get('telemetryEnabled') === false) return undefined;
    try {
      const { funnelTelemetry } = require('../FunnelTelemetry') as typeof import('../FunnelTelemetry');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), REQUEST_TIMEOUT_MS);
        (timer as { unref?: () => void }).unref?.();
      });
      try {
        return await Promise.race([funnelTelemetry.installToken(id).catch(() => undefined), timeout]);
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
      const res = await this.fetchImpl(url, { method: 'GET', headers, signal: t.signal });
      if (res.status === 304) {
        return {
          status: 304,
          nextCheckAfterS: finiteNumber(res.headers.get('x-next-check-after')),
          globalGapHours: finiteNumber(res.headers.get('x-global-gap-hours')),
        };
      }
      if (res.status !== 200) return { status: 'error' }; // 503 + Retry-After and the rest
      const text = await res.text();
      if (text.length > MAX_RESPONSE_CHARS) return { status: 'error' };
      return { status: 200, etag: res.headers.get('etag'), body: text };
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
      const res = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ events }), signal: t.signal });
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
    if (typeof url !== 'string' || !url.startsWith(NOTICE_IMAGE_BASE)) return null;
    const t = timed(IMAGE_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, { method: 'GET', signal: t.signal });
      if (!res.ok || !res.body) return null;
      const declared = finiteNumber(res.headers.get('content-length'));
      if (declared !== undefined && declared > MAX_IMAGE_BYTES) { t.abort(); return null; }
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_IMAGE_BYTES) {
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
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const s = this.pending;
      this.pending = null;
      if (!s) return;
      let json: string;
      try { json = JSON.stringify(s); } catch { return; }
      const gen = this.syncGen;
      this.writing = this.writing.then(() => this.writeAsync(json, gen)).catch(() => { /* logged inside */ });
    }, SAVE_DEBOUNCE_MS);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }

  private async writeAsync(json: string, gen: number): Promise<void> {
    const file = this.filePath();
    const tmp = `${file}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(tmp, json);
      // the quit path has written a newer copy synchronously; keep that one
      if (gen !== this.syncGen) { await fs.promises.unlink(tmp).catch(() => {}); return; }
      await fs.promises.rename(tmp, file);
    } catch (e: any) {
      // memory keeps the state; the next save retries
      console.warn(`[Notices] could not save ${FILE_NAME}:`, e?.message);
    }
  }

  private writeSync(state: NoticeState): void {
    if (this.readOnly) return;
    const file = this.filePath();
    const tmp = `${file}.quit.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
      this.syncGen += 1;
    } catch (e: any) {
      console.warn(`[Notices] could not save ${FILE_NAME} on quit:`, e?.message);
    }
  }
}
