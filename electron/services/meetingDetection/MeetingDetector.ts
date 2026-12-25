/**
 * Watches for a call starting and asks once per call whether to start
 * Natively (the notification is the caller's: `onDetected`).
 *
 * Every `pollMs` it reads the signals (detectMeeting.ts). A call must hold for
 * `confirmMs` before it is announced, so a microphone test or a two-second
 * voice note isn't (a chat app's, `messagingConfirmMs`: voice notes there run
 * longer); it is announced once, and only announced again after it
 * has been gone for `rearmMs` (a new call). While a Natively meeting runs,
 * whatever call is on counts as handled, so stopping Natively mid-call doesn't
 * prompt for that same call; a call already over when Natively's meeting ends
 * is forgotten unless it is back at once, so the next one is announced however
 * soon it starts.
 *
 * Timers and clock are injected for the tests; polling runs only while enabled.
 */
import { detectMeeting, type DetectInput, type Detection } from './detectMeeting';
import { appOfProcess } from './meetingApps';

export interface MeetingDetectorDeps {
    /** Everything detectMeeting needs, read fresh on each poll. */
    read: () => DetectInput;
    isMeetingActive: () => boolean;
    /** The user is muted in the meeting app: some let go of the microphone for it, and the call goes on. */
    muted?: () => boolean;
    onDetected: (detection: Detection) => void;
    /**
     * An announced call is no longer seen (once, until it is seen again),
     * after a grace: a call found by its browser tab or title gets
     * `browserGoneGraceMs` (without microphone information a tab counts only
     * while it plays sound, and a quiet stretch is not the end of the call),
     * an app holding the microphone `appGoneGraceMs` (a mute or a device
     * switch can release it for a poll or two; 2026-11-09).
     */
    onGone?: (id: string) => void;
    /** An announced call missed at least one poll and is seen again. */
    onBack?: (id: string) => void;
    now?: () => number;
    setInterval?: (fn: () => void, ms: number) => unknown;
    clearInterval?: (handle: unknown) => void;
}

export interface MeetingDetectorOptions {
    pollMs?: number;
    confirmMs?: number;
    /** A chat app's call (WhatsApp, Slack…): long enough that a voice note is not one. */
    messagingConfirmMs?: number;
    /** How long a browser-found call may go unseen before it counts as gone. */
    browserGoneGraceMs?: number;
    /** How long an app's call (it held the microphone) may go unseen before it counts as gone. */
    appGoneGraceMs?: number;
    /**
     * How many failed reads in a row are skipped (state kept) before the
     * detector takes the signals as they come: a read that keeps failing is
     * the OS's answer, not a blip.
     */
    maxSkippedReads?: number;
    rearmMs?: number;
}

interface CallRecord {
    firstSeen: number;
    lastSeen: number;
    announced: boolean;
    /** Not seen when Natively's meeting ended: over, unless it is back within BLIP_MS. */
    over?: boolean;
    goneReported?: boolean;
    via?: Detection['via'];
    /** Detection.call, and when its window was last seen (`lastSeen` goes on while the browser keeps the microphone). */
    call?: string;
    shownAt?: number;
}

/** Changing the microphone in a call lets go of it for a few polls. Nobody leaves a call, presses Stop and joins the next one in that time. */
const BLIP_MS = 8_000;

export class MeetingDetector {
    private readonly pollMs: number;
    private readonly confirmMs: number;
    private readonly messagingConfirmMs: number;
    private readonly rearmMs: number;
    private readonly browserGoneGraceMs: number;
    private readonly appGoneGraceMs: number;
    private readonly maxSkippedReads: number;
    private readonly now: () => number;
    private timer: unknown = null;
    private calls = new Map<string, CallRecord>();
    private lastTickAt = -1;
    /** The OS gave a microphone list on an earlier read: a null one now is a failed read, not "can't say". */
    private hadMicList = false;
    /** Reads skipped in a row as failed. */
    private skippedReads = 0;
    /** At the last poll: a Natively meeting ran, and the user was muted in it. */
    private wasActive = false;
    private wasMuted = false;

    constructor(private readonly deps: MeetingDetectorDeps, options: MeetingDetectorOptions = {}) {
        this.pollMs = options.pollMs ?? 2_000;
        this.confirmMs = options.confirmMs ?? 4_000;
        this.messagingConfirmMs = options.messagingConfirmMs ?? 20_000;
        this.rearmMs = options.rearmMs ?? 60_000;
        this.browserGoneGraceMs = options.browserGoneGraceMs ?? 20_000;
        this.appGoneGraceMs = options.appGoneGraceMs ?? 10_000;
        this.maxSkippedReads = options.maxSkippedReads ?? 15;
        this.now = deps.now ?? Date.now;
    }

    setEnabled(on: boolean): void {
        if (on && this.timer === null) {
            const set = this.deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
            this.timer = set(() => this.tick(), this.pollMs);
        } else if (!on && this.timer !== null) {
            (this.deps.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>)))(this.timer);
            this.timer = null;
            this.calls.clear();
            this.hadMicList = false;
            this.skippedReads = 0;
            this.wasActive = this.wasMuted = false;
        }
    }

    get enabled(): boolean {
        return this.timer !== null;
    }

    /** Whether call `id` was seen at the latest poll (false while reads are failing: not known). */
    isPresent(id: string): boolean {
        const call = this.calls.get(id);
        return this.skippedReads === 0 && !!call && call.lastSeen === this.lastTickAt;
    }

    /** One poll. Public for the tests. */
    tick(): void {
        const now = this.now();
        let detection: Detection | null = null;
        // A read that throws, or a null microphone list where the OS gave one
        // before (CoreAudio's process list or the Windows consent store failing
        // for a moment), says nothing about the call: the poll is skipped and
        // every call keeps its state. Read as "no call" it withdrew every offer
        // at once (2026-11-09).
        let failed = false;
        try {
            const input = this.deps.read();
            if (input.micUsers !== null) this.hadMicList = true;
            else if (this.hadMicList) failed = true;
            if (!failed) {
                detection = detectMeeting(input);
                // A call known by its window's title is still on behind another tab: its
                // browser keeps the microphone. Taken as over after a minute, it was
                // offered again when the tab came back, or started by itself, after the
                // user had said Not now or pressed Stop (2026-12-25).
                for (const p of input.micUsers ?? []) {
                    const inBrowser = `browser:${appOfProcess(input.platform, p)?.name}:`;
                    for (const [id, call] of this.calls) if (call.announced && !call.over && id.startsWith(inBrowser)) call.lastSeen = now;
                }
            }
        } catch (err) {
            console.warn('[MeetingDetector] reading the signals failed:', (err as Error)?.message);
            failed = true;
        }
        if (failed) {
            if (this.skippedReads < this.maxSkippedReads) {
                this.skippedReads++;
                return;
            }
            // Failing for good: every poll from here on is taken as it comes
            // (no call), until a read succeeds; skippedReads stays at the
            // limit so this does not cycle back to skipping. A null list is
            // the OS's answer from now on.
            this.hadMicList = false;
        } else {
            this.skippedReads = 0;
        }
        if (detection) {
            let known = this.calls.get(detection.id);
            if (known?.over && now - known.lastSeen > BLIP_MS) known = undefined;
            // Away for a while and back as another one: the next call, though something else in the browser
            // kept the microphone in between. It was never offered (2026-12-26).
            if (known?.call && detection.call && known.call !== detection.call && known.shownAt! < this.lastTickAt) known = undefined;
            // Missed at least one poll (or reported gone) and back: a withdrawn
            // offer for it may come back (wireMeetingDetection).
            const back = !!known && known.announced && (known.goneReported === true || known.lastSeen < this.lastTickAt);
            const call = known ?? { firstSeen: now, lastSeen: now, announced: false };
            call.lastSeen = now;
            call.over = call.goneReported = false;
            call.via = detection.via;
            call.call = detection.call ?? call.call;
            call.shownAt = now;
            this.calls.set(detection.id, call);
            if (back) {
                try { this.deps.onBack?.(detection.id); } catch (err) { console.warn('[MeetingDetector] onBack failed:', (err as Error)?.message); }
            }
            if (this.deps.isMeetingActive()) {
                call.announced = true;
            } else if (!call.announced && now - call.firstSeen >= (detection.messaging ? this.messagingConfirmMs : this.confirmMs)) {
                call.announced = true;
                try {
                    this.deps.onDetected(detection);
                } catch (err) {
                    console.warn('[MeetingDetector] onDetected failed:', (err as Error)?.message);
                }
            }
        }
        const active = this.deps.isMeetingActive();
        if (this.wasActive && !active && !this.wasMuted) {
            const over = [...this.calls.values()].filter((c) => c.lastSeen < now).map((c) => c.lastSeen);
            for (const [id, c] of this.calls) {
                if (c.lastSeen < now) c.over = true;
                else if (over.some((at) => c.firstSeen > at)) this.calls.delete(id);
            }
        }
        this.wasActive = active;
        this.wasMuted = active && this.deps.muted?.() === true;
        this.lastTickAt = now;
        for (const [id, call] of this.calls) {
            // An announced call missing from this poll: whoever waits on it
            // (the offer's automatic start) hears at once.
            const grace = call.via === 'browser' ? this.browserGoneGraceMs : this.appGoneGraceMs;
            if (call.announced && call.lastSeen < now && now - call.lastSeen >= grace && !call.goneReported) {
                call.goneReported = true;
                try { this.deps.onGone?.(id); } catch (err) { console.warn('[MeetingDetector] onGone failed:', (err as Error)?.message); }
            }
            // Gone long enough: the next one is a new call. Gone briefly before
            // being announced: start the confirmation over.
            if (now - call.lastSeen >= this.rearmMs || (!call.announced && call.lastSeen < now)) this.calls.delete(id);
        }
    }
}
