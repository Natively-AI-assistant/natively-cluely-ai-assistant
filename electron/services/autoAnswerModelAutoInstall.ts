// electron/services/autoAnswerModelAutoInstall.ts
//
// Installs the Auto Answer model (the on-device decider, ~151 MB) in the
// background for users entitled to it, between meetings (2026-12-12).
//
// Why: Auto Answer now decides first and then generates (draftAheadGuard.ts,
// autoAnswerDraftsAhead), so the decider's time is answer time. On-device it
// decides in about 0.06 s; the cloud judge takes about 0.85 s per call. The
// model only ever installed on a click in Settings, and on 3.3.1 29 of 58
// active licences still paid a judge call on every verdict. Replayed, waiting
// for the decision cost about 0.2 s with the model and about 0.8 s without.
//
// Rules:
//  - Only when the installer says the model is available to this user (an API
//    key, a Pro licence or a live free trial; unsupported machines never get
//    here) and Auto Answer is on.
//  - Never during a meeting. A meeting that starts mid-download cancels it, so
//    the meeting keeps the bandwidth. The installer keeps no partial file, so
//    the next quiet moment starts the download again from the beginning; after
//    MAX_CANCELS cancels it waits for the next launch, so 151 MB is not pulled
//    over and over on a day of back-to-back meetings.
//  - Never after the user removed the model in Settings.
//  - At most MAX_ATTEMPTS failed tries per app run (a cancel is not a try).
//  - NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL=off turns it off.
//
// Pure apart from its injected dependencies. The same on macOS and Windows:
// the installer picks the platform's graph (deciderRuntime.ts) and reports
// 'unsupported' where there is none.

export interface AutoInstallState { state: string; retryable?: boolean }

export interface AutoAnswerModelAutoInstallDeps {
    env: Record<string, string | undefined>;
    autoAnswerActive(): boolean;
    meetingActive(): boolean;
    removedByUser(): boolean;
    status(): AutoInstallState;
    install(signal: AbortSignal): Promise<AutoInstallState>;
    log(line: string): void;
}

export const AUTO_INSTALL_MAX_ATTEMPTS = 2;
export const AUTO_INSTALL_MAX_CANCELS = 2;

export function autoInstallSwitchedOff(env: Record<string, string | undefined>): boolean {
    return (env.NATIVELY_AUTO_ANSWER_MODEL_AUTO_INSTALL || '').trim().toLowerCase() === 'off';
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
        if (this.controller) return 'running';
        if (this.failures >= this.maxAttempts) return 'gave_up';
        if (this.cancels >= this.maxCancels) return 'cancelled_too_often';
        let removed = false;
        try { removed = d.removedByUser() === true; } catch { removed = true; }
        if (removed) return 'removed_by_user';
        let active = false;
        try { active = d.autoAnswerActive() === true; } catch { active = false; }
        if (!active) return 'auto_answer_off';
        let inMeeting = true;
        try { inMeeting = d.meetingActive() !== false; } catch { inMeeting = true; }
        if (inMeeting) return 'meeting_active';
        let s: AutoInstallState;
        try { s = d.status(); } catch { return 'status_unavailable'; }
        if (s.state === 'available') return null;
        if (s.state === 'error' && s.retryable) return null;
        return `state_${s.state}`;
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
            else { this.failures++; this.deps.log(`[AutoAnswerModel] background install ended: ${s.state}`); }
        }, (e) => {
            if (!controller.signal.aborted) this.failures++;
            this.deps.log(`[AutoAnswerModel] background install failed: ${e instanceof Error ? e.message : String(e)}`);
        }).finally(() => {
            if (this.controller === controller) this.controller = null;
        });
        return true;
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
