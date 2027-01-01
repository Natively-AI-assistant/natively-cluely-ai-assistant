/**
 * How long a transcriber may take for its last words once the audio has
 * stopped (2026-10-15). A streaming provider answers as the audio arrives; a
 * batch one (Groq, Azure, IBM Watson, OpenAI on a custom endpoint) only after
 * the whole upload; a local model may still be running inference, or loading.
 *
 * `idleMs`: done after this long with nothing new (while the provider reports
 * no work still on its way, see hasPendingWork); `timeoutMs`: the hard limit.
 * Used by dictation's last-words wait and by a meeting-end drain of a
 * failover stand-in (sttFailover.ts). Platform-neutral.
 *
 * waitForPendingWork (below) is the meeting-end wait for the meeting's own
 * providers: each has one hard limit and is done as soon as it reports
 * nothing on its way.
 */
export interface SttTailTiming {
    idleMs: number;
    timeoutMs: number;
    /** It says 'connected' as soon as its connection is up: no words can be back before that. */
    saysConnected?: boolean;
}

export const STREAMING_TAIL: SttTailTiming = { idleMs: 1_500, timeoutMs: 12_000 };

/** Not Google (says nothing) and not NVIDIA NIM (says it with its first answer). */
const SAYS_CONNECTED = new Set(['natively', 'deepgram', 'soniox', 'elevenlabs', 'openai', 'qwen']);

export function sttTailTimingFor(providerId: string, opts: { openAiCustomEndpoint?: boolean } = {}): SttTailTiming {
    if (providerId === 'groq' || providerId === 'azure' || providerId === 'ibmwatson' || (providerId === 'openai' && opts.openAiCustomEndpoint)) {
        return { idleMs: 8_000, timeoutMs: 45_000 };
    }
    if (providerId === 'local-whisper') return { idleMs: 30_000, timeoutMs: 120_000 };
    if (providerId === 'apple-speech') return { idleMs: 3_000, timeoutMs: 20_000 };
    return SAYS_CONNECTED.has(providerId) ? { ...STREAMING_TAIL, saysConnected: true } : { ...STREAMING_TAIL };
}

/** Whether a provider reports work still on its way (an upload, a local final); false when it cannot say. */
export function providerHasPendingWork(stt: unknown): boolean {
    const probe = (stt as { hasPendingWork?: () => boolean } | null)?.hasPendingWork;
    if (typeof probe !== 'function') return false;
    try { return probe.call(stt) === true; } catch { return false; }
}

/**
 * Waits until none of `waits` reports work still on its way, each for at most
 * its own `limitMs` from the start of the wait. Returns at once when nothing
 * is pending, so a provider that is already done costs no time.
 *
 * `timedOut`: something was still pending when its limit came up; what it was
 * working on will not be in what is saved next.
 */
export async function waitForPendingWork(
    waits: ReadonlyArray<{ stt: unknown; limitMs: number }>,
    deps: { now?: () => number; sleep?: (ms: number) => Promise<void>; pollMs?: number } = {},
): Promise<{ waitedMs: number; timedOut: boolean }> {
    const now = deps.now ?? (() => Date.now());
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const pollMs = deps.pollMs ?? 100;
    const startedAt = now();
    const pending = () => waits.filter((w) => providerHasPendingWork(w.stt));
    while (pending().some((w) => now() - startedAt < w.limitMs)) await sleep(pollMs);
    return { waitedMs: now() - startedAt, timedOut: pending().length > 0 };
}
