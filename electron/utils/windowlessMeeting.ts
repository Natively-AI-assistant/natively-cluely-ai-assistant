/**
 * A meeting nobody can see or stop (2026-12-28).
 *
 * Pages ended from outside (Task Manager, `kill`) are not brought back on
 * their own, on purpose. The main process lives on, and with it the meeting:
 * one 3.3.3 install kept taking in the sound of the computer for hours without
 * a single window. So a meeting whose windows have all lost their page ends by
 * itself after a short wait, through the user's own Stop, notes included.
 *
 * The wait starts again with every page that goes: a Task Manager ends them
 * one by one. Opening the app in that time loads the pages again
 * (rendererLiveness.ts, revivePages) and the meeting goes on, and so does one
 * whose crashed page main.ts has reloaded.
 *
 * Pure: no electron import and no platform branch.
 */
export const WINDOWLESS_WAIT_MS = 30_000;

export interface WindowlessMeetingDeps {
  meetingActive: () => boolean;
  /** Is there a window left that shows the meeting or can stop it? */
  anyLivePage: () => boolean;
  end: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface WindowlessMeetingWatch {
  /** A page of the app is gone, for whatever reason. */
  pageGone: () => void;
}

export function createWindowlessMeetingWatch(deps: WindowlessMeetingDeps): WindowlessMeetingWatch {
  const setTimer = deps.setTimer ?? setTimeout;
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as NodeJS.Timeout));
  let timer: unknown = null;
  return {
    pageGone() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      if (!deps.meetingActive()) return;
      timer = setTimer(() => {
        timer = null;
        if (deps.meetingActive() && !deps.anyLivePage()) deps.end();
      }, WINDOWLESS_WAIT_MS);
    },
  };
}
