export function answerKindOfPress(actionKey: string): string | null;

export function kindOfNamedLiveAnswer(answer?: { question?: string; generationId?: number }): 'code_hint' | 'brainstorm' | null;

export function pressesOfErrorMode(mode: string, inFlight: Iterable<string>): string[];

export function showsForPresses(presses: string[], muted: ReadonlySet<string>, otherwise: boolean): boolean;

export function showsPressAnswer(
  kind: string | null,
  presses: { inFlight: Iterable<string>; muted: ReadonlySet<string>; otherwise: boolean },
): boolean;

export function isNamedPress(actionKey: string | undefined): boolean;

export function olderLiveKey(kind: string | null): string;

export function isOlderLiveKey(key: string): boolean;

export function pressOfOlderLiveKey(key: string): string;

export function givesWayToLaterPress(actionKey: string, state: { inFlight: ReadonlySet<string>; waiting: ReadonlySet<string>; muted: ReadonlySet<string> }): boolean;
