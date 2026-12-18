import { spawn, type ChildProcess } from 'node:child_process';
import type { ShareDetector, ShareEvent } from './types';

/**
 * Desktop-neutral fallback: a screen share is a compositor PRODUCING video into
 * PipeWire, i.e. a node of media.class "Stream/Output/Video" (GNOME names it
 * "meta-screen-cast-src", KWin and xdg-desktop-portal-wlr have their own).
 * Cameras are "Video/Source" and consumers (the browser) are "Stream/Input/Video",
 * so neither counts. PipeWire does not say WHAT is shared, so every share is
 * 'unknown' and treated as a full screen. Needs `pw-dump` (pipewire-bin).
 *
 * The stream appears about when frames start, later than the GNOME D-Bus
 * signal: use this only where the desktop has no earlier signal.
 */
type PwObject = { id: number; type?: string; info?: { props?: Record<string, unknown> } | null };

export function isScreenCastNode(o: PwObject): boolean {
    return !!o.info && (o.type ?? '').endsWith(':Node') && o.info.props?.['media.class'] === 'Stream/Output/Video';
}

/** Turns pw-dump --monitor output into share events. Pure: feed it lines. */
export class PipeWireScreenCastParser {
    private buf: string[] = [];
    private readonly live = new Set<number>();

    constructor(private readonly emit: (e: ShareEvent) => void, private readonly now: () => number = Date.now) {}

    line(raw: string): void {
        this.buf.push(raw);
        // pw-dump prints each update as a top-level JSON array closed by "]" on its own line.
        if (raw !== ']') return;
        let objects: PwObject[];
        try { objects = JSON.parse(this.buf.join('\n')); } catch { objects = []; }
        this.buf = [];
        for (const o of objects) {
            if (typeof o?.id !== 'number') continue;
            if (isScreenCastNode(o)) {
                if (!this.live.has(o.id)) {
                    this.live.add(o.id);
                    this.emit({ type: 'start', session: `pw:${o.id}`, kind: 'unknown', at: this.now() });
                }
            } else if (o.info === null && this.live.has(o.id)) {
                this.live.delete(o.id);
                this.emit({ type: 'end', session: `pw:${o.id}`, at: this.now() });
            }
        }
    }
}

type Spawn = (cmd: string, args: string[]) => ChildProcess;

export function createPipeWireShareDetector(spawnFn: Spawn = (c, a) => spawn(c, a, { stdio: ['ignore', 'pipe', 'pipe'] })): ShareDetector {
    let child: ChildProcess | null = null;
    let stopping = false;
    return {
        name: 'pipewire',
        start(onEvent, onFailure) {
            stopping = false;
            return new Promise<boolean>((resolve) => {
                let settled = false;
                const settle = (ok: boolean) => { if (!settled) { settled = true; resolve(ok); } };
                try {
                    child = spawnFn('pw-dump', ['--monitor', '--no-colors']);
                } catch {
                    settle(false);
                    return;
                }
                const parser = new PipeWireScreenCastParser(onEvent);
                let buf = '';
                child.stdout?.setEncoding('utf8');
                child.stdout?.on('data', (chunk: string) => {
                    // The first full dump means we are connected to PipeWire.
                    settle(true);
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
                    else if (!stopping) onFailure(`pw-dump exited (${code})`);
                });
                setTimeout(() => settle(false), 3000);
            });
        },
        stop() {
            stopping = true;
            child?.kill();
            child = null;
        },
    };
}
