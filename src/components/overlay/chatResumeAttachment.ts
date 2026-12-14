export interface ChatResumeAttachment {
  fileName: string;
  content: string;
}

export type ChatResumePickerResult =
  | { success: true; attachment: ChatResumeAttachment }
  | { success: false; cancelled?: boolean; error?: string };

export interface ChatResumeState {
  attachment: ChatResumeAttachment | null;
  loading: boolean;
  error: { message?: string; previousRetained: boolean } | null;
}

export const EMPTY_CHAT_RESUME_STATE: ChatResumeState = {
  attachment: null,
  loading: false,
  error: null,
};

/** Renderer memory only. Each clear invalidates any outstanding native picker. */
export function createChatResumeAttachment(onChange: (state: ChatResumeState) => void) {
  let state = EMPTY_CHAT_RESUME_STATE;
  let generation = 0;
  const publish = (next: ChatResumeState) => {
    state = next;
    onChange(state);
  };
  const clear = () => {
    generation += 1;
    publish(EMPTY_CHAT_RESUME_STATE);
  };

  return {
    getSnapshot: () => state,
    clear,
    // Unmount must discard late results without calling a React state setter.
    dispose: () => {
      generation += 1;
      state = EMPTY_CHAT_RESUME_STATE;
    },
    select: async (pick: () => Promise<ChatResumePickerResult>) => {
      if (state.loading) return;
      const pendingGeneration = ++generation;
      publish({ ...state, loading: true, error: null });
      try {
        const result = await pick();
        if (pendingGeneration !== generation) return;
        if (result.success) {
          publish({ attachment: { ...result.attachment }, loading: false, error: null });
        } else {
          publish({
            ...state,
            loading: false,
            error: result.cancelled
              ? null
              : { message: result.error, previousRetained: state.attachment !== null },
          });
        }
      } catch {
        if (pendingGeneration !== generation) return;
        // Never log or stringify a picker exception: it could contain document text.
        publish({
          ...state,
          loading: false,
          error: { previousRetained: state.attachment !== null },
        });
      }
    },
  };
}
