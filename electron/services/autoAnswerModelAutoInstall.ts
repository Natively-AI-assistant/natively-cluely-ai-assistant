// electron/services/autoAnswerModelAutoInstall.ts
//
// Installs the Auto Answer model (the on-device decider, ~151 MB) in the
// background, between meetings (2026-12-12), with no UI and whether or not
// Auto Answer is on, for the users who may use it (Evin 2026-12-13, second
// rule; the first, every install from the first launch, was dropped the same
// day):
//   - a paid user: a Pro licence, or a Natively API key the server accepted;
//   - a free user who shares transcripts (free Auto Answer needs sharing);
//   - never during a free trial: a trial user gets it once the trial is over
//     (and they pay or share), or by clicking Download in Settings.
// Sharing switched off later stops Auto Answer but keeps the file.
//
// Why: Auto Answer now decides first and then generates (draftAheadGuard.ts,
// autoAnswerDraftsAhead), so the decider's time is answer time. On-device it
// decides in about 0.06 s; the cloud judge takes about 0.85 s per call. The
// model only ever installed on a click in Settings, and on 3.3.1 29 of 58
// active licences still paid a judge call on every verdict. Replayed, waiting
// for the decision cost about 0.2 s with the model and about 0.8 s without.
//
// Rules:
//  - Only for the users above (backgroundDownloadEligibility), and only when
//    the installer says the model is available (unsupported machines never
//    get here). Auto Answer need not be on.
//  - Not in a development run (an unpackaged app), so a test profile does not
//    pull 151 MB from production; NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL=on
//    allows it there.
//  - Never during a meeting. A meeting that starts mid-download cancels it, so
//    the meeting keeps the bandwidth. The installer keeps no partial file, so
//    the next quiet moment starts the download again from the beginning; after
//    MAX_CANCELS cancels it waits for the next launch, so 151 MB is not pulled
//    over and over on a day of back-to-back meetings.
//  - Never after the user removed the model in Settings.
//  - A failed or interrupted download is tried again by itself (Evin 2026-12-18:
//    "if it gets interrupted it retries"): after 1, 5, 15, 30 and 60 minutes,
//    each try re-checking every rule above (a meeting then waits for its end).
//    At most MAX_ATTEMPTS failed tries per app run (a cancel is not a try); the
//    next launch starts over. Not retried (2026-12-18 review):
//      - a full disk or a locked folder (the installer marks it final): another
//        try would download the whole model again to fail at the same point;
//      - the server's daily cap (429): no timer and no failed try; the first
//        quiet moment after its Retry-After tries once more;
//      - no new link list once the installer's background share of the day's
//        lists is used (linkBudgetLeft), so the user's own Download in Settings
//        still gets one.
//  - An app update ships a new model version: the older download keeps deciding
//    until the new one is in place (deciderModelInstaller.usableDir); the new
//    one is fetched for the users above and for a trial user who had the older one.
//  - NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL=off turns it off.
//
// Pure apart from its injected dependencies. The same on macOS and Windows:
// the installer picks the platform's graph (deciderRuntime.ts) and reports
// 'unsupported' where there is none.

export interface AutoInstallState { state: string; retryable?: boolean; /** epoch ms: the server's daily cap, wait until then */ retryAt?: number }

/**
 * Who gets the background download (Evin 2026-12-13): paid, or a free sharer; never during a trial.
 * A trial user who already has an earlier version (downloaded from Settings) gets the new one after an
 * app update (Evin 2026-12-18: it "should auto update and replace the model"); a free user who neither
 * pays nor shares cannot use Auto Answer, so an old copy brings no download.
 */
export type BackgroundDownloadEligibility = 'ok' | 'in_trial' | 'not_entitled';

export function backgroundDownloadEligibility(s: { paid: boolean; trialActive: boolean; sharing: boolean; hadModel?: boolean }): BackgroundDownloadEligibility {
    if (s.paid === true) return 'ok';
    if (s.trialActive === true) return s.hadModel === true ? 'ok' : 'in_trial';
    if (s.sharing === true) return 'ok';
    return 'not_entitled';
}

export interface AutoAnswerModelAutoInstallDeps {
    env: Record<string, string | undefined>;
    /** backgroundDownloadEligibility for this user now. Missing or throwing: not entitled. */
    eligibility?(): BackgroundDownloadEligibility;
    /** True in an unpackaged (development) run. */
    devBuild?(): boolean;
    meetingActive(): boolean;
    removedByUser(): boolean;
    status(): AutoInstallState;
    install(signal: AbortSignal): Promise<AutoInstallState>;
    /** Call maybeStart(reason) again after delayMs (a timer; maybeStart re-checks everything then). */
    retryLater?(reason: string, delayMs: number): void;
    /** False once a start would need a new link list the user may want for Settings. Missing: true. */
    linkBudgetLeft?(): boolean;
    /** Date.now, injectable for tests. */
    now?(): number;
    log(line: string): void;
}

/** One first try and five retries per app run. */
export const AUTO_INSTALL_MAX_ATTEMPTS = 6;
/** Wait before retry n (1-based) after a failed try; the last value repeats. */
export const AUTO_INSTALL_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
export const AUTO_INSTALL_MAX_CANCELS = 2;

export function autoInstallSwitchedOff(env: Record<string, string | undefined>): boolean {
    return (env.NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL || '').trim().toLowerCase() === 'off';
}

/** NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL=on: also in a development run. */
export function autoInstallForcedOn(env: Record<string, string | undefined>): boolean {
    return (env.NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL || '').trim().toLowerCase() === 'on';
}

export class AutoAnswerModelAutoInstall {
    private controller: AbortController | null = null;
    private failures = 0;
    private cancels = 0;
    private cancelReason = 'a meeting';

    constructor(
        private readonly deps: AutoAnswerModelAutoInstallDeps,
        private readonly maxAttempts = AUTO_INSTALL_MAX_ATTEMPTS,
        private readonly maxCancels = AUTO_INSTALL_MAX_CANCELS,
    ) {}

    /** Why it would not start now, or null when it would. For logs and tests. */
    blockedBy(): string | null {
        const d = this.deps;
        if (autoInstallSwitchedOff(d.env)) return 'switched_off';
        let dev = false;
        try { dev = d.devBuild?.() === true; } catch { dev = false; }
        if (dev && !autoInstallForcedOn(d.env)) return 'dev_build';
        let eligible: BackgroundDownloadEligibility = 'not_entitled';
        try { eligible = d.eligibility?.() ?? 'not_entitled'; } catch { eligible = 'not_entitled'; }
        if (eligible !== 'ok') return eligible;
        if (this.controller) return 'running';
        if (this.failures >= this.maxAttempts) return 'gave_up';
        if (this.cancels >= this.maxCancels) return 'cancelled_too_often';
        let removed = false;
        try { removed = d.removedByUser() === true; } catch { removed = true; }
        if (removed) return 'removed_by_user';
        let inMeeting = true;
        try { inMeeting = d.meetingActive() !== false; } catch { inMeeting = true; }
        if (inMeeting) return 'meeting_active';
        let s: AutoInstallState;
        try { s = d.status(); } catch { return 'status_unavailable'; }
        if (s.state === 'error' && s.retryable) {
            const now = this.deps.now?.() ?? Date.now();
            if (typeof s.retryAt === 'number' && now < s.retryAt) return 'daily_cap';
        } else if (s.state !== 'available') return `state_${s.state}`;
        let budget = true;
        try { budget = this.deps.linkBudgetLeft?.() !== false; } catch { budget = true; }
        if (!budget) return 'link_budget_used';
        return null;
    }

    /** Call at a quiet moment: after launch, a meeting just ended, Auto Answer switched on. */
    maybeStart(reason: string): boolean {
        if (this.blockedBy() !== null) return false;
        const controller = new AbortController();
        this.controller = controller;
        this.cancelReason = 'a meeting';
        this.deps.log(`[AutoAnswerModel] background install started (${reason})`);
        let started: Promise<AutoInstallState>;
        try { started = this.deps.install(controller.signal); } catch (e) { started = Promise.reject(e); }
        started.then((s) => {
            if (s.state === 'installed') this.deps.log('[AutoAnswerModel] background install done');
            else if (controller.signal.aborted) this.deps.log(`[AutoAnswerModel] background install cancelled (${this.cancelReason})`);
            else if (s.state === 'error' && typeof s.retryAt === 'number') {
                // The server's daily cap: not a failed try, no timer; a quiet moment after retryAt tries again.
                this.deps.log(`[AutoAnswerModel] background install waits: daily download limit (about ${Math.max(1, Math.round((s.retryAt - (this.deps.now?.() ?? Date.now())) / 60_000))} min)`);
            } else {
                this.failures++;
                this.deps.log(`[AutoAnswerModel] background install ended: ${s.state}`);
                if (s.state === 'error' && s.retryable) this.scheduleRetry();
            }
        }, (e) => {
            if (!controller.signal.aborted) { this.failures++; this.scheduleRetry(); }
            this.deps.log(`[AutoAnswerModel] background install failed: ${e instanceof Error ? e.message : String(e)}`);
        }).finally(() => {
            if (this.controller === controller) this.controller = null;
        });
        return true;
    }

    /** After a failed try, the next one on a timer, until MAX_ATTEMPTS failures. */
    private scheduleRetry(): void {
        if (this.failures >= this.maxAttempts || !this.deps.retryLater) return;
        const delays = AUTO_INSTALL_RETRY_DELAYS_MS;
        const delay = delays[Math.min(this.failures, delays.length) - 1];
        this.deps.log(`[AutoAnswerModel] trying again in ${Math.round(delay / 60_000)} min (failed tries ${this.failures} of ${this.maxAttempts})`);
        try { this.deps.retryLater(`retry_${this.failures}`, delay); } catch { /* the next quiet moment tries again */ }
    }

    /** A meeting started: it keeps the bandwidth. The download starts again at the next quiet moment. */
    onMeetingStart(): void {
        if (this.abortRunning()) this.cancels++;
    }

    private abortRunning(): boolean {
        const c = this.controller;
        if (!c) return false;
        this.controller = null;
        try { c.abort(); } catch { /* already done */ }
        return true;
    }

    /**
     * The user asked for the model in Settings while this download ran. The
     * installer shares one run between callers, so it is theirs now: a meeting
     * no longer cancels it.
     */
    userTookOver(): void {
        this.controller = null;
    }

    /** The user removed the model: stop any background download now. */
    cancel(): void {
        this.cancelReason = 'removed in Settings';
        this.abortRunning();
    }

    get running(): boolean { return this.controller !== null; }
}

/**
 * Whether the person removed the model, for the background install. The saved flag decides once it
 * exists (true after Remove, false after Download). Removals made before the flag existed (before
 * 2026-12-12) left no flag, so for them the savings ledger answers: the model decided moments on
 * this computer and Remove cleared its install date (an outdated model after an app update keeps
 * it). `seed` asks the caller to save that answer, so the ledger is read once and its 60-day
 * roll-off cannot bring the model back later.
 */
export function removedByUserNow(i: { flag: unknown; installed: boolean; removedAfterUse: boolean }): { removed: boolean; seed: boolean } {
    if (i.flag === true) return { removed: true, seed: false };
    if (i.flag === false) return { removed: false, seed: false };
    if (!i.installed && i.removedAfterUse) return { removed: true, seed: true };
    return { removed: false, seed: false };
}
