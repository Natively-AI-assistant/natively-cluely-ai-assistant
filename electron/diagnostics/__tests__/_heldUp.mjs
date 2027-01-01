// The freeze watch drops a freeze when its own thread was held up meanwhile (freezeWatch.ts stallMs):
// a computer that stood still is no frozen app. With the short times of the tests that is 300 ms, and
// a busy GitHub machine stands still that long by itself (31 Dec 2026, Windows: no report where one
// was due). What such a moment spoils is tried again and said in the log; a defect fails every time.

/** `run` as the body of a test of times: up to `tries` times, `reset` between them, the last error is told. */
export function unlessHeldUp(run, reset, tries = 3) {
  return async () => {
    for (let n = 1; ; n++) {
      try {
        return await run();
      } catch (e) {
        if (n >= tries) throw e;
        console.log(`tried again (${n + 1} of ${tries}): ${String(e?.message ?? e).split('\n')[0]}`);
        reset();
      }
    }
  };
}
