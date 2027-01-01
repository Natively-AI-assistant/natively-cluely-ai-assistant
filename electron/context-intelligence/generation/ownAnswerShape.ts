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
 * default and gives it a test for any wording ("would you have to guess their answer?"), asked again in one line under
 * the question (2026-11-30: on a fresh set of oddly worded questions in the real app the topic list alone was applied
 * to 8 of 24; with the test and the line at the question, 20 of 24 on those captured prompts). A short list of plain
 * question forms is also read in code (`asked`), only to stop one misreading; it is not the router. A keyword list was built and measured first and lost: on 30 held-out questions written by another model
 * it caught 14 ("anything else in final stages I should know about so we don't lose you" has no keyword), and it
 * split 3 of 12 look-alike questions into options ("You were hybrid at Brindle. How did you run code review…").
 * The conditional left every look-alike and ordinary question as one normal answer.
 *
 * WHAT STAYS DETERMINISTIC: the user's saved answers. With notes on file the model split 2 of 10 saved answers into
 * options, so the topics their own material speaks to are found here by vocabulary and named in the section as
 * settled ("say it once, as written, never as options"). The same goes for what they said aloud earlier in the
 * meeting (8 of 16 such answers were split when that was left to the model), read with strict first-person patterns
 * so ordinary speech does not switch the section off. A résumé is a history, not a list of preferences
 * ("Chicago, IL (hybrid)" is where a past job was), so it settles only what a résumé really states: work
 * authorization and relocation. A job description never settles anything about the user.
 *
 * Heard turns in the two job modes only, and only when the question is addressed to the candidate. String work only:
 * no platform branches, the same on macOS and Windows. Off: NATIVELY_OWN_ANSWER_SHAPE=0.
 */

import { asksCanDo } from './canDoAsked';
import { spokenAnswers } from './unsaidCommitments';
import { supposedNotice } from './supposedNotice';
import { AnswerPartReader, OWN_NOTES_SOURCE_TYPES } from './privateFacts';

interface OwnAnswerTopic {
  id: string;
  /** How the section names the topic when the user's own material already speaks to it. */
  label: string;
  /**
   * Something the user provided states it, so their own answer may be on record. The bare word is not enough: "Visa
   * payments", "on-site search" or "compensation for delays" in a file made the app say the user's answer is known (2026-12-25).
   */
  own: RegExp;
  /**
   * The user SAID it aloud in this meeting ([ME] lines). Strict first-person statements only: the loose vocabulary
   * above would mark every topic settled from half an hour of ordinary speech ("the API offers a batch mode",
   * "we were hybrid then") and switch the section off exactly when these questions come.
   */
  said: RegExp;
  /**
   * The question forms that ask for this outright ("are you interviewing with anyone else", "would you need us to
   * sponsor a visa", "what are you making … base"). Decided here, in code: on a hit the turn is told it IS this case,
   * next to the question. Deliberately narrow: it is not the router (a keyword list caught 14 of 30 held-out
   * questions and split look-alikes); every other wording is still left to the model's reading of the section.
   * Measured need: "What are you making at Tidewell right now, base?" was answered as a question about what she
   * builds in every sample, and "the team's in the office Tuesday to Thursday, does that work?" got "I can make
   * that work" in 2 of 2, with the section and with a softer "these words point at pay" line.
   */
  asked: RegExp;
  /** A résumé can state this one. */
  resume?: boolean;
}

export const OWN_ANSWER_TOPICS: readonly OwnAnswerTopic[] = [
  { id: 'other_processes', label: 'other interviews or offers',
    own: /\b(?:(?:an?|another|other|one|two|three|competing|no|outstanding|pending|verbal|written) (?:\w+ )?offers?\b|offers? (?:from|in hand|until|by|on the table|due)\b|final rounds?|interviewing|in process|mid-process|onsite with|other compan(?:y|ies) (?:too|as well|right now|at the moment))/i,
    said: /\b(?:other|another|competing|two|three|couple of|few) (?:offers?|compan(?:y|ies)|interviews?|process(?:es)?)\b|\bfinal rounds?\b|\boffers? (?:in hand|on the table)\b|\binterviewing (?:with|at|elsewhere|anywhere)\b|\bno (?:other )?offers\b|\bnot (?:interviewing|talking to)\b/i,
    asked: /\b(?:are|were) you (?:\w+ ){0,2}(?:interviewing|talking|speaking|in (?:process|talks|conversations?))\b[^?.]{0,25}\b(?:with|to|at|anywhere|elsewhere|other|anyone)\b|\b(?:do|did) you have (?:any |some )?(?:other|competing|outstanding|pending) (?:offers?|interviews?|process(?:es)?)\b|\b(?:any|other|competing) offers? (?:on the table|in hand|pending|right now|at the moment|we should)\b|\b(?:anything|anyone|anywhere) else\b[^?.]{0,30}\b(?:final (?:stages?|rounds?)|late stages?|offers?|interview\w*|in the works)\b|\bso we don['’]t lose you\b/i },
  { id: 'authorization', label: 'work authorization or sponsorship', resume: true,
    own: /\bcitizen(?:ship)?\b(?! (?:portal|services?|developers?|science|app|accounts?))|\bauthori[sz]ed to work|\bwork authori[sz]ation|\bgreen card\b|\bpermanent resident\b|\b(?:h-?1b|l-?1|o-?1|tn|work|worker|student|graduate|dependent|dependant|spouse|partner|talent|tier \d)(?: \(?[\w-]+\)?)? visas?\b|\bvisa (?:status|holder|sponsor\w*|until|valid|expires|type)\b|\bvisa\s*[:=]\s*(?:h-?1b?|l-?1|o-?1|e-?3|f-?1|tn|opt|cpt|none|no|not|yes|valid|needed|needs?|required|expires|until|work|student|skilled|blue card)\b|\b(?:need|have|hold|require|without|on) (?:\w+ ){0,3}visa\b|\b(?:need|require|visa|no|without|want)\w* sponsorship\b|\bright to work\b|\bwork permit\b/i,
    said: /\bcitizen\b|\bgreen card\b|\bpermanent resident\b|\bsponsorship\b|\bauthori[sz]ed to work\b|\bwork (?:visa|permit|authori[sz]ation)\b|\bh-?1b\b|\bon an? (?:\w+ )?visa\b|\bneed a visa\b/i,
    asked: /\b(?:visa|work|employment|immigration) sponsorship\b|\bsponsorship\b[^?.]{0,40}\b(?:to work|visa|now or|in the future|from us|on our side)\b|\b(?:need|require|want)\w*\b[^?.]{0,20}\bsponsorship\b|\bsponsor (?:you|your visa|a visa|an? h-?1b)\b|\b(?:need|require|want) (?:us|me|the company|them) to sponsor\b|\b(?:authori[sz]ed|eligible|legally (?:able|allowed)) to work\b|\bwork (?:authori[sz]ation|permit)\b|\bright to work\b/i },
  { id: 'relocation', label: 'relocating', resume: true,
    own: /\brelocation\b|\b(?:to|not|be|consider|considering|of|can|could|will|would|can't|cannot|won't) relocat(?:e|ing)\b|\bnot moving\b|\b(?:willing|open) to mov/i,
    said: /\b(?:i|i'm|i'd|i am|i would|we|we'd)\b[^.?!]{0,40}\b(?:relocat(?:e|ing)|move|moving) (?:to|for|there|here|out|anywhere)\b|\b(?:willing|open|happy|able|ready|not looking) to (?:relocate|move)\b|\bnot (?:relocating|moving)\b|\b(?:can't|cannot|won't|wouldn't) (?:relocate|move)\b/i,
    asked: /\b(?:open|willing|able|prepared|happy|planning) to relocat(?:e|ing)\b(?=\s+(?:to|for|if|here|there|at|in)\b|\s*[?.,]|\s*$)|\b(?:would|will|could|can|do|did) you (?:ever |need to |have to |be (?:open|willing|able) to |consider |plan to |want to )?relocat(?:e|ing)\b(?=\s+(?:to|for|if|here|there|at|in)\b|\s*[?.,]|\s*$)/i },
  { id: 'schedule', label: 'office days or working hours',
    own: /\bhybrid\b(?! (?:cloud|app|search|infrastructure|environment|architecture|model|approach))|\bin[- ]office\b|\bon-?site (?:days?|\d|is|ok|fine|max|only|work)\b|\b\d (?:days? )?on-?site\b|\bcommut|\boffice days?\b|\bfully remote\b|\btime ?zone\b|\bworking hours\b/i,
    said: /\b(?:i|i'd|i'm|i am)\b[^.?!]{0,40}\b(?:prefer|need|can do|can only do|can't do|want|would rather|keep|work best)\b[^.?!]{0,40}\b(?:remote|hybrid|office|on-?site|hours|days? a week|schedule)\b/i,
    asked: /\b(?:in (?:the |our )?office|on-?site|office days?|days? (?:a|per|each) week|(?:working|core|business) hours|commut\w+|on[- ]call (?:rotation|week|shift)s?)\b[^?]{0,90}\b(?:work(?:s)? for you|ok(?:ay)? (?:for|with|by) you|fine (?:for|with|by) you|a problem for you|an issue for you|doable for you|a dealbreaker|are you (?:ok|okay|fine|comfortable) with (?:that|it|this))\b|\b(?:do you prefer|would you (?:prefer|rather))\b[^?.]{0,50}\b(?:fully remote|work(?:ing)? remotely|remote work|on-?site|in (?:the|an|our) office|coming into (?:the|an) office)\b/i },
  { id: 'pay', label: 'pay',
    own: /\bsalary|\b(?:my|target|current|expected|total|desired) compensation\b|\bcompensation\s*[:=]|\bbase (?:pay|salary|of|between)\b|\bpay (?:range|floor|expectations?)\b|\bwalk[- ]away\b|\bmy (?:range|floor|number)\b|\bcurrent base\b|\btarget(?:ing)?\b[^.\n]{0,30}(?:\$\s?\d|\b\d{2,3}k\b)|\$\s?\d[\d,]*k?\s+base\b/i,
    said: /\b(?:i'm|i am|i) (?:currently )?(?:on|making|make|earn(?:ing)?|targeting|looking (?:for|at)|expecting|asking for|after)\b[^.?!]{0,40}(?:\$|\b\d{2,3}(?:k|,\d{3})\b|\bbase\b|\bsalary\b|\brange\b)|\bmy (?:salary|base|comp(?:ensation)?|range|number|floor|expectations?)\b[^.?!]{0,20}\b(?:is|are|would be|sits)\b/i,
    asked: /\b(?:what|how much)\b[^?.]{0,20}\b(?:are|were) you (?:currently |presently )?(?:making|earning|paid|getting paid)\b(?! (?:the|a|an|it|this|that|sure|of|use)\b)|\bwhat(?:['’]s| is| are| were) your (?:(?:current|present|desired|expected|target) )?(?:salary|base salary|base pay|comp(?:ensation)?|total comp(?:ensation)?|pay|package)(?: expectations?| requirements?| range)?\b|\b(?:salary|pay|comp(?:ensation)?) (?:expectations?|requirements?)\b|\bwhat (?:kind of |sort of )?(?:salary|base salary|base|comp(?:ensation)?|pay)(?: range)? (?:are|were|do|would) you\b|(?:\$\s?\d|\b\d{2,3}k\b|\b(?:salary|pay|comp(?:ensation)?|base) (?:range|band)\b|\b(?:range|band)\b[^?.]{0,40}\b(?:base|salary|equity)\b)[^?]{0,80}\b(?:work(?:s)? for you|ok(?:ay)? (?:for|with|by) you|fine (?:for|with|by) you|in line with (?:what )?you|where do you (?:sit|land|fall)|in the ballpark|what you(?:['’]re| are) (?:looking|expecting|after))\b/i },
  { id: 'notice_start', label: 'notice period or start date',
    own: /\bnotice period\b|\b(?:weeks?|months?|days?)['’]? (?:of )?notice\b|\bmy notice\b|\bnotice\s*[:=]|\bnotice (?:is )?(?:\d+|one|two|three|four|six|a) (?:weeks?|months?|days?)\b|\bstart date\b|\bearliest start\b|\bavailable from\b/i,
    said: /\b(?:weeks?|months?|days?)['’]? (?:of )?notice\b|\bnotice period is\b|\bmy notice\b|\b(?:can|could|able to) start (?:on|in|by|after|immediately|right away|as soon|within)\b|\bstart date (?:is|would be)\b/i,
    asked: /\b(?:your )?notice period\b|\bhow (?:much|long)(?: of)?(?: a)? notice\b|\b(?:what|how much) notice (?:do|would|will|did) you\b|\b(?:when|how soon|how quickly)\b[^?.]{0,25}\b(?:could|can|would|will) you (?:\w+ ){0,2}(?:start|join)(?=\s+(?:with us|here|if|by)\b|\s*[?,.]|\s*$)|\bearliest (?:you (?:could|can) start|start date|you could join)\b|\byour (?:start date|earliest start)\b/i },
];

/** The section's heading: how a caller tells that a composed prompt carried it. */
export const OWN_ANSWER_SHAPE_HEADING = '# Only if this question asks for something only the user knows';
/** How the line under a "who is on the call?" question opens (prompt-composer.ts): its answer is two options too. */
export const PRESENCE_ASK_NOTE_OPENING = '(It asks who is on the call or in the room.';
/** In the line under a yes-or-no about the user's own life in General (ownLifeAsked.ts), and in no other: its answer is two options too. */
export const OWN_LIFE_TWO_OPTIONS_MARK = 'only they know it: do not pick one.';

// The condition is a test the model can apply to ANY wording ("would you have to guess their answer?"), not a list of
// topics to recognise. With the topic list alone, a fresh set of oddly worded questions in the real app was split 8 of
// 24 times ("Would January fifth work as a first day?" → "January fifth works for me"); replaying those captured
// prompts with this wording and the note at the question (OWN_ANSWER_QUESTION_NOTE): 6 → 20 of 24, and 0 of 15
// look-alike and ordinary questions split.
export const OWN_ANSWER_SHAPE = `${OWN_ANSWER_SHAPE_HEADING}\n`
  + 'Skip this section and answer normally unless BOTH are true: (1) a truthful answer depends on something about the user\'s own situation that only '
  + 'they know: whether they are talking to other employers or hold offers, their right to work or need for sponsorship, whether they would move and '
  + 'where they will live, the days, hours or travel they can do, the pay they have, want or would accept, what they owe their current employer and '
  + 'when they could start, or any other plan, preference or commitment of theirs from here on, and (2) nothing above states '
  + 'their answer: not their résumé, not their notes, and not what they themselves said earlier in this conversation (their [ME] lines). If they '
  + 'already said it in this meeting, their answer is known: say it again plainly, once, never as options. A question about their past work, about the role, or about how to do something is not this, even when it uses the same words. '
  + 'The test: if you would have to guess their answer, it is this case, however the question is put ("would the fifth work?", "anything tying you to '
  + 'where you are?", "is that doable for you?", "I\'m guessing that\'s less than you\'re on?").\n'
  + 'When both are true, do not pick the answer for them:\n'
  + '- A yes-or-no about their situation: write exactly two options to choose from, never three, one for each way their real answer could go, and nothing '
  + 'before, between or after them. Each option is on its own line: a bold label of two to five words naming their situation, then ONE sentence of at most '
  + '20 words that they can say exactly as written, in first person, with no quotation marks and no brackets or blanks to fill. That sentence states the '
  + 'situation plainly and stops: no count ("a couple", "a few", "several"), no stage ("early", "final rounds", "furthest along"), no company, figure or '
  + 'date, no ranking of this job against others ("the one I\'m most excited about"), no reason, and never a word about "the user" or what needs checking. '
  + 'The shape, for a question about other interviews:\n'
  + '**If you have other processes:** Yes, I\'m talking with other companies as well, and I\'ll keep you posted on timing.\n'
  + '**If you don\'t:** No, this is the only process I\'m in right now.\n'
  + '- A number or date only they know (what they earn now, what they want, their notice or start date): one sentence that gives no figure or date of their '
  + 'own and does not call a stated range fine, workable, high or low. It ends by asking the one thing the answer depends on (for pay, the range set for '
  + 'the role). A range the other side stated is theirs: it may be repeated as theirs, never as what the user earns or wants.';

/**
 * WHERE THE SECTION RIDES (2026-12-16). The section above is the same 2,700 characters on every heard question of the
 * two job modes that says "you", and it sat at the end of the user message, after the transcript, where no provider
 * cache reaches: billed in full on every such turn. Its text does not depend on the turn, so it rides in the system
 * prompt of those turns (the same text on every turn of the meeting, so the provider caches it), and the user message
 * keeps the heading, a pointer to it, and the lines that do depend on the turn (what was read in code, what the user's
 * own material settles, what they said aloud). "Nothing above" becomes "nothing in this turn's material": in the system
 * prompt the evidence is below, not above. NATIVELY_OWN_ANSWER_SHAPE_IN_SYSTEM=0 puts the whole section back in the
 * user message.
 */
export const OWN_ANSWER_SHAPE_FOR_SYSTEM = OWN_ANSWER_SHAPE
  .replace('nothing above states their answer', "nothing in this turn's material states their answer");
export const OWN_ANSWER_SHAPE_POINTER = `${OWN_ANSWER_SHAPE_HEADING}\n`
  + 'The section with this heading in your instructions says when a question is that case and what to write then: two labelled options for a '
  + 'yes-or-no about their situation, or one sentence with no figure or date of theirs. Check this question against it. Otherwise answer normally.';
export function ownAnswerShapeInSystem(env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_OWN_ANSWER_SHAPE_IN_SYSTEM !== '0';
}

/** Added when the user's own material speaks to some of the topics: those are settled, never options. */
export function ownAnswerSettledLine(labels: readonly string[]): string {
  return `\nThe user's own notes or their own words above already speak to: ${labels.join('; ')}. A question on any of those is NOT this case: `
    + 'say what they state once, as written, with its numbers, dates and limits, never as options and never softened.';
}

/** Topics the question asks for outright (see `asked`), minus the ones the user already settled. */
export function decidedOwnTopics(question: string, settled: readonly string[] = []): string[] {
  const q = String(question ?? '');
  return OWN_ANSWER_TOPICS.filter((t) => !settled.includes(t.label) && t.asked.test(q)).map((t) => t.label);
}

/**
 * In the section, on a decided turn. The code reads only what the QUESTION asks; whether the user's notes already
 * answer it stays the model's call (the settled topics above are found by vocabulary and miss saved answers worded
 * another way: "If they ask what I'm looking for: around $150,000" has none of it).
 */
export function ownAnswerDecidedLine(labels: readonly string[]): string {
  if (!labels.length) return '';
  return `\nThis question was read in code: it asks for the user's own answer about ${labels.join('; ')}, so condition (1) holds. If nothing above states their answer, do not skip this section.`;
}

/**
 * Under the question itself on a decided turn, in place of the general own-side note (which allows "what is
 * typical" and forbids asking back: right for "how many services do you run", wrong here).
 */
export function ownAnswerDecidedNote(labels: readonly string[], env: Record<string, string | undefined> = process.env): string {
  if (!labels.length) return '';
  return `\n(This asks for the user's own answer about ${labels.join('; ')}: something only they know. If their notes or their own words above state it, `
    + 'say that, as written. Otherwise do not state it or pick it for them, and do not answer a different question: write what the last section below says.)'
    // 2026-12-18: 4 of 12 recorded hours answers ended both options on a promise ("and I'm happy to keep that up here").
    // Replayed at six such questions, with and without the line at the same moment: a promise or a word on what they
    // are comfortable with in 13 of 18 answers without it, 0 of 18 with it; two labelled options 18 of 18 each. A
    // looser wording ("each option says only that") still left some. NATIVELY_HOURS_OPTION_PAST=0 leaves the line out.
    + (labels.includes(HOURS_WORKED_LABEL) && env.NATIVELY_HOURS_OPTION_PAST !== '0'
      ? '\n(It asks what they have done so far. Each option states that one fact and stops: no word on what they are comfortable with, open to or would do in this job.)' : '');
}

/**
 * Under the question on a turn that carries the section and that the code did not read (every unusual wording). The
 * decision is asked for where the model reads the question, not only in a section further down: alone it took 13 of
 * 18 missed questions to two options, the reworded condition alone 9 of 18. Worded first as "First decide what this
 * asks", it made the model narrate the decision in an ordinary answer ("This one's about my own working style, so I
 * can answer it directly"), hence the plain conditional and "never mention this check": 0 narrations in 60.
 */
export const OWN_ANSWER_QUESTION_NOTE = '\n(If a truthful answer depends on the user\'s own plans, availability, location, hours, travel, money, legal status, '
  + 'other employers or obligations, and nothing above states it, you do not know their answer: do not pick one, and write what the last section below '
  + 'says. Otherwise answer as usual. Either way, never mention this check.)';

const SAID_LINES_MAX = 4;
const SAID_LINE_MAX_CHARS = 240;

/**
 * Added when the user stated their own answer aloud earlier in this meeting: their words, quoted. A topic label
 * alone left 3 of 16 such answers split into options again ("If it's still active… / If it's wrapped up…"); the
 * sentence they actually said, next to the instruction, is the thing to repeat.
 */
export function ownAnswerSaidLine(lines: readonly string[]): string {
  if (!lines.length) return '';
  return `\nThe user already said this aloud in this meeting: ${lines.map((l) => `"${l}"`).join(' ')} `
    + 'Those words settle only what they state. Asked about exactly that again, in any wording, they give the same answer in one line built from those '
    + 'words. A question about anything those words do not state (a different topic, or a detail they left out) is still the case above: two options.';
}

const JOB_MODES = new Set(['looking-for-work', 'technical-interview']);
const PAY_LABEL = 'pay';
const ADDRESSED_TO_CANDIDATE_RE = /\b(?:you|your|yours|yourself|you're|you'd|you've|you'll)\b/i;
/**
 * "Why Bristol?", said by the interviewer about the place the job is in (2026-12-18). It holds no "you", so the
 * section and its check line were left off, and every recording invented where the user lives ("I'm already based in
 * Bristol... I'm not in Bristol yet": the two options of the system section, run together with no labels).
 * A short "Why X?" in Looking for work is a question to the candidate about their own reasons. The check line still
 * decides whether the answer is theirs alone: "Why us?" is answered as before. NATIVELY_SHORT_WHY_OWN_ANSWER=0 turns it off.
 */
const SHORT_WHY_RE = /^(?:(?:and|so|but|okay|ok|right|well)[,\s]+)*why\s+(?!not\b|so\b|is\b|was\b|were\b|are\b|did\b|do\b|does\b|would\b|that\b|it\b|then\b)[^?.!]{1,40}\?\s*$/i;
export function addressedToCandidate(question: string, modeId: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const q = String(question ?? '');
  if (ADDRESSED_TO_CANDIDATE_RE.test(q)) return true;
  if (env.NATIVELY_SHORT_WHY_OWN_ANSWER === '0' || modeId !== 'looking-for-work') return false;
  const bare = q.replace(/\s*\((?:referring to|follow-up to)\b[^)]*\)\s*$/i, '').trim();
  return bare.split(/\s+/).length <= 4 && SHORT_WHY_RE.test(bare);
}
const EVIDENCE_ITEM_RE = /<evidence\b([^>]*)>([\s\S]*?)<\/evidence>/g;
/** The user's typed lines in the conversation block: what they told the assistant on purpose. Read with the loose vocabulary. */
const TYPED_CONVERSATION_LINE_RE = /^(?:\[ME TYPED\]|User):.*$/gm;
/** What the user said aloud in the meeting. Read with the strict `said` patterns only. */
const SPOKEN_CONVERSATION_LINE_RE = /^\[ME\]:.*$/gm;

/** Files the user wrote or chose for the mode: where a saved answer lives. */
export { OWN_NOTES_SOURCE_TYPES };
const NOTES_SOURCE_RE = new RegExp(`source_type="(?:${[...OWN_NOTES_SOURCE_TYPES].join('|')})"`);
/**
 * The turn's evidence carries a file the user wrote. A pre-check label is then discarded (decidedTopics: their own
 * notes leave the turn to the model), so the answer does not wait for it.
 */
export function evidenceCarriesOwnNotes(evidence: ReadonlyArray<{ sourceType?: string; content?: string }>): boolean {
  return evidence.some((e) => OWN_NOTES_SOURCE_TYPES.has(String(e.sourceType)) && String(e.content ?? '').trim().length > 0);
}
/** Their history: the résumé and the facts read out of it. */
const RESUME_SOURCE_RE = /source_type="(?:RESUME|PROFILE_FACT)"/;
const TRANSCRIPT_SOURCE_RE = /source_type="MEETING_TRANSCRIPT"/;
/** The user's own lines in a transcript evidence item ("ME: …"; the other side is "THEM: …"). */
const TRANSCRIPT_OWN_LINE_RE = /^[ \t]*ME:.*$/gm;

/**
 * A JOB POSTING IS THE EMPLOYER'S DOCUMENT (2026-12-17).
 *
 * "What salary are you looking for?" with a posting on the turn that says "Salary: 70,000 to 85,000" was answered
 * "I'd rather hear what range is set for this role before I put a number on it": the section tells the model to end
 * by asking for the range set for the role, and here the other side has already published it. Two causes:
 *   - a job description gives no word on what the user wants, so the turn is decided as "only they know" and the
 *     answer asks for the range: 15 of 16 replays of that request, 0 of 16 naming the posted range;
 *   - a posting loaded as one of the mode's own files was read as the user's own notes, and its "Salary:" line
 *     marked pay as already settled by them ("say what they state once, as written"): asked for the range 11 of 16.
 * So a posting is not the user's own notes: nothing in it settles what only they know (its "three days in the
 * office" line had marked office days as settled by them in the same way), and when the question asks what pay they
 * want and nothing of theirs states it, one line in the section names the posted range. With that line, the conditions alternating
 * request by request (deepseek-v4.1-flash): the posted range named 36 of 36, asked for 0. With a note of the user's
 * own that states a figure ("I want at least 82,000") that figure was said 20 of 20, with and without the line.
 *
 * What counts as a posting: a job description item, or one of the user's files that reads as a posting (its name
 * or its text says so) and has no first-person word in it. A pay line with "my", "current", "target", "minimum" or
 * "expectation" in it is theirs. A file the user wrote about themselves is never read as a posting: wrong that
 * way round, the answer would present their own figure as the employer's.
 * NATIVELY_JOB_POSTING_READ=0 turns both parts off.
 */
const POSTING_SOURCE_RE = /source_type="JOB_DESCRIPTION"/;
const POSTING_NAME_RE = /source_name="[^"]*(?:\bjobs?\b|\bjd\b|posting|vacancy|job[-_ ]?(?:description|spec|ad)|\bopening\b)[^"]*"/i;
const POSTING_TEXT_RE = /\b(?:requirements?|requires|responsibilities|qualifications|must[- ]haves?|nice[- ]to[- ]haves?|we(?:['’]re| are) (?:looking for|hiring)|you will|reports? to|about the role|job description|what you(?:['’]ll| will) do)\b/i;
const FIRST_PERSON_RE = /(?:^|[^\p{L}\p{N}'’])(?:I|I['’](?:m|ve|d|ll)|my|me|mine|myself)(?![\p{L}\p{N}])/u;
const PAY_LINE_RE = /^[^\n]*\b(?:salary|compensation|remuneration|base pay|pay (?:range|band|scale)|OTE)\b[^\n]*$/gim;
/** On a pay line, the words that make it the user's own figure. */
const OWN_PAY_LINE_RE = /\b(?:current(?:ly)?|target(?:ing)?|floor|walk[- ]away|minimum|at least|expect(?:ed|ing|ations?)?|asking|ask\b|want|looking for|hoping|aim(?:ing)?|ideal(?:ly)?|if (?:they|asked))\b/i;
/** A figure that reads as money: a currency sign, thousands, or a number with k / LPA / lakh. "Reviewed every 12 months" is not one. */
const MONEY_RE = /(?:[$£€₹]\s?\d|\b\d{1,3}(?:[,.\s]\d{3})+\b|\b\d{4,}\b|\b\d+(?:\.\d+)?\s?(?:k|lpa|lakhs?|crores?)\b)/i;
const RANGE_START_RE = /(?:(?:up to|from|between|around|circa|about|starting (?:at|from))\s+)?(?:[$£€₹]|(?:USD|GBP|EUR|INR|Rs\.?)\s?)?\s?\d/i;
const POSTED_RANGE_MAX_CHARS = 60;

export function jobPostingReadOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_JOB_POSTING_READ !== '0';
}

/** A job description, or one of the mode's files that reads as a posting and has no first-person word in it. */
function isJobPosting(attrs: string, text: string): boolean {
  return POSTING_SOURCE_RE.test(attrs)
    || (NOTES_SOURCE_RE.test(attrs) && (POSTING_NAME_RE.test(attrs) || POSTING_TEXT_RE.test(text)) && !FIRST_PERSON_RE.test(text));
}

/** The same for an evidence item before it is written into the prompt. */
export function isJobPostingItem(item: { sourceType?: string; documentTitle?: string; content?: string }): boolean {
  return isJobPosting(`source_type="${item.sourceType ?? ''}" source_name="${item.documentTitle ?? ''}"`, String(item.content ?? ''));
}

/** The files the user wrote, without a posting that was loaded as one of them. */
function ownNotesWithoutPostings(evidenceBlock: string): string {
  let notes = '';
  for (const m of String(evidenceBlock ?? '').matchAll(EVIDENCE_ITEM_RE)) {
    if (NOTES_SOURCE_RE.test(m[1]) && !isJobPosting(m[1], m[2])) notes += `${m[2]}\n`;
  }
  return notes;
}

/**
 * The pay lines of every job posting on the turn, and the range the first of them states, as written.
 * `lines` also holds a line with no figure ("Competitive salary"): it is still the posting's, not the user's.
 */
export function postedPay(evidenceBlock: string): { range: string | null; lines: string[] } {
  const lines: string[] = [];
  let range: string | null = null;
  for (const m of String(evidenceBlock ?? '').matchAll(EVIDENCE_ITEM_RE)) {
    const attrs = m[1];
    const text = m[2];
    if (!isJobPosting(attrs, text)) continue;
    for (const raw of text.match(PAY_LINE_RE) ?? []) {
      if (OWN_PAY_LINE_RE.test(raw)) continue;
      lines.push(raw);
      if (range) continue;
      const after = raw.slice(raw.search(/\b(?:salary|compensation|remuneration|base pay|pay (?:range|band|scale)|OTE)\b/i));
      const start = RANGE_START_RE.exec(after);
      if (!start) continue;
      const stated = after.slice(start.index).replace(/\*+/g, '').replace(/[\s.;,]+$/, '').trim();
      if (!MONEY_RE.test(stated) || stated.length > POSTED_RANGE_MAX_CHARS) continue;
      range = stated;
    }
  }
  return { range, lines };
}

/** In the section, on a turn that asks what pay the user wants while the posting already states the range. */
export function ownAnswerPostedPayLine(range: string): string {
  return `\nThe pay range for this role is already posted in the material above: ${range}. So when nothing above states what the user wants, `
    + 'the sentence does not ask for the range: it names that range as the one they posted, says nothing on whether it suits the user, and ends by '
    + 'asking what decides where in it an offer lands.';
}

/**
 * What the user provided, split three ways: the résumé (a history, not a set of preferences), the files they
 * wrote, and what they said aloud in this meeting. Everything else settles nothing: the job description, a
 * candidate's file, the screen, earlier assistant output.
 *
 * The live transcript rides as evidence on every turn after the first, and the interviewer's question in it
 * names the topic ("THEM: Would you be open to relocating…"). Read as the user's notes, it marked the very topic
 * being asked about as settled (seen live 2026-11-29). Only the "ME:" lines count, with the strict patterns.
 */
export function userSideEvidence(evidenceBlock: string): { resume: string; notes: string; spoken: string } {
  let resume = '';
  let notes = '';
  let spoken = '';
  for (const m of String(evidenceBlock ?? '').matchAll(EVIDENCE_ITEM_RE)) {
    if (RESUME_SOURCE_RE.test(m[1])) resume += `${m[2]}\n`;
    else if (NOTES_SOURCE_RE.test(m[1])) notes += `${m[2]}\n`;
    else if (TRANSCRIPT_SOURCE_RE.test(m[1])) spoken += `${(m[2].match(TRANSCRIPT_OWN_LINE_RE) ?? []).join('\n')}\n`;
  }
  return { resume, notes, spoken };
}

export interface OwnAnswerShapeInput {
  question: string;
  modeId: string | undefined;
  /** A what-to-answer turn on something another speaker said. */
  heard: boolean;
  evidenceBlock: string;
  /** Everything the user wrote outside the evidence: About you, mode notes, always-on skills. */
  ownWords?: string;
  /** The conversation block; only the user's own lines in it are read (typed loosely, spoken strictly). */
  conversation?: string;
  /**
   * The topic id a pre-check of the question returned (ownAnswerPrecheck.ts, off by default), or nothing. Counts like
   * a question form read in code, and like one it yields to what the user's own material already says.
   */
  precheckedTopic?: string | null;
  /** Injectable for tests; defaults to the process environment. */
  env?: Record<string, string | undefined>;
}

/** Labels of the topics the user's own material already speaks to. */
export function settledOwnTopics(input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'ownWords' | 'conversation' | 'env'>): string[] {
  const side = userSideEvidence(input.evidenceBlock);
  const { resume } = side;
  // A posting's "Salary: 70,000 to 85,000" or "three days in the office" is the employer's line, also when the
  // posting is one of the mode's files.
  const notes = jobPostingReadOn(input.env ?? process.env) ? ownNotesWithoutPostings(input.evidenceBlock) : side.notes;
  const conversation = String(input.conversation ?? '');
  const typed = (conversation.match(TYPED_CONVERSATION_LINE_RE) ?? []).join('\n');
  const spoken = `${(conversation.match(SPOKEN_CONVERSATION_LINE_RE) ?? []).join('\n')}\n${side.spoken}`;
  // A fact the user marked "I do not share it" is a saved answer like any other line of their notes (2026-12-01).
  const own = `${notes}\n${input.ownWords ?? ''}\n${typed}`;
  return OWN_ANSWER_TOPICS.filter((t) => t.own.test(own) || t.said.test(spoken) || (t.resume === true && t.own.test(resume))).map((t) => t.label);
}

/** The user's own spoken lines that state one of the topics, newest last, capped. */
export function saidOwnLines(input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'conversation'>): string[] {
  const fromConversation = String(input.conversation ?? '').match(SPOKEN_CONVERSATION_LINE_RE) ?? [];
  const fromTranscript = userSideEvidence(input.evidenceBlock).spoken.split('\n');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...fromTranscript, ...fromConversation]) {
    const line = raw.replace(/^[ \t]*(?:\[ME\]|ME):[ \t]*/, '').replace(/\s+/g, ' ').trim();
    if (!line || seen.has(line.toLowerCase()) || !OWN_ANSWER_TOPICS.some((t) => t.said.test(line))) continue;
    seen.add(line.toLowerCase());
    out.push(line.length > SAID_LINE_MAX_CHARS ? `${line.slice(0, SAID_LINE_MAX_CHARS).trimEnd()}…` : line);
  }
  return out.slice(-SAID_LINES_MAX);
}

/**
 * Those lines, and what the user answered in place of a suggested line: "Once a month is fine, but not in August" names
 * no topic and has no "I", and "on the twelfth of August, are you in?" got two options, 2 of 2 (2026-12-30).
 */
const ANSWERED_MAX = 3;
function saidAndAnswered(input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'conversation'>): string[] {
  const said = saidOwnLines(input);
  const known = new Set(said.map((l) => l.toLowerCase()));
  return [...said, ...spokenAnswers(input.conversation).slice(-ANSWERED_MAX).filter((l) => !known.has(l.toLowerCase()))];
}

/**
 * The hours the CANDIDATE worked, or where from: "have you worked split shifts?", "did you work weekends there?",
 * "have you done much overtime?", "have you worked remotely?", "have you travelled for work?". Tied to "you" as the
 * one working: "how many of your staff work part-time?", "have you managed people working nights?" and "have you
 * relocated a depot?" are about duties, which a résumé does list, as are "have you run shifts?" and "done shift planning?".
 */
const HOURS_ADVERBS = '(?:(?:ever|actually|personally|also|previously|always|regularly|often|mostly|mainly|usually|normally) ){0,2}';
const HOURS_WORDS = '(?:nights?|night[- ]shifts?|weekends?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|christmas|easter|new year|(?:public |school )?holidays|evenings?|split shifts?|shift work|shifts|overtime|bank holidays?|unsoci(?:al|able) hours|long hours|part[- ]time|full[- ]time|remote(?:ly)?|from home|abroad|overseas|away from home)';
export const HOURS_WORKED_RE = new RegExp(
  `\\b(?:have|had|did|do) you ${HOURS_ADVERBS}(?:work(?:ed|ing)?|done|doing|do|cover(?:ed|ing)?)\\s+(?:any |many |much |a lot of |regular |the odd )?${HOURS_WORDS}\\b`
  + '(?!\\s+(?:planning|plans?|rotas?|scheduling|schedules?|management|patterns?|handovers?|reports?|managers?|supervisors?|leaders?|teams?|staff|workers?|crews?)\\b)'
  + `|\\b(?:have|had|did|do) you ${HOURS_ADVERBS}(?:travell?ed|travel|commuted|commute|relocated|relocate)(?=\\s+(?:for|to|before|much|a lot|abroad|overseas|with|in|around|between)\\b|\\s*[?.,]|\\s*$)`, 'i');
const HOURS_WORKED_LABEL = 'the hours, shifts or places they have worked';
/** What the resolver appends: "(referring to: ...)", "(follow-up to: ...)". An earlier question quoted there is not this one. */
const RESOLVER_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/;
/** The question itself asks what hours the candidate has worked (an earlier such question quoted in the resolver's bracket does not count). */
export function asksHoursWorked(question: string): boolean {
  return HOURS_WORKED_RE.test(String(question ?? '').replace(RESOLVER_TAIL_RE, ''));
}
const WHERE_BASED_LABEL = 'where they live and whether they would move';
const RELOCATION_LABEL = 'relocating';
const HOURS_TERM_RE = /\b(?:night|weekend|(?:mon|tues|wednes|thurs|fri|satur|sun)day|christmas|easter|new year|holidays|evening|split shift|shift|overtime|bank holiday|unsoci(?:al|able) hours|long hours|part[- ]time|full[- ]time|remote|from home|abroad|overseas|away from home|travel|commut|relocat)/gi;
const JOB_PLACE_RE = /\b(?:[Bb]ased (?:in|at|out of)|[Ll]ocated in|[Ll]ocation\s*[:\-]|[Oo]ffice in|[Ss]ite in)\s*((?:\p{Lu}[\p{L}'’-]+)(?:[ -]\p{Lu}[\p{L}'’-]+){0,2})/gu;
/**
 * A posting, for deciding what the user's own material states. Stricter than `isJobPosting` on one point: a file
 * whose name says it is notes ("harrowgate-job-notes.md", "interview-prep.md") is the user's, however terse its lines
 * are ("Lives in Leeds, 20 minutes away"). Dropping such a file would replace a note with two options, and nothing
 * in the user's notes is ever withheld.
 */
const NOTES_FILE_NAME_RE = /source_name="[^"]*(?:notes?|prep|cheat[-_ ]?sheet|answers|about[-_ ]?me|talking[-_ ]?points)[^"]*"/i;
function isPostingNotNotes(attrs: string, text: string): boolean {
  return isJobPosting(attrs, text) && !NOTES_FILE_NAME_RE.test(attrs);
}
/**
 * The places the job posting gives for the role: "Based in Bristol", "Location: Leeds". Not read from the résumé, the
 * notes or the meeting. What a posting is: `isJobPosting` above (a posting attached to the mode is often typed as a
 * plain reference file, the same as the user's notes: all three postings of the 2026-12-18 recordings were).
 */
function jobPlaces(evidenceBlock: string): string[] {
  const out: string[] = [];
  for (const doc of String(evidenceBlock ?? '').matchAll(EVIDENCE_ITEM_RE)) {
    if (!isPostingNotNotes(doc[1], doc[2])) continue;
    for (const m of doc[2].matchAll(JOB_PLACE_RE)) out.push(m[1].toLowerCase());
  }
  return out;
}
const count = (text: string, needle: string): number => text.toLowerCase().split(needle.toLowerCase()).length - 1;
/**
 * Everything on the turn that could state the user's answer: their résumé, their notes, what they wrote, and their
 * own spoken lines. Left out: the meeting transcript but for those lines (it holds the interviewer's question itself),
 * and the job posting ("weekend cover one week in four" there is the employer's ask, not what the candidate has done).
 */
function statedMaterial(input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'ownWords'>): string {
  const ev = String(input.evidenceBlock ?? '');
  let documents = '';
  for (const doc of ev.matchAll(EVIDENCE_ITEM_RE)) {
    if (TRANSCRIPT_SOURCE_RE.test(doc[1]) || isPostingNotNotes(doc[1], doc[2])) continue;
    documents += `${doc[2]}\n`;
  }
  return `${documents}\n${userSideEvidence(ev).spoken}\n${input.ownWords ?? ''}`;
}
/**
 * "Why Bristol?" where the posting says the job is based in Bristol, and Bristol comes up nowhere in what the user
 * loaded, wrote or said (a résumé naming Bristol, or a note about it, leaves the question to the model as before).
 */
function asksWhyJobPlace(question: string, input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'ownWords'>): boolean {
  const bare = String(question ?? '').replace(RESOLVER_TAIL_RE, '').trim();
  const m = /^(?:(?:and|so|but|okay|ok|right|well)[,\s]+)*why\s+([^?.!]{1,40})\?\s*$/i.exec(bare);
  if (!m) return false;
  const place = m[1].trim().toLowerCase();
  return jobPlaces(input.evidenceBlock).includes(place) && count(statedMaterial(input), place) === 0;
}
/** The hours words of the question appear nowhere in what the user loaded, wrote or said: nothing states their answer. */
function hoursUnstated(question: string, input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'ownWords'>): boolean {
  const own = statedMaterial(input);
  const terms = [...new Set((String(question ?? '').match(HOURS_TERM_RE) ?? []).map((t) => t.toLowerCase()))];
  return terms.length > 0 && terms.every((t) => count(own, t) === 0);
}
/**
 * Two questions the code reads as the user's own to answer, beside the topics above (2026-12-18), in Looking for work:
 * - the hours they have worked ("Have you worked split shifts?"): 8 of 8 recordings said "I haven't worked split
 *   shifts", which nothing backs. Only when no document, note or line of theirs uses the question's hours words;
 * - "Why Bristol?" when a posting bases the job in Bristol: every recording invented where the user lives. Not when
 *   their notes settle relocating, nor when Bristol is named anywhere else in their material.
 * NATIVELY_HOURS_NOT_ON_RECORD=0 and NATIVELY_SHORT_WHY_OWN_ANSWER=0 turn them off.
 */
function alsoDecided(input: OwnAnswerShapeInput, settled: readonly string[]): string[] {
  if (input.modeId !== 'looking-for-work') return [];
  const env = input.env ?? process.env; const q = String(input.question ?? '').replace(RESOLVER_TAIL_RE, ''); const out: string[] = [];
  if (env.NATIVELY_HOURS_NOT_ON_RECORD !== '0' && asksHoursWorked(q) && hoursUnstated(q, input)) out.push(HOURS_WORKED_LABEL);
  if (env.NATIVELY_SHORT_WHY_OWN_ANSWER !== '0' && !settled.includes(RELOCATION_LABEL) && asksWhyJobPlace(q, input)) out.push(WHERE_BASED_LABEL);
  return out;
}

/** The topics decided for this turn: read from the question's words in code, else the pre-check's, never a settled one. */
function decidedTopics(input: OwnAnswerShapeInput, settled: readonly string[]): string[] {
  const read = [...decidedOwnTopics(input.question, settled), ...alsoDecided(input, settled)];
  if (read.length || !input.precheckedTopic) return read;
  // Only with a résumé and a job description and nothing the user wrote themselves. The settled topics are found by
  // vocabulary, and a saved answer worded another way ("Remote from Somerville, happy to come to Minneapolis once a
  // quarter" for office days) is not among them: decided anyway, that answer came back with a label or split into
  // options in 3 of 6 replays. Their own notes, About you and mode notes leave the turn to the model, as it is
  // without the pre-check.
  if (hasOwnMaterial(input)) return [];
  const topic = OWN_ANSWER_TOPICS.find((t) => t.id === input.precheckedTopic);
  return topic && !settled.includes(topic.label) ? [topic.label] : [];
}

/**
 * The user WROTE something of their own that this turn carries: notes on file, About you, mode notes, always-on skills.
 * What they said aloud is not counted here: a meeting always has their speech in it, and the topics they stated aloud
 * are already settled by the strict first-person patterns (`said`).
 */
function hasOwnMaterial(input: Pick<OwnAnswerShapeInput, 'evidenceBlock' | 'ownWords'>): boolean {
  return Boolean(String(input.ownWords ?? '').trim() || userSideEvidence(input.evidenceBlock).notes.trim());
}

/** The decided topics of this turn, or [] when the section does not ride or the question is left to the model. */
export function ownAnswerDecidedForTurn(input: OwnAnswerShapeInput): string[] {
  if (!ownAnswerShapeSection(input)) return [];
  return decidedTopics(input, settledOwnTopics(input));
}

/**
 * Whether a pre-check of this question is worth a request: the section can ride (a heard job-mode question addressed
 * to the candidate) and the question's own words did not already decide it. What the user's material settles is not
 * known yet at this point (the evidence is still being gathered); it is applied when the label comes back.
 */
export function wantsOwnAnswerPrecheck(input: Pick<OwnAnswerShapeInput, 'question' | 'modeId' | 'heard' | 'env' | 'ownWords'>): boolean {
  if ((input.env ?? process.env).NATIVELY_OWN_ANSWER_SHAPE === '0') return false;
  if (!input.heard || !input.modeId || !JOB_MODES.has(input.modeId)) return false;
  // Known before the evidence is: with anything of the user's own on the turn the label would not be used, so do not ask.
  if (hasOwnMaterial({ evidenceBlock: '', ownWords: input.ownWords })) return false;
  const q = String(input.question ?? '');
  // "Can you start on Monday?" is a yes (canDoAsked.ts): there is nothing to classify.
  if (asksCanDo(q, input.modeId)) return false;
  return ADDRESSED_TO_CANDIDATE_RE.test(q) && decidedOwnTopics(q).length === 0;
}

/** The section for this turn, or '' when the prompt is to be left exactly as it was. */
export function ownAnswerShapeSection(input: OwnAnswerShapeInput): string {
  if ((input.env ?? process.env).NATIVELY_OWN_ANSWER_SHAPE === '0') return '';
  if (!input.heard || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  if (!addressedToCandidate(input.question, input.modeId, input.env ?? process.env)) return '';
  // The question supplies the length of the notice itself: what is left is a sum, done in code (supposedNotice.ts).
  if ((input.env ?? process.env).NATIVELY_SUPPOSED_NOTICE !== '0' && supposedNotice(String(input.question ?? '').replace(RESOLVER_TAIL_RE, ''))) return '';
  const settled = settledOwnTopics(input);
  // Everything is on record: there is nothing left for the section to protect, and the saved answers need no competition.
  if (settled.length === OWN_ANSWER_TOPICS.length) return '';
  const body = ownAnswerShapeInSystem(input.env ?? process.env) ? OWN_ANSWER_SHAPE_POINTER : OWN_ANSWER_SHAPE;
  const decided = decidedTopics(input, settled);
  const posted = decided.includes(PAY_LABEL) && jobPostingReadOn(input.env ?? process.env) ? postedPay(input.evidenceBlock).range : null;
  return body + ownAnswerDecidedLine(decided) + (posted ? ownAnswerPostedPayLine(posted) : '') + (settled.length ? ownAnswerSettledLine(settled) : '') + ownAnswerSaidLine(saidAndAnswered(input));
}

/**
 * The static section for the SYSTEM prompt of a heard job-mode turn, or '' (see OWN_ANSWER_SHAPE_FOR_SYSTEM). It does
 * not look at the question: the system prompt has to stay the same from one turn of the meeting to the next.
 */
export function ownAnswerShapeSystemSection(input: Pick<OwnAnswerShapeInput, 'modeId' | 'heard' | 'env'>): string {
  const env = input.env ?? process.env;
  if (env.NATIVELY_OWN_ANSWER_SHAPE === '0' || !ownAnswerShapeInSystem(env)) return '';
  if (!input.heard || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  return OWN_ANSWER_SHAPE_FOR_SYSTEM;
}

/** A line-leading bold label with its line after it, on the same line or the next (the model writes both). */
const OPTION_LABEL_RE = /^[ \t]*\*\*[^*\n]{2,120}:\*\*[ \t]*(?:\r?\n[ \t]*)?\S/gm;

/**
 * The answer is the two labelled options the section asks for: two line-leading bold labels, the first opening the
 * answer, each followed by its line.
 *
 * Why this exists: the what-to-answer clean-up (IntelligenceEngine → compressToSpeakable) deletes a line-leading
 * "**Label:**" of up to 40 characters and joins the paragraphs, because a label like that is normally a scaffold the
 * model invented. On these turns the labels ARE the answer. Seen live 2026-11-29: "**If you're authorized to work in
 * the US:** Yes… **If you're not authorized:** I'm not…" reached the overlay as one paragraph saying both.
 */
export function isTwoOptionAnswer(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t || /^ {0,3}(?:`{3,}|~{3,})/m.test(t)) return false;
  const labels = [...t.matchAll(OPTION_LABEL_RE)];
  if (!labels.length || labels[0].index !== 0) return false;
  if (labels.length === 2) return true;
  // "Exactly two, never three" is what the section asks for; a third "If …" option still came back in 1 of 68, and
  // three options flattened into one paragraph read worse than two. Any other three bold labels (Situation / Action /
  // Result) are an ordinary answer and take the usual clean-up.
  return labels.length === 3 && labels.every((m) => /^[ \t]*\*\*\s*if\b/i.test(m[0]));
}

/**
 * What the stream gate last let through, by prompt. The engine checks the finished answer once more as plain text,
 * and that check must not change what is already on screen. Text the gate has passed for the same prompt is final.
 */
const PASSED_MAX = 8;
const passed: Array<{ prompt: string; text: string }> = [];
const squashed = (text: string): string => text.replace(/\s+/g, ' ').trim();
function rememberPassed(prompt: string, text: string): void {
  const squashedText = squashed(text);
  if (!squashedText) return;
  passed.push({ prompt, text: squashedText });
  if (passed.length > PASSED_MAX) passed.shift();
}
function alreadyPassed(prompt: string, text: string): boolean {
  const squashedText = squashed(text);
  return passed.some((entry) => entry.prompt === prompt && entry.text === squashedText);
}

/**
 * This turn's prompt carried the section and the answer came back as its two options: the clean-up must keep the
 * labels. A short sentence in front of the options (afterOptionLeadIn) does not change that.
 */
export function keepsTwoOptionShape(composedUserPrompt: string | undefined, answer: string): boolean {
  const prompt = String(composedUserPrompt ?? '');
  // The line for "who is on the call?" (prompt-composer.ts presenceAskNote) asks for the same two options in every
  // mode, after a greeting on a line of its own. Recorded 2026-12-20 before this: "Good morning, Marek. Yes, Piotr's
  // here with me, so we can go through the quote together. No, it's just me today." (2 of 2, the labels deleted).
  if (!prompt.includes(OWN_ANSWER_SHAPE_HEADING) && !prompt.includes(PRESENCE_ASK_NOTE_OPENING) && !prompt.includes(OWN_LIFE_TWO_OPTIONS_MARK)) return false;
  // What the stream gate showed on such a turn stays as shown: one labelled option on its own was painted with its
  // label and then repainted without it (1 of 100 answers in the app on release 3.3.0, 2 of 3 on a small set here).
  if (alreadyPassed(String(composedUserPrompt ?? ''), answer)) return true;
  return isTwoOptionAnswer(answer) || afterOptionLeadIn(answer) !== null;
}

/** Text about the user or about the answer itself, which is never something to say aloud. */
const OPTION_SELF_NOTE_RE = /\bthe (?:user|candidate)(?:['’]s)?\b|\b(?:needs?|need to be) confirm(?:ing|ed) before answering\b/i;
const OPTION_LINE_RE = /^([ \t]*\*\*[^*\n]{2,120}:\*\*[ \t]*)(.*)$/;

/**
 * A note to itself inside an option ("I am not sure what the user's work authorization status is, so this needs
 * confirming before answering. Let's follow up after this call."): seen once in about 730 answers. The sentence is
 * removed when the option still says something without it; an option that would be left empty is not touched.
 * Only for an answer already recognised as two options.
 */
export function stripOptionSelfNotes(answer: string): string {
  if (!isTwoOptionAnswer(answer) || !OPTION_SELF_NOTE_RE.test(answer)) return answer;
  return answer.split('\n').map((line) => {
    const m = OPTION_LINE_RE.exec(line);
    const body = m ? m[2] : line;
    if (!OPTION_SELF_NOTE_RE.test(body)) return line;
    const kept = body.split(/(?<=[.!?])\s+/).filter((sentence) => !OPTION_SELF_NOTE_RE.test(sentence)).join(' ').trim();
    return kept.length >= 12 ? `${m ? m[1] : ''}${kept}` : line;
  }).join('\n');
}

const IF_LABEL_LINE_RE = /^[ \t]*\*\*\s*if\b[^*\n]{1,116}:\*\*/gim;

/**
 * A sentence in front of the options ("Their hours are a personal fact the evidence doesn't state, so I'll give two
 * ways to say it."): about 1 answer in 300. It made the two options look like an ordinary answer to the clean-up,
 * which then joined them into one paragraph. The options after one short lead-in paragraph, or null when the answer
 * is not that. The lead-in itself stays on screen: it has been shown by the time the options arrive, and text that
 * was shown is not taken back.
 */
export function afterOptionLeadIn(answer: string): string | null {
  const text = String(answer ?? '');
  const labels = [...text.matchAll(IF_LABEL_LINE_RE)];
  if (labels.length !== 2 || !labels[0].index) return null;
  const leadIn = text.slice(0, labels[0].index).trim();
  if (!leadIn || leadIn.length > 240 || /\n\s*\n/.test(leadIn) || /^ {0,3}(?:`{3,}|~{3,})/m.test(text)) return null;
  const rest = text.slice(labels[0].index);
  return isTwoOptionAnswer(rest) ? rest : null;
}

/** "a few other companies", "a couple of other teams": a count of the user's own that nothing states. */
const OPTION_COUNT_RE = /\b(?:a (?:few|couple of|handful of|number of)|several|multiple|some|two or three|a couple)\s+other\s+(compan(?:y|ies)|teams?|process(?:es)?|conversations?|interviews?|offers?|roles?|opportunit(?:y|ies)|places|firms|employers|loops?)\b/gi;

/** Inside a recognised two-option answer, an invented count of other employers is taken out: "other companies". */
export function stripOptionCounts(answer: string): string {
  return isTwoOptionAnswer(answer) ? answer.replace(OPTION_COUNT_RE, 'other $1') : answer;
}

/** The answer's first characters: a line-leading bold label (true), not one (false), or too little to tell yet (null). */
function opensWithLabel(text: string): boolean | null {
  const t = text.trimStart();
  if (/^\*\*[^*\n]{2,120}:\*\*/.test(t)) return true;
  return /^(?:\*{0,2}|\*\*[^*\n]{1,120}:?\*?)$/.test(t) ? null : false;
}

/** A self-note sentence leaves its option only when the option still says this much without it. */
const OPTION_MIN_KEPT_CHARS = 12;

/**
 * The two-option clean-ups, in the answer stream. On a turn that carried the section, an answer that opens with a
 * bold label is the options (124 of 125 such answers measured): a count of other employers nothing states is taken
 * out of each sentence before it is shown, and a note-to-self sentence is held to the end of its line and dropped
 * when the option still says something without it. Any other answer passes straight through after its first few
 * characters. push() and flush() joined are the same text for any chunking.
 */
export class OptionStreamGate {
  private mode: 'undecided' | 'options' | 'plain';
  private opening = '';
  private readonly reader = new AnswerPartReader();
  private lineStart = true;
  /** Characters of this line's own text already shown (its label not counted). */
  private lineKept = 0;
  /** From a note-to-self sentence to the end of its line: [text, whitespace after it, is a note]. */
  private held: Array<[string, string, boolean]> | null = null;
  /** A code fence was reached: code is not an option, and nothing after it is touched. */
  private raw = false;
  /** Whitespace after the last piece shown; it is shown with the next piece, or dropped with a note that follows it. */
  private sep = '';

  constructor(composedUserPrompt: string | undefined) {
    this.mode = String(composedUserPrompt ?? '').includes(OWN_ANSWER_SHAPE_HEADING) ? 'undecided' : 'plain';
  }

  /** False on a turn without the section: the gate changes nothing and holds nothing. */
  get active(): boolean { return this.mode !== 'plain'; }

  push(chunk: string): string {
    if (this.mode === 'plain') return chunk;
    if (this.mode === 'undecided') {
      this.opening += chunk;
      const label = opensWithLabel(this.opening);
      if (label === null) return '';
      chunk = this.opening;
      this.opening = '';
      this.mode = label ? 'options' : 'plain';
      if (!label) return chunk;
    }
    let out = '';
    for (const [part, sep] of this.reader.push(chunk)) out += this.take(part, sep);
    return out;
  }

  flush(): string {
    if (this.mode === 'plain') return '';
    if (this.mode === 'undecided') { const all = this.opening; this.opening = ''; return all; }
    let out = '';
    const last = this.reader.flush();
    if (last) out += this.take(last[0], last[1]);
    out += this.endLine() + this.sep;
    this.sep = '';
    return out;
  }

  private take(part: string, sep: string): string {
    if (this.raw) return part + sep;
    const atLineStart = this.lineStart;
    const endsLine = sep.endsWith('\n');
    this.lineStart = endsLine;
    if (atLineStart && /^ {0,3}(?:`{3,}|~{3,})/.test(part)) {
      const out = this.endLine() + this.sep + part + sep;
      this.sep = '';
      this.raw = true;
      return out;
    }
    let label = '';
    let body = part.replace(OPTION_COUNT_RE, 'other $1');
    if (atLineStart) {
      this.lineKept = 0;
      const m = OPTION_LINE_RE.exec(body);
      if (m) { label = m[1]; body = m[2]; }
    }
    let out = '';
    if (this.held || OPTION_SELF_NOTE_RE.test(body)) {
      // The label is shown now; its line is decided when the line ends.
      if (label) { out = this.sep + label; this.sep = ''; }
      (this.held ??= []).push([body, sep, OPTION_SELF_NOTE_RE.test(body)]);
    } else {
      this.lineKept += body.trim().length;
      out = this.sep + label + body;
      this.sep = sep;
    }
    return endsLine ? out + this.endLine() : out;
  }

  /** The held part of a line, decided: without its note sentences when enough is left, as it came otherwise. */
  private endLine(): string {
    const held = this.held;
    this.held = null;
    if (!held) return '';
    const lastSep = held[held.length - 1][1];
    const kept = held.filter(([, , note]) => !note).map(([text]) => text.trim()).filter(Boolean);
    const keptChars = this.lineKept + kept.reduce((n, text) => n + text.length, 0);
    let text: string;
    if (keptChars < OPTION_MIN_KEPT_CHARS) text = held.map(([piece, sep], i) => (i < held.length - 1 ? piece + sep : piece)).join('');
    else text = kept.join(' ');
    if (!text) {
      // The note was all that was held: the space in front of it goes with it.
      this.sep = lastSep.includes('\n') ? lastSep.replace(/[ \t]+/g, '') : '';
      return '';
    }
    const out = this.sep + text;
    this.sep = lastSep;
    return out;
  }
}

/**
 * The code-side guards for a what-to-answer answer, in the stream: the two options lose a note-to-self sentence and
 * an invented count of other employers (OptionStreamGate). What the gate lets through is final: the engine shows it
 * as it arrives and the finished answer is the same text, so nothing on screen changes after it was shown. On a turn
 * without the two-option section every chunk passes straight through.
 */
export class OwnAnswerStreamGate {
  private readonly options: OptionStreamGate;
  private readonly prompt: string;
  private shown = '';

  constructor(composedUserPrompt: string | undefined) {
    this.prompt = String(composedUserPrompt ?? '');
    this.options = new OptionStreamGate(composedUserPrompt);
  }

  /** False when the turn does not carry the two-option section. */
  get active(): boolean { return this.options.active; }

  push(chunk: string): string {
    const out = this.options.push(chunk);
    this.shown += out;
    return out;
  }

  flush(): string {
    const out = this.options.flush();
    this.shown += out;
    if (this.active) rememberPassed(this.prompt, this.shown);
    return out;
  }
}

/**
 * The same guards for a finished answer: the stream gate fed the whole text at once. Any other answer comes back
 * unchanged, and so does text the gate has already passed for this prompt.
 */
export function finishOwnAnswer(composedUserPrompt: string | undefined, answer: string): string {
  const text = String(answer ?? '');
  if (alreadyPassed(String(composedUserPrompt ?? ''), text)) return text;
  const gate = new OwnAnswerStreamGate(composedUserPrompt);
  return gate.push(text) + gate.flush();
}
