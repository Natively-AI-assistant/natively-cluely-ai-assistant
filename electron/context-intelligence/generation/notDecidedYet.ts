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
const RESOLVER_TAIL_RE = /\s*\(referring to:[^)]*\)\s*$/i;
/** Words a question and a line share without being about the same thing. */
const COMMON = new Set(['would', 'could', 'should', 'there', 'their', 'about', 'which', 'where', 'wheth', 'decid', 'still', 'first', 'thing', 'going', 'these', 'those', 'every', 'never', 'again', 'think', 'right', 'might',
  'other', 'under', 'until', 'while', 'being', 'reall', 'maybe', 'whole', 'somet', 'anyth', 'peopl', 'years', 'month', 'weeks']);
const stems = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? []).map((w) => w.slice(0, 5)).filter((w) => !COMMON.has(w)));

/** The one line of the user's own documents that says the thing asked about is not decided, or null. */
export function notDecidedLine(question: string | undefined, material: string | undefined): string | null {
  const asked = stems(String(question ?? '').replace(RESOLVER_TAIL_RE, ''));
  if (asked.size === 0) return null;
  const own = String(material ?? '').replace(EVIDENCE_BLOCK_RE, (block, attrs) => (NOT_THE_USERS_RE.test(String(attrs)) ? ' ' : block));
  const found: string[] = [];
  for (const line of own.split('\n')) {
    if (SPOKEN_LINE_RE.test(line)) continue;
    const m = OPEN_RE.exec(line);
    if (!m || ![...stems(m[2])].some((w) => asked.has(w))) continue;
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
