/**
 * SEMINAR: A YES/NO QUESTION ABOUT THE WORK THAT THE PAPER DOES NOT ANSWER (2026-12-30, the owner's decision: the first
 * answer has to be right, no second pass corrects it)
 *
 * "Did you control for caffeine?", and the paper never mentions caffeine. The answer was "No, we didn't control for
 * caffeine": the mode text itself offered "it was not measured, not part of the work" as the way to say that a fact is
 * absent. Real service, whole conversations: 6 of 20 such answers claimed something the paper does not say. The claim
 * pass read all of them and changed none, and one invented no was repeated in the answers after it.
 *
 * Two changes. The mode text (promptSystem.ts) now says that an absent fact is unknown, not a no. And a question of this
 * kind carries the line below, right under it, decided in code:
 *  - Seminar only, typed or heard;
 *  - a yes/no question about the work ("did you…", "was the study…", "is the data…"), not an opinion or general knowledge;
 *  - a word of the question is missing from the user's documents. When all are there ("Was the study blinded?") the paper
 *    most likely answers it, and with the line the answer once began "the paper doesn't state whether" and ended "no".
 * The line does not claim that the paper is silent: only a selection of a long document may have been sent.
 * NATIVELY_WORK_ASKED_NOTE=0 turns it off (the mode text stays). Text only: the same on macOS and Windows.
 */
export const WORK_ASKED_NOTE = '\n(If this asks what the work did, used or contains: when the material states it, a stated no included, answer from it. When it does not, neither yes nor no is known. Then do not open with no or with "we didn\'t", and do not say it was not done, asked, tracked, measured or analysed: say in your own words that you would have to check, and stop there.)';

const LEAD = '(?:(?:and|so|but|ok(?:ay)?|sorry|just|thanks|thank you|also|then|well)[,.!]?\\s+)*';
const ABOUT_THE_WORK_RE = new RegExp(`^\\s*${LEAD}(?:(?:did|was|were|has|have|had)\\b|(?:is|are|do|does)\\s+(?:you|your|the|this|that|these|those|any|it|there)\\b(?!\\s+(?:think|know|believe|agree|mind|want|feel|expect|recommend)\\b))`, 'i');
const RESOLVER_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/i;

/** "Did you…", "Was the study…", "Is the data…": asks what the work did or contains. */
export function asksWhatTheWorkDid(question: string | undefined): boolean {
  return ABOUT_THE_WORK_RE.test(String(question ?? '').replace(RESOLVER_TAIL_RE, ''));
}

const EVIDENCE_BLOCK_RE = /<evidence\b([^>]*)>([\s\S]*?)<\/evidence>/g;
/** Words that say nothing about the topic asked. */
const NO_TOPIC = new Set(['have', 'been', 'were', 'does', 'your', 'yours', 'that', 'this', 'these', 'those', 'there', 'they', 'them', 'their', 'with', 'from', 'into', 'than', 'then', 'when', 'what', 'which', 'while', 'about', 'also', 'ever', 'just',
  'only', 'some', 'more', 'most', 'other', 'same', 'really', 'actually', 'anybody', 'anyone', 'anything', 'everybody', 'everyone', 'find', 'found', 'look', 'thanks', 'thank', 'okay', 'sorry', 'well']);
const words = (text: string): string[] => text.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
const stem = (word: string): string => { const cut = word.replace(/(?:ing|ed|es|s)$/, ''); return (cut.length >= 3 ? cut : word).slice(0, 6); };

/** True when a word of the question appears nowhere in the user's documents (what was said in the meeting does not count). */
function hasUnmentionedWord(question: string, material: string): boolean {
  const documents = material.replace(EVIDENCE_BLOCK_RE, (_block, attrs: string, body: string) => (/\bsource_type="MEETING_TRANSCRIPT"/.test(attrs) ? ' ' : body));
  const known = new Set(words(documents).flatMap((w) => [stem(w), w.slice(0, 6)]));
  return words(question.replace(RESOLVER_TAIL_RE, '')).some((w) => w.length >= 4 && !NO_TOPIC.has(w) && !known.has(stem(w)) && !known.has(w.slice(0, 6)));
}

export function workAskedNote(input: { question: string | undefined; modeId: string | undefined; material: string | undefined }): string {
  if (input.modeId !== 'seminar' || process.env.NATIVELY_WORK_ASKED_NOTE === '0') return '';
  if (!asksWhatTheWorkDid(input.question)) return '';
  const material = String(input.material ?? '');
  return !material.trim() || hasUnmentionedWord(String(input.question), material) ? WORK_ASKED_NOTE : '';
}
