// The user's own name, for code that must not load the app shell.
//
// main.ts knows it (the active résumé's name, else the connected Calendar account's: AppState.currentUserName) and
// registers the reader here at startup. Answer code reads it through this module, so a unit test or a script that
// never starts the app gets '' and behaves as before.
//
// The reader is kept on globalThis under a registered symbol, not in a module variable: the build writes one bundle
// per source file, each with its own copy of this module, and a module variable set through one copy would be unset
// in every other.
//
// No platform branch: a function pointer and a string, the same on macOS and Windows.

type NameReader = () => string | null | undefined;
const KEY = Symbol.for('natively.userNameSource');
const holder = globalThis as unknown as Record<symbol, NameReader | null | undefined>;

/** Called once by the app shell. Passing null removes the reader (tests). */
export function setUserNameSource(reader: NameReader | null): void {
  holder[KEY] = reader;
}

/** The user's full name as the app has it, trimmed, or '' when it has none. Never throws. */
export function currentUserName(): string {
  try {
    const name = holder[KEY]?.();
    return typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  } catch {
    return '';
  }
}
