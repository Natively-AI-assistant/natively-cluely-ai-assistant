import { spawn, type ChildProcess } from 'node:child_process';
import type { ShareDetector, ShareEvent, ShareKind } from './types';

/**
 * GNOME: every screen share (portal, Meet in any browser, OBS, gnome-remote-
 * desktop) is recorded by Mutter, which xdg-desktop-portal-gnome drives over
 * the session bus: org.gnome.Mutter.ScreenCast.Session.RecordMonitor(connector)
 * / RecordWindow / RecordArea / RecordVirtual, then Start; Stop or the Closed
 * signal at the end. Measured on GNOME 50 (Ubuntu 26.04): the Record call lands
 * 60-140 ms BEFORE the stream starts delivering frames, and it names the shared
 * monitor's connector. We read those calls with dbus-monitor (BecomeMonitor;
 * the session bus allows it for processes of the same user, no privileges).
 *
 * This is Mutter's own interface, not a public API: a future GNOME may change
 * it. Failure is loud (onFailure), and the controller then drops the switch to
 * off rather than claim protection it no longer has.
 */
const SESSION_IFACE = 'org.gnome.Mutter.ScreenCast.Session';
const HEADER = /^(method call|signal) time=([\d.]+) .*?path=([^;]+); interface=([^;]+); member=(\w+)/;
const RECORD_KIND: Record<string, ShareKind> = {
    RecordMonitor: 'monitor',
    RecordWindow: 'window',
    RecordArea: 'area',
    RecordVirtual: 'virtual',
};

/** Turns dbus-monitor text into share events. Pure: feed it lines. */
export class MutterScreenCastParser {
    private pendingMonitor: { session: string; at: number } | null = null;
    private readonly ended = new Set<string>();

    constructor(private readonly emit: (e: ShareEvent) => void) {}

    line(raw: string): void {
        const header = HEADER.exec(raw);
        if (!header) {
            if (this.pendingMonitor) {
                const connector = /^\s*string "([^"]*)"/.exec(raw)?.[1];
                if (connector !== undefined) {
                    const p = this.pendingMonitor;
                    this.pendingMonitor = null;
                    this.emit({ type: 'start', session: p.session, kind: 'monitor', connector, at: p.at });
                }
            }
            return;
        }
        this.flushPendingMonitor();
        const [, , time, path, iface, member] = header;
        if (iface !== SESSION_IFACE) return;
        const at = Math.round(parseFloat(time) * 1000);
        const kind = RECORD_KIND[member];
        if (kind === 'monitor') {
            this.pendingMonitor = { session: path, at };
        } else if (kind) {
            this.ended.delete(path);
            this.emit({ type: 'start', session: path, kind, at });
        } else if (member === 'Stop' || member === 'Closed') {
            if (this.ended.has(path)) return;
            this.ended.add(path);
            this.emit({ type: 'end', session: path, at });
        }
    }

    /** A RecordMonitor whose connector argument never came still counts, as a monitor share of unknown output. */
    private flushPendingMonitor(): void {
        if (!this.pendingMonitor) return;
        const p = this.pendingMonitor;
        this.pendingMonitor = null;
        this.ended.delete(p.session);
        this.emit({ type: 'start', session: p.session, kind: 'monitor', at: p.at });
    }
}

export function isGnomeDesktop(env: NodeJS.ProcessEnv): boolean {
    return (env.XDG_CURRENT_DESKTOP ?? '').split(':').some((d) => d === 'GNOME');
}

type Spawn = (cmd: string, args: string[]) => ChildProcess;

export function createGnomeShareDetector(spawnFn: Spawn = (c, a) => spawn(c, a, { stdio: ['ignore', 'pipe', 'pipe'] })): ShareDetector {
    let child: ChildProcess | null = null;
    let stopping = false;
    return {
        name: 'gnome-mutter',
        start(onEvent, onFailure) {
            stopping = false;
            return new Promise<boolean>((resolve) => {
                let settled = false;
                const settle = (ok: boolean) => { if (!settled) { settled = true; resolve(ok); } };
                try {
                    child = spawnFn('dbus-monitor', ['--session', `type='method_call',interface='${SESSION_IFACE}'`, `type='signal',interface='${SESSION_IFACE}'`]);
                } catch {
                    settle(false);
                    return;
                }
                const parser = new MutterScreenCastParser(onEvent);
                let buf = '';
                child.stdout?.setEncoding('utf8');
                child.stdout?.on('data', (chunk: string) => {
                    buf += chunk;
                    let nl: number;
                    while ((nl = buf.indexOf('\n')) >= 0) {
                        parser.line(buf.slice(0, nl));
                        buf = buf.slice(nl + 1);
                    }
                });
                child.on('error', () => settle(false));
                child.on('exit', (code) => {
                    child = null;
                    if (!settled) settle(false);
                    else if (!stopping) onFailure(`dbus-monitor exited (${code})`);
                });
                // dbus-monitor prints nothing until a message matches; a refused
                // BecomeMonitor or a missing bus makes it exit at once, so still
                // running after a short grace period means it is listening.
                setTimeout(() => settle(child !== null), 400);
            });
        },
        stop() {
            stopping = true;
            child?.kill();
            child = null;
        },
    };
}
