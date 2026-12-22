/**
 * THE USER'S OWN RECORD SAYS "NOT DECIDED YET" (2026-12-20)
 *
 * "Would your family move to Rotterdam with you?" The résumé: "Not decided yet: whether my family moves with me in
 * the first year." A question about the user's own plans gets two options to choose from when nothing states their
 * answer. Here something does, and it was still answered with two options, one of them a yes the record does not
 * give ("If they would move with you: Yes, my family would move to Rotterdam with me. If it's not decided yet: ..."):
 * 1 of 2 recordings and 36 of 36 replays. With the record's own line under the question, 33 of 36 say it is not
 * decided and offer nothing else.
 *
 * Read in code, kept narrow:
 *  - only in the two job modes and only a question heard in the meeting (that is where the two options are offered);
 *  - a line of the user's documents (never a spoken line, never a job posting) that opens with "Not decided",
 *    "Not decided yet", "Undecided", "Still open" or "To be decided", and shares a word with the question;
 *  - exactly one such line.
 * NATIVELY_NOT_DECIDED_YET=0 turns it off. Text only: the same on macOS and Windows.
 */
const JOB_MODES = new Set(['looking-for-work', 'technical-interview']);
const OPEN_RE = /^\s*(?:[-*•]\s*)?((?:not\s+(?:yet\s+)?decided(?:\s+yet)?|undecided|still\s+(?:open|undecided)|to\s+be\s+decided)\b\s*[:,–-]?\s*(\S.{3,200}))$/i;
const SPOKEN_LINE_RE = /^\s*(?:\[[^\]\n]{1,40}\]:|Assistant:|User:|Question heard in the meeting:)/;
const EVIDENCE_BLOCK_RE = /<evidence\b([^>]*)>([\s\S]*?)<\/evidence>/g;
const NOT_THE_USERS_RE = /\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT|JOB_DESCRIPTION)"/;
// Every tail the resolver adds: "(follow-up to: \"<the previous question>\")" carries the previous question's dates.
const RESOLVER_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/i;
/** Words a question and a line share without being about the same thing. */
// "start": "could you start by the first of August?" is not about "whether my family moves with me at the start".
const COMMON = new Set(['would', 'could', 'should', 'there', 'their', 'about', 'which', 'where', 'wheth', 'decid', 'start', 'begin', 'early', 'later', 'still', 'first', 'thing', 'going', 'these', 'those', 'every', 'never', 'again', 'think', 'right', 'might',
  'other', 'under', 'until', 'while', 'being', 'reall', 'maybe', 'whole', 'somet', 'anyth', 'peopl', 'years', 'month', 'weeks']);
const stems = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? []).map((w) => w.slice(0, 5)).filter((w) => !COMMON.has(w)));
/**
 * Four-letter words too (2026-12-21): "Would your family move to Doha with you?" shares only "move" and "Doha" with "Not
 * decided: whether my husband and our son move to Doha with me at the start", so the line never reached the question
 * and both recordings offered two options, one a yes. Two shared four-letter words now count like one longer one (one
 * alone, "Doha" in "Here in Doha it's lovely", does not). NATIVELY_NOT_DECIDED_SHORT_WORDS=0 keeps five letters.
 */
const SHORT_COMMON = new Set(['that', 'this', 'with', 'from', 'have', 'will', 'when', 'what', 'your', 'they', 'them', 'then', 'than', 'been', 'were', 'into', 'just', 'like', 'some', 'more',
  'also', 'only', 'over', 'here', 'such', 'each', 'very', 'does', 'make', 'take', 'time', 'year', 'next', 'last', 'much', 'many', 'sure', 'well', 'good', 'need', 'want', 'know', 'said', 'yet',
  'mine', 'ours', 'work', 'days', 'week', 'whet', 'deci', 'stil', 'star', 'begi', 'firs', 'thin', 'goin', 'thes', 'thos', 'ever', 'neve', 'agai', 'othe', 'unde', 'unti', 'whil', 'bein', 'real',
  'mayb', 'whol', 'some', 'anyt', 'peop', 'mont', 'woul', 'coul', 'shou', 'ther', 'thei', 'abou', 'whic', 'wher', 'earl', 'late']);
const shortStems = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).map((w) => w.slice(0, 4)).filter((w) => !SHORT_COMMON.has(w)));
/**
 * "Would your family come to Žilina with you?" and the line "Not decided: whether my husband and our daughter move to
 * Slovakia with me at the start" share no word ("family" is not "husband"; "Žilina" is not "Slovakia"), so the note
 * never reached the question. Live, in 6 of 6 recordings of both builds (old and new alike) the answer offered two
 * options and stated each as fact ("Yes, my husband and our daughter would move with me from the start"). A family word
 * on the question side and another (or the same) on the line side, with a word of moving on both, now counts as sharing.
 * NATIVELY_NOT_DECIDED_FAMILY=0 turns it off.
 */
const FAMILY_RE = /\b(?:family|families|wife|husband|spouse|partner|kids?|child(?:ren)?|daughters?|sons?|parents?|mother|father|fianc[eé]e?)\b/i;
const MOVE_RE = /\b(?:come|coming|move|moves|moving|relocat\w*|join\w*|follow\w*|travel\w*|settle\w*|go|going|live|living|stay\w*|bring\w*)\b/i;
const sameFamilyMatter = (question: string, line: string): boolean => process.env.NATIVELY_NOT_DECIDED_FAMILY !== '0'
  && FAMILY_RE.test(question) && FAMILY_RE.test(line) && MOVE_RE.test(question) && MOVE_RE.test(line);
const sharesWord = (question: string, line: string): boolean => sameFamilyMatter(question, line) || (process.env.NATIVELY_NOT_DECIDED_SHORT_WORDS === '0'
  ? [...stems(line)].some((w) => stems(question).has(w))
  : [...stems(line)].some((w) => stems(question).has(w)) || [...shortStems(line)].filter((w) => shortStems(question).has(w)).length >= 2);

/** The one line of the user's own documents that says the thing asked about is not decided, or null. */
export function notDecidedLine(question: string | undefined, material: string | undefined): string | null {
  if (shortStems(String(question ?? '').replace(RESOLVER_TAIL_RE, '')).size === 0) return null;
  const own = String(material ?? '').replace(EVIDENCE_BLOCK_RE, (block, attrs) => (NOT_THE_USERS_RE.test(String(attrs)) ? ' ' : block));
  const found: string[] = [];
  for (const line of own.split('\n')) {
    if (SPOKEN_LINE_RE.test(line)) continue;
    const m = OPEN_RE.exec(line);
    if (!m || !sharesWord(String(question ?? '').replace(RESOLVER_TAIL_RE, ''), m[2])) continue;
    found.push(m[1].trim());
  }
  return found.length === 1 ? found[0] : null;
}

export function notDecidedNote(input: { question: string | undefined; heard: boolean; modeId: string | undefined; material?: string }): string {
  if (process.env.NATIVELY_NOT_DECIDED_YET === '0' || !input.heard || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  const line = notDecidedLine(input.question, input.material);
  if (!line) return '';
  return `\n(The user's own record says of this: "${line.replace(/"/g, "'")}" So the answer is that it is not decided yet, said in a plain sentence with no label in front: no guess, and no options to choose from.)`;
}
