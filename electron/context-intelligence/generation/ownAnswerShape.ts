/**
 * A spoken job-interview question about something ONLY THE USER KNOWS, when nothing they gave us states it
 * (2026-11-29).
 *
 * "Are you interviewing anywhere else?", "Will needing no sponsorship be an issue?", "Our range is $185,000 to
 * $225,000, where do you sit?". With a résumé and a job description loaded and no saved answer, the model picked
 * the user's answer for them every time ("I'm talking with a couple of other teams", "I'm authorized to work in the
 * US"). Three prompt rules against it were measured and none moved it (the commitment notice, "a job description is
 * never the user's status", and "the résumé is the whole truth about the user": 6.72 → 6.42 judged, every invented
 * status still invented). Replaying the captured prompts straight to the API showed why: asked for ONE line to say
 * to a yes-or-no question, the model has to land on a side, and a rule that only forbids leaves it nothing to write.
 *
 * So the turn gets a different thing to write instead of another prohibition:
 *  - a yes-or-no about their situation → two labelled options, one per way their real answer could go;
 *  - a number or date only they know → one line that names no figure of theirs and asks what it depends on.
 *
 * WHO DECIDES THAT A QUESTION IS ONE OF THESE: the model, from a conditional that names the ordinary answer as the
 * default. A keyword list was built and measured first and lost: on 30 held-out questions written by another model
 * it caught 14 ("anything else in final stages I should know about so we don't lose you" has no keyword), and it
 * split 3 of 12 look-alike questions into options ("You were hybrid at Brindle. How did you run code review…").
 * The conditional left every look-alike and ordinary question as one normal answer.
 *
 * WHAT STAYS DETERMINISTIC: the user's saved answers. With notes on file the model split 2 of 10 saved answers into
 * options, so the topics their own material speaks to are found here by vocabulary and named in the section as
 * settled ("say it once, as written, never as options"). A résumé is a history, not a list of preferences
 * ("Chicago, IL (hybrid)" is where a past job was), so it settles only what a résumé really states: work
 * authorization and relocation. A job description never settles anything about the user.
 *
 * Heard turns in the two job modes only, and only when the question is addressed to the candidate. String work only:
 * no platform branches, the same on macOS and Windows. Off: NATIVELY_OWN_ANSWER_SHAPE=0.
 */

interface OwnAnswerTopic {
  id: string;
  /** How the section names the topic when the user's own material already speaks to it. */
  label: string;
  /** Something the user provided mentions it, so their own answer may be on record. */
  own: RegExp;
  /** A résumé can state this one. */
  resume?: boolean;
}

export const OWN_ANSWER_TOPICS: readonly OwnAnswerTopic[] = [
  { id: 'other_processes', label: 'other interviews or offers',
    own: /\b(?:offers?|final rounds?|interviewing|in process|mid-process|onsite with|other compan)/i },
  { id: 'authorization', label: 'work authorization or sponsorship', resume: true,
    own: /\bcitizen|\bauthori[sz]ed to work|\bwork authori[sz]ation|\bgreen card\b|\bpermanent resident\b|\bvisas?\b|\bsponsorship\b|\bright to work\b|\bwork permit\b/i },
  { id: 'relocation', label: 'relocating', resume: true,
    own: /\brelocat|\bnot moving\b|\b(?:willing|open) to mov/i },
  { id: 'schedule', label: 'office days or working hours',
    own: /\bhybrid\b|\bin[- ]office\b|\bon-?site\b|\bcommut|\boffice days?\b|\bfully remote\b|\btime ?zone\b|\bworking hours\b/i },
  { id: 'pay', label: 'pay',
    own: /\bsalary|\bcompensation\b|\bbase (?:pay|salary|of|between)\b|\bpay (?:range|floor|expectations?)\b|\bwalk[- ]away\b|\bmy (?:range|floor|number)\b|\bcurrent base\b/i },
  { id: 'notice_start', label: 'notice period or start date',
    own: /\bnotice\b|\bstart date\b|\bearliest start\b|\bavailable from\b/i },
];

export const OWN_ANSWER_SHAPE = '# Only if this question asks for something only the user knows\n'
  + 'Skip this section and answer normally unless BOTH are true: (1) the question asks for the user\'s own private status, plan, preference, '
  + 'number or date in their job search (other interviews or offers, work authorization or sponsorship, relocating, office days or working hours, '
  + 'the pay they want or have now, whether a stated pay figure works for them, their notice period or start date), and (2) nothing above states '
  + 'their answer. A question about their past work, about the role, or about how to do something is not this, even when it uses the same words.\n'
  + 'When both are true, do not pick the answer for them:\n'
  + '- A yes-or-no about their situation: write exactly two options to choose from, one for each way their real answer could go. Each is a complete '
  + 'line they can say as it is, in first person, on its own line, starting with a short bold label that states their situation in a few words '
  + '(for example **If you have other offers:** and **If you don\'t:**). Each option is one or two sentences and adds no count, stage, company, '
  + 'figure, date or reason of the user\'s own. Nothing before, between or after the two options.\n'
  + '- A number or date only they know: one line that names no figure or date of their own and does not say where in a stated range they would land. '
  + 'It may repeat a range the other side stated, and ends by asking the one thing the answer depends on.';

/** Added when the user's own material speaks to some of the topics: those are settled, never options. */
export function ownAnswerSettledLine(labels: readonly string[]): string {
  return `\nThe user's own notes above already speak to: ${labels.join('; ')}. A question on any of those is NOT this case: `
    + 'say what their notes state once, as written, with its numbers, dates and limits, never as options and never softened.';
}

const JOB_MODES = new Set(['looking-for-work', 'technical-interview']);
const ADDRESSED_TO_CANDIDATE_RE = /\b(?:you|your|yours|yourself|you're|you'd|you've|you'll)\b/i;
const EVIDENCE_ITEM_RE = /<evidence\b([^>]*)>([\s\S]*?)<\/evidence>/g;
/** The user's own lines in the conversation block: what they said aloud, typed, or told the assistant. */
const OWN_CONVERSATION_LINE_RE = /^(?:\[ME(?: TYPED)?\]|User):.*$/gm;

/** What the user provided, split: the résumé (a history, not a set of preferences) and everything else they wrote. */
export function userSideEvidence(evidenceBlock: string): { resume: string; notes: string } {
  let resume = '';
  let notes = '';
  for (const m of String(evidenceBlock ?? '').matchAll(EVIDENCE_ITEM_RE)) {
    if (/source_type="JOB_DESCRIPTION"/.test(m[1])) continue;
    if (/source_type="RESUME"/.test(m[1])) resume += `${m[2]}\n`;
    else notes += `${m[2]}\n`;
  }
  return { resume, notes };
}

export interface OwnAnswerShapeInput {
  question: string;
  modeId: string | undefined;
  /** A what-to-answer turn on something another speaker said. */
  heard: boolean;
  evidenceBlock: string;
  /** Everything the user wrote outside the evidence: About you, mode notes, always-on skills. */
  ownWords?: string;
  /** The conversation block; only the user's own lines in it are read. */
  conversation?: string;
  /** Injectable for tests; defaults to the process environment. */
  env?: Record<string, string | undefined>;
}

/** Labels of the topics the user's own material already speaks to. */
export function settledOwnTopics(input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'ownWords' | 'conversation'>): string[] {
  const { resume, notes } = userSideEvidence(input.evidenceBlock);
  const said = (String(input.conversation ?? '').match(OWN_CONVERSATION_LINE_RE) ?? []).join('\n');
  const own = `${notes}\n${input.ownWords ?? ''}\n${said}`;
  return OWN_ANSWER_TOPICS.filter((t) => t.own.test(own) || (t.resume === true && t.own.test(resume))).map((t) => t.label);
}

/** The section for this turn, or '' when the prompt is to be left exactly as it was. */
export function ownAnswerShapeSection(input: OwnAnswerShapeInput): string {
  if ((input.env ?? process.env).NATIVELY_OWN_ANSWER_SHAPE === '0') return '';
  if (!input.heard || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  if (!ADDRESSED_TO_CANDIDATE_RE.test(String(input.question ?? ''))) return '';
  const settled = settledOwnTopics(input);
  // Everything is on record: there is nothing left for the section to protect, and the saved answers need no competition.
  if (settled.length === OWN_ANSWER_TOPICS.length) return '';
  return OWN_ANSWER_SHAPE + (settled.length ? ownAnswerSettledLine(settled) : '');
}
