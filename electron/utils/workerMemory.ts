// Memory a model thread no longer needs, given back.
//
// Loading a model parses its tokenizer (17 MB of JSON for the bundled search model) and embedding a long file
// leaves tensors behind. Afterwards the thread waits for the next question and allocates next to nothing, so V8
// sees no reason to clean up and the leftovers stay for the whole session: measured in the app on macOS, the
// main process fell from 516 to 390 MB when they were collected, and after the 15 minute unload from 271 to 186.
//
// The collection runs on the thread that asks for it (60 to 70 ms there), never on the app's main thread, and only
// after a pause, so that it does not stand in the way of a question. `inspector` is part of Node on every platform
// and opens no port here: the session talks to its own thread.

import { Session } from 'inspector';

/** Collect this thread's garbage. False when the engine did not do it; nothing else depends on that. */
export function collectGarbageHere(): Promise<boolean> {
  return new Promise((resolve) => {
    let session: Session | null = null;
    // Disconnecting before the answer would call the collection off.
    const end = (done: boolean) => {
      resolve(done);
      setImmediate(() => { try { session?.disconnect(); } catch { /* already gone */ } });
    };
    try {
      session = new Session();
      session.connect();
      session.post('HeapProfiler.collectGarbage', (error) => end(!error));
    } catch {
      end(false);
    }
  });
}

/** How long a model may lie unused before its thread lets go of it. The next question loads it again. */
export const MODEL_UNUSED_MS = 15 * 60 * 1000;

/** Calls `unload` once nothing has been asked for `ms`. `used()`: something was asked, count again. */
export function unloadWhenUnused(unload: () => unknown, ms = MODEL_UNUSED_MS): { used(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => { if (timer) clearTimeout(timer); timer = null; };
  return {
    stop,
    used() {
      stop();
      timer = setTimeout(() => { timer = null; void unload(); }, ms);
      timer.unref?.();
    },
  };
}

export interface LeftoverCollector {
  /** Work begins: not now. */
  busy(): void;
  /** Work has ended. `leftBehind`: it was the kind that leaves much behind. */
  idle(leftBehind: boolean): void;
}

/** Collects once the thread has been quiet for `quietMs` after work that left much behind. */
export function collectWhenQuiet(quietMs = 5_000, collect: () => unknown = collectGarbageHere): LeftoverCollector {
  let owed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => { if (timer) clearTimeout(timer); timer = null; };
  return {
    busy: stop,
    idle(leftBehind) {
      owed = owed || leftBehind;
      stop();
      if (!owed) return;
      timer = setTimeout(() => { timer = null; owed = false; void collect(); }, quietMs);
      timer.unref?.();
    },
  };
}
