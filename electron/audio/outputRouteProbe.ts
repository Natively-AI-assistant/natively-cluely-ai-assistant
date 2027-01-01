/**
 * Where the meeting is playing, for the output-route watcher in main.ts
 * (decision: outputRouteMismatch.mjs). System audio hears one output device on
 * both systems, and each has its own way to see sound on another one:
 *
 *   Windows  the live output peak of every endpoint, plus the two role defaults.
 *   macOS    no per-device meter exists, so the meeting app is asked instead:
 *            which devices it may be playing to, then how loud it really is on
 *            each (native-module/src/speaker/process_output.rs). Only call apps
 *            count (meetingApps.ts). An audio mixer such as Elgato Wave Link
 *            plays the user's own voice into a virtual microphone; telling the
 *            user to capture that device would bring issue #870 back.
 *
 * The macOS probe reports no role defaults, so the detector only ever warns
 * there: main.ts follows the default output itself. The platform is passed in,
 * so both branches are tested on any machine.
 */
import { appOfProcess, isSelf, type SelfIdentity } from '../services/meetingDetection/meetingApps';
import { QUIET_AFTER_SIGNAL_MS, QUIET_MS, WINDOW_MS } from './outputRouteMismatch.mjs';

export interface PlayingApp {
    pid: number;
    bundleId?: string;
    path?: string;
    usesMic: boolean;
    deviceIds: string[];
}

/** How loud some processes play to one device, held open between readings. */
export interface AppOutputMeter {
    takePeak(): number;
    getError(): string | null;
    stop(): void;
}

export interface OutputRouteNative {
    probeOutputRoutes?: () => Promise<{ peaks: { id: string; peak: number }[]; defaultId: string; commsId: string }>;
    getPlayingApps?: () => Promise<PlayingApp[]>;
    AppOutputMeter?: new (pids: number[], deviceId: string) => AppOutputMeter;
    getDefaultOutputDeviceId?: () => string;
}

export interface CaptureRoute {
    nowMs: number;
    /** How long the capture has carried no real signal. */
    quietMs: number;
    heardSignal: boolean;
    /** The user picked an output device in Settings. */
    explicit: boolean;
    /** The device the capture was asked for; null = the default output. */
    requestedId: string | null;
    /** macOS: the one device the capture hears; '' = every device, or not known yet. */
    boundId: string;
    /** Devices already warned about in this meeting. */
    warned: ReadonlySet<string>;
}

export interface RouteEvidence {
    capturedId: string;
    defaultId: string;
    commsId: string;
    peaks: { id: string; peak: number }[];
}

export interface OutputRouteProbe {
    /** null = nothing to judge this time. */
    read(capture: CaptureRoute): Promise<RouteEvidence | null>;
    /** Lets go of what it holds open. read() may be called again afterwards. */
    release(): void;
}

/**
 * Since when the capture has been quiet; 0 = unknown, which never acts.
 * A macOS tap delivers nothing at all until something plays on its device
 * (measured 2026-12-24: 0 chunks in 13 s beside a call on another device), so
 * once it is bound, its silence counts from the start of the capture.
 */
export function captureQuietSinceMs(fromChunksMs: number, startedAtMs: number, boundId: string): number {
    return fromChunksMs || (boundId ? startedAtMs : 0);
}

const MAX_DEVICES = 3;

/** The devices call apps may be playing to, other than the captured one, with the processes to measure. */
export function otherMeetingOutputs(apps: PlayingApp[], capturedId: string, self: SelfIdentity): Map<string, number[]> {
    const known = apps
        .filter((p) => !isSelf('darwin', p, self))
        .map((p) => ({ p, app: appOfProcess('darwin', p) }));
    // A browser or chat app counts only in a call: music in a browser is not the
    // meeting. Any of its processes may be the one that holds the microphone.
    const inCall = new Set(known.filter((k) => k.app && (k.app.kind === 'meeting' || k.p.usesMic)).map((k) => k.app!.name));
    const out = new Map<string, number[]>();
    for (const { p, app } of known) {
        if (!app || !inCall.has(app.name)) continue;
        for (const id of p.deviceIds) {
            if (id !== capturedId) out.set(id, [...(out.get(id) ?? []), p.pid].sort((a, b) => a - b));
        }
    }
    return out;
}

function macProbe(native: OutputRouteNative, self: SelfIdentity): OutputRouteProbe {
    // One meter per device, kept while there is a question to answer: opening and
    // closing a tap for each reading can freeze the Mac on a Bluetooth output
    // (process_output.rs, MIN_OPEN).
    const meters = new Map<string, { pids: string; meter: AppOutputMeter }>();
    let failureLogged = false;
    let released = 0;

    const keep = (wanted: Map<string, number[]>) => {
        for (const [id, held] of meters) {
            if (wanted.get(id)?.join() === held.pids) continue;
            held.meter.stop();
            meters.delete(id);
        }
    };
    const targets = async (c: CaptureRoute): Promise<Map<string, number[]>> => {
        const none = new Map<string, number[]>();
        // Hears every device: nothing can be playing out of its reach.
        if (!c.boundId) return none;
        // Measure only for the window the detector will judge.
        if (c.quietMs < (c.heardSignal ? QUIET_AFTER_SIGNAL_MS : QUIET_MS) - WINDOW_MS) return none;
        // The default output just changed: the capture is about to follow it.
        if (!c.explicit && native.getDefaultOutputDeviceId?.() !== c.boundId) return none;
        const outputs = otherMeetingOutputs(await native.getPlayingApps!(), c.boundId, self);
        return new Map([...outputs].filter(([id]) => !c.warned.has(id)).slice(0, MAX_DEVICES));
    };

    return {
        async read(c) {
            const before = released;
            const wanted = await targets(c);
            // Released while the apps were listed: open nothing.
            if (released !== before) return null;
            keep(wanted);
            if (wanted.size === 0) return null;
            const peaks: { id: string; peak: number }[] = [];
            for (const [id, pids] of wanted) {
                let held = meters.get(id);
                if (!held) {
                    held = { pids: pids.join(), meter: new native.AppOutputMeter!(pids, id) };
                    meters.set(id, held);
                }
                const error = held.meter.getError();
                if (error && !failureLogged) {
                    failureLogged = true;
                    console.warn(`[OutputRouteMismatch] Could not measure the meeting app's output: ${error}`);
                }
                peaks.push({ id, peak: held.meter.takePeak() });
            }
            return { capturedId: c.boundId, defaultId: '', commsId: '', peaks };
        },
        release() {
            released++;
            keep(new Map());
        },
    };
}

/** The probe for this system, or null when it has none (or the native binary predates it). */
export function createOutputRouteProbe(platform: string, native: OutputRouteNative | null, self: SelfIdentity): OutputRouteProbe | null {
    if (!native) return null;
    switch (platform) {
        case 'win32': {
            if (typeof native.probeOutputRoutes !== 'function') return null;
            return {
                async read(c) {
                    const probe = await native.probeOutputRoutes!();
                    return { ...probe, capturedId: c.requestedId || probe.defaultId };
                },
                release() {},
            };
        }
        case 'darwin':
            if (typeof native.getPlayingApps !== 'function' || typeof native.AppOutputMeter !== 'function') return null;
            return macProbe(native, self);
        default:
            return null;
    }
}
