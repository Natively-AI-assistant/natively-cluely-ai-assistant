/**
 * The Stop key, for the overlay's answer buttons (2026-12-25).
 *
 * The engine drops the run the user stopped (IntelligenceEngine.stopRunningAnswer),
 * but the call behind the button can still be busy: reading the screenshot it
 * takes along (the engine's run then started after the Stop, and its answer
 * came anyway), or waiting for a provider that has not sent its next word (the
 * overlay takes the same button again only once its call has returned). A
 * stopped press returns with no answer as soon as it is released; what its call
 * still does is not looked at.
 *
 * Main process only, the same on macOS and Windows.
 */
export interface PressRun {
  /** The user pressed Stop since this press came in. */
  readonly stopped: boolean;
  /** Runs the press's engine call: null once stopped, and not started at all when it was stopped before. */
  run<T>(call: () => Promise<T>): Promise<T | null>;
}

export interface PressStops {
  /** A press came in. */
  begin(): PressRun;
  /**
   * The Stop key: every press still running is over now, whatever its call
   * still brings. They return when the returned function is called.
   */
  stopAll(): () => void;
}

export function createPressStops(): PressStops {
  let stops = 0;
  const running = new Set<() => void>();
  return {
    begin() {
      const stopsBefore = stops;
      return {
        get stopped() { return stops !== stopsBefore; },
        run<T>(call: () => Promise<T>): Promise<T | null> {
          if (stops !== stopsBefore) return Promise.resolve(null);
          return new Promise<T | null>((resolve, reject) => {
            const answer = call();
            const release = () => resolve(null);
            running.add(release);
            // delete() is false once stopped: a result or an error that comes after it changes nothing.
            answer.then(
              (value) => { if (running.delete(release)) resolve(value); },
              (error) => { if (running.delete(release)) reject(error); },
            );
          });
        },
      };
    },
    stopAll() {
      stops += 1;
      const stopped = [...running];
      running.clear();
      return () => { for (const release of stopped) release(); };
    },
  };
}
