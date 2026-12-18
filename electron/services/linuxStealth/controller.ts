import type { CaptureHiding, LinuxStealthMode, ShareDetector, ShareEvent, ShareKind } from './types';

export interface Rect { x: number; y: number; width: number; height: number }

/** What the controller may do to Natively's windows. Injected so the logic tests without Electron. */
export interface StealthWindowOps {
    displays(): Array<{ id: number; bounds: Rect }>;
    /** Top-left corner of the monitor driven by `connector` (e.g. "eDP-1"), or null when unknown. */
    connectorOrigin(connector: string): Promise<{ x: number; y: number } | null>;
    /** Display holding the visible overlay group, or null when nothing of Natively is on screen. */
    overlayDisplayId(): number | null;
    /** X11/XWayland can place windows; a native Wayland client cannot. */
    canMoveWindows(): boolean;
    /** Moves the overlay group onto `displayId`; false when it could not. */
    moveOverlayTo(displayId: number): boolean;
    /** Hides every visible Natively window and remembers which were up. */
    hideAll(): void;
    /** Shows what hideAll() hid, without taking focus. */
    restoreAll(): void;
}

export interface LinuxStealthControllerDeps {
    pid: number;
    captureHiding: CaptureHiding | null;
    /** Earliest-signal detector for this desktop (GNOME: Mutter D-Bus). */
    primary: ShareDetector | null;
    /**
     * Desktop-neutral detector (PipeWire). Used as the primary when there is no
     * desktop-specific one; next to one, only to notice shares that were ALREADY
     * running when the switch was turned on (the D-Bus signal was missed).
     */
    secondary: ShareDetector | null;
    ops: StealthWindowOps;
    /** The switch can no longer keep its promise (detector died): turn it off. */
    onUnavailable: (reason: string) => void;
    log?: (msg: string) => void;
    now?: () => number;
}

const FULL_SCREEN_KINDS: ReadonlySet<ShareKind> = new Set(['monitor', 'area', 'virtual', 'unknown']);
/** The initial pw-dump arrives well within this; later secondary events are the primary's job. */
const SNAPSHOT_WINDOW_MS = 1500;

function sameOrigin(a: Rect, b: { x: number; y: number }): boolean {
    return a.x === b.x && a.y === b.y;
}

export class LinuxStealthController {
    private active = false;
    private captureHidingOn = false;
    private detecting: ShareDetector[] = [];
    private snapshotOnly: ShareDetector | null = null;
    private snapshotSessions = new Set<string>();
    private snapshotDeadline = 0;
    private readonly shares = new Map<string, { kind: ShareKind; connector?: string; displayId?: number }>();
    private hiddenByUs = false;
    private readonly log: (msg: string) => void;
    private readonly now: () => number;

    constructor(private readonly deps: LinuxStealthControllerDeps) {
        this.log = deps.log ?? (() => {});
        this.now = deps.now ?? Date.now;
    }

    /** Turns the layers on; resolves the mode this desktop gets ('unavailable' = the switch must stay off). */
    async enable(): Promise<LinuxStealthMode> {
        if (this.active) return this.mode();
        this.active = true;
        const { captureHiding, primary, secondary } = this.deps;

        if (captureHiding) {
            try { this.captureHidingOn = await captureHiding.enable(this.deps.pid); } catch { this.captureHidingOn = false; }
            this.log(`[LinuxStealth] ${captureHiding.name} capture hiding: ${this.captureHidingOn ? 'on' : 'not available'}`);
            if (this.captureHidingOn) return this.mode();
        }

        const primaryOk = primary ? await this.startDetector(primary, false) : false;
        if (secondary) {
            // Without a desktop signal the neutral detector does all the work;
            // next to one it only reports shares already running right now.
            const ok = await this.startDetector(secondary, primaryOk);
            if (!primaryOk && !ok) this.log('[LinuxStealth] no share detector could start');
        }
        if (this.detecting.length === 0) {
            this.active = false;
            return 'unavailable';
        }
        return this.mode();
    }

    async disable(): Promise<void> {
        if (!this.active) return;
        this.active = false;
        for (const d of this.detecting) d.stop();
        this.detecting = [];
        this.snapshotOnly = null;
        this.snapshotSessions.clear();
        this.shares.clear();
        if (this.captureHidingOn && this.deps.captureHiding) {
            this.captureHidingOn = false;
            try { await this.deps.captureHiding.disable(); } catch { /* best effort */ }
        }
        if (this.hiddenByUs) {
            this.hiddenByUs = false;
            this.deps.ops.restoreAll();
        }
    }

    /** What the switch does here right now; drives the status line. */
    mode(): LinuxStealthMode {
        if (this.captureHidingOn) return 'capture-hiding';
        if (!this.active || this.detecting.length === 0) return 'unavailable';
        return this.deps.ops.canMoveWindows() && this.deps.ops.displays().length > 1 ? 'move' : 'hide';
    }

    isHidingForShare(): boolean {
        return this.hiddenByUs;
    }

    private async startDetector(d: ShareDetector, snapshotOnly: boolean): Promise<boolean> {
        if (snapshotOnly) {
            this.snapshotOnly = d;
            this.snapshotDeadline = this.now() + SNAPSHOT_WINDOW_MS;
        }
        let ok = false;
        try {
            ok = await d.start((e) => this.onEvent(d, e), (reason) => this.onDetectorFailure(d, reason));
        } catch { ok = false; }
        this.log(`[LinuxStealth] detector ${d.name}${snapshotOnly ? ' (already-running shares only)' : ''}: ${ok ? 'listening' : 'unavailable'}`);
        if (ok) this.detecting.push(d);
        else if (snapshotOnly) this.snapshotOnly = null;
        return ok;
    }

    private onDetectorFailure(d: ShareDetector, reason: string): void {
        this.detecting = this.detecting.filter((x) => x !== d);
        this.log(`[LinuxStealth] detector ${d.name} stopped: ${reason}`);
        if (this.active && !this.captureHidingOn && this.detecting.every((x) => x === this.snapshotOnly)) {
            // Only the snapshot helper (or nothing) is left: shares would go unnoticed.
            void this.disable().then(() => this.deps.onUnavailable(reason));
        }
    }

    private onEvent(source: ShareDetector, e: ShareEvent): void {
        if (!this.active) return;
        if (source === this.snapshotOnly) {
            if (e.type === 'start') {
                if (this.now() > this.snapshotDeadline) return;
                this.snapshotSessions.add(e.session);
            } else if (!this.snapshotSessions.delete(e.session)) {
                return;
            }
        }
        if (e.type === 'start') {
            this.shares.set(e.session, { kind: e.kind, connector: e.connector });
            this.log(`[LinuxStealth] share started: ${e.kind}${e.connector ? ` (${e.connector})` : ''} via ${source.name}`);
            if (FULL_SCREEN_KINDS.has(e.kind)) void this.react(e);
        } else {
            if (!this.shares.delete(e.session)) return;
            this.log(`[LinuxStealth] share ended via ${source.name}`);
            const fullScreenLeft = [...this.shares.values()].some((s) => FULL_SCREEN_KINDS.has(s.kind));
            if (!fullScreenLeft && this.hiddenByUs) {
                this.hiddenByUs = false;
                this.deps.ops.restoreAll();
                this.log('[LinuxStealth] restored after the share ended');
            }
        }
    }

    private async react(e: Extract<ShareEvent, { type: 'start' }>): Promise<void> {
        if (this.hiddenByUs) return;
        const { ops } = this.deps;
        if (e.kind === 'monitor' && e.connector && ops.canMoveWindows() && ops.displays().length > 1) {
            const shared = await ops.connectorOrigin(e.connector).catch(() => null);
            const sharedDisplay = shared ? ops.displays().find((d) => sameOrigin(d.bounds, shared)) : undefined;
            const entry = this.shares.get(e.session);
            if (entry && sharedDisplay) entry.displayId = sharedDisplay.id;
            if (this.hiddenByUs || !this.active || !this.shares.has(e.session)) return;
            // Every full-screen share must be pinned to a known screen, or we
            // cannot say which screen is safe: then hide.
            const fullScreen = [...this.shares.values()].filter((s) => FULL_SCREEN_KINDS.has(s.kind));
            if (sharedDisplay && fullScreen.every((s) => s.displayId !== undefined)) {
                const sharedIds = new Set(fullScreen.map((s) => s.displayId));
                const here = ops.overlayDisplayId();
                if (here === null || !sharedIds.has(here)) {
                    this.log(`[LinuxStealth] overlay is not on a shared screen; left in place`);
                    return;
                }
                const target = ops.displays().find((d) => !sharedIds.has(d.id));
                if (target && ops.moveOverlayTo(target.id)) {
                    this.log(`[LinuxStealth] moved off ${e.connector} in ${this.now() - e.at} ms`);
                    return;
                }
            }
        }
        ops.hideAll();
        this.hiddenByUs = true;
        this.log(`[LinuxStealth] hid for the share in ${this.now() - e.at} ms after the desktop's signal`);
    }
}
