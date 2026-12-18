/**
 * Linux Undetectable mode. Linux has no OS-wide "keep this window out of screen
 * captures" switch (macOS NSWindowSharingNone, Windows WDA_EXCLUDEFROMCAPTURE),
 * so one Undetectable switch picks, per desktop, whichever of these layers
 * actually work:
 *
 *   1. capture hiding  - the compositor leaves the window out of every share
 *                        (KWin, Plasma 6.6+: Window.excludeFromCapture).
 *   2. share detection - notice that a screen share started / ended
 *                        (GNOME: Mutter's ScreenCast D-Bus calls; elsewhere:
 *                        a PipeWire screen-cast stream appearing).
 *   3. reaction        - on a full-screen share, move the overlay to a screen
 *                        that is not shared, else hide it until the share ends.
 *
 * A desktop with none of them cannot offer the switch: it must never read "on"
 * while the overlay is visible in a share.
 */

/** What a share covers. 'unknown' is treated as a full screen. */
export type ShareKind = 'monitor' | 'window' | 'area' | 'virtual' | 'unknown';

export type ShareEvent =
    | {
        type: 'start';
        /** Stable id of the capture session, so overlapping shares are counted apart. */
        session: string;
        kind: ShareKind;
        /** Output connector being shared (e.g. "eDP-1"), when the desktop says. */
        connector?: string;
        /** Wall-clock ms at which the desktop emitted the signal (for latency logs). */
        at: number;
    }
    | { type: 'end'; session: string; at: number };

export interface ShareDetector {
    readonly name: 'gnome-mutter' | 'pipewire';
    /** Starts watching. Resolves false when the backend cannot run here. */
    start(onEvent: (e: ShareEvent) => void, onFailure: (reason: string) => void): Promise<boolean>;
    stop(): void;
}

export interface CaptureHiding {
    readonly name: 'kwin';
    /** Excludes every window of `pid` from captures; resolves true only when the compositor confirmed it. */
    enable(pid: number): Promise<boolean>;
    disable(): Promise<void>;
}

/** What the switch does on this desktop; drives the one-line status under it. */
export type LinuxStealthMode = 'capture-hiding' | 'move' | 'hide' | 'unavailable';

export const LINUX_STEALTH_STATUS_LINE: Record<LinuxStealthMode, string> = {
    'capture-hiding': 'Hidden from screen shares',
    move: 'Moves to your other screen when you share',
    hide: 'Hides while you share your full screen. Share a single window to keep it visible.',
    unavailable: "Can't detect screen shares on this desktop. Share a single window.",
};
