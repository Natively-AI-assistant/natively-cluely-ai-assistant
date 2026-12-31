import { noteEvent } from '../../diagnostics/eventTrail';
import { thisComputer } from '../../diagnostics/computer';
import fs from 'fs';
import path from 'path';
import eventCatalogue from './eventCatalogue.json';
import { routeByCatalogue } from './catalogueCore.mjs';
import { scrubErrorMessage } from './scrubCore.mjs';

// Every event name the app sends: exactly the names in eventCatalogue.json (a
// test holds the two equal). A new event needs a catalogue entry; until it has
// one it is still sent, marked uncatalogued.
export type TelemetryEventName =
  // ── App, updates, errors. credential_storage_status is metadata only (booleans,
  // enums, platform), never key contents.
  | 'app_start'
  | 'update_error'
  | 'main_error'
  | 'renderer_error'
  // A native crash's summary, read from its dump; a main-process freeze; a helper
  // process that crashed (electron/diagnostics/).
  | 'native_crash'
  | 'main_freeze'
  | 'child_gone'
  | 'resource_summary'
  | 'memory_high'
  | 'diagnostics_dropped'
  | 'credential_storage_status'
  // ── Meetings and their notes
  | 'meeting_start'
  | 'meeting_stop'
  | 'post_call_summary_started'
  | 'post_call_summary_skipped'
  | 'post_call_summary_completed'
  | 'post_call_summary_failed'
  // ── Modes and Dynamic Actions
  | 'mode_switched'
  | 'dynamic_action_detected'
  | 'dynamic_action_accepted'
  | 'dynamic_action_dismissed'
  // ── Speech. The relay events never carry token, key or transcript text: region,
  // connection kind, close code, latency bucket.
  | 'stt_error'
  | 'relay_session_resolved'
  | 'relay_selected'
  | 'relay_connected'
  | 'relay_failed'
  | 'relay_fallback_used'
  | 'first_transcript_latency_bucket'
  | 'stt_relay_disabled_flag_off'
  // ── AI requests (performance recorder, typed-question race)
  | 'llm_first_token_latency'
  | 'llm_completed'
  | 'provider_error'
  | 'provider_race_started'
  | 'provider_race_won'
  // ── Mode files: search and reranking
  | 'rag_query'
  | 'rag_hit'
  | 'rag_lexical_fallback'
  | 'rag_miss'
  | 'rag_confidence'
  | 'rag_rerank_unavailable'
  | 'rerank_request'
  | 'extension_rerank'
  | 'doc_grounded_hybrid_timeout'
  | 'pi_doc_grounded_retrieval_summary'
  | 'prompt_injection_neutralized'
  // ── Auto Answer (sent from main.ts hooks with the name in a variable)
  | 'auto_answer_candidate'
  | 'auto_answer_ignored'
  | 'auto_answer_judged'
  | 'auto_answer_decision'
  | 'auto_answer_feedback'
  | 'auto_answer_decided'
  // ── One event per answer (answerTraceCore.mjs): who answered, how fast, how it ended
  | 'answer_finished'
  | 'answer_waiting'
  // ── Answer milestones (PiLatencyTracer). Timings, sizes and hashes only, never
  // résumé, job description, transcript or answer text.
  | 'question_submitted'
  | 'what_to_answer_clicked'
  | 'transcript_window_loaded'
  | 'latest_question_extracted'
  | 'intent_classified'
  | 'answer_type_selected'
  | 'context_selected'
  | 'context_build_completed'
  | 'degraded_context'
  | 'provider_request_started'
  | 'first_useful_token'
  | 'first_visible_text'
  | 'provider_timeout'
  | 'response_completed'
  | 'answer_regeneration_started'
  | 'answer_regeneration_succeeded'
  | 'answer_regeneration_failed'
  | 'fallback_answer_used'
  | 'validation_started'
  | 'validation_completed'
  | 'validation_failed'
  | 'repair_used'
  | 'claim_verifier_skipped'
  | 'wta_diversity_guard_checked'
  | 'code_syntax_checked'
  | 'ui_render_completed'
  | 'coding_followup_resolved'
  | 'profile_evidence_diagnostics'
  | 'profile_evidence_selected'
  // ── Code verification after a coding answer (verifyCodingAnswer.ts, through trace.mark)
  | 'code_verify_started'
  | 'code_verify_skipped'
  | 'tests_extracted'
  | 'code_executed'
  | 'code_verify_passed'
  | 'code_verify_failed'
  | 'code_correction_used'
  | 'code_correction_error'
  | 'code_correction_reverified'
  | 'code_verify_error'
  // One meeting's audio, captures and speech connections (electron/audio/meetingAudio.ts)
  | 'meeting_audio'
  | 'capture_started'
  | 'capture_stopped'
  | 'capture_failed'
  | 'capture_fallback'
  | 'audio_devices_changed'
  | 'stt_connected'
  | 'stt_reconnect'
  | 'stt_failover'
  | 'stt_no_text'
  // Settings changes, window trouble and refused shortcuts (telemetry/settingsWindowsShortcuts.ts)
  | 'setting_changed'
  | 'overlay_visibility'
  | 'click_through'
  | 'displays_changed'
  | 'overlay_offscreen'
  | 'renderer_gone'
  | 'renderer_unresponsive'
  | 'renderer_responsive'
  | 'shortcuts_registered'
  | 'shortcut_refused'
  // Permissions, keys and licences, plan limits, updates (telemetry/accountEvents.ts)
  | 'permission_state'
  | 'key_check'
  | 'licence_check'
  | 'quota_exhausted'
  | 'update_check'
  | 'update_downloaded'
  | 'app_updated'
  // How the app is set up, the local models it loads, and a run that ended badly
  // (telemetry/setupSnapshot.ts, telemetry/previousRun.ts)
  | 'device_info'
  | 'app_settings'
  | 'meeting_settings'
  | 'ai_setup'
  | 'speech_setup'
  | 'search_setup'
  | 'local_model'
  | 'previous_run';

export type TelemetrySinkName = 'local-jsonl' | 'posthog' | 'axiom' | 'sentry' | 'natively';

export interface TelemetrySinkConfig {
  name: TelemetrySinkName;
  enabled: boolean;
  endpoint?: string;
  projectId?: string;
  /**
   * Credential for the sink. NEVER logged or echoed; used only to authenticate
   * the outbound POST. PostHog: project API key. Sentry: full DSN. Axiom: token
   * (with `dataset` set). Absent → the sink is treated as unconfigured (silently
   * skipped) even if `enabled` is true.
   */
  apiKey?: string;
  /** Sentry only: full DSN (preferred over apiKey when name === 'sentry'). */
  dsn?: string;
  /** Axiom only: dataset name (paired with `apiKey` = token). */
  dataset?: string;
  /** Optional stable, already-hashed distinct id for PostHog (never a raw key/email). */
  distinctId?: string;
  /** Release/version tag for Sentry events. */
  release?: string;
  /** Environment tag (e.g. 'production'). */
  environment?: string;
}

export interface TelemetryConfig {
  enabled?: boolean;
  localEnabled?: boolean;
  userDataPath?: string;
  logFilePath?: string;
  sinks?: TelemetrySinkConfig[];
  /**
   * Dev/test-only structured debug metadata merged into EVERY event's
   * `properties` (under `debug`). Used by evals/real-UI to attach the
   * answerType/intent/selectedContextLayers/provider/model/timings snapshot
   * without polluting production logs. Still passes through the sanitizer,
   * so it must carry metadata (names/sizes/hashes), never raw content.
   */
  debugMetadata?: Record<string, unknown> | null;
  /**
   * The event catalogue to enforce (eventCatalogue.json by default). Tests pass
   * their own entries to exercise the `relay: false` and `expected: true` flags.
   */
  catalogue?: unknown;
}

export interface TelemetryEventInput {
  name: TelemetryEventName | string;
  sessionId?: string;
  modeId?: string;
  provider?: string;
  durationMs?: number;
  status?: string;
  /**
   * The meeting the event is about, when that may not be the running one (the
   * notes of a meeting are written after it, perhaps during the next). Left
   * out: the running meeting (setMeetingId).
   */
  meetingId?: string;
  properties?: Record<string, unknown>;
}

export interface TelemetryRecord {
  name: string;
  timestamp: string;
  sessionId?: string;
  modeId?: string;
  provider?: string;
  durationMs?: number;
  status?: string;
  /** The meeting the event belongs to: the id the meeting is saved under. */
  meeting_id?: string;
  /** The event's place in this launch, from 1. A number the server never gets is an event that was lost. */
  seq?: number;
  properties: Record<string, unknown>;
}

const DEFAULT_FILE_NAME = 'telemetry.jsonl';
/** A local log of this size becomes telemetry.jsonl.1, the only older copy: natively_debug.log's limit (main.ts). */
const LOCAL_MAX_BYTES = 10 * 1024 * 1024;
/** crypto.randomUUID's shape: the only meeting id the server keeps. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The one free-text property an event may carry, scrubbed (see sanitizeObject). */
const ERROR_MESSAGE_KEY = 'error_message';
const REDACTED = '[REDACTED]';
const REMOVED = '[REMOVED]';

// Sensitive-key match: any property whose name ends with one of these tokens
// is REDACTED. The list intentionally includes everything that has ever
// carried verbatim user content (queries, chunks, transcripts, prompts,
// error bodies, free-form error messages). Add to this list when introducing
// any new free-text property — telemetry should never carry raw user input.
const SENSITIVE_KEY_RE = /(api[_-]?key|authorization|bearer|token|secret|password|credential|raw[_-]?(transcript|prompt|reference|content|query|resume|jd|persona|negotiation)|transcript(text)?|prompt|reference(content)?|evidence(text)?|screenshot(path)?|image(path)?|error(body|response|message)?|responsebody|body|query(text|string)?|user(input|message)|chunk(text|content)?|snippet(text)?|resume(text)?|persona(text)?|negotiation(text|script|context)?|jd(text|content)?|customcontext|customnotes|notes|note|answer(text)?|question(text)?|latestquestion|salary|compensation|content|text)$/i;
// REMOVE_VALUE_KEY_RE matches a strict subset of the above for which we drop
// the value entirely (not just redact). Used for keys that are guaranteed-
// bulky raw text — we don't want a 16KB transcript field in a log line even
// with [REDACTED] in place.
const REMOVE_VALUE_KEY_RE = /(raw[_-]?(transcript|prompt|reference|content|query|resume|jd|persona|negotiation)|transcript(text)?|prompt|reference(content)?|evidence(text)?|screenshot(path)?|image(path)?|error(body|response)?|responsebody|body|query(text|string)?|user(input|message)|chunk(text|content)?|snippet(text)?|resume(text)?|persona(text)?|negotiation(text|script|context)?|jd(text|content)?|customcontext|customnotes|notes|note|answer(text)?|question(text)?|latestquestion|content|text)$/i;
const API_KEY_VALUE_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._~+\/=:-]{12,}/gi,
  /natively_sk_[A-Za-z0-9._-]+/gi,
  /sk-[A-Za-z0-9]{20,}/gi,
  /gsk_[A-Za-z0-9]{20,}/gi,
  /dg_[A-Za-z0-9]{20,}/gi,
  /[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g,
];

/**
 * A monotonic timing span. Created by `telemetryService.startSpan(name)`,
 * closed by `.end()` / `.endWith(status, extraProps)`. On close it emits ONE
 * telemetry event with `durationMs` measured from a monotonic clock
 * (`performance.now()` when available — immune to wall-clock adjustments).
 * Closing twice is a no-op. Spans are cheap and non-blocking; they never throw.
 */
export class TelemetrySpan {
  private startedAt: number;
  private ended = false;
  constructor(
    private readonly service: TelemetryService,
    private readonly name: TelemetryEventName | string,
    private readonly base: Omit<TelemetryEventInput, 'name' | 'durationMs'> = {},
  ) {
    this.startedAt = monotonicNow();
  }
  /** Elapsed ms since the span started, without closing it. */
  elapsedMs(): number {
    return Math.max(0, Math.round(monotonicNow() - this.startedAt));
  }
  /** Close the span and emit the event. Safe to call once; later calls no-op. */
  end(extraProps?: Record<string, unknown>): number {
    if (this.ended) return 0;
    this.ended = true;
    const durationMs = this.elapsedMs();
    this.service.track({
      ...this.base,
      name: this.name,
      durationMs,
      properties: { ...(this.base.properties ?? {}), ...(extraProps ?? {}) },
    });
    return durationMs;
  }
  /** Close with an explicit status (e.g. 'ok' | 'timeout' | 'error'). */
  endWith(status: string, extraProps?: Record<string, unknown>): number {
    if (this.ended) return 0;
    this.ended = true;
    const durationMs = this.elapsedMs();
    this.service.track({
      ...this.base,
      name: this.name,
      durationMs,
      status,
      properties: { ...(this.base.properties ?? {}), ...(extraProps ?? {}) },
    });
    return durationMs;
  }
}

function monotonicNow(): number {
  // performance.now() exists in Electron main + renderer; fall back to Date.now.
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p: any = (globalThis as any).performance;
    if (p && typeof p.now === 'function') return p.now();
  } catch { /* ignore */ }
  return Date.now();
}

export class TelemetryService {
  private enabled: boolean;
  private localEnabled: boolean;
  private logFilePath: string;
  private sinks: TelemetrySinkConfig[];
  private debugMetadata: Record<string, unknown> | null;
  /**
   * The 'natively' sink: records go to our own server, which forwards them to
   * Axiom / Sentry / PostHog with its keys (desktopRelayCore.mjs). Set by
   * main.ts in packaged builds; null = the sink is a no-op.
   */
  private relay: ((record: TelemetryRecord) => void) | null = null;
  private seq = 0;
  private meetingId: string | null = null;
  private readonly catalogue: unknown;
  /** Uncatalogued names already warned about: one console warning per name per launch. */
  private readonly warnedUncatalogued = new Set<string>();

  setRelay(relay: ((record: TelemetryRecord) => void) | null): void {
    this.relay = relay;
  }

  /** The running meeting (the id it will be saved under), or null when none runs. Every event carries it until then. */
  setMeetingId(id: string | null): void {
    this.meetingId = id;
  }

  /** Whether a meeting runs, also with Usage statistics off (the relay sends nothing until it ends). */
  meetingRunning(): boolean {
    return this.meetingId !== null;
  }

  constructor(config: TelemetryConfig = {}) {
    this.enabled = config.enabled !== false;
    this.localEnabled = config.localEnabled !== false;
    this.sinks = config.sinks ?? [];
    this.debugMetadata = config.debugMetadata ?? null;
    this.logFilePath = config.logFilePath ?? path.join(config.userDataPath ?? process.cwd(), 'logs', DEFAULT_FILE_NAME);
    this.catalogue = config.catalogue ?? eventCatalogue;
  }

  /**
   * Phase 6 — runtime reconfiguration so the shared singleton can switch from
   * a process.cwd()-relative log path to the real Electron userData path once
   * the app is ready. Settings changes (enable/disable telemetry) also flow
   * through here. Never mutates the in-memory log buffer — old events stay
   * where they were written.
   */
  configure(config: TelemetryConfig): void {
    if (typeof config.enabled === 'boolean') this.enabled = config.enabled;
    if (typeof config.localEnabled === 'boolean') this.localEnabled = config.localEnabled;
    if (Array.isArray(config.sinks)) this.sinks = config.sinks;
    if (config.logFilePath) {
      this.logFilePath = config.logFilePath;
    } else if (config.userDataPath) {
      this.logFilePath = path.join(config.userDataPath, 'logs', DEFAULT_FILE_NAME);
    }
    // `null` explicitly clears; `undefined` leaves the current value untouched.
    if (config.debugMetadata !== undefined) this.debugMetadata = config.debugMetadata;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getLogFilePath(): string {
    return this.logFilePath;
  }

  /**
   * Set/clear the dev/test-only debug-metadata snapshot merged into every
   * event under `properties.debug`. Pass `null` to clear. No-op in production
   * unless a caller opts in (the eval harnesses do; the app does not).
   */
  setDebugMetadata(metadata: Record<string, unknown> | null): void {
    this.debugMetadata = metadata;
  }

  /** Convenience alias for `track({ name, properties })`. */
  record(name: TelemetryEventName | string, properties?: Record<string, unknown>): void {
    this.track({ name, properties });
  }

  /**
   * Start a timing span. The returned span emits one event with `durationMs`
   * (monotonic) when `.end()`/`.endWith()` is called. Use for the live-path
   * stage timings (context build, provider connect, etc.).
   */
  startSpan(
    name: TelemetryEventName | string,
    base: Omit<TelemetryEventInput, 'name' | 'durationMs'> = {},
  ): TelemetrySpan {
    return new TelemetrySpan(this, name, base);
  }

  track(input: TelemetryEventInput): void {
    if (!this.enabled) return;

    // HARD CONTRACT: telemetry must NEVER throw or block on the live answer
    // path. Every span/trace mark routes through here, all inside the engine's
    // outer try — an exception would be swallowed into the answer's catch and
    // abort the response. So the whole body is guarded; a sanitizer/caller-prop
    // edge can at worst drop the event, never break the app.
    try {
      const sanitized = sanitizeTelemetryProperties(input.properties ?? {});
      const { debug: evDebug, ...callerProps } = (sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)) ? sanitized : {};

      // Dev/test debug metadata (the global snapshot, overridden by an
      // event-level `debug` object) goes under `debug` in the LOCAL line only:
      // it is not a catalogued field, so no remote sink sees it. Sanitized.
      const evDebugObj = (evDebug && typeof evDebug === 'object' && !Array.isArray(evDebug)) ? (evDebug as Record<string, unknown>) : null;
      const debug = this.debugMetadata
        ? { ...sanitizeTelemetryProperties(this.debugMetadata), ...(evDebugObj ?? {}) }
        : evDebugObj;

      // Hold the event to its catalogue entry: only listed fields of the
      // listed type survive; an unknown name is sent with the sanitized fields
      // and marked uncatalogued (catalogueCore.mjs). A report whose entry asks
      // for the computer gets it here.
      const routed = routeByCatalogue({ name: String(input.name), properties: callerProps }, this.catalogue, thisComputer());
      if (!routed.known) this.warnUncatalogued(String(input.name));

      if (routed.known) noteEvent(routed.event.name);

      const record: TelemetryRecord = {
        name: String(input.name),
        timestamp: new Date().toISOString(),
        properties: routed.event.properties,
      };

      if (input.sessionId) record.sessionId = String(input.sessionId);
      if (input.modeId) record.modeId = String(input.modeId);
      if (input.provider) record.provider = String(input.provider);
      if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)) record.durationMs = input.durationMs;
      if (input.status) record.status = String(input.status);
      const meetingId = input.meetingId ?? this.meetingId;
      if (meetingId && UUID_RE.test(meetingId)) record.meeting_id = meetingId;
      // Only what goes to our server is numbered, so a gap there is a loss and
      // never an event that was not meant to go.
      if (routed.relay && this.relay && this.sinks.some((s) => s.enabled && s.name === 'natively')) record.seq = ++this.seq;

      if (this.localEnabled) {
        this.appendLocal(debug ? { ...record, properties: { ...record.properties, debug } } : record);
      }

      // `relay: false` in the catalogue: the local log only, no remote sink.
      if (!routed.relay) return;

      for (const sink of this.sinks) {
        if (!sink.enabled || sink.name === 'local-jsonl') continue;
        // Fire-and-forget remote dispatch. Each sender is fully guarded and
        // returns immediately — telemetry must never block or break the app.
        this.dispatchToSink(sink, record);
      }
    } catch {
      // Telemetry must never break app behavior.
    }
  }

  private warnUncatalogued(name: string): void {
    if (this.warnedUncatalogued.has(name)) return;
    this.warnedUncatalogued.add(name);
    try {
      console.warn(`[telemetry] "${name}" is not in eventCatalogue.json: sent as uncatalogued. Add an entry for it.`);
    } catch { /* never throw */ }
  }

  /**
   * Send one record to a remote sink. Dependency-free (raw fetch), non-blocking
   * (3s timeout, swallowed rejections), no-op when the sink lacks a credential.
   * NEVER ships a raw key/token — the record's properties are already sanitized;
   * the sink credential authenticates the transport only.
   */
  private dispatchToSink(sink: TelemetrySinkConfig, record: TelemetryRecord): void {
    try {
      const f: typeof fetch | undefined = (globalThis as { fetch?: typeof fetch }).fetch;
      if (typeof f !== 'function') return;

      const post = (url: string, opts: RequestInit) => {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          f(url, { ...opts, signal: controller.signal })
            .catch(() => {})
            .finally(() => clearTimeout(timer));
        } catch {
          // never throw
        }
      };

      if (sink.name === 'natively') {
        // Our own server: no key in the app. The relay queues and batches.
        this.relay?.(record);
        return;
      }

      if (sink.name === 'posthog') {
        const apiKey = sink.apiKey;
        if (!apiKey) return; // unconfigured
        const host = (sink.endpoint || 'https://app.posthog.com').replace(/\/$/, '');
        post(`${host}/capture/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: apiKey,
            event: record.name,
            distinct_id: sink.distinctId || 'natively-desktop',
            properties: {
              ...record.properties,
              ...(record.sessionId ? { session_id: record.sessionId } : {}),
              ...(record.modeId ? { mode_id: record.modeId } : {}),
              ...(record.provider ? { provider: record.provider } : {}),
              ...(typeof record.durationMs === 'number' ? { duration_ms: record.durationMs } : {}),
              ...(record.status ? { status: record.status } : {}),
              $lib: 'natively-desktop',
            },
            timestamp: record.timestamp,
          }),
        });
        return;
      }

      if (sink.name === 'axiom') {
        const token = sink.apiKey;
        const dataset = sink.dataset || sink.endpoint;
        if (!token || !dataset) return;
        post(`https://api.axiom.co/v1/datasets/${encodeURIComponent(dataset)}/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify([{ _time: record.timestamp, kind: record.name, source: 'desktop', ...record.properties,
            ...(record.sessionId ? { session_id: record.sessionId } : {}),
            ...(record.provider ? { provider: record.provider } : {}),
            ...(typeof record.durationMs === 'number' ? { duration_ms: record.durationMs } : {}),
            ...(record.status ? { status: record.status } : {}) }]),
        });
        return;
      }

      if (sink.name === 'sentry') {
        // Only ERROR-ish events go to Sentry — it's not an analytics sink. We
        // forward records whose status looks like a failure or whose name marks
        // an error/crash; everything else is skipped (analytics belongs in
        // PostHog/Axiom).
        const looksError = record.status === 'error' || record.status === 'failed'
          || /error|fail|crash|reject/i.test(record.name);
        if (!looksError) return;
        // An expected failure (a denied permission, a mistyped key) is not a
        // bug: the server keeps these out of Sentry too.
        if (record.properties.expected === true) return;
        const parsed = parseClientSentryDsn(sink.dsn || sink.apiKey);
        if (!parsed) return;
        const eventId = randomClientHex32();
        const event = {
          event_id: eventId,
          timestamp: record.timestamp,
          platform: 'node',
          level: 'error',
          logger: 'natively-desktop',
          release: sink.release || 'unknown',
          environment: sink.environment || 'production',
          tags: { service: 'natively-desktop', event: record.name, ...(record.provider ? { provider: record.provider } : {}) },
          extra: { ...record.properties, ...(record.status ? { status: record.status } : {}) },
          message: { formatted: `desktop:${record.name}${record.status ? ` (${record.status})` : ''}` },
        };
        const header = JSON.stringify({ event_id: eventId, sent_at: record.timestamp, dsn: parsed.dsn });
        const itemHeader = JSON.stringify({ type: 'event' });
        post(parsed.envelopeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': parsed.authHeader },
          body: `${header}\n${itemHeader}\n${JSON.stringify(event)}\n`,
        });
        return;
      }
    } catch {
      // never throw from telemetry dispatch
    }
  }

  private appendLocal(record: TelemetryRecord): void {
    try {
      fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
      try {
        if (fs.statSync(this.logFilePath).size >= LOCAL_MAX_BYTES) fs.renameSync(this.logFilePath, `${this.logFilePath}.1`);
      } catch { /* no log yet, or another program holds it: the next event tries again */ }
      fs.appendFileSync(this.logFilePath, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      // Telemetry must never break app behavior.
    }
  }
}

export function sanitizeTelemetryProperties(properties: Record<string, unknown>): Record<string, unknown> {
  return sanitizeObject(properties, new WeakSet()) as Record<string, unknown>;
}

function sanitizeObject(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return Number.isNaN(value) ? null : value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;

  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map(item => sanitizeObject(item, seen)).filter(item => item !== undefined);
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);

    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === ERROR_MESSAGE_KEY) {
        // The one free-text field: kept only scrubbed (paths, emails, keys,
        // hosts, queries removed: scrubCore.mjs, the server's rules) and at
        // most 300 characters. Anything but text is dropped.
        if (typeof child === 'string' || typeof child === 'number') output[key] = scrubErrorMessage(String(child));
      } else if (REMOVE_VALUE_KEY_RE.test(key)) {
        output[key] = REMOVED;
      } else if (SENSITIVE_KEY_RE.test(key)) {
        output[key] = REDACTED;
      } else {
        const sanitized = sanitizeObject(child, seen);
        if (sanitized !== undefined) output[key] = sanitized;
      }
    }
    return output;
  }

  return undefined;
}

function redactString(value: string): string {
  let redacted = value;
  for (const pattern of API_KEY_VALUE_PATTERNS) {
    redacted = redacted.replace(pattern, REDACTED);
  }
  return redacted;
}

// ── Client Sentry helpers (raw-HTTP envelope; no @sentry/electron dependency) ──

interface ParsedSentryDsn { dsn: string; envelopeUrl: string; authHeader: string }

/** Parse a Sentry DSN into ingest URL + auth header. Returns null if absent/invalid. */
export function parseClientSentryDsn(dsn: string | undefined): ParsedSentryDsn | null {
  if (!dsn || typeof dsn !== 'string') return null;
  try {
    const u = new URL(dsn);
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\//, '');
    if (!publicKey || !projectId) return null;
    return {
      dsn,
      envelopeUrl: `${u.protocol}//${u.host}/api/${projectId}/envelope/`,
      authHeader: `Sentry sentry_version=7, sentry_client=natively-desktop/1.0, sentry_key=${publicKey}`,
    };
  } catch {
    return null;
  }
}

/** 32-hex event id, dependency-free (no node:crypto import needed in the renderer-safe path). */
function randomClientHex32(): string {
  let s = '';
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

export const telemetryService = new TelemetryService();
