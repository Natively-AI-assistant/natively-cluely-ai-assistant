// src/lib/directAssistSpeechTurn.mjs
//
// The spoken words a Direct Assist press sends as its question.
//
// A press used to send the last four pieces of meeting audio, answered or not.
// Each answer therefore started again from the first question, and a question
// asked on the microphone was never sent at all (customer report and live
// reproduction, 2026-12-28). This keeps the lines in order and remembers how
// far they have been answered. Everything older still reaches the model as the
// meeting transcript, which the main process adds itself.

const SEPARATOR = '  ·  ';
/** Speech services split one question into several finals: keep the latest few. */
const MAX_PIECES = 4;
const MAX_REQUEST_CHARS = 8192;
const MAX_LINES = 200;
/** How many of the other side's lines a microphone line is compared with. */
const OTHERS_COMPARED = 4;

/** For comparison only: case, punctuation and spacing differ between a preview and its final. */
function norm(text) {
  return text.toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** How many words of `a` are also in `b`. */
function sharedWords(a, b) {
  const known = new Set(b);
  return a.filter((word) => known.has(word)).length;
}

/**
 * `next` is the same utterance as `prior`, with nothing more said. A speech
 * model may reword the middle, but a new LAST word means the speaker went on
 * ("…services in" → "…services in Kubernetes?").
 */
function addsNothing(next, prior) {
  const a = norm(next);
  const b = norm(prior);
  if (!a || b.includes(a)) return true;
  const words = a.split(' ');
  const priorWords = b.split(' ');
  return priorWords.includes(words[words.length - 1])
    && words.length >= 3
    && sharedWords(words, priorWords) / words.length >= 0.7;
}

/** A line of the meeting is (part of) the question an answer was written for. */
function isPartOfQuestion(line, question) {
  const a = norm(line).split(' ');
  const b = norm(question).split(' ');
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 2) return norm(line) === norm(question);
  return sharedWords(short, long) / short.length >= (short.length < 4 ? 1 : 0.7);
}

/**
 * @param {{ isOwnQuestion: (line: {text: string, at: number}, others: {text: string, at: number}[]) => boolean, now?: () => number }} options
 *   `isOwnQuestion`: a microphone line asks something of its own, given the
 *   other side's latest lines.
 */
export function createDirectAssistSpeechTurn({ isOwnQuestion, now = Date.now }) {
  /** @type {{ speaker: string, text: string, at: number }[]} */
  let lines = [];
  /** Lines before this index have been answered. */
  let answeredUpTo = 0;
  /** The interviewer's line still being spoken. */
  let live = '';
  /** An unfinished line a press already sent; its final is not a new question. */
  let sentUnfinished = '';
  let lastRequest = '';
  let takeId = 0;
  let beforeTake = { answeredUpTo: 0, lastRequest: '' };

  const add = (line) => {
    lines.push(line);
    const extra = lines.length - MAX_LINES;
    if (extra <= 0) return;
    lines = lines.slice(extra);
    answeredUpTo = Math.max(0, answeredUpTo - extra);
    beforeTake.answeredUpTo = Math.max(0, beforeTake.answeredUpTo - extra);
  };

  const hearInterviewerFinal = (text) => {
    live = '';
    if (sentUnfinished) {
      const sameWords = addsNothing(text, sentUnfinished);
      sentUnfinished = '';
      add({ speaker: 'interviewer', text, at: now() });
      if (sameWords) answeredUpTo = lines.length;
      return;
    }
    // The service sent the line again, or a longer version of it: the same
    // rules the transcript bar uses (electron/utils/rollingTranscriptState.ts).
    const last = lines[lines.length - 1];
    if (last?.speaker === 'interviewer') {
      const a = norm(text);
      const b = norm(last.text);
      if (b.startsWith(a) || b.endsWith(a)) return;
      if (a.startsWith(b)) {
        if (!addsNothing(text, last.text)) answeredUpTo = Math.min(answeredUpTo, lines.length - 1);
        last.text = text;
        return;
      }
    }
    add({ speaker: 'interviewer', text, at: now() });
  };

  /** The user's own question: only asked for when the other side said nothing new. */
  const ownQuestion = () => {
    const others = lines.filter((line) => line.speaker === 'interviewer').slice(-OTHERS_COMPARED);
    const mine = lines.slice(answeredUpTo).filter((line) => line.speaker === 'user');
    const first = mine.findIndex((line) => isOwnQuestion(line, others));
    return first < 0 ? [] : mine.slice(first).map((line) => line.text);
  };

  return {
    /** A piece of transcript, from either side. */
    hear({ speaker, text, final }) {
      const said = String(text ?? '').trim();
      if (speaker === 'interviewer') {
        if (!final) live = said;
        else if (said) hearInterviewerFinal(said);
      } else if (speaker === 'user' && final && said) {
        add({ speaker, text: said, at: now() });
      }
    },

    /** A press: the words to answer, which from here on count as answered. */
    take() {
      let pieces = lines.slice(answeredUpTo).filter((line) => line.speaker === 'interviewer').map((line) => line.text);
      if (live && !(sentUnfinished && addsNothing(live, sentUnfinished))) {
        pieces.push(live);
        sentUnfinished = live;
      }
      if (!pieces.length) pieces = ownQuestion();
      beforeTake = { answeredUpTo, lastRequest };
      if (pieces.length) lastRequest = pieces.slice(-MAX_PIECES).join(SEPARATOR).slice(-MAX_REQUEST_CHARS).trim();
      answeredUpTo = lines.length;
      takeId += 1;
      return { id: takeId, request: lastRequest };
    },

    /** The press got no answer: its words are still open. */
    unanswered(id) {
      if (id !== takeId) return;
      ({ answeredUpTo, lastRequest } = beforeTake);
      sentUnfinished = '';
    },

    /** Another answer (Auto Answer) was shown for `question`. */
    answered(question) {
      const asked = String(question ?? '').trim();
      if (!asked) return;
      for (let i = lines.length - 1; i >= answeredUpTo; i -= 1) {
        if (lines[i].speaker !== 'interviewer' || !isPartOfQuestion(lines[i].text, asked)) continue;
        answeredUpTo = i + 1;
        lastRequest = asked;
        return;
      }
    },

    reset() {
      lines = [];
      answeredUpTo = 0;
      live = '';
      sentUnfinished = '';
      lastRequest = '';
      beforeTake = { answeredUpTo: 0, lastRequest: '' };
    },

    size: () => lines.length,
  };
}
