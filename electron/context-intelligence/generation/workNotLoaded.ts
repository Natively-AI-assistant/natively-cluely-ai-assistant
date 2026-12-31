/**
 * INTERVIEW MODES WITH NOTHING LOADED ABOUT THE USER'S WORK (2026-12-31, asked for by the owner)
 *
 * The user's rule for the two interview modes: a resume is their full record, what it does not show they have not done.
 * Without a resume there is no record, and the first answer has to be right by itself (no second pass corrects it).
 * Real service, ten questions a call, both modes:
 *  - nothing loaded: "Have you used Redis?" was answered "I've worked with Redis as a caching layer", and so was every
 *    tool asked about. The note then said "do not say they have or have not"; it was not followed.
 *  - only a job posting loaded: any loaded file counted as the record, so the note called the posting the user's "full
 *    record", and its requirements came back as their past ("the platform work I've done with Terraform and Kubernetes").
 *
 * The code decides that nothing about their work is loaded and which kind of question it is; one line under the
 * question says what to write:
 *  - done: "have you used", "do you know", "how long have you worked with", "are you comfortable with <tool>": the line
 *    is about the thing itself and leaves their past open. The user says aloud what they have done, and the next answers
 *    follow that (withSpokenAnswers in unsaidCommitments.ts);
 *  - can: "can you use Terraform?" is a yes (the owner's rule of 2026-12-30, canDoAsked.ts), with no past in it;
 *  - past: "tell me about a project", "what did you build": how they go about such work, and no made-up project;
 *  - which: "which databases have you worked with?": how they choose one, and no names.
 * Left alone: what only the user knows (hours, pay, reasons, moving: ownAnswerShape.ts), an introduction, a coding task,
 * general knowledge, and every turn with a resume, a file of theirs, About you, mode notes, a skill or a repository.
 *
 * NATIVELY_NO_RECORD_NOTE=0 turns it off. Text and counts only: the same on macOS and Windows.
 */
import { asksAboutNamedTool, asksAboutPerson, isDutyExperienceQuestion, isExperienceQuestion, isOwnershipExperienceQuestion, isToolExperienceQuestion, mentionsToolWord, RESOLVER_BRACKET_TAIL_RE } from '../../llm/experienceQuestion';
import { canYouDeed } from './canDoAsked';
import { asksHoursWorked, isJobPostingItem } from './ownAnswerShape';
import { COMMITMENT_QUESTION_RE } from '../../llm/commitmentQuestion';

interface EvidenceLike { sourceType?: string; sourceId?: string; documentTitle?: string; provenance?: string; content?: string }

const INTERVIEW_MODES: ReadonlySet<string> = new Set(['looking-for-work', 'technical-interview']);
/** What was said or seen on the call: no file, and read by its own rules. */
const NOT_A_FILE: ReadonlySet<string> = new Set(['MEETING_TRANSCRIPT', 'CONVERSATION_STATE', 'SCREEN_CONTEXT']);

const POSTING_NAME_RE = /\bjd\b|posting|vacancy|\bjob[-_ ]?(?:description|spec|ad|advert)\b|\bopening\b/i;
const NOTES_NAME_RE = /notes?|prep|cheat[-_ ]?sheet|answers|about[-_ ]?me|talking[-_ ]?points|history|\bcv\b|r[eé]sum[eé]|profile/i;
/** What only an employer writes. "Responsibilities: ..." and "Reports to the CTO" stand in a resume as well. */
const EMPLOYER_WORDS_RE = /\bwe(?:['’]re| are) (?:looking for|hiring|seeking)\b|\byou will\b|\babout the role\b|\bjob description\b|\bwhat you(?:['’]ll| will) (?:do|bring)\b|\bmust[- ]haves?\b|\bnice[- ]to[- ]haves?\b/i;
/** Surely a posting. A resume filed under a plain name must never be taken for one: it would then be passed over. */
function isPosting(e: EvidenceLike): boolean {
  if (e.sourceType === 'JOB_DESCRIPTION') return true;
  const name = String(e.documentTitle ?? '');
  return isJobPostingItem(e) && !NOTES_NAME_RE.test(name) && (POSTING_NAME_RE.test(name) || EMPLOYER_WORDS_RE.test(String(e.content ?? '')));
}

/**
 * True when it is certain that nothing loaded says what the user has done: no file at all, or job postings only.
 * A file the question did not bring up is not in `evidence`, so every loaded source has to be accounted for; counts the
 * caller does not know are never read as "nothing".
 */
export function workNotLoaded(input: {
  evidence: ReadonlyArray<EvidenceLike>; attachedSourceCount?: number; profileSourceCount?: number;
  /** How many of the profile's sources are job postings, when the caller knows. */
  profilePostingCount?: number; ownWords: boolean;
}): boolean {
  if (input.ownWords || (input.attachedSourceCount === undefined && input.profileSourceCount === undefined)) return false;
  const files = input.evidence.filter((e) => !NOT_A_FILE.has(String(e.sourceType)));
  if (!files.every(isPosting)) return false;
  const sources = (ofMode: boolean) => new Set(files.filter((e) => (e.provenance === 'MODE_REFERENCE_FILE') === ofMode).map((e) => e.sourceId)).size;
  return sources(true) >= (input.attachedSourceCount ?? 0)
    && Math.max(sources(false), input.profilePostingCount ?? 0) >= (input.profileSourceCount ?? 0);
}

const DID = 'build|make|do|work|use|lead|manage|run|ship|deploy|write|design|develop|deliver|launch|fix|solve|improve|create|handle|deal|achieve|learn|implement|maintain|migrate|own|test|measure|choose|decide|debug|scale|monitor|set up|contribute|organi[sz]e|train|sell|notice|diagnose|prevent|track|find (?:it|that|the (?:bugs?|cause|root cause|problem|issue|error|mistake|fault|leak))\\b(?! out)';
const DONE = 'built|made|done|worked|used|led|managed|run|shipped|deployed|written|designed|developed|delivered|launched|fixed|solved|improved|created|handled|dealt|achieved|learn(?:ed|t)|implemented|maintained|migrated|owned|tested|debugged|scaled|organi[sz]ed|trained|sold';
/** "Tell me about a project", "what did you build", "which databases have you worked with", "your last project". */
const PAST_WORK_RE = new RegExp([
  String.raw`\b(?:tell|walk|talk|take) (?:me|us) (?:about|through)\b[^?]*\b(?:projects?|time|situations?|examples?|challenges?|conflicts?|achievements?|accomplishments?|mistakes?|failures?|bugs?|features?|systems?|something you)\b`,
  String.raw`\b(?:describe|give (?:me|us)|share|can you think of) (?:an? |one |some )?(?:recent |specific |concrete )?(?:projects?|time|situation|examples?|challenge|conflict|achievement|mistake|failure|bug|feature)\b`,
  String.raw`\b(?:what|which|how)\b[^?.]*\b(?:did you (?:actually |personally |then )?(?:${DID})|(?:have you|you(?:['’]ve)?|you have) (?:ever |actually |personally |recently )?(?:${DONE}))\b`,
  String.raw`\b(?:what|which)\b[^?.]*\byour (?:biggest|hardest|proudest|greatest|toughest|last|latest|most recent) (?:project|achievement|accomplishment|challenge|mistake|failure|bug|win|success)\b`,
].join('|'), 'i');
/** "Which databases have you worked with?", "what is your strongest language?", "what tools do you use?": asks for names. */
const WHICH_ONES_RE = new RegExp([
  String.raw`\b(?:what|which)\b[^?.]*\b(?:have you|you(?:['’]ve)?|you have|did you|do you) (?:ever |actually |personally |mostly |mainly |usually |normally |currently )?(?:worked? with|worked? in|used?|code in|program in)\b`,
  String.raw`\b(?:what|which)\b[^?.]*\bare you (?:the )?(?:strongest|best|most (?:comfortable|experienced|familiar|fluent)) (?:in|with|at)\b`,
  String.raw`\byour (?:strongest|best|main|favou?rite|preferred|primary|go-to) (?:programming |coding )?(?:languages?|tools?|frameworks?|databases?|stack)\b`,
  String.raw`\byour (?:tech(?:nology)? )?stack\b`,
].join('|'), 'i');
/** An introduction, a reason, a figure, a date or a place: other instructions cover them. */
const NOT_PAST_WORK_RE = /\b(?:yourself|your (?:background|cv|career|résumé|resume|story|education|degree|studies)|why|how (?:many|much|big|large|old|often|far|long)|heard|applied|other (?:offers?|companies|interviews?)|questions? (?:for|do you)|salary|paid|earn(?:ed)?|weekend|today|yesterday|holidays?|last night)\b/i;
/** A tool named as the means of the task at hand: a request about the code, not about the user. */
const FOR_THE_TASK_RE = /\b(?:here|this|that|these|those|it|instead|for|to)\b/i;

export type WorkAsked = 'done' | 'can' | 'past' | 'which';

/** Which kind of question about the user's work this is, or null. */
export function asksAboutTheirWork(question: string | undefined, modeId: string | undefined): WorkAsked | null {
  if (!modeId || !INTERVIEW_MODES.has(modeId)) return null;
  const q = String(question ?? '').replace(RESOLVER_BRACKET_TAIL_RE, '').trim();
  if (!q || asksAboutPerson(q) || asksHoursWorked(q)) return null;
  const deed = canYouDeed(q);
  // In a technical interview "can you ..." also gives the task: only a known tool, asked about for itself, is a skill.
  if (deed) return modeId === 'looking-for-work' || (mentionsToolWord(deed) && !FOR_THE_TASK_RE.test(deed) && !/^(?:write|implement|build|design)\b/i.test(deed)) ? 'can' : null;
  // "Which databases have you worked with?" asks for names; "have you worked with Redis?" gives one.
  if (!NOT_PAST_WORK_RE.test(q) && WHICH_ONES_RE.test(q) && !mentionsToolWord(q)) return 'which';
  if (!NOT_PAST_WORK_RE.test(q) && PAST_WORK_RE.test(q) && !isToolExperienceQuestion(q)) return 'past';
  // "Are you comfortable with relocating?" is a preference; "... with Docker?" is not.
  if (COMMITMENT_QUESTION_RE.test(q) && !(isToolExperienceQuestion(q) && asksAboutNamedTool(q))) return null;
  return isExperienceQuestion(q) || isOwnershipExperienceQuestion(q) || isDutyExperienceQuestion(q) ? 'done' : null;
}

const POSTING_LINE = ' The job posting above says what the employer wants, never what the user has done.';
const ALREADY_SAID = ' Only when the user already said on this call that they have done this same thing is that said instead; a "yes, I can" about something else is not that.';
const CLOSE = ' Never mention this check.)';

function lineFor(kind: WorkAsked, posting: string): string {
  if (kind === 'can') {
    return '\n(This asks whether the user can use or work with something. The line says yes, they can, worded to fit the question, then one concrete sentence about doing it well, '
      + 'as their view, and then it ends. What they have done with it so far is not stated anywhere, so not a word about that: no "I\'ve ...", "I use it for ..." or "I\'m comfortable ...", '
      + `no years, project or employer.${posting} Not the sentence shape of an earlier answer.${CLOSE}`;
  }
  if (kind === 'which') {
    return `\n(This asks which ones the user has worked with or knows best, and nothing here says.${posting} The line is about choosing such a thing: its first words are what the user looks at first `
      + 'when they pick one, and one or two sentences on that are all of it. It says nothing about which ones they have worked with: no name, no kind ("relational", "open source"), no "I\'ve worked with ...", '
      + `"mostly ...", "I use ..." or "my strongest is ...", and it does not say that it leaves this out. No question back, no offer to tell more.${ALREADY_SAID}${CLOSE}`;
  }
  if (kind === 'past') {
    return `\n(This asks for something out of the user's own past work, and nothing about their past work is loaded.${posting} So there is no project, job, system, team, event, number or result to `
      + 'tell, and none is made up, not in general words either: no "the project I\'m proudest of is one where ...", no "in my last role ...". And no "I don\'t have one" either. '
      + 'The line says, in one or two sentences, how the user goes about that kind of work or what they look for in it, in the present, and then it ends, with no offer to tell more.'
      + `${ALREADY_SAID}${CLOSE}`;
  }
  return `\n(Whether the user has done, used or known this before is not stated anywhere: nothing about their past work is loaded.${posting} So the line is about the thing asked about and not about `
    + 'their past: one or two sentences with a concrete point that somebody who understands it would make, as the user\'s view of it, and then it ends. No yes or no at the start. No "I\'ve ...", '
    + '"I haven\'t ...", "I work with ...", "I usually ..." or "comfortable", no level ("strong", "solid"), no years, project or employer, and not a word about what they have done with it, not even an offer to talk about it. '
    + `New words each time: not the point or the sentence shape of an earlier answer.${ALREADY_SAID}${CLOSE}`;
}

/** The line under the question, or ''. */
export function workNotLoadedNote(input: {
  question: string | undefined; modeId: string | undefined; heard: boolean; notLoaded: boolean; evidence: ReadonlyArray<EvidenceLike>;
  /** Another line already settles it (a deed they say yes to, a question put to somebody else). */
  covered?: boolean;
}): string {
  if (!input.heard || !input.notLoaded || input.covered || process.env.NATIVELY_NO_RECORD_NOTE === '0') return '';
  const kind = asksAboutTheirWork(input.question, input.modeId);
  return kind ? lineFor(kind, input.evidence.some(isPosting) ? POSTING_LINE : '') : '';
}
