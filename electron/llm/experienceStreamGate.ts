/**
 * "Have you used X?" in Looking for work and Technical Interview: the answer is cleaned BEFORE it is shown, never after
 * (owner 2026-11-30: text that changes on screen after it was shown is bad to read from in an interview).
 *
 * Three cleanups run in code on such an answer (IntelligenceEngine.verifyAnswerClaims): a made-up yes about a tool the
 * record never names becomes the "no" the prompt quoted for that question (denyUnbackedYes), the closing "I'd pick it up
 * quickly" goes (dropClosingFiller), and work tied to a tool the record only lists goes (dropUnlinkedWork). They ran
 * after the whole answer had streamed to the screen, so the user watched "Yes, I've used GraphQL..." appear and then
 * turn into something else. This gate sits in the stream: a sentence is shown once it has ended and none of the three
 * could still change it or anything before it. What they could still change waits, at most to the end of the stream.
 *
 * Contract: everything push() and flush() return, joined, is cleanExperienceAnswer() of everything pushed. Nothing
 * that was returned is ever taken back. Should the two ever disagree, flush() returns nothing more and the engine's
 * final answer event sets the row, which is what happened to every such answer before.
 *
 * What waits, and for how long:
 *  - the sentence being written, until the next one starts (a few tokens);
 *  - a made-up yes: never shown, the code's sentence is shown in its place at once;
 *  - an opening that neither says no nor claims the tool, on a tool the record never names: the whole answer, to the
 *    end of the stream, because a later sentence may claim it and the opening would then have to change;
 *  - a sentence that reads like closing filler, until a sentence that is not follows it;
 *  - a sentence naming work the tool must not be tied to, and everything after it, to the end of the stream.
 * String work only: no platform branches, same on macOS and Windows.
 */
import { CLOSING_FILLER_RE, FULL_RECORD_MODES, dropClosingFiller } from './claimVerifier';
import {
  denyUnbackedYes, dropUnlinkedWork, isExperienceQuestion, isToolExperienceQuestion, opensWithNo, unbackedYesOpening,
  unlinkedWorkCandidates,
} from './experienceQuestion';

/** The three cleanups in the order IntelligenceEngine.verifyAnswerClaims applies them. */
export function cleanExperienceAnswer(question: string, answer: string, material: string): string {
  return dropUnlinkedWork(question, dropClosingFiller(question, denyUnbackedYes(answer, material)), material);
}

/** Where a sentence starts: the boundary dropClosingFiller reads the closing sentence by. */
const SENTENCE_START_RE = /(?<=[.!?])\s+(?=[*"'(A-Z])/g;

/** A sentence still being written longer than this is not prose: the gate lets everything through as it comes. */
export const EXPERIENCE_GATE_MAX_SENTENCE_CHARS = 600;

export class ExperienceStreamGate {
  /** False when this turn is not one the cleanups act on: push() then returns its chunk untouched. */
  readonly active: boolean;
  private raw = '';
  private shown = '';
  private open = true;
  private workWords: string[] | null = null;
  private readonly toolQuestion: boolean;
  /** What was kept off the screen, for the log: 'yes', 'filler', 'work'. */
  readonly held = new Set<string>();

  constructor(modeId: string | null | undefined, private readonly question: string, private readonly material: string) {
    this.active = Boolean(modeId) && FULL_RECORD_MODES.has(modeId as string) && isExperienceQuestion(question);
    this.toolQuestion = isToolExperienceQuestion(question);
  }

  push(chunk: string): string {
    if (!this.active || !this.open) return chunk;
    this.raw += chunk;
    const safe = this.safeText();
    if (safe === null) {
      // Not prose (a list, a code block): shown as it comes from here on, as before this gate.
      this.open = false;
      const rest = this.raw.startsWith(this.shown) ? this.raw.slice(this.shown.length) : '';
      this.shown = this.raw;
      return rest;
    }
    return this.release(safe);
  }

  /** End of the stream: the rest of the cleaned answer. */
  flush(): string {
    if (!this.active || !this.open) return '';
    this.open = false;
    const final = cleanExperienceAnswer(this.question, this.raw, this.material);
    if (final !== this.raw) {
      if (denyUnbackedYes(this.raw, this.material) !== this.raw) this.held.add('yes');
      else if (dropClosingFiller(this.question, this.raw) !== this.raw) this.held.add('filler');
      else this.held.add('work');
    }
    return this.release(final);
  }

  private release(safe: string): string {
    if (!safe.startsWith(this.shown)) return '';
    const out = safe.slice(this.shown.length);
    this.shown = safe;
    return out;
  }

  /** The longest opening of the cleaned answer that the rest of the stream cannot change; null to stop gating. */
  private safeText(): string | null {
    const gistAt = this.raw.indexOf('[[GIST]]');
    const body = gistAt >= 0 ? this.raw.slice(0, gistAt) : this.raw;
    if (/```/.test(body)) return null;
    let lastStart = 0;
    for (const m of body.matchAll(SENTENCE_START_RE)) lastStart = (m.index ?? 0) + m[0].length;
    if (body.length - lastStart > EXPERIENCE_GATE_MAX_SENTENCE_CHARS) return null;
    const complete = body.slice(0, lastStart);
    if (!complete.trim()) return this.shown;
    const opening = unbackedYesOpening(complete, this.material);
    if (opening === 'neither') return this.shown;
    if (opening === 'yes') this.held.add('yes');
    const text = opening === 'yes' ? denyUnbackedYes(complete, this.material) : complete;

    if (this.workWords === null) this.workWords = unlinkedWorkCandidates(this.question, this.material);
    const work = opensWithNo(text) ? [] : this.workWords;
    const namesWork = (s: string) => work.some((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(s));
    const starts = [0, ...[...text.matchAll(SENTENCE_START_RE)].map((m) => (m.index ?? 0) + m[0].length)];
    let safeEnd = text.length;
    let fillerFrom = -1;
    for (let i = 0; i < starts.length; i++) {
      const sentence = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length);
      if (!sentence.trim()) continue;
      if (work.length && namesWork(sentence)) {
        safeEnd = fillerFrom >= 0 ? fillerFrom : starts[i];
        fillerFrom = -1;
        break;
      }
      if (this.toolQuestion && CLOSING_FILLER_RE.test(sentence)) { if (fillerFrom < 0) fillerFrom = starts[i]; }
      else fillerFrom = -1;
    }
    if (fillerFrom >= 0) safeEnd = fillerFrom;
    const safe = text.slice(0, safeEnd).trimEnd();
    // Never less than what is already on screen.
    return safe.length >= this.shown.length ? safe : this.shown;
  }
}
