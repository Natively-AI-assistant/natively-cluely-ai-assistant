import { useSyncExternalStore } from 'react';

/**
 * Settings › Overlay › "Keep the answer's start in view" (issue #854).
 *
 * Off (the default): the overlay follows the newest text of every answer, as
 * it always has. On: an answer the user asked for (What to answer, a quick
 * action, a typed question) is followed only until its first line reaches the
 * top of the view, then the view stays there while the rest arrives below.
 * Scrolling by hand or "Jump to latest" hands control back
 * (NativelyInterface, answerStartHoldIdRef).
 *
 * localStorage, like the screenshot question (screenshotPrompt.ts): the switch
 * is in the launcher window and the overlay reads it when an answer starts,
 * from storage rather than its own copy, because the `storage` event does not
 * reliably cross BrowserWindows.
 */
export const ANSWER_START_IN_VIEW_KEY = 'natively_keep_answer_start_in_view';

function readStorage(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(ANSWER_START_IN_VIEW_KEY) === 'on';
  } catch {
    return false;
  }
}

let current = readStorage();
const listeners = new Set<() => void>();

function adopt(next: boolean): void {
  if (current === next) return;
  current = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore subscriber error */
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === ANSWER_START_IN_VIEW_KEY || e.key === null) adopt(readStorage());
  });
}

/** Read at the moment an answer starts. Storage unavailable: this window's copy. */
export function getKeepAnswerStartInView(): boolean {
  try {
    if (typeof localStorage === 'undefined') return current;
    return localStorage.getItem(ANSWER_START_IN_VIEW_KEY) === 'on';
  } catch {
    return current;
  }
}

export function setKeepAnswerStartInView(enabled: boolean): void {
  try {
    localStorage.setItem(ANSWER_START_IN_VIEW_KEY, enabled ? 'on' : 'off');
  } catch {
    /* storage unavailable: this window still shows the switch as set */
  }
  adopt(enabled);
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function useKeepAnswerStartInView(): [boolean, (enabled: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => current, () => false);
  return [value, setKeepAnswerStartInView];
}
