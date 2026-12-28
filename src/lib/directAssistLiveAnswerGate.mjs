// src/lib/directAssistLiveAnswerGate.mjs
//
// Which automatic answers the overlay may show around a Direct Assist press.
//
// A press closes the lane, so an answer that was already on its way cannot land
// in the press's row. It was only opened again by an event the main process
// never sent, so one press hid every Auto Answer for the rest of the meeting
// (reproduced live 2026-12-28). Answers are numbered and the numbers only grow:
// the main process now names its newest one when it accepts the press, and
// anything newer is a new answer.

export function createLiveAnswerGate() {
  /** null: open. Infinity: closed. A number: only newer answers pass. */
  let floor = null;
  /** Answers whose first words arrived while Direct Assist was writing. */
  const missedStart = new Set();

  const isNewer = (generationId) => floor === null
    || (typeof generationId === 'number' && generationId > floor);

  return {
    close() {
      floor = Infinity;
      missedStart.clear();
    },
    openAfter(generationId) {
      floor = typeof generationId === 'number' ? generationId : Infinity;
    },
    open() {
      floor = null;
      missedStart.clear();
    },
    /** A piece of a streaming answer. One that lost its start waits for its final. */
    allowsToken(generationId, directAssistActive) {
      if (directAssistActive) {
        if (typeof generationId === 'number') missedStart.add(generationId);
        return false;
      }
      return isNewer(generationId) && !missedStart.has(generationId);
    },
    /** A complete answer, or the end of one. */
    allowsFinal(generationId, directAssistActive) {
      return !directAssistActive && isNewer(generationId);
    },
  };
}
