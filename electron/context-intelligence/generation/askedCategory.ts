/**
 * "WHICH ADVANCED PLANNING SYSTEM HAVE YOU USED?" WHEN THE JOB POSTING ASKS FOR ONE AND THE RÉSUMÉ NAMES NONE (2026-12-20).
 *
 * The posting: "Experience with an advanced planning system." The résumé: "Systems: SAP ERP (MM and PP modules), Excel
 * (advanced), Qlik Sense." In Looking for work the résumé is the full record, so the honest answer opens with not
 * having used one and then gives the nearest thing. In 11 of 16 replays the answer listed SAP ERP and Excel as if they
 * answered the question and never said that none was used.
 *
 * "Have you used X?" for a named tool is decided in code (toolVerdictNotice). Whether SAP ERP is an advanced planning
 * system is not something code can know, so here the code checks only what it can: the question asks which of a kind
 * the user has used, the job posting in the prompt uses those words, and the record does not. The model is told that
 * and the shape to use if nothing in the record is one. With the line: not used, in the first sentence, 16 of 16 (twice).
 * Asked "Which reporting tools have you used?", "Which reporting tool have you used?" and "Which planning tools are you
 * familiar with?" with the same line, the answer is the résumé's own tools as before, 48 of 48.
 *
 * The wording is not free: "another document above names ..." in place of "the job posting asks for ..." made the
 * answer deny reporting tools the résumé lists in 4 of 8. So the line is written only when the words are in a job
 * posting (a JOB_DESCRIPTION, or a file whose name says job, posting, vacancy, advert, role or position).
 *
 * Only in the modes where a loaded résumé is the full record, only for a heard question, only when the whole résumé
 * is in the prompt, and only for a kind named in two words or more. NATIVELY_ASKED_CATEGORY_NOTE=0 turns it off.
 */
const RECORD_MODES: ReadonlySet<string> = new Set(['looking-for-work', 'technical-interview']);
const RESOLVER_TAIL_RE = /\s*\((?:referring to|about|meaning|i\.e\.|context):[^)]*\)\s*$/i;
const USED = '(?:have\\s+you\\s+(?:ever\\s+|actually\\s+|personally\\s+)?(?:used|worked\\s+(?:with|on|in)|run|implemented|operated|administered|had\\s+experience\\s+(?:with|in))|do\\s+you\\s+(?:use|work\\s+(?:with|in)|know|have\\s+experience\\s+(?:with|in))|did\\s+you\\s+(?:use|work\\s+(?:with|in))|are\\s+you\\s+(?:using|familiar\\s+with|experienced\\s+(?:with|in)|comfortable\\s+with))';
const WORD = "[\\p{L}][\\p{L}\\p{N}&/+.'’-]*";
const ASK_RE = new RegExp(`(?:^|[\\s,;:])(?:which|what)\\s+(?:(?:kinds?|types?|sorts?)\\s+of\\s+)?(${WORD}(?:\\s+${WORD}){1,4})\\s+${USED}(?![\\p{L}])`, 'iu');
const LEADING_FILLER_RE = /^(?:(?:other|specific|particular|exact|main|of the|the|kind of|sort of)\s+)+/i;
/** Words that make a phrase no kind of thing to have used ("which of those have you used"). */
const NOT_A_KIND_RE = /\b(?:you|your|those|these|them|that|this|ones?|else|we|our|i|my)\b/i;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The kind of thing the question asks which of the user has used, in its own words, or null. */
export function askedCategory(question: string): string | null {
  const q = String(question ?? '').replace(RESOLVER_TAIL_RE, '').trim();
  const m = ASK_RE.exec(q);
  if (!m) return null;
  const phrase = m[1].replace(LEADING_FILLER_RE, '').trim();
  if (phrase.split(/\s+/).length < 2 || NOT_A_KIND_RE.test(phrase)) return null;
  return phrase;
}

/** The phrase, singular or plural, as whole words. */
function phraseRe(phrase: string): RegExp {
  const words = phrase.toLowerCase().split(/\s+/);
  const last = words.pop() as string;
  const stem = last.length > 3 ? last.replace(/(?:ies|es|s)$/u, (end) => (end === 'ies' ? 'y' : '')) : last;
  // "queues", "databases", "services" lose their own "e" with the "es" cut, so the pattern lets it back in: queue,
  // queues, database and databases all match (2026-12-21 review).
  const lastRe = stem === last ? `${escapeRe(last)}(?:e?s)?` : `${escapeRe(stem)}(?:y|ies|e?s|e)?`;
  return new RegExp(`(?<![\\p{L}\\p{N}])${[...words.map(escapeRe), lastRe].join('[\\s-]+')}(?![\\p{L}\\p{N}])`, 'iu');
}

export const ASKED_CATEGORY_SHAPE = 'If nothing in the record is one, the first sentence says they have not used one directly, then what they have used that is nearest to it. '
  + 'If something in the record is one, answer with it as usual. Nothing about the record or this check.)';

const POSTING_NAME_RE = /(?:^|[^\p{L}])(?:job|jd|posting|vacancy|advert|advertisement|role|position)(?:[^\p{L}]|$)/iu;
/** The job postings among the evidence blocks of a prompt: their text, without the tags. */
export function jobPostingText(evidenceBlock: string): string {
  const out: string[] = [];
  for (const m of String(evidenceBlock ?? '').matchAll(/<evidence\b([^>]*)>([\s\S]*?)<\/evidence>/g)) {
    const type = /\bsource_type="([^"]*)"/.exec(m[1])?.[1] ?? ''; const name = /\bsource_name="([^"]*)"/.exec(m[1])?.[1] ?? '';
    if (type === 'JOB_DESCRIPTION' || (type !== 'RESUME' && type !== 'PROFILE_FACT' && type !== 'MEETING_TRANSCRIPT' && type !== 'SCREEN_CONTEXT' && POSTING_NAME_RE.test(name))) out.push(m[2]);
  }
  return out.join('\n');
}

export function askedCategoryNote(input: { question: string; heard: boolean; modeId: string | undefined; record: string; posting: string; wholeRecord: boolean; env?: Record<string, string | undefined> }): string {
  if ((input.env ?? process.env).NATIVELY_ASKED_CATEGORY_NOTE === '0') return '';
  if (!input.heard || !input.modeId || !RECORD_MODES.has(input.modeId) || !input.wholeRecord) return '';
  const phrase = askedCategory(input.question);
  if (!phrase) return '';
  const re = phraseRe(phrase);
  if (!String(input.record ?? '').trim() || re.test(input.record) || !re.test(String(input.posting ?? ''))) return '';
  return `\n(Checked for you: the job posting asks for "${phrase}", and the user's record above does not use those words. ${ASKED_CATEGORY_SHAPE}`;
}
