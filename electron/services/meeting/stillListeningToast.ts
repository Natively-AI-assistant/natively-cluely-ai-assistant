/**
 * "Still in a meeting?": the OS notification that comes up with auto-stop's
 * one-minute notice (MeetingEndDetector d.), the way Granola asks before it
 * stops listening. The overlay notice alone is easy to miss: a meeting left
 * running behind a closed or hidden overlay showed nothing anywhere, and a
 * customer lost a month of voice minutes to one left open overnight
 * (2026-12-18, they asked for exactly this).
 *
 * Keep listening (the button, or a click on the notification) is the overlay's
 * Keep going. Closing it says nothing: the notice's minute still runs, and the
 * meeting stops when it is up, as it does without the notification.
 *
 * Never while Undetectable or a disguise is on (the same gate as the meeting
 * detection offer): an OS notification shows in a screen share and in the
 * Notification Center or Action Center. The capture-protected overlay notice
 * and the quiet stop cover that case.
 *
 * Both platforms through Electron's Notification. Windows: a toast that timed
 * out into the Action Center is still there and still clickable, so it stays
 * referenced until the notice clears and closes it; there only the user's own
 * dismissal (`userCanceled`) forgets it. macOS: any close is the user's.
 * Electron and the platform are injected, so both branches are tested.
 */

export interface StillListeningNotification {
    show(): void;
    close(): void;
    on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface StillListeningNotificationOptions {
    title: string;
    body: string;
    silent: boolean;
    actions: Array<{ type: 'button'; text: string }>;
}

export interface StillListeningToastDeps {
    platform: string;
    /** A new notification, or null when the OS cannot show one (Notification.isSupported()). */
    create: (options: StillListeningNotificationOptions) => StillListeningNotification | null;
    /** Undetectable or a disguise is on: no OS notification at all. */
    blocked: () => boolean;
    /** Keep listening: the overlay notice's Keep going. */
    onKeepListening: () => void;
    log?: (line: string) => void;
}

export interface StillListeningToast {
    /** The notice came up after `silentMinutes` of silence; returns whether a notification was shown. */
    show(silentMinutes: number): boolean;
    /** The notice cleared (something was said, Keep going, the meeting ended). */
    close(): void;
}

export function stillListeningText(silentMinutes: number): { title: string; body: string; action: string } {
    const minutes = Math.max(1, Math.round(silentMinutes));
    return {
        title: 'Still in a meeting?',
        body: `Nothing has been said for ${minutes} minute${minutes === 1 ? '' : 's'}. Natively stops listening in a minute.`,
        action: 'Keep listening',
    };
}

/** Whether a close event is the user removing the notification (see the header). */
export function closedByUser(platform: string, reason: string | undefined): boolean {
    if (platform === 'win32') return reason === 'userCanceled';
    return true;
}

export function createStillListeningToast(deps: StillListeningToastDeps): StillListeningToast {
    const log = deps.log ?? ((line: string) => console.log(line));
    let current: StillListeningNotification | null = null;
    // Closed by this module: their close event (which may come later) is not the user's.
    const closedByApp = new WeakSet<object>();

    const close = (): void => {
        const n = current;
        if (!n) return;
        current = null;
        closedByApp.add(n);
        try { n.close(); } catch { /* already gone */ }
    };

    return {
        show(silentMinutes) {
            close();
            let blocked = true;
            try { blocked = deps.blocked() === true; } catch { /* unknown: treat as blocked */ }
            if (blocked) {
                log('[MeetingAutoStop] no "Still in a meeting?" notification: Undetectable or a disguise is on');
                return false;
            }
            const text = stillListeningText(silentMinutes);
            let n: StillListeningNotification | null = null;
            try {
                n = deps.create({ title: text.title, body: text.body, silent: true, actions: [{ type: 'button', text: text.action }] });
            } catch (err) {
                log(`[MeetingAutoStop] the notification could not be made: ${(err as Error)?.message}`);
            }
            if (!n) return false;
            const notification = n;
            let kept = false;
            const keep = () => {
                if (kept || closedByApp.has(notification)) return;
                kept = true;
                log('[MeetingAutoStop] Keep listening from the notification');
                try { deps.onKeepListening(); } catch (err) { log(`[MeetingAutoStop] keep listening failed: ${(err as Error)?.message}`); }
            };
            notification.on('click', keep);
            // Electron 43: the index is `details.actionIndex`; the positional one is deprecated.
            notification.on('action', (details: any, legacyIndex?: number) => {
                const index = typeof details?.actionIndex === 'number' ? details.actionIndex : legacyIndex;
                if (index === 0) keep();
            });
            notification.on('close', (details: any) => {
                if (current === notification && closedByUser(deps.platform, details?.reason)) current = null;
            });
            // macOS refuses an app that may not notify (unsigned build, or switched
            // off in System Settings › Notifications): the overlay notice remains.
            notification.on('failed', (_e: unknown, error: string) => {
                log(`[MeetingAutoStop] the OS did not show the notification: ${error}`);
                if (current === notification) current = null;
            });
            current = notification;
            try {
                notification.show();
            } catch (err) {
                current = null;
                log(`[MeetingAutoStop] the notification could not be shown: ${(err as Error)?.message}`);
                return false;
            }
            return true;
        },
        close,
    };
}
