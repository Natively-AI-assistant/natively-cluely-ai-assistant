/**
 * The names of the last events this run recorded (2026-12-26), for the reports
 * written when the app fails: a native crash's notes, a freeze, a dead helper
 * and the run marker. They say what the app was in the middle of, also when it
 * died before those events were sent (the relay holds them during a meeting and
 * saves its queue once a minute).
 *
 * Names only: event names are fixed words from our own catalogue. On globalThis,
 * because TelemetryService is inlined into more than one bundle.
 */
const MAX = 8;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;
/** Told every 30 seconds or many times a second: they would push out what matters. */
const NOISE = new Set(['resource_summary', 'llm_first_token_latency', 'overlay_visibility', 'click_through', 'setting_changed', 'device_info', 'app_settings', 'meeting_settings', 'ai_setup', 'speech_setup', 'search_setup']);

interface Trail { names: string[]; sink?: (names: string[]) => void }

function trail(): Trail {
  const g = globalThis as unknown as { __nativelyEventTrailV1__?: Trail };
  return (g.__nativelyEventTrailV1__ ??= { names: [] });
}

/** Notes one event. The same name in a row counts once. Never throws. */
export function noteEvent(name: unknown): void {
  try {
    if (typeof name !== 'string' || !NAME.test(name) || NOISE.has(name)) return;
    const t = trail();
    if (t.names[t.names.length - 1] === name) return;
    t.names.push(name);
    if (t.names.length > MAX) t.names.shift();
    t.sink?.([...t.names]);
  } catch { /* diagnostics never break a caller */ }
}

/** Oldest first. */
export function lastEvents(): string[] {
  return [...trail().names];
}

/** One listener: the crash reporter's notes. */
export function onEventTrail(sink: (names: string[]) => void): void {
  trail().sink = sink;
}

/** Tests only. */
export function __resetEventTrailForTests(): void {
  const t = trail();
  t.names = [];
  t.sink = undefined;
}
