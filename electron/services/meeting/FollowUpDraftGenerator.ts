// FollowUpDraftGenerator.ts (Phase 8)
// Produces a short, human, copy-paste-ready follow-up draft from the FINAL note content
// only (overview + decisions + action items + open questions). It NEVER reads raw
// transcript and NEVER invents promises beyond what the note already contains.
//
// LLM-based via generateStructured (one small JSON call), with a deterministic fallback
// that is used when the LLM is unavailable, scope-denied, or returns nothing usable.
//
// Mode → draft type mapping:
//   sales              → email (deal-style) / crm_note recipe handled separately
//   recruiting         → email
//   team-meet          → project_update
//   technical-interview→ interview_feedback
//   lecture            → study_notes
//   looking-for-work   → email
//   general/other      → email

import type { LLMHelper } from '../../LLMHelper';
import { hasOtherLetters, type ActionItem, type DecisionItem, type FollowUpDraft, type FollowUpDraftType, type FollowUpTone, type MeetingSummaryV3, type QuestionItem } from './MeetingSummaryV3';
import { buildFollowUpBody, INCLUDE_NEXT_STEPS } from './MeetingSummaryReducer';
import { generateStructured, NOTE_CALL_TIMEOUT_MS } from './generateStructured';

// The draft is written on demand (the notes' Generate button), never with the notes.
// A notes Regenerate re-drafts only when the saved notes already carry a draft — the
// user asked for one — in the tone it was written in; otherwise the draft would go
// stale under the new notes. Legacy string drafts have no tone (→ the mode's default).
export function followUpRedraftPlan(prevDraft: unknown): { redraft: boolean; tone?: FollowUpTone } {
  const body = typeof prevDraft === 'string'
    ? prevDraft
    : (prevDraft && typeof prevDraft === 'object' && typeof (prevDraft as any).body === 'string' ? (prevDraft as any).body : '');
  if (!body.trim()) return { redraft: false };
  const tone = prevDraft && typeof prevDraft === 'object' ? (prevDraft as any).tone : undefined;
  return (Object.keys(TONE_GUIDANCE) as FollowUpTone[]).includes(tone)
    ? { redraft: true, tone }
    : { redraft: true };
}

export function followUpTypeForMode(mode?: string | null): FollowUpDraftType {
  switch (mode) {
    case 'team-meet': return 'project_update';
    case 'technical-interview': return 'interview_feedback';
    case 'lecture': return 'study_notes';
    case 'sales':
    case 'recruiting':
    case 'looking-for-work':
    default:
      return 'email';
  }
}

// ── Per-mode mail voice ────────────────────────────────────────────────────────
// The draft type (email / project_update / …) controls the SHAPE. This controls the
// VOICE: who it's addressed to, how it opens and signs off, and its register. A sales
// follow-up to a prospect must not read like an internal standup recap or a candidate's
// thank-you note — each of Natively's 7 modes has a distinct sender→recipient relationship.
interface ModeMailProfile {
  recipient: string;      // who the message is addressed to (steers salutation + framing)
  salutation: string;     // how it opens
  closing: string;        // how it signs off
  register: string;       // voice / relationship
  structure: string;      // what the body should cover, in order
  followUp: string;       // what "following up" actually MEANS for this mode — the point of the message
  // Next-steps-free variants of the two fields above, used while INCLUDE_NEXT_STEPS
  // is false (see MeetingSummaryReducer.ts). Kept as separate strings rather than
  // patched at runtime so restoring the block is a one-line flag flip, and so the
  // prompt never carries a "list the next steps" instruction and a "do not list the
  // next steps" rule at the same time.
  structureNoNextSteps: string;
  followUpNoNextSteps: string;
  defaultTone: FollowUpTone;
  // How the sender signs when their name is known (the Google account behind
  // Calendar sync): the full name to someone outside the company, the first name
  // to colleagues, nothing on a notes-to-self recap.
  signAs: 'full' | 'first' | 'none';
  // The sign-off line finishSignature() adds when the model left the draft without
  // one; null where the mode signs with no name at all.
  signOff: string | null;
  // What this mode's email subject should be about. Only email-type drafts carry a
  // subject. The examples are about unrelated topics on purpose: the model copies
  // an example's words when they fit the meeting.
  subject: string;
}

const MODE_MAIL_PROFILES: Record<string, ModeMailProfile> = {
  general: {
    recipient: 'the other meeting participants (colleagues)',
    salutation: 'Open with "Hi team," (or "Hi all,").',
    closing: 'Sign off with "Best," on its own line.',
    register: 'Collegial and clear — a peer recapping for peers.',
    structure: 'One-line thanks → what was aligned/decided → concrete next steps with owners and dates → the single most important open question, if any.',
    followUp: 'Confirm the shared understanding and move the work forward: restate what was decided, name who owns each next step and by when, and flag the one open question that most needs an answer.',
    structureNoNextSteps: 'One-line thanks → what was aligned/decided → the single most important open question, if any.',
    followUpNoNextSteps: 'Confirm the shared understanding: restate what was decided so everyone leaves with the same picture, and flag the one open question that most needs an answer.',
    defaultTone: 'professional',
    signAs: 'first',
    signOff: 'Best,',
    subject: 'Say where the discussion landed or what is still open, e.g. "Where we landed on the vendor shortlist".',
  },
  sales: {
    recipient: 'the prospect / customer you met with (external, buying side)',
    salutation: 'Open warmly to the prospect by name if known, else "Hi there,".',
    closing: 'Sign off with "Best regards," then a placeholder-free signature line the user can complete.',
    register: 'Warm, confident, value-led — a trusted advisor, not a pushy seller. Reinforce the value discussed and keep momentum toward the next step.',
    structure: 'Thank them for their time → restate the goal/pain you aligned on in their words → the agreed next step with a clear date/owner → a light, low-pressure call to action. Never invent pricing or commitments.',
    followUp: 'Advance the deal: mirror back the pain/goal they described, tie it to the value discussed, confirm the agreed next step (demo, pilot, sending materials) with a date, and gently address the biggest open objection if one surfaced. Never invent pricing or commitments.',
    structureNoNextSteps: 'Thank them for their time → restate the goal/pain you aligned on in their words → a light, low-pressure closing line. Never invent pricing or commitments.',
    followUpNoNextSteps: 'Keep the relationship warm: mirror back the pain/goal they described in their own words, tie it to the value discussed, and gently address the biggest open objection if one surfaced. Never invent pricing or commitments.',
    defaultTone: 'warm',
    signAs: 'full',
    signOff: 'Best regards,',
    subject: 'Lead with the customer\'s goal or project, in their terms, e.g. "Following up on your warehouse rollout".',
  },
  recruiting: {
    recipient: 'the candidate you interviewed (external)',
    salutation: 'Address the candidate by first name if it appears in the notes, otherwise use "Hi there," — never use literal placeholder syntax like {first name}.',
    closing: 'Sign off with "Best," then the interviewer/recruiter\'s name.',
    register: 'Warm, respectful, and encouraging regardless of outcome — represents the company well. Never disclose an internal hire/no-hire decision to the candidate.',
    structure: 'Thank them for their time → one genuine specific thing that stood out → the concrete next step and rough timeline for hearing back → an invitation to ask questions. No evaluation verdicts.',
    followUp: 'Keep a strong candidate warm and set expectations: thank them, reference one genuine strength they showed (cite from the Strengths section only), state the concrete next stage and rough timeline to hear back, and invite questions. Never reveal an internal hire/no-hire decision or cite Concerns/Compensation sections to the candidate.',
    structureNoNextSteps: 'Thank them for their time → one genuine specific thing that stood out → an invitation to ask questions. No evaluation verdicts.',
    followUpNoNextSteps: 'Keep a strong candidate warm: thank them, reference one genuine strength they showed (cite from the Strengths section only), and invite questions. Never reveal an internal hire/no-hire decision or cite Concerns/Compensation sections to the candidate.',
    defaultTone: 'warm',
    signAs: 'full',
    signOff: 'Best,',
    subject: 'Thank the candidate for something specific they talked about, e.g. "Thanks for walking us through the ferry timetable app".',
  },
  'team-meet': {
    recipient: 'the internal team (a message you post to the team)',
    salutation: 'Open with "Hi team," on its own line.',
    closing: 'Sign off with "Thanks," on its own line.',
    register: 'Crisp, skimmable, action-oriented — an internal status update peers can scan in ten seconds.',
    structure: 'A one-line greeting → short labelled blocks (Decisions, Owners & next steps, Blockers) each with the relevant items → sign-off. Lead with the outcome; keep every line tight.',
    followUp: 'Drive execution: capture what was decided, list each owner and their next step with a date, and surface every blocker or dependency that needs unblocking — so nothing falls through before the next sync.',
    structureNoNextSteps: 'A one-line greeting → short labelled blocks (Decisions, Blockers) each with the relevant items → sign-off. Lead with the outcome; keep every line tight.',
    followUpNoNextSteps: 'Keep the team aligned: capture what was decided and surface every blocker or dependency that needs unblocking before the next sync.',
    defaultTone: 'concise',
    signAs: 'first',
    signOff: 'Thanks,',
    subject: 'Name the workstream and what the update covers, e.g. "Decisions and blockers from the search migration sync".',
  },
  'looking-for-work': {
    recipient: 'the interviewer / hiring manager who interviewed YOU (the sender is the candidate)',
    salutation: 'Address the interviewer by name if it appears in the notes, otherwise use "Dear Hiring Team,". Never emit literal placeholder syntax like {interviewer name}.',
    closing: 'Close with a forward-looking line, then "Best regards," and the candidate\'s name (the sender).',
    register: 'Appreciative, enthusiastic, and professional — a strong post-interview thank-you that reaffirms genuine interest without sounding desperate. You are writing AS the candidate, TO the interviewer.',
    structure: 'Thank them for their time → reference one specific topic from the conversation that resonated → briefly reinforce why you\'re a strong fit → express enthusiasm for next steps. Do not restate your whole résumé.',
    followUp: 'Strengthen your candidacy: thank them, reference a specific topic from the conversation that genuinely resonated, briefly connect one of your strengths to a need they raised, and reaffirm enthusiasm for the next step. If a question was left open in the notes that you can now answer, add a one-line answer.',
    structureNoNextSteps: 'Thank them for their time → reference one specific topic from the conversation that resonated → briefly reinforce why you\'re a strong fit → close warmly. Do not restate your whole résumé.',
    followUpNoNextSteps: 'Strengthen your candidacy: thank them, reference a specific topic from the conversation that genuinely resonated, and briefly connect one of your strengths to a need they raised. If a question was left open in the notes that you can now answer, add a one-line answer.',
    defaultTone: 'warm',
    signAs: 'full',
    signOff: 'Best regards,',
    subject: 'Thank them and name the role or topic you discussed, e.g. "Thank you for the conversation about the platform role".',
  },
  'technical-interview': {
    recipient: 'the internal hiring panel / interview loop (evaluator feedback, not the candidate)',
    salutation: 'Open with a brief greeting to the loop, e.g. "Hi team," or "Hi panel," — this is a short written debrief sent to people, not a filed form.',
    closing: 'Sign off with "Thanks," or "Best," on its own line.',
    register: 'Objective, specific, and evidence-based — an interviewer writing up a debrief for the loop, in plain prose rather than a formatted report.',
    structure: 'A one-line frame of what was covered → the candidate\'s approach and key tradeoffs, in prose → the concrete correctness/complexity/communication signal observed, woven into sentences → a clear recommendation sentence (advance / more signal needed). Do NOT invent a final hire/no-hire if it was not decided.',
    followUp: 'Give the loop a decision-useful debrief: state the problem, the candidate\'s approach and key tradeoffs, the concrete correctness/complexity/communication signal observed, and a clear recommendation (advance / more signal needed / area to probe next round). Base every claim on what actually happened; do not invent a final hire/no-hire.',
    structureNoNextSteps: 'A one-line frame of what was covered → the candidate\'s approach and key tradeoffs, in prose → the concrete correctness/complexity/communication signal observed, woven into sentences. Do NOT invent a final hire/no-hire if it was not decided.',
    followUpNoNextSteps: 'Give the loop a decision-useful debrief: state the problem, the candidate\'s approach and key tradeoffs, and the concrete correctness/complexity/communication signal observed. Base every claim on what actually happened; do not invent a final hire/no-hire.',
    defaultTone: 'professional',
    signAs: 'first',
    signOff: 'Thanks,',
    subject: 'Name the interview and the candidate if known, e.g. "Debrief on the caching design interview".',
  },
  lecture: {
    recipient: 'yourself / classmates (a study recap you might send yourself or a study group)',
    salutation: 'Open with a brief, plain line like "Hi," or "Quick recap:" — self-directed, not a formal address.',
    closing: 'Close with a short line such as "That\'s the recap." No formal sign-off name needed.',
    register: 'Plain and self-directed — notes-to-self, in prose, that make revision fast.',
    structure: 'A one-line frame of what the session covered → the core concepts worth remembering, in plain sentences → the specific definitions/formulas and the questions to review before the exam, woven into prose rather than headers.',
    followUp: 'Make revision fast: distil the core concepts worth remembering, the exact definitions/formulas to memorize, and the specific questions or confusing points to review before the exam. This is a study aid, not a message to anyone.',
    structureNoNextSteps: 'A one-line frame of what the session covered → the core concepts worth remembering, in plain sentences → the specific definitions/formulas worth memorizing, woven into prose rather than headers.',
    followUpNoNextSteps: 'Make revision fast: distil the core concepts worth remembering and the exact definitions/formulas to memorize. This is a study aid, not a message to anyone.',
    defaultTone: 'concise',
    signAs: 'none',
    signOff: null,
    subject: 'Name the session\'s subject, e.g. "Review notes on heat engines".',
  },
};

// Custom, user-created modes are built on the 'general' template (templateType === 'general'
// with a non-"General" name), so they resolve to the general mail voice. Any unrecognised
// mode key also falls back to general — a safe, universally-appropriate colleague email.
function mailProfileForMode(mode?: string | null): ModeMailProfile {
  return (mode && MODE_MAIL_PROFILES[mode]) || MODE_MAIL_PROFILES.general;
}

// Every type produces a plain-text EMAIL-shaped message — a salutation, prose body,
// and a sign-off. `interview_feedback` and `study_notes` used to describe formatted,
// labelled-section reports; they now describe the same kind of letter as every other
// type, just with mode-appropriate voice (an objective debrief, a self-directed recap).
const TYPE_GUIDANCE: Record<FollowUpDraftType, string> = {
  email: 'Write a short professional follow-up email (3-6 sentences). Open with a one-line thanks, state what was aligned/decided, then the concrete next steps with owners and dates if known, and end with the single most important open question if any.',
  slack: 'Write a concise Slack-style update as plain sentences (no greeting needed). Lead with the outcome, then next steps.',
  project_update: 'Write a short project update: what changed since last sync, decisions, owners + next steps, and any blocker. Keep it skimmable.',
  crm_note: 'Write a concise CRM note: account context, pain/need, buying signal, objection, and next step. Factual, no fluff.',
  study_notes: 'Write a short study-recap email or note (3-5 sentences): a brief opening line, then plain prose covering the core concepts to remember and the questions to review before the exam. Woven into paragraphs, not labelled sections.',
  interview_feedback: 'Write a short interview debrief as a plain email to the hiring loop (3-6 sentences): a brief greeting, then prose covering the problem, the candidate\'s approach, the concrete correctness/complexity/communication signal observed, and a clear recommendation. Woven into paragraphs, not labelled sections. Do NOT invent a final hire/no-hire if it was not decided.',
};

// Next-steps-free counterparts to TYPE_GUIDANCE, used while INCLUDE_NEXT_STEPS is false.
const TYPE_GUIDANCE_NO_NEXT_STEPS: Record<FollowUpDraftType, string> = {
  email: 'Write a short professional follow-up email (3-5 sentences). Open with a one-line thanks, state what was aligned/decided, and end with the single most important open question if any.',
  slack: 'Write a concise Slack-style update as plain sentences (no greeting needed). Lead with the outcome and what was decided.',
  project_update: 'Write a short project update: what changed since last sync, decisions, and any blocker. Keep it skimmable.',
  crm_note: 'Write a concise CRM note: account context, pain/need, buying signal, and objection. Factual, no fluff.',
  study_notes: 'Write a short study-recap email or note (3-4 sentences): a brief opening line, then plain prose covering the core concepts to remember and the definitions/formulas worth memorizing. Woven into paragraphs, not labelled sections.',
  interview_feedback: 'Write a short interview debrief as a plain email to the hiring loop (3-5 sentences): a brief greeting, then prose covering the problem, the candidate\'s approach, and the concrete correctness/complexity/communication signal observed. Woven into paragraphs, not labelled sections. Do NOT invent a final hire/no-hire if it was not decided.',
};

const TONE_GUIDANCE: Record<FollowUpTone, string> = {
  professional: 'Tone: professional and neutral.',
  warm: 'Tone: warm and personable, still concise.',
  concise: 'Tone: maximally concise; cut every non-essential word.',
  friendly: 'Tone: friendly and approachable.',
  your_style: "Tone: the sender's own, as described under WRITE IN THE SENDER'S OWN VOICE below.",
};

export interface FollowUpGenerateParams {
  // Widened from the old 5-field Pick: the follow-up draft was starved of the very
  // content that says what the meeting was ABOUT. `sections` (the mode-specific note
  // sections — sales objections/buying-signals, recruiting strengths/concerns, interview
  // approach/complexity, lecture concepts, team blockers) and `risks` + `title` are the
  // richest signal and are now fed in. Fields stay optional so callers/tests can pass a
  // partial summary.
  summary: Partial<Pick<MeetingSummaryV3,
    'title' | 'overview' | 'decisions' | 'actionItems' | 'openQuestions'
    | 'tldr' | 'whatChanged' | 'risks' | 'sections'>>;
  mode?: string | null;
  tone?: FollowUpTone;
  type?: FollowUpDraftType;
  // Skip the LLM and return the template draft (the followUpDraftV2 kill switch).
  deterministicOnly?: boolean;
  // The sender's own name, when known (the Google account connected for Calendar
  // sync). Signed under the sign-off per the mode's `signAs`. Pass it raw:
  // cleanSenderName() is applied here.
  senderName?: string;
  // How the user writes, learned from their own emails (outputs/writingStyle.ts
  // renderStyleGuide). Absent when the mode has no samples. Used only for the
  // 'your_style' tone (the default when it is given): a preset tone drafts alone.
  styleGuide?: string;
  // The user's usual sign-off from the same samples ("Cheers,"), for 'your_style'
  // only: the prompt names it alone, and finishSignature keeps or adds it.
  styleSignOff?: string;
}

/**
 * The name a draft is signed with, or undefined to sign with no name. It comes from
 * the user's Google account, so it is data, not instructions: newlines, quotes,
 * brackets and control characters go, and anything that is not plausibly a name
 * (too long, an email address, no letters) is dropped rather than signed.
 */
export function cleanSenderName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.replace(/[\u0000-\u001f\u007f"“”`<>{}\[\]\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || Array.from(s).length > 80 || s.includes('@') || !/\p{L}/u.test(s)) return undefined;
  return s;
}

/** The part of the sender's name a mode signs with (see ModeMailProfile.signAs). */
export function signatureName(senderName: unknown, mode?: string | null): string | undefined {
  const name = cleanSenderName(senderName);
  const signAs = mailProfileForMode(mode).signAs;
  if (!name || signAs === 'none') return undefined;
  return signAs === 'first' ? name.split(' ')[0] : name;
}

// A label the model sometimes puts in front of a subject: "Follow-up: …",
// "Recap – …", "Re: …". Only a label FOLLOWED BY A SEPARATOR is stripped, so a
// subject that merely starts with the word ("Follow-up on the renewal",
// "Recap of the pilot") is left alone.
const SUBJECT_LABEL = /^(?:re|fwd?|subject|follow[\s-]?up|recap|summary|meeting\s+(?:recap|summary|notes|follow[\s-]?up))\s*[:|–—-]\s+/i;

/** A model-written subject, minus label prefixes, wrapping quotes and end punctuation. */
export function tidySubject(raw: string): string {
  let s = raw.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  let stripped = false;
  for (let i = 0; i < 3 && SUBJECT_LABEL.test(s); i++) { s = s.replace(SUBJECT_LABEL, '').trim(); stripped = true; }
  s = s.replace(/[.!]+$/, '').trim();
  // Sentence case: capitalise what we cut into, or a first word the model left all
  // lower-case ("thanks for…"). A word with its own capitals ("iPhone") is left alone.
  const firstWord = s.split(/\s/)[0] || '';
  if (s && (stripped || /^\p{Ll}+$/u.test(firstWord))) s = s.charAt(0).toUpperCase() + s.slice(1);
  return s;
}

// A trailing line that is only a bracketed placeholder: "[Your Name]",
// "[Candidate Name]", "<Your Title>". Models write these despite the rule against it.
const PLACEHOLDER_LINE = /^\s*[\[{<][^\]}>\n]{1,40}[\]}>]\s*$/;

// The sign-off words a closing line is made of ("Cheers,", "Best regards,"). Without
// its comma such a line is only taken for a sign-off when it is the sender's own
// ("Thanks!"): "Thanks again!" above "Best," is a closing sentence.
const SIGN_OFF_WORDS = '(?:thanks(?: again| so much)?|thank you|many thanks|best(?: regards| wishes)?|kind regards|warm regards|warmly|regards|cheers|talk soon|speak soon|all the best|sincerely|take care)';
const SIGN_OFF_LINE = new RegExp(`^\\s*${SIGN_OFF_WORDS}\\s*,\\s*$`, 'i');
// A sign-off glued to the end of the last paragraph: "…these requests? Cheers,".
const GLUED_SIGN_OFF = new RegExp(`^(.*[.!?)])\\s+(${SIGN_OFF_WORDS}\\s*,)\\s*$`, 'i');
const bareWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The sender's own sign-off from their writing style, if it is a usable line. */
function cleanOwnSignOff(raw: unknown): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s && s.length <= 40 && !/[\n"]/.test(s) && /\p{L}/u.test(s) ? s : undefined;
}

// A name line under a sign-off: "Evin", "Evin John". Not a sentence.
function isNameLine(line: string, signName: string | undefined): boolean {
  const t = line.trim();
  if (signName && t.toLowerCase() === signName.toLowerCase()) return true;
  return /^\p{L}[\p{L} .'-]{0,38}$/u.test(t) && !/[.!?]$/.test(t) && t.split(/\s+/).length <= 4;
}

/**
 * One sign-off, on its own line. A sign-off glued to the last sentence moves to its
 * own line. When the model closed twice (the sender's "Cheers," and the mode's
 * "Best,", each perhaps with the name under it) the pair becomes one: the sender's
 * own when it is one of the two, else the last (the mode's, where the name sits).
 * Only a closing pair counts: nothing but blank lines and one name line between
 * them, so a body line that happens to be "Thanks," stays. Seen live on a
 * "Your style" draft, 2026-10-20.
 */
function oneSignOff(lines: string[], own: string | undefined, signName: string | undefined): string[] {
  const out = closingPair(lines, own, signName);
  // The name directly under the sign-off, not a paragraph below it.
  const n = out.length;
  if (n >= 3 && isNameLine(out[n - 1], signName) && !out[n - 2].trim()) {
    let i = n - 2;
    while (i > 0 && !out[i].trim()) i--;
    if (signOffTest(own)(out[i])) out.splice(i + 1, n - 2 - i);
  }
  return out;
}

const signOffTest = (own: string | undefined) => {
  const ownBare = own ? bareWords(own) : '';
  return (l: string) => SIGN_OFF_LINE.test(l) || (!!ownBare && bareWords(l) === ownBare);
};

function closingPair(lines: string[], own: string | undefined, signName: string | undefined): string[] {
  const out = [...lines];
  const ownBare = own ? bareWords(own) : '';
  const isSignOff = signOffTest(own);
  const glued = [GLUED_SIGN_OFF, ...(own ? [new RegExp(`^(.*[.!?)])\\s+(${escapeRe(own)})\\s*$`, 'i')] : [])];
  for (let i = out.length - 1; i >= Math.max(0, out.length - 5); i--) {
    const m = glued.map((re) => re.exec(out[i])).find(Boolean);
    if (m) { out.splice(i, 1, m[1].trimEnd(), '', m[2].trim()); break; }
  }
  for (;;) {
    const at: number[] = [];
    for (let i = Math.max(0, out.length - 6); i < out.length; i++) if (isSignOff(out[i])) at.push(i);
    if (at.length < 2) return out;
    const first = at[at.length - 2];
    const last = at[at.length - 1];
    const between = out.slice(first + 1, last).filter((l) => l.trim());
    if (between.length > 1 || (between.length === 1 && !isNameLine(between[0], signName))) return out;
    const keep = ownBare && bareWords(out[first]) === ownBare ? out[first].trim() : out[last].trim();
    out.splice(first, last - first + 1, keep);
  }
}

/**
 * The end of a model-written draft, made right: trailing placeholder lines go, one
 * sign-off stays (oneSignOff), and when the sender's name is known it is always
 * signed — under the sign-off the model wrote, or under `ownSignOff` (the sender's
 * own, from their writing style) or else the mode's sign-off when the model wrote
 * none. The prompt asks for the name, but models drop sign-offs, so it is guaranteed
 * here. Without a name, nothing is added.
 */
export function finishSignature(body: string, signName: string | undefined, mode?: string | null, ownSignOff?: string): string {
  let lines = body.replace(/\s+$/, '').split('\n');
  while (lines.length > 1 && (PLACEHOLDER_LINE.test(lines[lines.length - 1]) || !lines[lines.length - 1].trim())) lines.pop();
  const own = cleanOwnSignOff(ownSignOff);
  lines = oneSignOff(lines, own, signName);
  const profile = mailProfileForMode(mode);
  if (!signName || profile.signAs === 'none') return lines.join('\n');
  const tail = lines.slice(-3).join('\n').toLowerCase();
  if (tail.includes(signName.toLowerCase())) return lines.join('\n');
  const last = lines[lines.length - 1] || '';
  const endsSignedOff = (/,\s*$/.test(last) || (!!own && bareWords(last) === bareWords(own))) && last.trim().length <= 40;
  if (endsSignedOff) return [...lines, signName].join('\n');
  const signOff = own || profile.signOff;
  return signOff ? [...lines, '', signOff, signName].join('\n') : lines.join('\n');
}

/** Sign a template body under its sign-off line ("Best,"), if it has one. */
function withSignature(body: string, name: string | undefined): string {
  if (!name) return body;
  const lines = body.split('\n');
  return /,\s*$/.test(lines[lines.length - 1] || '') ? `${body}\n${name}` : body;
}

export class FollowUpDraftGenerator {
  constructor(private readonly llmHelper: LLMHelper) {}

  // Build the summary-safe inputs block (note content only, never raw transcript).
  // This is the model's entire understanding of the meeting, so it must be COMPLETE:
  // the headline, what the meeting was about (mode-specific note sections), what was
  // decided, what's outstanding, risks, and open questions. Starving this block is why
  // earlier drafts read generic.
  private buildInputs(summary: FollowUpGenerateParams['summary']): string {
    const parts: string[] = [];

    if (summary.title) parts.push(`Meeting: ${summary.title}`);

    // Headline / gist first — orients the model on what mattered.
    if (summary.tldr?.length) parts.push(`Key takeaways:\n${summary.tldr.map(s => `- ${s}`).join('\n')}`);
    if (summary.overview) parts.push(`Overview: ${summary.overview}`);

    // The mode-specific note sections ARE "what the meeting was about". A sales meeting's
    // objections/buying-signals, a recruiting call's strengths/concerns, an interview's
    // approach/complexity, a lecture's concepts — none of this was reaching the draft before.
    const sections = (summary.sections || [])
      .filter(s => s && s.title && Array.isArray(s.bullets) && s.bullets.length > 0)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const s of sections) {
      const bullets = s.bullets
        .map(b => (b?.text || '').trim())
        .filter(Boolean)
        .map(t => `- ${t}`);
      if (bullets.length) parts.push(`${s.title}:\n${bullets.join('\n')}`);
    }

    if (summary.whatChanged?.length) parts.push(`What changed:\n${summary.whatChanged.map(s => `- ${s}`).join('\n')}`);
    if (summary.decisions?.length) parts.push(`Decisions:\n${summary.decisions.map(d => `- ${d.text}${d.owner ? ` (${d.owner})` : ''}`).join('\n')}`);
    // Action items are withheld while INCLUDE_NEXT_STEPS is false: leaving them in
    // context is what makes the model reproduce a next-steps list even when told not to.
    if (INCLUDE_NEXT_STEPS && summary.actionItems?.length) parts.push(`Action items:\n${summary.actionItems.map(a => `- ${a.owner ? `${a.owner}: ` : ''}${a.text}${a.deadline ? ` (by ${a.deadline})` : ''}${a.explicitness === 'inferred' ? ' [inferred]' : ''}`).join('\n')}`);
    if (summary.openQuestions?.length) parts.push(`Open questions:\n${summary.openQuestions.filter(q => q.status !== 'answered').map(q => `- ${q.text}`).join('\n')}`);
    if (summary.risks?.length) parts.push(`Risks / blockers:\n${summary.risks.map(r => `- ${r.text}${r.severity ? ` [${r.severity}]` : ''}`).join('\n')}`);

    return parts.join('\n\n');
  }

  async generate(params: FollowUpGenerateParams): Promise<FollowUpDraft> {
    const type = params.type || followUpTypeForMode(params.mode);
    const profile = mailProfileForMode(params.mode);
    // While INCLUDE_NEXT_STEPS is false the prompt is built from the next-steps-free
    // variants — removing the positive instruction is not enough on its own (a
    // follow-up email is conventionally expected to end in a next-steps list, so the
    // model regrows one), hence the explicit prohibition in STRICT RULES below and
    // the withheld "Action items" input block.
    const typeGuidance = INCLUDE_NEXT_STEPS ? TYPE_GUIDANCE[type] : TYPE_GUIDANCE_NO_NEXT_STEPS[type];
    const structure = INCLUDE_NEXT_STEPS ? profile.structure : profile.structureNoNextSteps;
    const followUpMeaning = INCLUDE_NEXT_STEPS ? profile.followUp : profile.followUpNoNextSteps;
    // Tone: explicit caller wins; otherwise the user's own voice when there is one,
    // else the mode's natural default. 'your_style' with no style (the samples were
    // removed) falls back to that default too.
    const givenStyle = typeof params.styleGuide === 'string' ? params.styleGuide.trim().slice(0, 2000) : '';
    const asked: FollowUpTone = params.tone || (givenStyle ? 'your_style' : profile.defaultTone);
    const tone: FollowUpTone = asked === 'your_style' && !givenStyle ? profile.defaultTone : asked;
    const signName = signatureName(params.senderName, params.mode);
    // Every mode's draft is an email-shaped message (see TYPE_GUIDANCE) shown in one
    // mail card with a Subject header, so every one gets a subject — not only type
    // 'email', which left team updates, interview debriefs and study recaps without
    // one. Only the Slack / CRM-note recipe shapes, which no mode produces, go bare.
    const hasSubject = type !== 'slack' && type !== 'crm_note';
    const inputs = this.buildInputs(params.summary);
    // One voice per draft: the style guide only under 'your_style', never beside a preset tone.
    const styleGuide = tone === 'your_style' ? givenStyle : '';
    // In the sender's voice the sign-off is theirs alone: the mode's own ("Best,") is
    // not offered beside it, or the model writes both.
    const ownSignOff = styleGuide ? cleanOwnSignOff(params.styleSignOff) : undefined;
    const signOffRule = ownSignOff
      ? `Sign off with "${ownSignOff}" (the sender's own) on its own line after the last paragraph. One sign-off only.`
      : styleGuide ? `${profile.closing} One sign-off only, on its own line.` : profile.closing;
    // The next-steps rule is the ONLY part of STRICT RULES that legitimately differs
    // between the two INCLUDE_NEXT_STEPS branches. Every other rule — including the
    // plain-text and no-absence-statements rules below — is assembled OUTSIDE this
    // ternary so it can never be silently dropped from one branch (a prior version of
    // this file lost its entire STRICT RULES block that way).
    const nextStepsRule = INCLUDE_NEXT_STEPS
      ? '- If the notes genuinely contain no real outcomes or next steps, keep it short and honest rather than padding.'
      : '- Do NOT add a next-steps / action-items / to-do list, and do NOT add a "Next steps", "Owners & next steps" or "Action items" heading, bullet list, or closing "next steps are…" line. That block is deliberately omitted — the reader tracks those elsewhere. If one outstanding commitment is genuinely essential to the message, fold it into a sentence; never enumerate it as a labelled list.\n- If the notes genuinely contain no real outcomes, keep it short and honest rather than padding.';

    const decisions = params.summary.decisions || [];
    const actionItems = params.summary.actionItems || [];
    const deterministic = (): FollowUpDraft => ({
      type,
      ...(hasSubject ? { subject: subjectFromContent(params.summary) } : {}),
      body: withSignature(buildFollowUpBody(decisions, actionItems, params.mode), signName),
      tone,
      ...(actionItems.length ? { basedOnActionItemIds: actionItems.map(a => a.id).filter(Boolean) as string[] } : {}),
      ...(decisions.length ? { basedOnDecisionIds: decisions.map(d => d.id).filter(Boolean) as string[] } : {}),
    });

    // No content at all → deterministic empty-ish draft. Same when the caller has the
    // LLM draft switched off.
    if (params.deterministicOnly || !inputs.trim()) return deterministic();

    const systemPrompt = `You are the user's assistant, drafting the follow-up they will copy and send after a meeting run in "${params.mode || 'general'}" mode.
${typeGuidance}
${TONE_GUIDANCE[tone]}

FIRST, understand the meeting from the notes below: what was it about, what actually happened, and what genuinely needs a follow-up. Not every note deserves to be in the message — pick the few things that matter and would be embarrassing to drop.

WHAT "FOLLOWING UP" MEANS HERE:
${followUpMeaning}

AUDIENCE & VOICE:
- Addressed to: ${profile.recipient}
- Salutation: ${profile.salutation}
- Sign-off: ${signOffRule}${signName ? `
- Sender: ${signName}. Put exactly this name on its own line directly under the sign-off.` : ''}
- Register: ${profile.register}
- Cover, in order: ${structure}
${styleGuide ? `\n${styleGuide}\n` : ''}
STRICT RULES:
- Ground everything in the notes below. Do NOT invent decisions, owners, deadlines, numbers, pricing, or promises that aren't there.
- Be specific to THIS meeting — reference the actual topics, names, and outcomes from the notes, not generic filler. A reader should be able to tell exactly which meeting this was about.
- Write natural prose, not a hollow scaffold or a formatted report. It must read like a person who was in the room wrote it, in a plain-text email.
- Match the salutation and sign-off to the audience above — do NOT default to "Hi team," unless this is an internal-team message.
- NEVER emit placeholder syntax — neither bracketed placeholders ([Name]) nor curly braces ({first name} / {interviewer name}). If a name is unknown, phrase around it naturally or use "Hi there," / "Dear Hiring Team,".
- Plain text only — do NOT use any markdown formatting: no **bold**, no _italics_, no # headings, no backticks, and no "-" or "*" bullet markers. Email clients render these characters literally as visible asterisks/hashes/dashes, not as formatting, so markdown syntax would show up as clutter in the sent message. This applies to every draft, including Slack-style updates.
- Never state what was NOT discussed, decided, or covered (e.g. "no hiring signal was discussed," "no decisions were made," "nothing was mentioned about X"). If a topic is absent from the notes, simply omit it — do not narrate the gap.
- Keep it tight and copy-paste ready.
- Do not mention transcripts, AI, summaries, or that this was auto-generated.
${nextStepsRule}

${hasSubject ? `SUBJECT LINE (the "subject" key):
- Write it the way the sender would title this email by hand: 4 to 9 words, sentence case, phrased the way a person talks.
- Make it specific to THIS meeting: name the project, person, account or outcome it is about, using words from the notes.
- Say what the email is about or what happened, not just the meeting's name: do not simply repeat the meeting title.
- ${profile.subject} (That example is about a different meeting; do not reuse its words.)
- The shape to aim for, shown on other meetings (bad → good): "Vendor shortlist review decisions" → "Where we landed on the vendor shortlist"; "Follow-up: Office move kickoff" → "Plan and open questions for the office move"; "Budget sync" → "Holding the travel budget flat for Q2".
- No label in front of it: never start with "Follow-up:", "Recap:", "Re:", "Summary -" or any other word followed by a colon or dash.
- Not a pile of nouns ("Q3 renewal kickoff pricing questions"): join the words the way a sentence would, with "on", "from", "about", "for".
- No closing punctuation, no quotes, no emoji.${INCLUDE_NEXT_STEPS ? '' : `
- Do not promise "next steps" or "action items" in the subject: this email does not list them.`}` : 'No "subject" key — this draft is not an email.'}

MEETING NOTES: the context that follows.`;

    const jsonShapeHint = hasSubject
      ? `{"subject": "the subject line, written per SUBJECT LINE above", "body": "the follow-up email text"}`
      : `{"body": "the follow-up message text (no subject key)"}`;

    const result = await generateStructured<{ subject?: string; body: string }>({
      schemaName: 'FollowUpDraft',
      systemPrompt,
      jsonShapeHint,
      // The notes travel only here, never also in systemPrompt: the context is sent
      // after the system prompt on every provider (discussion #840).
      userContent: inputs,
      llmHelper: this.llmHelper,
      // Timeout only — deliberately NOT routed to purpose:'extraction'. Drafting a
      // follow-up is a writing task, not the benchmarked structured-extraction route.
      callOpts: { timeoutMs: NOTE_CALL_TIMEOUT_MS },
      validate: (raw) => {
        if (!raw || typeof raw !== 'object') return { ok: false, errors: ['not an object'], repaired: false };
        const body = typeof (raw as any).body === 'string' ? (raw as any).body.trim() : '';
        if (!body || body.length < 12) return { ok: false, errors: ['missing or too-short body'], repaired: false };
        const subject = typeof (raw as any).subject === 'string' ? (raw as any).subject.trim() : undefined;
        return { ok: true, data: { ...(subject ? { subject } : {}), body }, errors: [], repaired: false };
      },
    });

    if (!result.ok || !result.data) return deterministic();

    // Email subjects must be grounded — reject placeholder syntax and subjects that
    // share zero meaningful words with the notes. Recurring "Mentions of X, Y, and Z"
    // hallucinated subjects from small models get caught here.
    const validatedSubject = (() => {
      if (!hasSubject) return undefined;
      const raw = (result.data.subject || '').trim();
      if (!raw) return undefined;
      // Hard reject anything with placeholders (curly or square brackets around names).
      if (/[{}\[\]<>]/.test(raw)) return undefined;
      // Drop label prefixes ("Subject:", "Follow-up:", "Re:") and wrapping quotes.
      const cleaned = tidySubject(raw);
      if (!cleaned) return undefined;
      // Tokenise against the note corpus.
      const otherLetters = hasOtherLetters(cleaned);
      const subjTokens = new Set(subjectWords(cleaned, otherLetters));
      if (subjTokens.size === 0) return undefined;
      const corpus = subjectWords([
        params.summary.title || '',
        ...(params.summary.tldr || []),
        ...(params.summary.whatChanged || []),
        params.summary.overview || '',
        ...(params.summary.sections || []).flatMap(s => (s.bullets || []).map(b => b?.text || '')),
      ].join(' '), otherLetters);
      if (corpus.length === 0) {
        // No usable corpus (sparse summary) — accept the subject rather than drop it;
        // subjectFromContent has nothing better to fall back to either.
        return cleaned.slice(0, 160);
      }
      const corpusSet = new Set(corpus);
      let overlap = 0;
      for (const t of subjTokens) if (corpusSet.has(t)) overlap++;
      // Require ≥1 overlapping meaningful word. Subjects without ANY overlap with the
      // notes are hallucinated topics lists ("Mentions of X, Y, and Z"); subjects with
      // even one shared word are grounded.
      return overlap >= 1 ? cleaned.slice(0, 160) : undefined;
    })();

    return {
      type,
      ...(validatedSubject ? { subject: validatedSubject } : (hasSubject ? { subject: subjectFromContent(params.summary) } : {})),
      body: finishSignature(result.data.body.slice(0, 4000), signName, params.mode, ownSignOff),
      tone,
      ...(styleGuide ? { styled: true } : {}),
      ...(actionItems.length ? { basedOnActionItemIds: actionItems.map(a => a.id).filter(Boolean) as string[] } : {}),
      ...(decisions.length ? { basedOnDecisionIds: decisions.map(d => d.id).filter(Boolean) as string[] } : {}),
    };
  }
}

/**
 * The words a subject is checked by. ASCII words alone turned down every subject in
 * Russian or Chinese, and the mail got the meeting's title instead (2026-12-24).
 * With other letters a word counts by its first five, since endings change
 * ("договор", "договора"), and Chinese, Japanese and Korean by two characters in a row.
 */
function subjectWords(text: string, otherLetters: boolean): string[] {
  const lower = text.toLowerCase();
  if (!otherLetters) return lower.split(/\W+/).filter(w => w.length >= 4);
  const words = lower.split(/[^\p{L}\p{N}\p{M}]+/u).filter(w => w.length >= 4).map(w => w.slice(0, 5));
  const runs = lower.match(/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hangul}ー]{2,}/gu) || [];
  return [...words, ...runs.flatMap(run => Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)))];
}

// Titles that look fine but are generic filler (auto-created meetings, default
// reducers, etc.) — would yield unreadable subjects like "Follow-up: Meeting Notes".
const GENERIC_TITLES = /^(untitled|meeting notes?|new meeting|notes?)$/i;
// A subject needs at least one real character — emoji-only or symbol-only titles
// are rejected. `Array.from(t).length` counts code points, not UTF-16 units.
function isUsableTitle(t: string | undefined): t is string {
  if (!t) return false;
  const norm = t.replace(/\s+/g, ' ').trim();
  if (norm.length < 3) return false;
  if (GENERIC_TITLES.test(norm)) return false;
  const charLen = Array.from(norm).length;
  if (charLen < 3) return false;
  // Require at least one letter or digit so emoji/punctuation-only titles are rejected.
  return /[\p{L}\p{N}]/u.test(norm);
}

function truncateWithEllipsis(s: string, max: number): string {
  // Truncate at a word boundary when possible, append an ellipsis if we cut content.
  if (Array.from(s).length <= max) return s;
  const cutAt = Array.from(s).slice(0, Math.max(1, max - 1)).join('');
  const lastSpace = cutAt.lastIndexOf(' ');
  const safe = lastSpace > 16 ? cutAt.slice(0, lastSpace) : cutAt;
  return safe + '…';
}

function subjectFromContent(summary: FollowUpGenerateParams['summary']): string {
  // Prefer the meeting's own title (concrete, recognisable) over a truncated takeaway.
  // No "Follow-up:" label: the meeting's own name reads as a subject on its own.
  const title = summary.title?.replace(/\s+/g, ' ').trim();
  if (isUsableTitle(title)) {
    return truncateWithEllipsis(title, 70);
  }
  // Prefer a substantive tldr over a chopped title when both exist.
  const tldrCandidate = (summary.tldr || []).find(t => Array.from(t || '').length >= 20 && t.split(/\s+/).length >= 4);
  const fallback = tldrCandidate || summary.whatChanged?.[0] || summary.overview;
  if (fallback && fallback.trim()) {
    return truncateWithEllipsis(fallback.trim().replace(/[.!]+$/, ''), 70);
  }
  return 'Following up on our meeting';
}
