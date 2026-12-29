// src/lib/cohereSharedSwitch.ts
//
// Settings > Audio > Local Models, the switch "One copy for both channels":
// whether the channels of a Cohere Transcribe model share one loaded copy.
// The same rule as cohereChannelsShareWorker in the main process
// (electron/audio/whisper/cohere/sharedWorker.ts), with what it reported, so
// the switch is right at once when another model is picked in the panel.

export interface CohereSharedState {
  /** The user's choice, or the environment variable's; null while nobody chose. */
  cohereShared?: boolean | null;
  /** The models that share one copy while nobody chose. */
  cohereSharedByDefault?: string[];
}

export function cohereSharedInEffect(state: CohereSharedState, modelId: string): boolean {
  return state.cohereShared ?? state.cohereSharedByDefault?.includes(modelId) ?? false;
}
