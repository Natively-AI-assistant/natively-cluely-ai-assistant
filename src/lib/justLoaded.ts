// A window that loads hidden plays no entrances for what is there from the beginning.
//
// The overlay loads a second after the launcher has landed, and is shown when a meeting
// starts. Nobody sees a notice come in there, but its blurred lines are drawn all the same,
// and every size of blur is drawn by a program of its own. Building one takes the graphics
// process 100 to 150 ms the first time on a Mac, and all windows share that process: the
// launcher stood still, at every start until each size had come up once (2026-12-28).
//
// The page cannot tell that it is hidden: with `backgroundThrottling: false` it is always
// "visible". So this goes by time, and by the first meeting.

export const JUST_LOADED_MS = 3000;
const MARK = 'data-just-loaded';

export function markJustLoaded(root: Pick<Element, 'setAttribute' | 'removeAttribute'>, onMeeting?: (begun: () => void) => () => void): void {
  let off: (() => void) | undefined;
  const end = () => { clearTimeout(timer); root.removeAttribute(MARK); off?.(); off = undefined; };
  const timer = setTimeout(end, JUST_LOADED_MS);
  root.setAttribute(MARK, '');
  off = onMeeting?.(end);
}
