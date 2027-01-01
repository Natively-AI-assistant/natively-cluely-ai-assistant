/**
 * Funnel telemetry: the main-process half.
 *
 * What gets recorded and why is in src/lib/funnel/ (the catalogue, the queue,
 * the decisions). This file is only the Electron wiring around them: where the
 * queue and the state live on disk, when the timer runs, and the handful of
 * moments the main process reports for itself.
 *
 * WHO IT REPORTS FOR. Every install, with or without a key — that is the point
 * (see funnelClient.mjs) — and, since 2026-10-01, the PERSON behind it: events
 * carry the device id (the hardware id the app already sends for trials and
 * licences), and requests carry the trial token and Natively key the app
 * holds, from which the server works out the trial and the account.
 *
 * WHEN IT IS OFF
 *   - The user turned telemetry off (settings `telemetryEnabled: false`).
 *   - The build is not packaged. A development or agent launch must never
 *     report to production: `dev:agent` starts on fresh user data every time,
 *     and each launch would read as a new install. Set NATIVELY_FUNNEL_ENDPOINT
 *     to exercise the pipeline in development against a server of your own.
 *   - NATIVELY_FUNNEL_ENABLED=0 (development and terminal launches only; a
 *     packaged app inherits no environment — the server's FUNNEL_EVENTS_ENABLED
 *     is the switch that reaches a shipped fleet, and this queue holds through it).
 *
 * No platform branches: files go through app.getPath('userData') and node:path,
 * and the platform is reported as process.platform says it.
 */

import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { LastCheckout } from '../../src/types/lastCheckout';
import { createFunnelClient, type FunnelClient, type FunnelTrackResult } from '../../src/lib/funnel/funnelClient.mjs';
import {
    normalizeFunnelState, isFirstRun, localDay, daysSince, minutesSince, type FunnelState,
    normalizeOpenMeeting, cutOffMeeting, type OpenMeeting,
} from '../../src/lib/funnel/funnelState.mjs';
import { ANSWER_FAILURE_CAUSES, type FunnelProps, type FunnelEntitlement } from '../../src/lib/funnel/funnelCatalog.mjs';
import { tagCheckoutUrl, viaWebsiteCheckout } from '../../src/lib/funnel/checkoutLinks.mjs';
import { answerPressProps, type AnswerPressKind } from '../../src/lib/funnel/answerPress.mjs';
import { speechRoute, isSpeechFailureCause } from '../../src/lib/funnel/speechFailure.mjs';
import { AutoAnswerMeeting } from '../../src/lib/funnel/autoAnswerMeeting.mjs';
import { createInstallRegistrar, INSTALL_MEETING_REST_MS, type InstallRegistrar } from '../../src/lib/funnel/funnelInstall.mjs';
import { getAppSessionId, usageFlagEnabled } from './UsageOutbox';
import { SettingsManager } from './SettingsManager';
import { nativelyApiBase } from './nativelyApiBase';
import { nativelyIdentityHeaders } from './nativelyIdentity';
import { normalizeMeetingSurface, type MeetingSurface } from '../utils/meetingSurface';
import { NOTEPAD_ACTIONS, NOTE_RECIPE_IDS } from '../../src/lib/funnel/funnelCatalog.mjs';
import { summarizeRunEnd, processGoneProps } from '../../src/lib/funnel/runEnd.mjs';
import { LifecycleTracker, type ProcessGoneInfo } from '../utils/lifecycleTracker';

const NATIVELY_API_URL = nativelyApiBase();
const DISPATCH_INTERVAL_MS = 30_000;
// Nothing leaves, and the registration puzzle does not start, until the app
// has been up this long: launch belongs to the user.
const FIRST_TICK_MS = 30_000;
const MAX_STORED_TOKENS = 5;
const QUEUE_FILE = 'funnel_queue.json';
const STATE_FILE = 'funnel_state.json';

/** Who this is: the device, and the credentials the server can identify the account from. */
export interface FunnelIdentity {
    /** The hardware id; undefined when the machine has none. */
    deviceId?: string;
    trialToken?: string;
    /** The Natively API key. Never the trial sentinel. */
    apiKey?: string;
}

/** What the rest of the main process knows about this install right now. */
export interface FunnelSnapshot {
    entitlement: FunnelEntitlement;
    hasOwnAi: boolean;
    hasApiKey: boolean;
    hasPro: boolean;
    meetingAi: 'natively' | 'own' | 'none';
}

interface StoredState extends FunnelState {
    /** True when this install began life with this code: only then is "first" meaningful. */
    newInstall: boolean;
    /** The local day `featuresUsed` belongs to, and the features already reported for it. */
    featuresDay: string;
    featuresUsed: string[];
    /** Registration tokens the server issued, by install id (funnelInstall.mjs). */
    tokens: Record<string, string>;
    /** A meeting that is running, or one a past launch never saw end (funnelState.mjs). */
    openMeeting: OpenMeeting | null;
    /** The local day `failuresReported` belongs to, and the failure causes already reported for it. */
    failuresDay: string;
    failuresReported: string[];
    /** The last run whose end was reported (app_run_ended), as runEnd.mjs keys it. */
    runEndReported: string;
    /** The last checkout link opened while Usage statistics was on (enums and a yes/no), for the purchase survey. */
    lastCheckout: LastCheckout | null;
}

/** A stored last checkout, or null for anything that is not exactly one. */
function normalizeLastCheckout(raw: any): LastCheckout | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.at !== 'number' || !Number.isFinite(raw.at) || raw.at <= 0) return null;
    if (raw.product !== null && typeof raw.product !== 'string') return null;
    if (typeof raw.surface !== 'string' || typeof raw.paidAtCheckout !== 'boolean') return null;
    return { at: raw.at, product: raw.product === null ? null : raw.product.slice(0, 40), surface: raw.surface.slice(0, 40), paidAtCheckout: raw.paidAtCheckout };
}

export class FunnelTelemetry {
    private static instance: FunnelTelemetry | null = null;
    private client: FunnelClient | null = null;
    private snapshot: (() => FunnelSnapshot) | null = null;
    private identity: (() => FunnelIdentity) | null = null;
    private registrar: InstallRegistrar | null = null;
    private answersAtMeetingStart = 0;
    private timer: NodeJS.Timeout | null = null;
    private state: StoredState | null = null;
    private meetingStartedAt: number | null = null;
    /** process_gone: subscribed to the lifecycle tracker, and how many this run has reported. */
    private processGoneWired = false;
    private processGoneSent = 0;
    /** A process_gone report was queued this run: registration may work (slowly) during a meeting. */
    private crashReportWaiting = false;
    private meetingWasFirst = false;
    // The running meeting is a Resume of a saved one (2026-11-02).
    private meetingWasResumed = false;
    /** What to answer presses in the running meeting, by what they gave (src/lib/funnel/answerPress.mjs). */
    private meetingPresses: Record<AnswerPressKind, number> = { answered: 0, message: 0, empty: 0, failed: 0 };
    /** Presses still running, by when they started. */
    private pressesWaiting = new Map<number, number>();
    private pressSeq = 0;
    /** Auto Answer in the running meeting (src/lib/funnel/autoAnswerMeeting.mjs): counts for meeting_ended. */
    private readonly autoAnswer = new AutoAnswerMeeting();
    /** Bumped at every meeting start and end: a press that finishes after its meeting counts nowhere. */
    private meetingEpoch = 0;
    /** The running meeting's notepad, for meeting_ended: counts and yes/no only, never the notes. */
    private meetingNotepad: { surface: MeetingSurface; open: boolean; typed: boolean; asks: number; recipes: number } | null = null;
    /** notepad_used keys already queued today, in memory, so a keystroke never reads the state file. */
    private notepadSentDay = '';
    private notepadSent = new Set<string>();
    /** This launch. A meeting note on disk written by any other launch was never ended. */
    private readonly bootId: string = getAppSessionId() || randomUUID();
    /** The previous run's end has been looked at this launch (reportPreviousRun). */
    private previousRunChecked = false;

    public static getInstance(): FunnelTelemetry {
        if (!FunnelTelemetry.instance) FunnelTelemetry.instance = new FunnelTelemetry();
        return FunnelTelemetry.instance;
    }

    // ── Switches ─────────────────────────────────────────────────────────────

    private devEndpoint(): string | undefined {
        const v = process.env.NATIVELY_FUNNEL_ENDPOINT;
        return v && /^https?:\/\//.test(v) ? v : undefined;
    }

    public isEnabled(): boolean {
        try {
            if (!usageFlagEnabled(process.env.NATIVELY_FUNNEL_ENABLED)) return false;
            if (SettingsManager.getInstance().get('telemetryEnabled') === false) return false;
            return app.isPackaged || !!this.devEndpoint();
        } catch {
            return false;
        }
    }

    // ── Disk ─────────────────────────────────────────────────────────────────

    private file(name: string): string {
        return path.join(app.getPath('userData'), name);
    }

    private readText(name: string): string | null {
        try { return fs.readFileSync(this.file(name), 'utf-8'); } catch { return null; }
    }

    /** Write through a temporary file so a crash mid-write cannot leave half a queue. */
    private writeText(name: string, text: string): boolean {
        const target = this.file(name);
        try {
            const tmp = `${target}.tmp`;
            fs.writeFileSync(tmp, text, 'utf-8');
            fs.renameSync(tmp, target);
            return true;
        } catch {
            // A rename can be refused while another process holds the target
            // (an antivirus scan on Windows). Writing in place is worse than
            // atomic and better than losing the queue.
            try { fs.writeFileSync(target, text, 'utf-8'); return true; } catch { return false; }
        }
    }

    private loadState(): StoredState {
        if (!this.state) {
            let raw: any = null;
            try { raw = JSON.parse(this.readText(STATE_FILE) || 'null'); } catch { raw = null; }
            this.state = {
                ...normalizeFunnelState(raw),
                newInstall: raw?.newInstall === true,
                featuresDay: typeof raw?.featuresDay === 'string' ? raw.featuresDay : '',
                featuresUsed: Array.isArray(raw?.featuresUsed) ? raw.featuresUsed.filter((f: unknown) => typeof f === 'string').slice(0, 200) : [],
                tokens: raw?.tokens && typeof raw.tokens === 'object' && !Array.isArray(raw.tokens)
                    ? Object.fromEntries(Object.entries(raw.tokens).filter(([, v]) => typeof v === 'string').slice(-MAX_STORED_TOKENS)) as Record<string, string>
                    : {},
                openMeeting: normalizeOpenMeeting(raw?.openMeeting),
                failuresDay: typeof raw?.failuresDay === 'string' ? raw.failuresDay : '',
                failuresReported: Array.isArray(raw?.failuresReported) ? raw.failuresReported.filter((f: unknown) => typeof f === 'string').slice(0, 50) : [],
                runEndReported: typeof raw?.runEndReported === 'string' ? raw.runEndReported.slice(0, 120) : '',
                lastCheckout: normalizeLastCheckout(raw?.lastCheckout),
            };
        }
        return this.state;
    }

    private saveState(): void {
        if (this.state) this.writeText(STATE_FILE, JSON.stringify(this.state));
    }

    /**
     * The install id, read once per process. getOrCreateInstallId hands back a
     * NEW random id on every call when it cannot write the id file (a locked
     * profile, antivirus holding it), and one launch must not look like many
     * installs. UsageOutbox caches it for the same reason.
     */
    private cachedInstallId: string | undefined;
    private installId(): string | undefined {
        if (this.cachedInstallId) return this.cachedInstallId;
        try {
            this.cachedInstallId = require('./InstallPingManager').getOrCreateInstallId() || undefined;
        } catch {
            this.cachedInstallId = undefined;
        }
        return this.cachedInstallId;
    }

    /** When the install id file was created: the nearest thing to an install date. */
    private installCreatedAtMs(): number {
        try {
            // The id file is created on first use. Ask for the id first, so a
            // launch that reaches here before anything else has asked still
            // finds the file it is about to date.
            this.installId();
            const st = fs.statSync(this.file('install_id.txt'));
            return st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
        } catch {
            return NaN;
        }
    }

    // ── Registration ─────────────────────────────────────────────────────────

    /** Where a funnel endpoint's siblings live: `…/funnel` → `…/challenge`, `…/register`. */
    private endpoint(name: 'funnel' | 'challenge' | 'register'): string {
        const dev = this.devEndpoint();
        if (!dev) return `${NATIVELY_API_URL}/v1/telemetry/${name}`;
        return name === 'funnel' ? dev : new URL(name, dev).toString();
    }

    /**
     * The install token this server signed for this install (registering it
     * first if needed), for other routes that vouch for an install the same
     * way: shared Auto Answer transcripts (premium/electron/autoAnswer/training). Never throws.
     */
    public async installToken(installId: string): Promise<string | undefined> {
        // Sharing transcripts is its own consent: a user who turned Usage
        // statistics off but agreed to share still needs the token, or every
        // upload is refused (401) forever. Registration only, for this call;
        // funnel events stay off.
        this.tokenForSharing += 1;
        try {
            const r = await this.getRegistrar().ensureToken(installId);
            return typeof (r as any)?.token === 'string' ? (r as any).token : undefined;
        } catch { return undefined; } finally { this.tokenForSharing -= 1; }
    }
    private tokenForSharing = 0;

    private getRegistrar(): InstallRegistrar {
        if (!this.registrar) {
            this.registrar = createInstallRegistrar({
                fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
                challengeEndpoint: this.endpoint('challenge'),
                registerEndpoint: this.endpoint('register'),
                sha256: (input) => createHash('sha256').update(input).digest(),
                now: () => Date.now(),
                // setImmediate, not a worker thread: the solver gives the main
                // thread back every few milliseconds, and nothing has to be
                // found inside a packaged app on either platform.
                yieldFn: () => new Promise<void>((resolve) => { setImmediate(resolve); }),
                sleep: (ms) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); }),
                isEnabled: () => this.isEnabled() || this.tokenForSharing > 0,
                // Not during a meeting: it waits, and so do the events. Except
                // when a crash report is waiting (process_gone): then it works
                // slowly through the meeting, so the crash is not held until
                // the meeting ends and lost if the person gives up on the app.
                shouldPause: () => this.meetingStartedAt !== null && !this.crashReportWaiting,
                restMs: () => (this.meetingStartedAt !== null ? INSTALL_MEETING_REST_MS : 0),
                loadToken: (installId) => this.loadState().tokens[installId],
                saveToken: (installId, token) => {
                    const st = this.loadState();
                    const kept = Object.entries(st.tokens).filter(([id]) => id !== installId).slice(-(MAX_STORED_TOKENS - 1));
                    st.tokens = Object.fromEntries([...kept, [installId, token]]);
                    this.saveState();
                },
                clearToken: (installId) => {
                    const st = this.loadState();
                    if (installId in st.tokens) { delete st.tokens[installId]; this.saveState(); }
                },
                log: console,
            });
        }
        return this.registrar;
    }

    // ── The queue ────────────────────────────────────────────────────────────

    private getClient(): FunnelClient {
        if (!this.client) {
            this.client = createFunnelClient({
                load: () => this.readText(QUEUE_FILE),
                save: (text) => this.writeText(QUEUE_FILE, text),
                fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
                endpoint: this.endpoint('funnel'),
                ensureInstallToken: (installId) => this.getRegistrar().ensureToken(installId),
                invalidateInstallToken: (installId) => this.getRegistrar().invalidate(installId),
                now: () => Date.now(),
                newId: () => randomUUID(),
                installId: () => this.installId(),
                appVersion: () => app.getVersion(),
                platform: process.platform,
                appSessionId: getAppSessionId(),
                isEnabled: () => this.isEnabled(),
                getEntitlement: () => this.snapshot?.().entitlement,
                deviceId: () => this.identity?.().deviceId,
                getCredentials: () => {
                    const who = this.identity?.();
                    return who ? { trialToken: who.trialToken, apiKey: who.apiKey } : undefined;
                },
                identityHeaders: () => nativelyIdentityHeaders(this.endpoint('funnel')),
                log: console,
            });
        }
        return this.client;
    }

    /** Record one event. Never throws. */
    public track(eventType: string, props?: FunnelProps): FunnelTrackResult {
        let result: FunnelTrackResult;
        try { result = this.getClient().track(eventType, props); } catch { return 'error'; }
        // Both ways a checkout link leaves (the open-external IPC and a window
        // opened by the page) end here, so both are remembered. Only a queued
        // event is: with Usage statistics off nothing is written.
        if (eventType === 'checkout_opened' && result === 'queued') this.rememberCheckout(props);
        return result;
    }

    private rememberCheckout(props?: FunnelProps): void {
        try {
            const paid = ['api', 'pro', 'api_pro'].includes(String(this.snapshot?.().entitlement));
            const st = this.loadState();
            st.lastCheckout = {
                at: Date.now(),
                product: typeof props?.product === 'string' ? props.product : null,
                surface: typeof props?.surface === 'string' ? props.surface : 'other',
                paidAtCheckout: paid,
            };
            this.saveState();
        } catch { /* a survey hint is never worth a failed checkout */ }
    }

    /**
     * The last checkout this install opened with Usage statistics on, or null.
     * Also null while Usage statistics is off now: the survey card it feeds
     * must not ask then. The stored value is kept, so turning statistics back
     * on brings it back.
     */
    public lastCheckout(): LastCheckout | null {
        try { return this.isEnabled() ? this.loadState().lastCheckout : null; } catch { return null; }
    }

    /** ipcHandlers hands this in once it can answer; until then events carry no entitlement. */
    public setSnapshotResolver(fn: () => FunnelSnapshot): void {
        this.snapshot = () => {
            try { return fn(); } catch { return { entitlement: 'none', hasOwnAi: false, hasApiKey: false, hasPro: false, meetingAi: 'none' }; }
        };
        // The earliest point an event carries its entitlement.
        this.reportPreviousRunNow();
    }

    /** ipcHandlers hands this in too: the device and the credentials, read fresh each time. */
    public setIdentityResolver(fn: () => FunnelIdentity): void {
        this.identity = () => {
            try { return fn() || {}; } catch { return {}; }
        };
    }

    public start(): void {
        try {
            if (this.timer) return;
            this.timer = setInterval(() => { void this.tick(); }, DISPATCH_INTERVAL_MS);
            this.timer.unref?.();
            // The first tick waits: launch belongs to the user, the resolvers
            // are set when the IPC handlers register, and the first tick may
            // start the one-time registration puzzle.
            const first = setTimeout(() => { void this.tick(); }, FIRST_TICK_MS);
            first.unref?.();
            this.reportPreviousRunNow();
            if (!this.processGoneWired) {
                this.processGoneWired = true;
                LifecycleTracker.getInstance().onProcessGone((info) => { this.processGone(info); });
            }
        } catch (e: any) {
            console.warn('[Funnel] start failed:', e?.message || e);
        }
    }

    public stop(): void {
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
    }

    public async tick(): Promise<void> {
        try {
            this.reportLifecycle();
            await this.getClient().dispatchOnce();
        } catch (e: any) {
            console.warn('[Funnel] tick failed:', e?.message || e);
        }
    }

    // ── What the main process reports for itself ─────────────────────────────

    /**
     * How the previous run ended (app_run_ended), once per run. Called as soon
     * as the app can (the IPC handlers hand in the snapshot resolver, and
     * start()), so a run that dies within seconds still reports the one
     * before it: a crash loop is the case this exists for. Also called before
     * a cut-off meeting note is cleared or replaced, because that note is what
     * says a meeting was running when the run ended. Changes `st`; the caller saves.
     * @returns whether `st` changed
     */
    private reportPreviousRun(st: StoredState): boolean {
        if (this.previousRunChecked) return false;
        try {
            const tracker = LifecycleTracker.getInstance();
            let bootAt: number | null = null;
            try { bootAt = Date.now() - os.uptime() * 1000; } catch { /* unknown */ }
            // A freeze the run never came out of (diagnostics/freezeWatch.ts): read once, here or by the watch.
            let freeze = null;
            try { freeze = require('../diagnostics/freezeWatch').takePreviousRunFreeze(app.getPath('userData')); } catch { /* none */ }
            const summary = summarizeRunEnd(tracker.readPreviousSessionMarker(), app.getVersion(), {
                lastLogAt: tracker.getPriorLogWrite(), bootAt, freeze,
            });
            if (!summary || summary.key === st.runEndReported) { this.previousRunChecked = true; return false; }
            const inMeeting = cutOffMeeting(st.openMeeting, this.bootId) !== null;
            const result = this.track('app_run_ended', { ...summary.props, in_meeting: inMeeting });
            // Not sent (analytics off, no install id yet, a failure): try again
            // on the next tick. Refused as invalid: it never will be.
            if (result !== 'queued' && result !== 'duplicate') {
                if (result === 'invalid') this.previousRunChecked = true;
                return false;
            }
            this.previousRunChecked = true;
            st.runEndReported = summary.key;
            return true;
        } catch {
            this.previousRunChecked = true;
            return false;
        }
    }

    /**
     * A window or helper process died and the app kept running (process_gone,
     * 2026-12-07). Sent now, not at the next tick: app_run_ended only reaches
     * us when the app is opened again, so a crash that made someone give up
     * was never seen. At most PROCESS_GONE_PER_RUN per run (runEnd.mjs).
     */
    public processGone(info: ProcessGoneInfo): FunnelTrackResult {
        try {
            if (!this.isEnabled()) return 'disabled';
            const props = processGoneProps({
                kind: info.kind,
                reason: info.reason,
                url: info.url,
                quitting: info.quitting,
                startedAt: Date.now() - process.uptime() * 1000,
                now: Date.now(),
                nth: this.processGoneSent + 1,
                inMeeting: this.meetingStartedAt !== null,
            });
            if (!props) return 'invalid';
            const result = this.track('process_gone', { ...props });
            if (result === 'queued') {
                this.processGoneSent++;
                this.crashReportWaiting = true;
                void this.getClient().dispatchOnce().catch(() => { /* sent at the next tick */ });
            }
            return result;
        } catch {
            return 'error';
        }
    }

    /** reportPreviousRun on its own, with the state loaded and saved. */
    private reportPreviousRunNow(): void {
        if (this.previousRunChecked) return;
        try {
            const st = this.loadState();
            if (this.reportPreviousRun(st)) this.saveState();
        } catch { /* analytics never blocks startup */ }
    }

    /** First run, once; and one snapshot per local calendar day the app is open. */
    private reportLifecycle(): void {
        if (!this.isEnabled()) return;
        const st = this.loadState();
        const createdAt = this.installCreatedAtMs();
        const now = Date.now();
        let changed = false;
        if (!st.firstRunSent) {
            if (isFirstRun({ firstRunSent: false, installCreatedAtMs: createdAt, nowMs: now })) {
                st.newInstall = true;
                this.track('app_first_run');
            }
            // Decided once. An install that upgraded into this code is not new,
            // and must not become "new" on some later launch.
            st.firstRunSent = true;
            changed = true;
        }
        if (this.reportPreviousRun(st)) changed = true;
        // A meeting a past launch never saw end: the app was closed or crashed
        // while it ran. Reported once, then forgotten.
        const cutOff = cutOffMeeting(st.openMeeting, this.bootId);
        if (cutOff) {
            if (this.track('meeting_cut_off', cutOff) !== 'error') { st.openMeeting = null; changed = true; }
        } else if (st.openMeeting && this.meetingStartedAt !== null) {
            // Still running: note that the app was up now, so a meeting cut off
            // later is measured to here and not to whenever the app next opens.
            st.openMeeting.seenAt = now;
            changed = true;
        }
        const day = localDay(now);
        if (st.lastActiveDay !== day && this.snapshot) {
            const s = this.snapshot();
            const queued = this.track('app_active_day', {
                days_since_install: daysSince(createdAt, now),
                has_own_ai: s.hasOwnAi,
                has_api_key: s.hasApiKey,
                has_pro: s.hasPro,
                meetings_total: st.meetings,
                surface: this.currentSurface(),
            });
            if (queued === 'queued') { st.lastActiveDay = day; changed = true; }
        }
        if (changed) this.saveState();
    }

    /**
     * @param answersSoFar how many answers the session log holds as the meeting
     *        starts; the meeting's own count is the difference at the end.
     */
    /** What a meeting opens on this install now (Settings › Overlay). */
    private currentSurface(): MeetingSurface {
        try { return normalizeMeetingSurface(SettingsManager.getInstance().get('meetingSurface')); } catch { return 'overlay'; }
    }

    /**
     * @param surface what this meeting opened on (main's start plan), the overlay or the notepad.
     * @param notepadOpen whether the notepad is up as it starts (its 'show' can fire before this).
     * @param resumed a Resume of a saved meeting: reported as such, never the first, not counted again.
     */
    public meetingStarted(answersSoFar = 0, surface?: MeetingSurface, notepadOpen?: boolean, resumed = false): void {
        try {
            if (!this.isEnabled()) return;
            const st = this.loadState();
            // A resume continues a meeting already counted.
            if (!resumed) st.meetings += 1;
            this.meetingStartedAt = Date.now();
            const first = !resumed && st.newInstall && st.meetings === 1;
            // Written down so a meeting the app never sees end is still counted
            // (reportLifecycle, at the next launch). A note left by an earlier
            // launch is reported before it is replaced, and so is how that
            // launch ended, while the note can still say a meeting was running.
            this.reportPreviousRun(st);
            const cutOff = cutOffMeeting(st.openMeeting, this.bootId);
            if (cutOff) this.track('meeting_cut_off', cutOff);
            st.openMeeting = { startedAt: this.meetingStartedAt, seenAt: this.meetingStartedAt, first, boot: this.bootId };
            this.saveState();
            this.answersAtMeetingStart = Number.isInteger(answersSoFar) && answersSoFar > 0 ? answersSoFar : 0;
            this.resetPresses();
            this.meetingWasFirst = first;
            this.meetingWasResumed = resumed === true;
            const meetingSurface = surface ?? this.currentSurface();
            // A notepad meeting opens the notepad at the start: it was open.
            this.meetingNotepad = { surface: meetingSurface, open: meetingSurface === 'notepad' || notepadOpen === true, typed: false, asks: 0, recipes: 0 };
            // `resumed` only on a resume, so every other meeting_started is exactly as before.
            this.track('meeting_started', { first: this.meetingWasFirst, ai: this.snapshot?.().meetingAi ?? 'none', surface: meetingSurface, ...(this.meetingWasResumed ? { resumed: true } : {}) });
        } catch { /* never into a meeting */ }
    }

    /** @param answersNow the session log's answer count as the meeting ends. A count, never the answers. */
    public meetingEnded(answersNow?: number): void {
        try {
            if (this.meetingStartedAt === null) return;
            const minutes = minutesSince(this.meetingStartedAt, Date.now()) ?? 0;
            this.meetingStartedAt = null;
            // The meeting ended where the app could see it: nothing to recover.
            try { const st = this.loadState(); if (st.openMeeting) { st.openMeeting = null; this.saveState(); } } catch { /* best effort */ }
            const props: FunnelProps = { minutes, first: this.meetingWasFirst, ...(this.meetingWasResumed ? { resumed: true } : {}) };
            this.meetingWasResumed = false;
            const np = this.meetingNotepad;
            this.meetingNotepad = null;
            if (np) {
                props.surface = np.surface;
                props.notepad_open = np.open;
                props.notes_typed = np.typed;
                props.asks = np.asks;
                props.recipes = np.recipes;
            }
            if (Number.isInteger(answersNow)) {
                // The log is cleared when a meeting starts on some paths and not
                // on others; either way the meeting's own count is not negative.
                const n = (answersNow as number) >= this.answersAtMeetingStart
                    ? (answersNow as number) - this.answersAtMeetingStart
                    : (answersNow as number);
                props.answers = Math.max(0, n);
            }
            Object.assign(props, answerPressProps(this.meetingPresses, [...this.pressesWaiting.values()], Date.now()));
            Object.assign(props, this.autoAnswer.props());
            props.transcripts = this.meetingTranscripts;
            this.resetPresses();
            this.track('meeting_ended', props);
        } catch { /* never into a meeting */ }
    }

    private resetPresses(): void {
        this.meetingEpoch += 1;
        this.meetingTranscripts = 0;
        this.meetingPresses = { answered: 0, message: 0, empty: 0, failed: 0 };
        this.pressesWaiting.clear();
        this.autoAnswer.reset();
    }

    /**
     * Auto Answer inside the running meeting, counted for meeting_ended (aa_*;
     * src/lib/funnel/autoAnswerMeeting.mjs). Outside a meeting nothing counts.
     * Counts only, never a question or an answer. Never throws.
     *
     * @param event an Auto Answer engine telemetry event (candidate, judged, decision, feedback)
     * @param ctx for a candidate: the active mode label (template id, 'custom:<template>' or null)
     *            and the installed on-device model's variant (null when none is installed)
     */
    public autoAnswerEvent(event: { name?: string; questionId?: string; judgeOutcome?: string; action?: string; feedback?: string }, ctx?: { mode?: string | null; model?: string | null | (() => string | null) }): void {
        try { if (this.meetingStartedAt !== null) this.autoAnswer.engineEvent(event, Date.now(), ctx); } catch { /* never into a meeting */ }
    }

    /** One on-device decider decision (its telemetry event). */
    public autoAnswerDecided(event: { decisionMode?: string; decisionBackend?: string; decisionAction?: string; escalated?: boolean }): void {
        try { if (this.meetingStartedAt !== null) this.autoAnswer.deciderEvent(event); } catch { /* never into a meeting */ }
    }

    /** Answer content reached the overlay. */
    public autoAnswerShown(): void {
        try { if (this.meetingStartedAt !== null) this.autoAnswer.answerShown(); } catch { /* never into a meeting */ }
    }

    /** An answer stream was discarded before its final text: an automatic one never showed. */
    public autoAnswerDiscarded(): void {
        try { if (this.meetingStartedAt !== null) this.autoAnswer.answerDiscarded(); } catch { /* never into a meeting */ }
    }

    /**
     * A manual What to answer press, for Auto Answer's superseded / missed split.
     * @param autoAnswerOn whether Auto Answer is on at this moment (a press after turning it off is no miss)
     * @param ctx the active mode label and installed model, as for a candidate
     */
    public autoAnswerManualPress(autoAnswerOn: boolean, ctx?: { mode?: string | null; model?: string | null | (() => string | null) }): void {
        try { if (this.meetingStartedAt !== null) this.autoAnswer.manualPress(Date.now(), autoAnswerOn, ctx); } catch { /* never into a meeting */ }
    }

    /**
     * A What to answer press started. Returns what to call with what it gave;
     * outside a meeting, or once the meeting it started in has ended, that
     * counts nothing. Never throws.
     */
    public answerPressStarted(now: number = Date.now()): (kind: AnswerPressKind) => void {
        if (this.meetingStartedAt === null) return () => {};
        const epoch = this.meetingEpoch;
        const id = ++this.pressSeq;
        this.pressesWaiting.set(id, now);
        let done = false;
        return (kind) => {
            if (done) return;
            done = true;
            if (epoch !== this.meetingEpoch) return;
            this.pressesWaiting.delete(id);
            if (kind in this.meetingPresses) this.meetingPresses[kind] += 1;
        };
    }

    /**
     * A feature was used. Reported at most once per feature per local day:
     * which features someone used that day, not how often.
     */
    public featureUsed(feature: string): FunnelTrackResult {
        try {
            if (!this.isEnabled()) return 'disabled';
            const st = this.loadState();
            const day = localDay(Date.now());
            if (st.featuresDay !== day) { st.featuresDay = day; st.featuresUsed = []; }
            if (st.featuresUsed.includes(feature)) return 'duplicate';
            const result = this.track('feature_used', { feature });
            if (result === 'queued') { st.featuresUsed.push(feature); this.saveState(); }
            return result;
        } catch {
            return 'error';
        }
    }

    /**
     * Someone switched what a meeting opens (Settings › Overlay). Only a real
     * change is reported: `from` is the setting before the switch.
     */
    public meetingSurfaceSet(from: MeetingSurface, to: MeetingSurface): FunnelTrackResult {
        try {
            if (from === to) return 'duplicate';
            return this.track('meeting_surface_set', { to });
        } catch {
            return 'error';
        }
    }

    /**
     * Something was done in the notepad. Counted into the running meeting
     * (meeting_ended: notepad_open, notes_typed, asks, recipes) every time, and
     * reported as notepad_used at most once per action, recipe and phase per
     * local day. `phase` defaults to whether a meeting is running.
     */
    public notepadUsed(action: string, opts: { recipe?: string; phase?: 'idle' | 'live' | 'ended' } = {}): FunnelTrackResult {
        try {
            if (!(NOTEPAD_ACTIONS as readonly string[]).includes(action)) return 'invalid';
            const recipe = opts.recipe ? opts.recipe.replace(/-/g, '_') : undefined;
            if (recipe !== undefined && !(NOTE_RECIPE_IDS as readonly string[]).includes(recipe)) return 'invalid';
            const np = this.meetingNotepad;
            if (np && this.meetingStartedAt !== null) {
                if (action === 'opened') np.open = true;
                if (action === 'notes_typed') np.typed = true;
                if (action === 'ask') np.asks += 1;
                if (action === 'recipe') np.recipes += 1;
            }
            if (!this.isEnabled()) return 'disabled';
            const phase = opts.phase ?? (this.meetingStartedAt !== null ? 'live' : 'idle');
            const day = localDay(Date.now());
            if (this.notepadSentDay !== day) { this.notepadSentDay = day; this.notepadSent = new Set(); }
            const key = `np:${action}:${recipe ?? ''}:${phase}`;
            if (this.notepadSent.has(key)) return 'duplicate';
            // Shared with feature_used's once-a-day list, so a relaunch the same day does not repeat it.
            const st = this.loadState();
            if (st.featuresDay !== day) { st.featuresDay = day; st.featuresUsed = []; }
            if (st.featuresUsed.includes(key)) { this.notepadSent.add(key); return 'duplicate'; }
            const props: FunnelProps = { action, phase };
            if (recipe) props.recipe = recipe;
            const result = this.track('notepad_used', props);
            if (result === 'queued') { st.featuresUsed.push(key); this.notepadSent.add(key); this.saveState(); }
            return result;
        } catch {
            return 'error';
        }
    }

    /**
     * An answer was asked for and did not come. Reported at most once per cause
     * per local day: which kinds of failure someone met that day, not how often.
     * Whose AI it was and whether a meeting was running are filled in here; the
     * caller supplies only the cause, one of ANSWER_FAILURE_CAUSES.
     */
    public answerFailed(cause: string): FunnelTrackResult {
        try {
            if (!this.isEnabled()) return 'disabled';
            if (!ANSWER_FAILURE_CAUSES.includes(cause)) return 'invalid';
            const st = this.loadState();
            const day = localDay(Date.now());
            if (st.failuresDay !== day) { st.failuresDay = day; st.failuresReported = []; }
            if (st.failuresReported.includes(cause)) return 'duplicate';
            const result = this.track('answer_failed', {
                cause,
                ai: this.snapshot?.().meetingAi ?? 'none',
                in_meeting: this.meetingStartedAt !== null,
            });
            if (result === 'queued') { st.failuresReported.push(cause); this.saveState(); }
            return result;
        } catch {
            return 'error';
        }
    }

    /** The server refused this install's token (401 from the telemetry relay): forget it, so the next ask registers again. Never throws. */
    public invalidateInstallToken(installId: string): void {
        try { this.getRegistrar().invalidate(installId); } catch { /* best effort */ }
    }

    /** Whether a meeting is running (the telemetry relay holds its sends until it ends). */
    public meetingRunning(): boolean {
        return this.meetingStartedAt !== null;
    }

    /** Lines of transcript in the running meeting (meeting_ended.transcripts). A count, never the text. */
    private meetingTranscripts = 0;

    /** One final line of transcript was shown. Outside a meeting nothing counts. Never throws. */
    public transcriptFinal(): void {
        if (this.meetingStartedAt !== null) this.meetingTranscripts += 1;
    }

    /**
     * Live transcription stopped. Reported at most once per cause per local day,
     * like answerFailed (and sharing its once-a-day list, under "stt:" keys, so
     * the two never collide). The caller passes the provider id and channel;
     * only the route (natively / own / local) leaves.
     */
    public speechFailed(cause: string, provider: string, channel: 'system' | 'mic'): FunnelTrackResult {
        try {
            if (!this.isEnabled()) return 'disabled';
            if (!isSpeechFailureCause(cause)) return 'invalid';
            const st = this.loadState();
            const day = localDay(Date.now());
            if (st.failuresDay !== day) { st.failuresDay = day; st.failuresReported = []; }
            const key = `stt:${cause}`;
            if (st.failuresReported.includes(key)) return 'duplicate';
            const result = this.track('speech_failed', {
                cause,
                stt: speechRoute(provider),
                channel: channel === 'mic' ? 'mic' : 'system',
                in_meeting: this.meetingStartedAt !== null,
            });
            if (result === 'queued') { st.failuresReported.push(key); this.saveState(); }
            return result;
        } catch {
            return 'error';
        }
    }

    public trialStarted(): void {
        try { const st = this.loadState(); st.trialStartedAt = Date.now(); this.saveState(); } catch { /* best effort */ }
    }

    public byokExited(): void {
        try { const st = this.loadState(); st.byokExitAt = Date.now(); this.saveState(); } catch { /* best effort */ }
    }

    /** A key or licence was entered. The two ages make "left through own keys, then paid" countable. */
    public keyEntered(kind: 'api_key' | 'pro_licence', result: 'ok' | 'invalid' | 'network' | 'error'): void {
        try {
            const st = this.loadState();
            const now = Date.now();
            const props: FunnelProps = { kind, result };
            const sinceTrial = minutesSince(st.trialStartedAt, now);
            const sinceByok = minutesSince(st.byokExitAt, now);
            if (sinceTrial !== undefined) props.mins_since_trial_start = sinceTrial;
            if (sinceByok !== undefined) props.mins_since_byok_exit = sinceByok;
            this.track('key_entered', props);
        } catch { /* best effort */ }
    }

    /**
     * Attribution for a link that is about to leave the app. Returns the URL to
     * open: unchanged unless it is a checkout link. Then it is tagged with the
     * install id and the surface and goes to Dodo by way of
     * heynatively.com/checkout, which adds the affiliate who referred this
     * person, if any (checkoutLinks.mjs viaWebsiteCheckout).
     *
     * Whatever Usage statistics says (Evin, 2026-12-20): the install id on a
     * checkout is purchase evidence, should the payment be disputed. Counting
     * the checkout (checkout_opened) stays behind the switch: track() checks it.
     */
    public tagOutgoingUrl(url: string, surface?: string): { url: string; checkout: boolean; product: string | null; surface: string } {
        const where = typeof surface === 'string' && /^[a-z0-9_]{1,40}$/.test(surface) ? surface : 'other';
        try {
            const tagged = tagCheckoutUrl(url, { installId: this.installId(), surface: where });
            return { ...tagged, url: tagged.checkout ? viaWebsiteCheckout(tagged.url) : tagged.url, surface: where };
        } catch {
            return { url, checkout: false, product: null, surface: where };
        }
    }

    /**
     * Open a link that is leaving the app, tagged and counted when it is a
     * checkout link. For the paths that do not go through the 'open-external'
     * IPC — a target="_blank" link caught by the window-open handler — so a
     * purchase started there is not an unattributed one.
     *
     * `open` is the platform's opener (shell.openExternal). Resolves whether
     * it opened; never throws, and the link opens whatever telemetry does.
     */
    public async openOutgoing(url: string, surface: string | undefined, open: (url: string) => Promise<unknown>): Promise<boolean> {
        const tagged = this.tagOutgoingUrl(url, surface);
        let opened = true;
        try { await open(tagged.url); } catch { opened = false; }
        if (tagged.checkout) {
            this.track('checkout_opened', { ...(tagged.product ? { product: tagged.product } : {}), surface: tagged.surface, opened });
        }
        return opened;
    }

    public getStats(): Record<string, unknown> {
        try { return { enabled: this.isEnabled(), ...this.getClient().stats(), install: this.getRegistrar().stats() }; } catch { return { enabled: false }; }
    }
}

export const funnelTelemetry = FunnelTelemetry.getInstance();
