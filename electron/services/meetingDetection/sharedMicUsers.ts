/**
 * Who holds the microphone, asked once for everyone who watches it.
 *
 * In a meeting three watchers ask every 2 s, each on its own clock: the call
 * detection (MeetingDetector), the auto stop (MeetingEndDetector) and the
 * desktop call names (DesktopCallSpeakers). On macOS one question asks
 * coreaudiod about every process on the Mac and stands on the main thread for
 * 6.7 ms (29 Dec 2026, M4). An answer younger than `MIC_USERS_FRESH_MS` is
 * handed on instead. That is shorter than a watcher's own poll, so each of them
 * alone still gets a new answer every time.
 *
 * A failed question (null, or one that throws) is not kept: whoever is next
 * asks again, and one bad moment does not count for all three.
 */
export const MIC_USERS_FRESH_MS = 1_500;

export function shareMicUsers<T>(ask: () => T[] | null, now: () => number = () => performance.now()): () => T[] | null {
    let last: { at: number; users: T[] } | null = null;
    return () => {
        const at = now();
        if (last && at >= last.at && at - last.at < MIC_USERS_FRESH_MS) return last.users;
        last = null;
        const users = ask();
        if (users) last = { at, users };
        return users;
    };
}

/** The native module with the shared answer in it. A binary that cannot say who holds the microphone stays as it is. */
export function withSharedMicUsers<N extends { getMicUsers?: unknown }>(native: N | null, shared: N['getMicUsers']): N | null {
    return native?.getMicUsers ? { ...native, getMicUsers: shared } : native;
}
