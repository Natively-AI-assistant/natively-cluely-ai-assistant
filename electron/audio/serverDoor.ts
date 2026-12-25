import net from 'node:net';
import { ipv4OnlyLookup, lastKnownAddress } from './dnsHelpers';

/** How often a provider without a connection knocks, and how long a knock may stay unanswered. */
const KNOCK_EVERY_MS = 2_000;
const KNOCK_LIMIT_MS = 2_000;

/**
 * Tells a speech provider that the network is back, so that it dials at once.
 *
 * After a lost connection the providers wait longer and longer between two
 * tries, up to 30 s, and a try made while packets vanish hangs for up to 15 s:
 * live text came back up to 18 s after the network had (2026-12-25). While a
 * provider wants a connection and has none, this opens and closes a bare TCP
 * connection to the same server every two seconds. A knock that is answered
 * after one that was not means: the network was away and is back. One that is
 * answered straight away means: the server is there and ended the connection
 * for a reason of its own. Then nothing is hurried, and the provider's own
 * growing waits stand.
 */
export class ServerDoor {
    private timer: NodeJS.Timeout | null = null;
    private socket: net.Socket | null = null;
    private knocking = false;
    private unanswered = false;
    /** Goes up with every leave(): what an earlier wait still hears is void. */
    private round = 0;

    /** `url`: where the provider dials. `onBack`: the network was away and is back. */
    constructor(private readonly url: () => string, private readonly onBack: () => void) {}

    /** The last knock was not answered: the network is away, not the provider. */
    get shut(): boolean { return this.unanswered; }

    /** A connection is wanted and there is none. */
    watch(): void {
        if (this.knocking) return;
        this.knocking = true;
        this.wait();
    }

    /** Connected, or no connection is wanted any more. */
    leave(): void {
        this.round++;
        this.knocking = false;
        this.unanswered = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.socket?.destroy();
        this.socket = null;
    }

    private wait(): void {
        const round = this.round;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.knock((open) => {
                if (round !== this.round) return;
                if (!open) {
                    this.unanswered = true;
                    this.wait();
                    return;
                }
                const wasAway = this.unanswered;
                this.leave();
                if (wasAway) this.onBack();
            });
        }, KNOCK_EVERY_MS);
        this.timer.unref?.();
    }

    /** One knock at a time, and the next only after this one: a resolver that hangs is never asked twice. */
    private knock(answer: (open: boolean) => void): void {
        const round = this.round;
        const at = this.address();
        if (!at) { this.leave(); return; }
        const connect = (address: string) => {
            if (round !== this.round) return;
            const socket = net.connect({ host: address, port: at.port });
            this.socket = socket;
            const done = (open: boolean) => {
                if (this.socket !== socket) return;
                this.socket = null;
                if (this.timer) clearTimeout(this.timer);
                this.timer = null;
                socket.destroy();
                answer(open);
            };
            this.timer = setTimeout(() => done(false), KNOCK_LIMIT_MS);
            this.timer.unref?.();
            socket.once('connect', () => done(true));
            socket.on('error', () => done(false));
        };
        const known = lastKnownAddress(at.host);
        if (known) connect(known);
        else ipv4OnlyLookup(at.host, {}, (err: Error | null, address: string) => { if (err) answer(false); else connect(address); });
    }

    private address(): { host: string; port: number } | null {
        try {
            const url = new URL(this.url());
            return { host: url.hostname, port: Number(url.port) || (url.protocol === 'ws:' ? 80 : 443) };
        } catch {
            return null;
        }
    }
}
