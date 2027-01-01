/**
 * What the app is doing, for the reports written when it fails (2026-12-22).
 *
 * One small state, kept here and handed to whoever records it: the crash
 * reporter's notes (a native crash of the app's own process carries them),
 * the freeze watch (a freeze report says what was running) and the lifecycle
 * marker (a run that vanished says which local models were loaded). Changes
 * come from the meeting start and stop, the startup phases, the audio start
 * guard and the local-model worker registry.
 *
 * No content: whether a meeting runs, which local models are loaded,
 * a phase name, which audio channels are starting. Same on macOS and Windows.
 */

export interface DiagnosticState {
  meeting: boolean;
  /** Kinds of local model loaded (onnxWorkerShutdown LocalModelKind, or 'other'), sorted. */
  models: string[];
  /** Which models they are (onnxWorkerShutdown liveLocalModelIds): our catalogue's ids, 'id*2' for two copies. */
  modelIds: string[];
  /** The last startup phase, then 'running', then 'quitting'. */
  phase: string;
  /** Audio channels whose native start is under way ('system', 'mic'), sorted. */
  audioStarting: string[];
}

type Sink = (state: DiagnosticState) => void;

const state: DiagnosticState = { meeting: false, models: [], modelIds: [], phase: 'starting', audioStarting: [] };
const sinks = new Set<Sink>();

function copy(): DiagnosticState {
  return { ...state, models: [...state.models], modelIds: [...state.modelIds], audioStarting: [...state.audioStarting] };
}

const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export function getDiagnosticState(): DiagnosticState {
  return copy();
}

/** Applies the change and tells every sink, once, when something changed. Never throws. */
export function updateDiagnosticState(patch: Partial<DiagnosticState>): void {
  let changed = false;
  if (typeof patch.meeting === 'boolean' && patch.meeting !== state.meeting) { state.meeting = patch.meeting; changed = true; }
  if (typeof patch.phase === 'string' && patch.phase) {
    // A name the crash notes accept (minidumpCore ANNOTATION_ALLOW): 'initializeApp:complete' → 'initializeapp_complete'.
    const phase = patch.phase.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 40);
    if (phase && phase !== state.phase) { state.phase = phase; changed = true; }
  }
  for (const key of ['models', 'audioStarting'] as const) {
    const next = patch[key];
    if (!Array.isArray(next)) continue;
    const clean = [...new Set(next.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, 24)))].sort().slice(0, 12);
    if (!sameList(clean, state[key])) { state[key] = clean; changed = true; }
  }
  if (Array.isArray(patch.modelIds)) {
    // Characters the crash notes accept (ANNOTATION_ALLOW natively_model_ids).
    const clean = patch.modelIds.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_./*-]{1,80}$/.test(x)).slice(0, 8);
    if (!sameList(clean, state.modelIds)) { state.modelIds = clean; changed = true; }
  }
  if (!changed) return;
  for (const sink of sinks) {
    try { sink(copy()); } catch { /* a report never breaks the app */ }
  }
}

/** Adds or removes one audio channel from audioStarting. */
export function noteAudioStarting(channel: string, starting: boolean): void {
  const next = new Set(state.audioStarting);
  if (starting) next.add(channel); else next.delete(channel);
  updateDiagnosticState({ audioStarting: [...next] });
}

/** Hears every change, starting with the state now. Returns the unsubscribe. */
export function onDiagnosticState(sink: Sink): () => void {
  sinks.add(sink);
  try { sink(copy()); } catch { /* */ }
  return () => { sinks.delete(sink); };
}

/** Tests only. */
export function __resetDiagnosticStateForTests(): void {
  sinks.clear();
  state.meeting = false;
  state.models = [];
  state.modelIds = [];
  state.phase = 'starting';
  state.audioStarting = [];
}
