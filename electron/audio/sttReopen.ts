// Why a streaming speech-to-text class opens another connection (2026-12-17), for
// the diagnostics only: a connection opened again on purpose (another language,
// "Answer Now" with NVIDIA NIM) is not a connection that was lost, and only the
// class that opens it knows which it is.
//
// `cut` (2026-12-25) is for the recovery of what was being said (sttGapRecovery.ts):
// the old connection is gone, on purpose or not, and what it was hearing with it. Our
// own server restarts at every deploy, and a change of the language replaces the
// connection: neither is a drop, but the sentence is lost all the same.
//
// It says so on the notices it gives anyway: `reopen` in what 'connected' carries,
// and on the Error of an 'error'. Nothing here decides when or how a class
// reconnects, and no class reads it back.

/**
 * planned  the app or the provider did it on purpose: a setting changed, a limit
 *          of the provider's own was reached, its server restarts
 * idle     the provider closed a connection nothing was heard on
 * unknown  it ended without an error and without a reason, so the class cannot tell
 * closed   it broke off, or the provider cut it
 */
export type SttReopen = 'planned' | 'idle' | 'unknown' | 'closed';

/**
 * none  the connection is still the same one: an Error that left it open (or an
 *       upload, which has none), or a 'connected' said again on it
 */
export type SttErrorReopen = SttReopen | 'none';

/** Of several causes before the next connection is open, the one furthest to the right is told. */
const WORST: readonly SttReopen[] = ['planned', 'idle', 'unknown', 'closed'];

/** Close codes of a connection that was ended properly: normal, going away, no code given. */
const ENDED_NORMALLY = new Set([1000, 1001, 1005]);

/** One per speech class. */
export class SttReopenMark {
  private why: SttReopen | null = null;
  /** What the provider said about the end of the connection that is still open. */
  private said: SttReopen | null = null;
  /** A connection ended without its last words since the last one was open. */
  private cut = false;

  /** start(): the next connection is a first one. */
  clear(): void {
    this.why = null;
    this.said = null;
    this.cut = false;
  }

  /** The connection is replaced, or was lost, for this reason. */
  because(why: SttReopen): void {
    if (!this.why || WORST.indexOf(why) > WORST.indexOf(this.why)) this.why = why;
  }

  /** The provider says why it is about to end this connection; its close follows. */
  ending(why: SttReopen): void {
    this.said = why;
  }

  /** The connection is gone. `said`: what its close frame says, when the class knows those words. */
  lost(code: number | undefined, said?: SttReopen): void {
    this.because(said ?? this.said ?? (code === undefined || ENDED_NORMALLY.has(code) ? 'unknown' : 'closed'));
    this.said = null;
    this.cut = true;
  }

  /** The class applies a setting with a new connection, and does not wait for the last words of the old one. */
  replaced(): void {
    this.because('planned');
    this.cut = true;
  }

  /** The same with its own stop() and start(). What was lost before that stays lost. */
  restart(stopAndStart: () => void): void {
    const { why } = this;
    stopAndStart();
    if (why) this.because(why);
    this.replaced();
  }

  /** What 'connected' carries: nothing for a first connection. */
  opened(): { reopen?: SttReopen; cut?: true } {
    const { why, cut } = this;
    this.clear();
    return why ? { reopen: why, ...(cut ? { cut } : {}) } : {};
  }
}
