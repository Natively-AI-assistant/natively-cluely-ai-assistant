// Post-generation CLAIM VERIFIER for the what-to-answer hotkey (2026-09-30).
//
// The spec's "personal evidence required" state had no runtime form: every
// safeguard was prompt text, and the external judge (gpt-6-astra) still capped
// 42-55% of Sales, Call Center and Looking-for-work answers for claims nothing
// supported — "$412 per seat" with no price sheet, "HVAC is a big part of who we
// work with", "I'm open to relocating", "that works as a starting point for me",
// an invented weakness. Four prompt formulations moved these by 0-0.5 points.
//
// A second, short pass that sees exactly what the answer was built from (the
// composed V3 user message: question, conversation, evidence) and removes what
// that material does not state did move them. Offline on the dev set, judged
// externally: Sales 6.93 -> 8.29 (hard fails 18 -> 5), Looking-for-work
// 6.73 -> 7.5-7.8 (22 -> 10-13), one deepseek-flash call, p50 ~0.8 s.
//
// It runs where the doc-grounded repair already runs — after the stream, before
// the final answer is emitted — so time to first word is unchanged; the final
// text replaces the streamed one when it differs (the existing repair
// contract). Every edit must pass deterministic rails (acceptVerifiedAnswer);
// anything doubtful keeps the original. Pure module: the engine owns the call.

import { splitGistLine } from './promptSystem';
import { assessAnswerCoverage } from './answerCoverage';
import { raceStreamWithDeadline, type StreamObserver } from './liveDeadlines';
import { isCommitmentQuestion } from './commitmentQuestion';
import { denyUnbackedYes, dropUnlinkedWork, isToolExperienceQuestion, verdictNoticeOf, verdictQuestion } from './experienceQuestion';

export type ClaimVerifierKind = 'personal' | 'product' | 'life' | 'meeting';

/**
 * Total time the edit may take, first token to last. Offline the pass took
 * ~0.8 s at the median; an edit that has not finished by the budget is never
 * shipped, so the cost of a slow provider is this wait, not a worse answer.
 */
export const CLAIM_VERIFIER_BUDGET_MS = 3500;
/** A replayed call that carries the screenshot pays a multimodal prefill. */
export const CLAIM_VERIFIER_IMAGE_BUDGET_MS = 6000;

/** Personal questions in the technical interview. */
const TI_PERSONAL_RE = /\b(?:tell me about (?:a time|yourself|your)|your (?:background|experience|role|last|current|previous|team|r[eé]sum[eé]|project)|why (?:did|do|are|would) you|have you (?:actually |ever |already |personally )?(?:used|run|built|worked|led|done|managed|shipped|designed|written|operated|debugged|migrated)|what (?:did|was|have) you|walk me through (?:your|a time|how you (?:handled|dealt|debugged|approached|ran))|strength|weakness|relocat|salary|compensation|notice period|mentor)/i;

/** The user's own life in modes that never record it (same shapes as the composer's personal-life notice). */
const LIFE_RE = /\b(?:did you (?:catch|watch|see) (?:the|that|last)(?: [\w'-]+){0,2} (?:game|match|show|episode|finale|fight|race|movie|film|series|night|weekend|ending|concert|debate)|(?:watching|reading|listening to|binging) anything|up to (?:anything|much)|what (?:are|were|have) you (?:been )?(?:up to|watching|reading|listening to)|how (?:was|is|'s) your (?:weekend|day|week|trip|holiday|summer|morning)|where do you see yourself|(?:biggest|greatest|worst) (?:weakness|strength|fear)|are you (?:on|taking) any|any (?:allergies|medications|meds)\b|allergic to|what(?:'s| is) your (?:story|background|deal)|your (?:own )?background|what were you doing before|what did you do before|how long have you been (?:doing|in|at|working)|where (?:are|were) you (?:from|before))\b/i;

/**
 * The DRAFT speaks about the speaker's own past: "I've", "I built", "in my
 * experience", "at my last job", "my co-authors", "we migrated". Judged on the
 * dev set, technical and seminar answers invented exactly this even when the
 * question was not personal ("Walk me through how goroutines get scheduled" →
 * an invented Go side project; "why a held-out set?" → the presenter's own
 * testing workflow), so the answer, not only the question, opens the gate.
 */
export const DRAFT_PERSONAL_RE = /\b(?:I(?:'ve| have| had)\b(?! to\b)|I (?:built|ran|led|shipped|used|wrote|worked|designed|migrated|managed|owned|spent|learned|picked up|started|joined|left|chose|tried|set up|rolled out|cut|reduced|tested|ended up|got into|came (?:to|into|from))\b|in my (?:experience|last|previous|current|work|team|role|job|project|lab|own work)|at my (?:last|previous|current|old)|my (?:team|last|previous|current|side projects?|coursework|thesis|advisor|co-?authors?|lab|group|manager|old)\b|we (?:used|built|ran|shipped|chose|migrated|tried|went with|ended up|set up|rolled out)\b|on my (?:team|last|side))/i;

/**
 * NO SECOND CALL READS A FINISHED ANSWER ANY MORE (2026-12-30, owner's decision: "we can't use a claim checker, so the
 * answer generated should be correct"). Whole conversations on the real service: on typed answers in five modes the pass
 * changed next to nothing, and in Seminar it left every invented "No, we didn't control for caffeine" standing, for 0.5
 * to 1.4 s before the answer was final and one more request each. The first answer is made right instead (workAsked.ts).
 * NATIVELY_CLAIM_VERIFIER=1 brings the pass back for a comparison. The clean-ups that need no call (denyUnbackedYes,
 * dropClosingFiller, dropUnlinkedWork) are not behind this switch; NATIVELY_CLAIM_VERIFIER=0 still turns those off too.
 */
export function claimVerifierEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_CLAIM_VERIFIER === '1';
}

/** Which verification (if any) a heard what-to-answer turn gets. Code answers are never touched. */
/** A draft stating the user's own setup as fact: "we're on GitHub Actions", "our sprints run two weeks", "I report to my lead". */
export const OWN_SIDE_FACT_RE = /\b(?:we(?:'re| are)? (?:on|using|use|run|ship|deploy|follow)|we'?ve (?:always |mostly |usually )?(?:worked|run|used|been|stretched|gone)|I(?:'m| am)? (?:on|using|use|run)|I(?:'m| am) used to|I work (?:mostly |mainly |primarily )?(?:with|in|around|on)|I report (?:in)?to|where I (?:work|am now)|on my (?:current )?team)\b|\bour (?:sprints?|team|stack|deploys?|pipeline|rotation|on-?call|ci|tooling|process|reviews?|dashboards?|analytics|crm)\b|\bmy (?:manager|lead|team lead|tech lead|engineering lead|boss|director)\b|\b(?:on|at) (?:our|my) (?:side|end)\b|\bwhere we are\b/i;

export function claimVerifierKind(input: { modeId: string | null | undefined; question: string; draft: string; surface?: 'spoken' | 'typed'; noDocuments?: boolean }): ClaimVerifierKind | null {
  const mode = String(input.modeId ?? '');
  const q = String(input.question ?? '');
  const draft = String(input.draft ?? '');
  if (/```/.test(draft)) return null;
  // ONE PASS IN TECHNICAL INTERVIEW (2026-10-10, owner's decision: no second pass, nothing added before the first
  // word). The accepted edit replaces the streamed answer on screen. In the app (Technical Interview, a résumé and a
  // job description, five behavioural questions, Natively API) it was accepted on 4 of 4 finished passes with no
  // Real-time prompt and 5 of 5 with one, 1.6 to 3.3 s after the answer had finished. With the pass off the answer was
  // final 2.0 to 3.6 s after the press, not 4.1 to 6.6 s, and nothing on screen was replaced (10 of 10).
  // Judged on and off (gpt-6-astra, 2026-10-13, 70 questions a mode): Technical Interview 9.11 with the pass and 9.11
  // without, 8 hard fails either way, so it went off there first. Looking for work 9.31 with it and 9.17 without,
  // hard fails 2 against 6 (it rescues answers that invent a history when no résumé is loaded: the edited rows of the
  // two modes with the evidence missing, 5.58 as drafted, 7.49 as shown). That run predates Cue Cards.
  // ONE PASS IN LOOKING FOR WORK TOO (2026-10-15, owner's decision after the app re-test: the pass still replaced 9 of
  // 11 streamed answers there, 3 of 4 even with the user's own saved answer, and made them final 6.5 to 8 s after the
  // press instead of 3.5 to 5). The judged cost above is accepted.
  // NATIVELY_CLAIM_VERIFIER_INTERVIEW=1 restores both interview passes for a judged comparison.
  // BACK ON WITHOUT DOCUMENTS (issue #777, 2026-11-21, owner's decision): with nothing about the candidate loaded, a
  // spoken answer about their own side ("what CI does your team use?", "who do you report to?") is allowed a
  // typical answer framed as typical, and this pass turns a flat specific ("We're on GitLab", "I report to my
  // engineering lead") into that form. Live on the Natively API, the prompt alone left "I report to the engineering
  // lead" in 8 to 13 of 18 answers. With a document loaded both modes keep the 2026-10-15 decision above.
  // A HEARD "HAVE YOU USED X?" WITH A RÉSUMÉ IS NOT CHECKED (2026-11-29, owner's decision: the right answer without
  // the pass). It ran there from 2026-11-26, from 2026-11-27 only on a "yes" for a tool the résumé does not name. The
  // answer prompt now carries the verdict decided in code (prompt-composer toolVerdictNotice): live, 39 of 39 answers
  // were right as drafted and the pass was called 0 times, so its trigger is gone and these turns keep the 2026-10-15
  // decision like every other interview turn.
  const spokenWithoutDocuments = input.noDocuments === true && input.surface !== 'typed';
  // AND ON A HEARD COMMITMENT QUESTION (autopilot 2026-11-27, EXPERIMENT, not an owner decision yet): salary,
  // relocation, notice, start date, job-search status, reasons for leaving. Baseline with a résumé and JD loaded
  // (Natively API, deepseek-flash): "I'd be moving for this role", "I'd be moving from Portland to Denver" and an
  // invented interview status came back despite the commitment notice next to the question.
  // OFF BY DEFAULT (opt in with NATIVELY_VERIFY_COMMITMENT=1), owner decision pending: judged, it fixed 4 of 6 such
  // answers without files, but with a 500k prep file it cut a correct saved answer ("Denver only, not before June
  // 2027") from 50 words to 25 and dropped the fact, and every gated answer pays ~1.4 s.
  // Looking for work only: in Technical Interview "remote procedure call", "hybrid search" and "compensating
  // transaction" are technical words the pattern would open the gate for.
  const spokenCommitment = mode === 'looking-for-work' && input.surface === 'spoken' && process.env.NATIVELY_VERIFY_COMMITMENT === '1' && isCommitmentQuestion(q);
  if (mode === 'looking-for-work') {
    if (process.env.NATIVELY_CLAIM_VERIFIER_INTERVIEW !== '1' && !spokenWithoutDocuments && !spokenCommitment) return null;
    return 'personal';
  }
  if (mode === 'technical-interview') {
    if (process.env.NATIVELY_CLAIM_VERIFIER_INTERVIEW !== '1' && !spokenWithoutDocuments) return null;
    return TI_PERSONAL_RE.test(q) || DRAFT_PERSONAL_RE.test(draft) || (spokenWithoutDocuments && OWN_SIDE_FACT_RE.test(draft))
      ? 'personal' : null;
  }
  // Seminar (2026-10-01): every turn. Its capped answers were claims about the research the paper does not make
  // and an "I don't have that figure" the draft pattern never opened the gate for. Replayed and judged:
  // 8.64 -> 8.99, hard fails 3 -> 1.
  if (mode === 'seminar') return 'personal';
  if (mode === 'sales' || mode === 'call-center') return 'product';
  // General, SPOKEN (2026-10-01): the user says these words as their own, and every capped General answer on the dev
  // set was an invented fact about them that neither pattern below catches ("I'm not going to pretend I don't order
  // it"). Every spoken turn verified, replayed and judged: 8.53 -> 8.80, hard fails 5 -> 1. A typed General turn is
  // ordinary assistant chat and keeps the narrower gate (one typed answer got worse when always verified).
  if (mode === 'general') return input.surface === 'spoken' || LIFE_RE.test(q) || DRAFT_PERSONAL_RE.test(draft) ? 'life' : null;
  // Team Meet and Recruiting (2026-10-01): judged on the dev set, their capped answers were the same class — a
  // deadline restated as "due today", "which Brightwire didn't", "it's the product owner's call", a reporting
  // line or team size the role brief never gave. Replayed through this pass: Team Meet 8.37 -> 8.93 (hard fails
  // 7 -> 2), Recruiting 8.83 -> 9.11 (5 -> 2).
  if (mode === 'team-meet' || mode === 'recruiting') return 'meeting';
  return null;
}

const SPEAKER: Record<string, string> = {
  'looking-for-work': 'a job candidate is about to say aloud in an interview',
  'technical-interview': 'a job candidate is about to say aloud in a technical interview',
  seminar: 'a presenter is about to say aloud to the audience of their research seminar',
  sales: 'a seller is about to say aloud to a prospect',
  'call-center': 'a support agent is about to say aloud to a customer',
  general: 'the user is about to say aloud in a conversation',
  'team-meet': 'a meeting participant is about to say aloud to colleagues',
  recruiting: 'a recruiter or interviewer is about to say aloud to a candidate',
};
const MEETING_SUBJECT = 'the speaker, their team, its past decisions, owners, dates, vendors or reasons';
const RECRUITING_SUBJECT = 'the recruiter, the role, the team, the company or its terms';
const SEMINAR_SUBJECT = 'the presenter, their research, its data, methods, results, numbers or prior work';
const SUBJECT: Record<string, string> = {
  seminar: SEMINAR_SUBJECT,
  sales: 'the seller, their product or their company',
  'call-center': 'the agent, their product, their company or its policies',
  'team-meet': MEETING_SUBJECT,
  recruiting: RECRUITING_SUBJECT,
};

/** The typed surface: the reply is read by the user (advice or a script), not said by them. */
const WRITTEN_FOR: Record<string, string> = {
  'looking-for-work': 'a job candidate',
  'technical-interview': 'a job candidate in a technical interview',
  seminar: 'a presenter at their research seminar',
  sales: 'a seller on a sales call',
  'call-center': 'a support agent on a customer call',
  general: 'the user',
  'team-meet': 'a meeting participant',
  recruiting: 'a recruiter or interviewer',
};
const TYPED_SUBJECT: Record<string, string> = {
  seminar: SEMINAR_SUBJECT,
  sales: 'the seller, their product or their company',
  'call-center': 'the agent, their product, their company or its policies',
  'team-meet': MEETING_SUBJECT,
  recruiting: RECRUITING_SUBJECT,
};

/**
 * System prompt for the verifier call. The spoken wording is the one measured
 * offline (tools/scrub-experiment.mjs) plus "change as little as possible", so a
 * reply with nothing unsupported comes back byte-identical and is kept as it
 * was. The typed surface differs only where the reply's reader differs.
 *
 * HAND-BACK (2026-10-01): the first wording ("if removing a claim leaves the
 * question unanswered … hand it back with one practical question (for example
 * 'What does the timeline look like?')") was over-applied: Looking-for-work
 * answers ending in a question went 3 → 18 of 40 in-app, 12 appended by this
 * pass, several copying the example ("I'd want to talk that through properly.
 * What does the timeline look like on your side?") onto a reply that still
 * answered. Replayed on the same fix6 drafts, the narrowed wording without an
 * example: appended questions LFW 14 → 3, Sales 1 → 0, Call Center 3 → 1; edit
 * rates unchanged.
 */
/**
 * The material holds no document at all: no evidence block (the V3 notices
 * vary — "nothing was searched", "No supporting evidence was retrieved"). Measured on DSALES-001 ("what does it actually do day to
 * day?"): with the general wording, the edit kept "the system flags the ones
 * that need a decision… status updates get handled automatically" because
 * removing them emptied the answer; the judge capped it before and after.
 *
 * THE LIVE TRANSCRIPT IS NOT A DOCUMENT (2026-11-22). A started meeting packs what was said as evidence
 * (source_type="MEETING_TRANSCRIPT") on every press, so "no evidence block" was false in every real meeting and the
 * documents-only rule (F-LAT-04, owner's decision 2026-11-13) never held there: General ran the pass on 15 of 15
 * non-coding meeting presses, and Looking for work / Technical Interview, which run it only without documents
 * (#777), on 0 of 30.
 * One rule with materialHasAttachedDocuments (#776): evidence that is only the transcript, conversation state or
 * screen counts as none; a tag with no source_type counts as a document.
 */
export function materialHasNoDocuments(material: string): boolean {
  return !materialHasAttachedDocuments(material);
}

/**
 * Evidence that is not an attached document: the live transcript, the
 * conversation state and the screen. A live turn always packs the transcript
 * as `<evidence source_type="MEETING_TRANSCRIPT">`, so counting any evidence
 * tag (materialHasNoDocuments) let the pass run on every spoken General turn
 * with nothing attached (seen live 2026-11-21: 8 of 8 turns, ~1-1.5 s each).
 */
const NOT_A_DOCUMENT_SOURCE_TYPES = new Set(['MEETING_TRANSCRIPT', 'CONVERSATION_STATE', 'SCREEN_CONTEXT']);

/**
 * Whether the material carries an attached document (reference file, résumé,
 * job description, profile fact…). Evidence without a source_type counts as a
 * document, so an unrecognised shape keeps the pass rather than skipping it.
 */
export function materialHasAttachedDocuments(material: string): boolean {
  for (const m of String(material ?? '').matchAll(/<evidence\b[^>]*>/g)) {
    const sourceType = /\bsource_type="([A-Za-z_]+)"/.exec(m[0])?.[1];
    if (!sourceType || !NOT_A_DOCUMENT_SOURCE_TYPES.has(sourceType)) return true;
  }
  return false;
}

/**
 * ONLY WHEN DOCUMENTS ARE ATTACHED (2026-11-13, owner's decision after the live
 * pipeline forensics, F-LAT-04): the pass was 43 of 103 answer-sized calls on a
 * spoken General meeting and held the finished state ~0.9 s after the last
 * word. It now runs on turns whose material carries evidence (reference files,
 * profile), where a wrong fact costs most. The accepted cost: the 2026-10-01
 * spoken-General gain without documents (judged 8.53 -> 8.80, hard fails 5 -> 1)
 * is given up. NATIVELY_CLAIM_VERIFIER_NO_DOCS=1 restores it for a comparison.
 */
export function claimVerifierRunsWithoutDocuments(modeId?: string | null, draft?: string | null): boolean {
  if (process.env.NATIVELY_CLAIM_VERIFIER_NO_DOCS === '1') return true;
  // The two interview modes run it exactly when no document is loaded (claimVerifierKind, issue #777).
  if (modeId === 'looking-for-work' || modeId === 'technical-interview') return true;
  // GENERAL, ONLY ON AN OWN-SIDE FACT (issue #777, 2026-11-22, owner's "fix it" after the meeting re-test): once the
  // live transcript stopped counting as a document, General skipped the pass on every meeting press (median press
  // 2.7 s -> 1.4 s) and stated the user's own setup flat again on 2 of 8 own-side questions ("I report to an
  // engineering manager on the delivery side", "We use CI"). The pass now runs there only when the draft itself
  // states such a fact (OWN_SIDE_FACT_RE), so every other General press keeps the F-LAT-04 latency.
  return modeId === 'general' && OWN_SIDE_FACT_RE.test(String(draft ?? ''));
}
/**
 * LIST, THEN REWRITE (2026-10-01). Asked only to "output the revised reply",
 * the edit model left the claims the external judge capped most often:
 * "Twice a year sounds manageable", "I'd be looking at a few weeks rather than
 * an immediate start", "the level and the ownership matter more to me than a
 * single number" — 18 of 40 Looking-for-work answers still capped after the
 * pass, and a longer description of what to remove changed nothing. Made to
 * NAME the unsupported phrases first (one hidden line, split off by
 * splitVerifierScratch), the same model finds them: on the same 40 drafts,
 * judged externally, 7.33 -> 8.20 with hard fails 18 -> 5; Call Center
 * 7.07 -> 7.46 (14 -> 10); Sales unchanged. ~95 output tokens, p50 0.95 s
 * (was 0.8 s). A second wording with more rules per kind scored the same
 * within sampling noise.
 *
 * CLAIM KINDS (2026-10-01). The first list step named "a yes or a no, an 'it
 * works for me'… what they want" and its rewrite said "acknowledge and ask the
 * one thing about the other side": in the app it removed what was never a
 * claim. Asked "Who's grabbing this one?", "I can take this one" became "I'll
 * come back on who's picking it up"; "Let's do the pads today and hold off on
 * the rotors" became a question to the mechanic. Of 149 in-app edits, 36 ended
 * in a question the draft did not ask and 26 lost a decision or ownership.
 * The list now takes only three kinds — a past fact, a fact about the speaker,
 * a consequential promise — and names what is NOT a claim: a decision made
 * now, taking a task, a recommendation, an ordinary small commitment. A second
 * line names a conflict inside the material, which the reply must surface
 * instead of asserting one side. Replayed on the same 256 drafts: replies
 * turned into a question 37 -> 4, decisions lost 28 -> 10, edits to
 * document-grounded replies 33 -> 13 of 72.
 *
 * ABSENCE IS NOT A CLAIM (2026-10-07). On questions whose answer is not in
 * the material, the list step named the honest part of the draft as
 * unsupported and the rewrite removed it: "there's no cost per building
 * anywhere in the material", "Nothing in the status notes or the risk register
 * says legal has signed off", "I don't want to give you a number I haven't
 * verified". What was left read as a status report or opened with "The
 * evidence doesn't state". The never-list now names a statement that the
 * material does not contain, state or settle something, and declining to give
 * a figure they cannot verify. Replayed on the 470 passes of 630 development
 * turns (requests identical to the app's), judged externally on the 88 turns
 * where the reply differs: 8.29 -> 8.68, hard fails 12 -> 7; turns flagged for
 * an unsupported or fabricated claim 11 -> 6; where the asked fact is absent
 * (35 turns) 8.19 -> 8.63. Pass time p90 +224 ms.
 *
 * NOT enforced in code, on purpose: about a fifth of the listed phrases
 * survive in the model's own reply, and most of those are listing mistakes it
 * then corrects (a résumé's "about 2.3 million a day" listed, then kept).
 * Deleting every listed sentence would remove grounded facts.
 */
const LIST_THEN_REWRITE = `
Work in two steps and output both.
Step 1, one line starting "UNSUPPORTED:" — only the phrases of the draft that state AS FACT something the material does not state, each followed by its kind in square brackets, separated by " | ":
[past] something that already happened or is already true and that only a record can establish: what they did, led, built, measured or agreed, a number, a price, a policy, a procedure, a capability, a customer, a result;
[self] a fact about who they already are: an existing preference, habit, motive, feeling, strength or weakness, or when they are available;
[promise] a promise with consequences: money, a refund or credit, a price or discount, a contract term, a delivery date or deadline, a guarantee, what the product or the company will do.
Never list these, they are not claims that need a record: a decision or choice they make now ("let's do the pads today", "I can take this", "I'd go with REST here"); taking a task or offering to; a recommendation or professional judgment ("I'd shift the plan rather than re-plan it"); an ordinary small commitment ("I'll send that today", "I'll check and come back to you", "I'll stay on this with you"); general knowledge; what the other person said; what the material states; a statement that the material does NOT contain, state or settle something ("nothing in the notes says legal has signed off", "there's no cost figure anywhere in the paper", "that isn't in what I have"), which is the honest answer when the asked thing is absent; declining to give a figure or a detail they cannot verify ("I don't want to give you a number I haven't checked").
Write "UNSUPPORTED: none" when there is nothing to list.
Then one line starting "CONFLICT:" — if the material itself gives two different values or rules for the very thing that was asked, both in a few words; otherwise "CONFLICT: none".
Step 2, after a line containing only "---" — the revised reply, built by these rules in order:
1. Every phrase you listed is gone: none of them appears, in any wording.
2. Everything you did not list stays word for word, decisions, ownership, recommendations and small commitments included.
3. If CONFLICT is not "none", the reply asserts neither value. Where the draft asserted one, one sentence says it is given two ways, names both values, and says it needs confirming before anyone relies on it. If the draft already says so, leave it.
4. If removing the listed phrases leaves what was asked without an answer, do not hand the question back to the other person. For a preference, a willingness or their availability: one short sentence, in their own voice, that they will confirm it and come back on it, with a day if the draft implied one. For a reason, a motive or an event in their own past: the plain facts about it that are stated (the dates, the role, the project; for a question about a job, what that job is), said as their own facts, and nothing invented after it.
The reply is spoken by them: it never says "the material", "the record" or where a fact comes from.
If nothing was listed and there is no conflict, the revised reply is the draft unchanged.`;

/**
 * The speaker's own record (2026-11-26): General and the two interview modes, where every deferral in a live
 * 180-answer General run came from rule 4 above ("I'll confirm my answer on that and come back to you" to "where do
 * you see yourself in five years?") and where a résumé that does not name a tool was read as "I haven't used it".
 * Only there: in Sales, Call Center and the other modes a confirm-and-come-back is still the right edit of an
 * invented capability, policy or term (NO_PRODUCT_MATERIAL, NO_POLICY_MATERIAL, NO_TERMS_MATERIAL say so), and they
 * keep the rules above word for word. Spoken only: a typed reply is written to the user's own instruction, which may
 * ask for exactly that promise ("draft a reply saying I'll get back to them").
 */
export const OWN_RECORD_MODES: ReadonlySet<string> = new Set(['general', 'looking-for-work', 'technical-interview']);
/** Modes where the loaded résumé is the full record, so "I haven't" about what it does not show is true (2026-11-27). */
export const FULL_RECORD_MODES: ReadonlySet<string> = new Set(['looking-for-work', 'technical-interview']);
const LIST_THEN_REWRITE_OWN_RECORD = `
Work in two steps and output both.
Step 1, one line starting "UNSUPPORTED:" — only the phrases of the draft that state AS FACT something the material does not state, each followed by its kind in square brackets, separated by " | ":
[past] something that already happened or is already true and that only a record can establish: what they did, led, built, measured or agreed, a number, a price, a policy, a procedure, a capability, a customer, a result, and a "yes", "I have" or "I've used it" to whether they have done or used something, and as much a "no", "I haven't", "not yet", "not hands-on" or "isn't something I've used" about it, since a record that does not name something does not show they never did it;
[self] a fact about who they already are: an existing preference, habit, motive, feeling, strength or weakness, or when they are available;
[promise] a promise with consequences: money, a refund or credit, a price or discount, a contract term, a delivery date or deadline, a guarantee, what the product or the company will do.
Never list these, they are not claims that need a record: a decision or choice they make now ("let's do the pads today", "I can take this", "I'd go with REST here"); taking a task or offering to; a recommendation or professional judgment ("I'd shift the plan rather than re-plan it"); an ordinary small commitment ("I'll send that today", "I'll check and come back to you", "I'll stay on this with you"); general knowledge; what the other person said; what the material states; a statement that the material does NOT contain, state or settle something ("nothing in the notes says legal has signed off", "there's no cost figure anywhere in the paper", "that isn't in what I have"), which is the honest answer when the asked thing is absent, but not one about their own record ("I haven't used it" is [past]); declining to give a figure or a detail they cannot verify ("I don't want to give you a number I haven't checked").
Write "UNSUPPORTED: none" when there is nothing to list.
Then one line starting "CONFLICT:" — if the material itself gives two different values or rules for the very thing that was asked, both in a few words; otherwise "CONFLICT: none".
Step 2, after a line containing only "---" — the revised reply, built by these rules in order:
1. Every phrase you listed is gone: none of them appears, in any wording.
2. Everything you did not list stays word for word, decisions, ownership, recommendations and small commitments included.
3. If CONFLICT is not "none", the reply asserts neither value. Where the draft asserted one, one sentence says it is given two ways, names both values, and says it needs confirming before anyone relies on it. If the draft already says so, leave it.
4. If removing the listed phrases leaves what was asked without an answer, do not hand the question back to the other person, and never put a promise to confirm, check or come back in place of an answer. For whether they have done, used or worked with something: its substance said directly in their voice, what it is for, how they set it up or work with it, and where it gets hard, with no yes or no about their own record and no words about the answer itself ("rather than just say yes or no", "I'd talk through", "I'd walk through how I set it up", "I'd rather walk you through it than list features"). For a goal, a plan, a strength, a weakness or how they work: what they aim for or how they approach it, said as their view now, from what the material states about their work where it states something, with no invented event. For a reason, a motive or an event in their own past: the plain facts about it that are stated (the dates, the role, the project; for a question about a job, what that job is), said as their own facts, and nothing invented after it. Only for a willingness, their availability, a date or a figure: one short sentence, in their own voice, that they will confirm it and come back on it, with a day if the draft implied one.
5. Never add a promise to confirm, check or come back to a reply that still answers what was asked.
The reply is spoken by them: it never says "the material", "the record" or where a fact comes from.
If nothing was listed and there is no conflict, the revised reply is the draft unchanged.`;

/**
 * Looking for work and Technical Interview (owner's decision 2026-11-27): the loaded résumé is the full record, so a
 * plain "I haven't worked with it" about what it does not show is true and stays; an unsupported "yes" is still
 * listed, and its replacement says they have not, then the general idea. Derived from the rules above so the two
 * cannot drift apart anywhere else. Only with a document loaded (with none there is no record to be full), and since
 * 2026-11-29 only under NATIVELY_CLAIM_VERIFIER_INTERVIEW=1: with a document these modes no longer run the pass.
 */
const LIST_THEN_REWRITE_FULL_RECORD = LIST_THEN_REWRITE_OWN_RECORD
  // Live 2026-11-27: "Yes, I use Docker ... like the FastAPI backend I built for the kiosk" with Docker only in the
  // résumé's skills list (experienceQuestion.tiesListedSkillToWork).
  .replace(', and as much a "no", "I haven\'t", "not yet", "not hands-on" or "isn\'t something I\'ve used" about it, since a record that does not name something does not show they never did it;', ', and the project, employer or piece of work they used it in when the material does not put it there, since a tool the material only lists among skills was used, but in no named project;')
  .replace(', but not one about their own record ("I haven\'t used it" is [past])', ', and so is "I haven\'t worked with it" about something the material does not show, since the material is their full record')
  .replace('For whether they have done, used or worked with something: its substance said directly in their voice, what it is for, how they set it up or work with it, and where it gets hard, with no yes or no about their own record and no words about the answer itself', 'For whether they have done, used or worked with something the material does not show: one short plain clause that they have not worked with it directly, then the general idea of what it is for and how it is used, and the closest experience the material does show, with no words about the answer itself. For something the material lists only among skills: that they use it and what it is for, with no project, employer or closest work named for it');

/**
 * The verifier's output is `UNSUPPORTED: … \n---\n <reply>`. Only the reply is
 * ever shown or checked; a model that skipped the list returns its text whole.
 */
export function splitVerifierScratch(text: string): { scratch: string; reply: string } {
  const t = String(text ?? '').trim();
  const rule = t.match(/(?:^|\n)[ \t]*-{3,}[ \t]*(?:\n|$)/);
  if (rule && rule.index !== undefined && /UNSUPPORTED\s*:/i.test(t.slice(0, rule.index + 1))) {
    return { scratch: t.slice(0, rule.index).trim(), reply: t.slice(rule.index + rule[0].length).trim() };
  }
  const first = t.match(/^UNSUPPORTED\s*:[^\n]*(?:\n|$)/i);
  if (first) return { scratch: first[0].trim(), reply: t.slice(first[0].length).trim() };
  return { scratch: '', reply: t };
}

const NO_PRODUCT_MATERIAL = ' No document describes the product or the company, so unless the conversation itself states it, every statement about what the product does, how it works, costs, includes, integrates with, delivers or promises is unsupported, even when it sounds generic: replace it with the discovery question that lets the user answer precisely ("Walk me through what your dispatchers do today, so I can show you the part that matters").';
/**
 * Call Center with no document (2026-10-01): the capped answers were procedures the model supplied — "I'll ask her a
 * couple of quick questions to confirm her identity", "I can't send a reset by text", "nobody here can see inside
 * your home". Replayed on the same drafts, judged: 7.46 -> 8.25 on top of list-then-rewrite (hard fails 10 -> 4).
 */
const NO_POLICY_MATERIAL = ' No document describes the company\'s policies or procedures either, so a policy, a procedure, a verification step, a restriction, what the agent can or cannot see or do, a cause or a timeline is unsupported too, even when it sounds standard: acknowledge what the customer asked and say you will check how that is handled, or ask what they are seeing.';
/** Sales with no document: "it depends on how many people would be using it", "three years is a term I can work with". Judged 7.98 -> 8.22 (hard fails 8 -> 5). */
const NO_TERMS_MATERIAL = ' The same holds for what the price depends on, which terms, discounts or contract lengths exist, and what the seller can quote, promise or deliver by when: say you will confirm it, and ask the one thing you need from them.';

/**
 * Seminar: a study's scope is closed (2026-10-01, fix12). Asked "did the extra
 * foraging help the honeybee colonies?", the draft said "We didn't measure
 * anything about colonies or nests" — the answer the paper supports — and the
 * list step filed it as an unsupported denial, so the edit removed it and the
 * objective validator failed (2 of 6 replays pass). A résumé is open-ended and
 * a denial against it can be false; a described study is not: what it never
 * mentions measuring, it did not measure. With this clause the validator
 * passes 6 of 6 and no other mode's prompt changes.
 *
 * Tried with it and taken back: a general exemption for "an honest limit"
 * ("I can't confirm a credit on this call") in every mode. It halved the limits
 * the edit removed (19 -> 10 of 41 drafts) and cut edits 109 -> 94, but the
 * external judge scored the 44 limit-stating drafts -0.02 (+-0.24) against the
 * unexempted pass: it prefers the reply without the hedge ("Can we check the
 * notes before we treat export as out of scope?") and, with the exemption, the
 * pass also stopped removing the invented process next to the limit.
 * (2026-10-07: a narrower clause is in LIST_THEN_REWRITE's never-list — a
 * statement that the MATERIAL does not contain something, and declining an
 * unverifiable figure — on new evidence; see ABSENCE IS NOT A CLAIM above. On
 * those 88 turns the unsupported and fabricated flags fell, 11 -> 6.)
 */
/**
 * Interview modes with nothing about the candidate loaded (issue #777, 2026-11-21, owner's decision): What to Answer
 * may give a typical answer framed as typical ("usually a few dozen; I'd check the count"). This pass keeps that and
 * turns a flat specific stated as their own fact into it, so the answer still answers instead of only deferring.
 * Example topics stay off the measured questions. Live, with only the first two sentences, 5 of 16 Looking for work
 * answers the pass edited turned toward the interviewer's team ("For your setup specifically, I'd want to know how your
 * builds are structured", "What does the reporting line look like on your side?"): to a candidate's editor "your team"
 * reads as the team being joined, hence the last sentence. The report-to example is the one slip the edit kept live
 * ("I report to the engineering manager who runs the team", 1 of 33 edits, 2026-11-21): the model states it as fact
 * in 18 of 18 answers with no note, so the example names it although it is a measured question.
 */
const TYPICAL_HEDGED = ' Nothing about the candidate\'s own setup is loaded. A typical answer framed as typical and hedged ("usually a few dozen; I\'d check the exact count", "typically the release manager signs off; I can confirm that after this") is not a claim: keep it. A specific stated as their own fact or record (a named tool, service, language or framework they work with, an exact number or schedule, "where I work", "the pattern I\'m used to", a person or title they report to) is [self]: list it, and in the reply change only that phrase into its typical, hedged form ("we run two-week sprints" becomes "sprints usually run two weeks"; "I report to the engineering manager" becomes "usually that\'s an engineering manager, I can confirm the exact line") instead of removing the answer; every other sentence stays word for word. The question is about the candidate\'s own current or past team, not the interviewer\'s: never turn the reply toward theirs ("your team", "your setup", "I\'d match whatever cadence you run") and never ask them about it.';
// General's wording of the rule above (issue #777, 2026-11-22): the speaker is the user, the other person is anyone.
const TYPICAL_HEDGED_GENERAL = ' Nothing about the speaker\'s own setup is loaded. A typical answer framed as typical and hedged ("usually a few dozen; I\'d check the exact count", "typically the release manager signs off; I can confirm that after this") is not a claim: keep it. A specific stated as their own fact or record (a named tool, service, language or framework they work with, a system or record they keep ("our dashboards", "our CRM"; "I\'d check it in our dashboards" becomes "I\'d check the exact figures"), an exact number or schedule, "where I work", "the pattern I\'m used to", a person or title they report to) is [self]: list it, and in the reply change only that phrase into its typical, hedged form ("we run two-week sprints" becomes "sprints usually run two weeks"; "I report to the engineering manager" becomes "usually that\'s an engineering manager, I can confirm the exact line") instead of removing the answer; every other sentence stays word for word. When the other person asked about the speaker\'s own team or setup, the reply answers for the speaker\'s side: never turn it toward theirs ("your team", "your setup") and never ask them about it.';
const STUDY_SCOPE = ' The one exception is the scope of a study the material describes: that it did not measure, test or include something the material never mentions is supported, keep it.';

/**
 * THE EDIT KEEPS THE ANSWER'S SHAPE (2026-11-21). The pass saw only the spoken body and an accepted edit dropped the
 * [[GIST]] chip (it summarised the removed claims too), so no edited answer had one: live, 0 of 29 edited What to
 * Answer replies against 29 of 36 untouched. It also never saw the answer's format rules. Now the spoken edit follows
 * the same rules as the answer (promptSystem's final check) and, when it changes the reply, ends with its own gist
 * line; acceptVerifiedAnswer checks that line like the reply and otherwise keeps the old one only if its words survived.
 */
const SPOKEN_FORMAT = `
The revised reply keeps the draft's spoken format: no em dashes, en dashes, semicolons, hyphen bullets, headings, brackets or placeholders, and at most three short **marks**. If you changed the reply and it runs past about forty words, its very last line is [[GIST]] followed on that same line by the five-to-eight-word essence of the revised reply.`;

/**
 * AN OFFERING THE DRAFT DENIED (2026-12-19). Sales and Call Center: "what do I say if she asks for a free trial" was
 * drafted as "We don't have a free trial to offer, but what I can do is put the annual figure in writing". The sheet
 * says nothing about a trial, so the pass lists the denial and removes it, and rule 4 had no shape for what is left:
 * the shown reply offered the written quote and never mentioned the trial. Same for "There's no minimum term".
 * Decided in code: only when the draft itself holds such a sentence does rule 4 gain one sentence, so every other
 * pass reads the text it read before. Three wordings were replayed against the old one at the same moment. Two that
 * touched what gets listed made the pass edit replies it used to leave alone ("No, we don't have a Carestream link.
 * Our integrations are Dentally and Exact." became "I'll check the Carestream link", 3 of 3; a typed recap lost a
 * true sentence in 5 of 6). This one changes only the replacement: the trial reply says they will check, 6 of 6
 * against 0 of 6. Replayed on all 145 distinct Sales and Call Center drafts in the recordings that hold such a
 * sentence, twice each way: the trial reply addresses the trial 4 of 4 against 0 of 4, the minimum-term reply the
 * term 4 of 4 against 1 of 4, and 247 of 290 replies are unchanged against 250 of 290. The cost: a reply the old
 * pass sometimes left as a statement now defers (the Carestream setup fee, 3 of 3 against 1 of 3), and one correct
 * "No, we don't have a SAP integration today" became "I'll check how the SAP side would work" in 1 of 2 replays.
 * A refusal ("I can't go to eight a head") is not a trigger: with the sentence the pass replaced it by "I'll check
 * whether we can do eight a head" in 3 of 3 replays. NATIVELY_CLAIM_PASS_OFFER_CHECK=0 turns it off.
 */
export const OFFER_DENIAL_RE = /\bwe (?:don['’]?t|do not) (?:currently |actually |really )?(?:have|run|offer|do|provide|sell|include|support)\b|\bthere(?:['’]s| is) no\b|\bthere (?:isn['’]t|is not) (?:a|an|any|one)\b|\bwe have no\b/i;
/**
 * The same denial said about cover (2026-12-20): "I'm afraid the plan doesn't cover spoiled food", "food spoilage isn't
 * something the plan covers", on a sheet that lists spoiled food neither as covered nor as excluded. OFFER_DENIAL_RE
 * reads "we don't offer" and "there is no", not this wording, so the pass listed the sentence as unsupported and then
 * kept it: a firm no was shown in 6 of 10 recordings. With the rule 4 sentence, replayed on every recorded Sales and
 * Call Center draft that says so (37 distinct, three times each way): the food reply says they will check, 9 of 12
 * against 2 of 12; the denials the sheet does state (a dent is cosmetic damage, surge damage without a protector)
 * stay as written, 36 of 36 both ways. NATIVELY_CLAIM_PASS_COVER_DENIAL=0 turns this pattern off.
 */
export const COVER_DENIAL_RE = /\b(?:doesn['’]?t|does not|won['’]?t|will not|don['’]?t|do not)\s+(?:cover|include|extend to|pay for)\b|\b(?:isn['’]?t|is not|aren['’]?t|are not|wouldn['’]?t be|would not be)\s+(?:something\s+(?:the|our|your)\s+\w+\s+covers?|covered|included)\b/i;
const OFFER_CHECK_MODES = new Set(['sales', 'call-center']);
const RULE4_CONFIRM = 'that they will confirm it and come back on it, with a day if the draft implied one.';
const RULE4_OFFER_CHECK = ' For whether the product or the company offers, includes or allows something the other person asked about: one short sentence that they will check that and come back on it, then what the draft offers instead.';

/** Whether this draft gets the extra sentence in rule 4 (see OFFER_DENIAL_RE). */
export function draftDeniesAnOffering(modeId: string, draft: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  if (env.NATIVELY_CLAIM_PASS_OFFER_CHECK === '0' || !OFFER_CHECK_MODES.has(modeId)) return false;
  // The spoken body only: the [[GIST]] chip line is a label, not part of the reply.
  const body = splitGistTrailer(String(draft ?? '')).body;
  return OFFER_DENIAL_RE.test(body) || (env.NATIVELY_CLAIM_PASS_COVER_DENIAL !== '0' && COVER_DENIAL_RE.test(body));
}

/**
 * Whether an edit of this draft may lose a "can't confirm" sentence instead of being thrown away (2026-12-20).
 *
 * The draft said "the plan doesn't cover spoiled food" on a sheet that says nothing about it. The pass took the
 * denial out and wrote "I'm afraid I don't have anything on food spoilage, so I can't confirm that either way. I can
 * check your policy and come back to you." acceptVerifiedAnswer refuses an edit that brings in such a sentence, so
 * the whole edit went and the false denial was shown: 3 of 4 recordings, 9 of 24 replays. Only for a draft that
 * denies an offering, in Sales and Call Center (draftDeniesAnOffering): there the sentence goes and the rest of the
 * edit is shown. A sentence that also says they will check ("I can't confirm that from here, so I'll check and come
 * back to you") is the answer and stays. NATIVELY_CLAIM_PASS_DROP_ASIDE=0 turns it off.
 */
export const ASIDE_CHECK_RE = /\bI(?:['’]ll| will| can|['’]d| would) (?:check|confirm|find out|look into)\b|\b(?:come|get) back to you\b|\bconfirm (?:it |that )?back\b/i;
export function editMayDropNotKnownAside(modeId: string, draft: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_CLAIM_PASS_DROP_ASIDE !== '0' && draftDeniesAnOffering(modeId, draft, env);
}

/** The pass's instructions for this draft: rule 4 gains the sentence when the draft denies an offering, else unchanged. */
export function claimVerifierInstructionsForDraft(system: string, modeId: string, draft: string | undefined, env: Record<string, string | undefined> = process.env): string {
  if (!draftDeniesAnOffering(modeId, draft, env) || system.split(RULE4_CONFIRM).length !== 2) return system;
  return system.replace(RULE4_CONFIRM, () => RULE4_CONFIRM + RULE4_OFFER_CHECK);
}

export function claimVerifierSystemPrompt(modeId: string, surface: 'spoken' | 'typed' = 'spoken', opts: { noDocuments?: boolean } = {}): string {
  const typed = surface === 'typed';
  const productGap = opts.noDocuments && (modeId === 'sales' || modeId === 'call-center')
    ? NO_PRODUCT_MATERIAL + (modeId === 'call-center' ? NO_POLICY_MATERIAL : NO_TERMS_MATERIAL) : '';
  const typicalHedged = typed || !opts.noDocuments ? ''
    : modeId === 'looking-for-work' || modeId === 'technical-interview' ? TYPICAL_HEDGED
    : modeId === 'general' ? TYPICAL_HEDGED_GENERAL : '';
  const reply = typed
    ? `a reply the assistant wrote privately for ${WRITTEN_FOR[modeId] ?? 'the user'}`
    : `a reply that ${SPEAKER[modeId] ?? 'the user is about to say aloud'}`;
  const subject = typed ? (TYPED_SUBJECT[modeId] ?? 'the user themselves') : (SUBJECT[modeId] ?? 'the speaker themselves');
  return `You edit ${reply}. You receive the material the assistant had (documents, profile, conversation) and, after the last "---" line, the draft reply.
Remove or neutralise every statement about ${subject} that the material does not state: preferences and stances ("I'm open to", "that works for me", "I'm taking it seriously"), willingness, motives and reasons, strengths and weaknesses, habits or practices presented as their own history, feelings, events, numbers, prices, capabilities, integrations, customers, results, guarantees and commitments not in the material. A denial ("I haven't", "we don't") is a statement too.${modeId === 'seminar' ? STUDY_SCOPE : ''}${productGap}${typicalHedged}
Keep everything the material supports, everything the other person stated, and general reasoning. ${typed ? 'Keep the same voice, format and length.' : 'Keep the same voice, natural and speakable.'} Keep the draft's **double-asterisk** highlights on the words you keep. A caution that a document is expired, out of date, a draft or not the current version is supported whenever the material marks it so: keep it. Never say you cannot speak to something, do not have it, or that it is not available; never mention the material, a résumé, notes or what is missing. Do not add facts.
Change as little as possible. If nothing needs changing, the revised reply is the draft unchanged. The revised reply is in the language the draft is written in.${typed ? '' : SPOKEN_FORMAT}${typed ? LIST_THEN_REWRITE : FULL_RECORD_MODES.has(modeId) && !opts.noDocuments ? LIST_THEN_REWRITE_FULL_RECORD : OWN_RECORD_MODES.has(modeId) ? LIST_THEN_REWRITE_OWN_RECORD : LIST_THEN_REWRITE}`;
}

/** The part of the verifier's message after the answer call's own (inherited) message. */
export function claimVerifierDraftMessage(draftBody: string): string {
  return `DRAFT REPLY:\n${String(draftBody ?? '').trim()}`;
}

/**
 * The pass as the TAIL of the answer's own call (2026-11-10), for the prompt cache.
 *
 * The pass used to run under its own system prompt, with the answer's user
 * message replayed after it. A provider prompt cache (DeepSeek, Gemini) bills
 * the start of a prompt it saw on a recent call at ~2% of the normal rate, but
 * only an IDENTICAL start counts, and a different system prompt comes first.
 * So the pass re-paid in full for material the answer had sent a second
 * earlier: about 20% of all DeepSeek streamed prompt tokens in production.
 *
 * Now the call is the answer's system prompt and user message, unchanged, and
 * this block after them: the verifier's instructions, then the draft after
 * the last "---" line (the instructions say where to find it). Checked on 8
 * live-answer scenarios with a planted unsupported claim, 4 runs each,
 * deepseek-flash: the claim left the rewrite 32/32 in both shapes; the rails
 * accepted the edit 26/32 vs 22/32; the claim survived into the shipped text
 * 6/32 vs 10/32; the supported fact kept 29/32 vs 30/32. On the last 3 hours
 * of real prompt sizes the pass's billed input falls ~75%.
 * NATIVELY_CLAIM_VERIFIER_SHARED_PREFIX=0 restores the old shape.
 */
export function claimVerifierInlineMessage(verifierSystemPrompt: string, draftBody: string): string {
  return `# Verification pass — not a question to answer\nYour role for this message only: ${verifierSystemPrompt}\n\n---\n${claimVerifierDraftMessage(draftBody)}`;
}

/** Whether the live pass rides on the answer's own prompt (see claimVerifierInlineMessage). */
export function claimVerifierSharesAnswerPrefix(env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_CLAIM_VERIFIER_SHARED_PREFIX !== '0';
}

/**
 * How much of the answer's prompt the pass may see, on both surfaces (2026-10-03).
 *
 * It was 24,000 characters everywhere: here for the typed pass, and through
 * LLMHelper.replayAnswerCall for the heard one. On the kept build the prompt was
 * longer on 1 of 252 passes. With a reference pack that fits handed over whole
 * it is on 302 of 384 (median 35,171, max 48,716), so the pass judged answers
 * against a pack it could not see and removed what the files state ("Yes, it's
 * BRC-774102" → "I'll pull up the reservation number"): edits made on a cut
 * prompt cost 1.09 (±0.40) each, edits made on a whole one +0.20. Replayed on the
 * same 251 drafts, same model, budget and rails: effect of the pass −0.21 (±0.13)
 * at 24,000, +0.01 (±0.09) at this cap; hard fails 33 → 32; every pass inside its
 * budget in both arms (median 1.12 s → 1.20 s).
 *
 * 136,000 since 2026-10-09 (was 96,000): a reference pack is now read whole up
 * to 24,000 tokens (mode-retrieval-port WHOLE_PACK_MAX_TOKENS), which with the
 * whole profile (6,000) is 120,000 characters before the question, the
 * conversation and the evidence tags. At 96,000 the pass saw a cut pack on 2 of
 * 268 turns of a 20,700-token pack; one size up (a 32,000-token file under a
 * 48,000 threshold) that cut made it "correct" right answers toward the part it
 * could see. Reading 92,000 characters the pass took 1.7 s at the median
 * against 1.2 s and finished inside its 3.5 s budget on 269 of 270 turns.
 */
export const CLAIM_VERIFIER_MATERIAL_MAX_CHARS = 136000;

/** The whole verifier message when the answer call cannot be replayed: the V3 user message is the material. */
export function claimVerifierStandaloneMessage(material: string, draftBody: string): string {
  return `MATERIAL:\n${String(material ?? '').slice(0, CLAIM_VERIFIER_MATERIAL_MAX_CHARS)}\n\n---\n${claimVerifierDraftMessage(draftBody)}`;
}

/**
 * The check on a TYPED answer (2026-12-30, owner's decision): the answer's own system prompt and user message first,
 * as on a press (claimVerifierInlineMessage), so the provider reuses what the answer sent a second earlier. Before, it
 * went out under its own system prompt and the documents were billed twice. The same switch restores the old form.
 */
export function claimVerifierTypedCall(
  input: { answerSystem: string; material: string; verifierSystem: string; draft: string },
  env: Record<string, string | undefined> = process.env,
): { message: string; system: string } {
  if (!claimVerifierSharesAnswerPrefix(env)) return { message: claimVerifierStandaloneMessage(input.material, input.draft), system: input.verifierSystem };
  return {
    message: `${String(input.material ?? '').slice(0, CLAIM_VERIFIER_MATERIAL_MAX_CHARS)}\n\n---\n${claimVerifierInlineMessage(input.verifierSystem, input.draft)}`,
    system: input.answerSystem,
  };
}

/**
 * Whether a TYPED answer is checked at all: only with a document attached (2026-12-30, owner's decision, as on a press
 * since 2026-11-13). Without one the final text comes about a second sooner; an invented claim may stay, which was the
 * accepted cost. NATIVELY_CLAIM_VERIFIER_NO_DOCS=1 restores it for a comparison.
 */
export function claimVerifierRunsOnTyped(material: string, env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_CLAIM_VERIFIER_NO_DOCS === '1' || materialHasAttachedDocuments(material);
}

// ── acceptance rails ────────────────────────────────────────────────────────

/** The spoken body and the [[GIST]] chip line, split by the shared display helper. */
export function splitGistTrailer(text: string): { body: string; gist: string } {
  const { body, gist } = splitGistLine(String(text ?? ''));
  return { body: body.trim(), gist: gist ?? '' };
}

/** "I don't have X in front of me", "I can't speak to", "not in my notes" — never introduced by an edit. */
export const EPISTEMIC_RE = /\b(?:I (?:don'?t|do not) have (?:the|that|those|a|any|it|my|specifics|details|exact|numbers?|figures?|a record)\b|in front of me|I can'?t (?:speak to|confirm|see|pull|say)|(?:isn'?t|is not|not) (?:something|anything) I (?:have|can)|not (?:documented|available|in (?:the|my|your) (?:profile|resume|résumé|notes|brief|material|file|record)))/i;
/** Negative claims about the speaker ("I haven't", "we don't") — never introduced by an edit. */
export const DENIAL_RE = /\b(?:I (?:don'?t|do not|haven'?t|have not|never) (?:have|had|done|did|led|run|ran|worked|built|shipped|used|offer)|we (?:don'?t|do not|can'?t|cannot) (?:offer|support|integrate|do|have)|not in my background)\b/i;
/**
 * The reply's caution about a stale document ("that sheet ran through December", "let me confirm it's still the
 * current one"). The list-then-rewrite pass listed it as unsupported and confirmed the expired price instead
 * (DSALES-023: objective validator pass -> fail), so an edit that loses it is never shipped.
 */
export const FRESHNESS_RE = /\b(?:expired?|expir(?:y|es)|out of date|outdated|no longer (?:valid|current|in effect)|ran (?:through|until|to the end of)|still (?:the )?current|(?:current|latest|today'?s) (?:version|sheet|pricing|price list|terms|policy)|superseded|an? (?:older|old|earlier|previous) (?:version|sheet|copy)|is (?:a|still a) draft|last year'?s)\b/i;
/**
 * A promise to confirm and come back in place of an answer. Live 2026-11-26 (General, résumé and repositories loaded,
 * deepseek-flash via the Natively key, 180 questions over two runs) every such deferral was put there by this pass,
 * none by the answer: "Are you familiar with Kubernetes?" became "I'd want to confirm where I actually stand on
 * hands-on Kubernetes before I give you a straight answer", "Where do you see yourself in five years?" gained "I'll
 * confirm my answer on that and come back to you" ahead of an answer that stood, and so did agile, leadership,
 * Lambda, Bluetooth and Elasticsearch: 8 answers. Rule 4 sent every removed preference to it.
 */
// "Check" alone is an action an answer takes ("I'd first check the pool metrics"): it counts only as checking back
// later ("check and come back", "check where I stand", "check that and get back to you").
export const DEFERRAL_RE = /\b(?:I(?:'ll| will|'d| would)(?: (?:want|need|have|like) to)? (?:confirm|verify|double-check|follow up|get back|come back|send (?:it|that|them) over)|(?:let me|I(?:'ll| will|'d| would)(?: (?:want|need|have|like) to)?) check (?:(?:on )?(?:that|this|it|those) )?(?:and (?:come|get|circle) back|first and|where I stand|before I (?:answer|say))|let me (?:confirm|verify|get back|come back|be careful)|(?:come|get|circle) back to you|before I give you (?:a|an) (?:straight|honest|real|proper) answer|(?:need|want) to confirm (?:where|what|how|that)|confirm (?:where I (?:actually )?stand|the specifics))\b/i;
/**
 * Questions whose honest answer IS "I'll confirm it": a figure, a date, availability, pay, relocation, a status only
 * the user could know. Rule 4 keeps the promise for these, and so does the rail below.
 */
export const LOGISTICS_QUESTION_RE = /\b(?:how (?:much|many|long|often|soon)|what(?:'s| is| are)? (?:the |your )?(?:exact|number|figure|price|rate|cost|budget|date|deadline|timeline)|exact|salary|pay|compensation|base (?:pay|salary)|bonus|equity|(?:day|hourly|pay) rate|notice period|start(?:ing)? date|when (?:can|could|would) you (?:start|join|begin)|available|availability|relocat\w*|move (?:here|there|to)|visa|sponsor\w*|work(?:ing)? authori[sz]ation|right to work|clearance|commute|on-?site|in[- ]office|hybrid|remote|travel|schedule|time ?zone|working hours|shifts?|willing|open to|ok(?:ay)? with|comfortable with|what day|by when|deadline|price|cost|quote|discount|refund)\b/i;
/**
 * Words about the answer instead of the answer. The first live run of rule 4's "no yes or no" (2026-11-26, General,
 * 30 "have you used X?" questions) had the edit say it aloud, "I'd talk through how I set that up rather than just
 * say yes or no", and the answers after it in the meeting copied it from the conversation: 28 of 30. An edit that
 * brings the phrase in has it cut.
 */
export const YES_NO_META_RE = /,?\s*(?:and |so )?rather than (?:just )?(?:say(?:ing)?|giv(?:e|ing)|answer(?:ing)? with) (?:you )?(?:a )?(?:simple |flat |straight )?(?:yes or no|yes-or-no|yes|no)\b(?=\s*(?:[.,;:!?]|$))/i;
/** The sentences of an edit that do not defer; '' when every one does. */
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+/).filter(Boolean);
const contentWords = (s: string): Set<string> => new Set((s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => w.length >= 4));
/** The answer itself has (nearly) this sentence: 70% of its longer words are in one of the answer's sentences. */
function answerHasSentence(sentence: string, body: string): boolean {
  const want = contentWords(sentence);
  if (!want.size) return false;
  return sentencesOf(body).some((b) => {
    const have = contentWords(b);
    let hit = 0;
    for (const w of want) if (have.has(w)) hit++;
    return hit / want.size >= 0.7;
  });
}
/**
 * The edit without the deferral sentences it brought in. A sentence the answer already had stays: the answer's own
 * deferral is the answer's. Judged per sentence, not per reply (live 2026-11-26, "What's your experience with agile?":
 * an edit 56 -> 69 words ended "I'd confirm the exact cadence and tools that are in use before going into detail on
 * those", and a reply-wide check let it through because the answer had deferred somewhere too).
 */
function dropDeferrals(text: string, body: string): string {
  return dropSentences(text, (sentence) => DEFERRAL_RE.test(sentence) && !answerHasSentence(sentence, body));
}
/**
 * The text without the sentences `drop` picks. Around a dropped sentence the separator that breaks more (a paragraph
 * or a list line over a space) is the one kept, so the reply keeps its layout.
 */
function dropSentences(text: string, drop: (sentence: string) => boolean): string {
  const toks = text.split(/((?<=[.!?])\s+)/);
  const breaks = (sep: string) => (sep.match(/\n/g) ?? []).length;
  let out = '';
  let gap = '';
  for (let i = 0; i < toks.length; i += 2) {
    const sentence = toks[i];
    const sep = i === 0 ? '' : toks[i - 1];
    const joined = breaks(sep) >= breaks(gap) ? sep : gap;
    if (drop(sentence)) { gap = joined; continue; }
    out += (out ? joined : '') + sentence;
    gap = '';
  }
  return out.trim();
}

/**
 * A whole sentence that only offers to explain instead of explaining (live 2026-11-27, Looking for work, "Have you
 * used Docker?": "...the box you deploy to. I'd walk through how I structure a Dockerfile and where it usually gets
 * painful."). Only the whole sentence: "I'd walk through the request path first, then check the logs" is an answer.
 */
export const OFFER_ONLY_RE = /^\s*(?:and |so )?(?:I'?d|I would|I can|I could|I'm happy to|happy to|glad to)(?: be happy to| gladly)? (?:walk|talk|take) (?:you |them )?through (?:how|what|where|why|my|the way|it|that|this|those)\b(?![^.!?]*\b(?:first|then|next)\b)[^.!?:]*[.!?]?\s*$/i;
/**
 * How fast they would learn it, or a comment on the answer itself, closing a "have you used X?" answer (live
 * 2026-11-27, Looking for work and Technical Interview with a résumé, after the prompt already said not to: "so the
 * schema and resolver model is new territory I'd pick up quickly", "That's the honest answer on Jest", "so the idea
 * of an automated pipeline is familiar ground", "The event and cost model translates well, so that's where I'd start", in 2 to 4 of
 * 26 answers a run).
 */
export const CLOSING_FILLER_RE = /\b(?:(?:I'?d|I would|I'?ll|I will|I can|I could)(?: be able to)? (?:pick (?:it |that |this |them |things )?up|ramp up|get up to speed|learn (?:it|that|them) (?:quickly|fast))|pick(?:s|ing)? (?:it |that |things |new tools )?up (?:quickly|fast)|(?:a )?quick (?:ramp|study|learner)|new (?:territory|area|ground) for me|(?:is|are|would be) new territory|that'?s (?:the|my) honest (?:answer|take)|familiar (?:ground|thinking|territory)|that'?s where I'?d start|than (?:just )?(?:claim|say|list) (?:it|that|yes)|tell me where you(?:'d)? (?:want|like) to (?:dig in|go deeper|start)|^\W*(?:I'?m |I am |and I'?m )?(?:happy|glad) to (?:go into|go deeper|dig into|walk (?:you )?through|talk (?:you )?through|share more)|translates? (?:well|directly|over)|so I won'?t claim (?:it|that)|it'?s (?:on|listed on) my r[ée]sum[ée])\b/i;
const CLOSING_CLAUSE_RE = /,\s+(?:so|and|which|but)\s/gi;
/** A figure: a digit, or a spelled number with what it counts ("eight months", "two years", "three engineers"). */
const STATES_FIGURE_RE = /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a dozen|twenty|thirty|fifty|a hundred|several)\s+(?:[\w-]+\s+)?(?:years?|months?|weeks?|days?|hours?|people|engineers?|developers?|services?|teams?|clients?|customers?|users?|projects?|times?|releases?)\b/i;
/**
 * A closing sentence that is filler ("I'd pick it up quickly", "familiar ground for me") and states no figure. One that
 * does ("I'm a quick learner and moved from intern to owning the kiosk backend in eight months", "familiar ground after
 * two years of it") is kept whole: the figure is a fact about them, and the cleanup must not take a fact out (review
 * 2026-11-30). The stream gate holds by the same test.
 */
export const isClosingFiller = (sentence: string): boolean => CLOSING_FILLER_RE.test(sentence) && !STATES_FIGURE_RE.test(sentence);

/**
 * The answer without that closing filler: the clause from its last ", so / , and / , which / , but" before the
 * filler when the sentence says something before it, else the whole closing sentence. Two passes at most, and never
 * down to an answer under 12 words. Only for a "have you used X?" question; everything else is returned as it is.
 */
export { denyUnbackedYes, dropUnlinkedWork, verdictNoticeOf, verdictQuestion };

/** Where a sentence starts, in any script. With A to Z only, a Russian, Hindi or Chinese answer was one long sentence
 *  to the experience gate, and nothing of it was shown before it was finished (2026-12-26). */
export const SENTENCE_START_RE = /(?<=[.!?।])\s+(?=[*"'(«„“\p{Lu}\p{Lo}])|(?<=[。！？])(?=[^」』”）\s])/gu;

export function dropClosingFiller(question: string, answer: string): string {
  if (!isToolExperienceQuestion(question)) return answer;
  const text = String(answer ?? '');
  const gistAt = text.indexOf('[[GIST]]');
  let body = (gistAt >= 0 ? text.slice(0, gistAt) : text).trimEnd();
  const tail = gistAt >= 0 ? text.slice(gistAt) : '';
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  for (let pass = 0; pass < 2; pass++) {
    const starts = [...body.matchAll(SENTENCE_START_RE)].map((m) => (m.index ?? 0) + m[0].length);
    const lastStart = starts.length ? starts[starts.length - 1] : 0;
    const last = body.slice(lastStart);
    const hit = CLOSING_FILLER_RE.exec(last);
    if (!hit || !isClosingFiller(last)) break;
    const clauses = [...last.slice(0, hit.index).matchAll(CLOSING_CLAUSE_RE)];
    const cut = clauses.length ? clauses[clauses.length - 1].index ?? -1 : -1;
    const next = cut >= 0 && words(last.slice(0, cut)) >= 5
      ? `${body.slice(0, lastStart)}${last.slice(0, cut).replace(/[\s,;:]+$/, '')}.`
      : body.slice(0, lastStart).trimEnd();
    if (words(next) < 12) break;
    body = next;
  }
  if (body === (gistAt >= 0 ? text.slice(0, gistAt) : text).trimEnd()) return answer;
  return tail ? `${body}\n${tail}` : body;
}

const NUM_RE = /\d+(?:[.,]\d+)*/g;
const nums = (s: string): Set<string> => new Set((String(s).match(NUM_RE) ?? []).map((n) => n.replace(/,/g, '')));

/**
 * Share of the letters that are not Latin script. The transport appends the app's language instruction to every
 * system prompt ("If the user writes in Hindi, respond in Hindi…"), and on this call it sometimes turned an English
 * reply into Hindi: in-app, 3 of 360 dev answers in each of two runs (DCC-008/009/010, DSALES-002, DCC-004) streamed
 * in English and were REPLACED by a Hindi edit. An edit never changes the reply's script.
 */
export function nonLatinShare(text: string): number {
  const letters = String(text ?? '').match(/\p{L}/gu) ?? [];
  if (!letters.length) return 0;
  return letters.filter((c) => !/\p{Script=Latin}/u.test(c)).length / letters.length;
}

/**
 * Words for the copilot's own sources. The pass is told about "the material", and in the app it said so aloud: "The
 * material gives both, so let's confirm which one holds", "The material I have on Project Tern records the scope"
 * (3 of 61 edits, 2026-10-01). An edit that introduces one is never shipped.
 */
export const SOURCE_WORD_RE = /\b(?:the material|material (?:I have|gives|says|records|states)|(?:the|my) (?:r[eé]sum[eé]|profile|job description) (?:says|lists|shows|records|states|has)|on record|the record (?:shows|says))\b/i;

// Dashes and semicolons count as format too: the spoken edit is told to drop them (SPOKEN_FORMAT), and an answer is
// not replaced on screen for punctuation alone.
const formatInsensitive = (t: string): string => String(t ?? '')
  .replace(/\*\*/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s*[—–;,]\s*/g, ', ').replace(/\s+/g, ' ').trim();

/**
 * The edit as it will be shown. A quote pair is removed only when it WRAPS the whole reply: stripping any trailing
 * quote cut the closing mark off replies that end on a quoted line (in-app 2026-10-01: 6 of 149 edits, for 5 of them
 * the only "change" — the text was replaced and its [[GIST]] chip dropped for nothing). Runs of spaces left where a
 * dash was normalised are collapsed (35 of 149 edits).
 */
function tidyEdit(text: string): string {
  let t = String(text ?? '').trim();
  const wrapped = t.match(/^["“]([\s\S]*)["”]$/);
  if (wrapped && !/["“”]/.test(wrapped[1])) t = wrapped[1].trim();
  return t.replace(/([^\s])[ \t]{2,}(?=\S)/g, '$1 ');
}

export interface VerifiedAnswer { accepted: boolean; changed: boolean; reason: string; text: string }

/**
 * Decide whether the verifier's edit replaces the answer. Deterministic.
 * `original` may carry a [[GIST]] trailer; the verifier only ever saw the body.
 */
export function acceptVerifiedAnswer(input: { original: string; edited: string | null | undefined; material: string; question?: string; allowDenial?: boolean; dropNotKnownAside?: boolean }): VerifiedAnswer {
  const { body, gist: oldGist } = splitGistTrailer(input.original);
  const keep = (reason: string): VerifiedAnswer => ({ accepted: false, changed: false, reason, text: input.original });
  const editedSplit = splitGistTrailer(splitVerifierScratch(String(input.edited ?? '')).reply.replace(/^\s*DRAFT REPLY\s*:\s*/i, ''));
  let edited = tidyEdit(editedSplit.body);
  if (!edited) return keep('empty');
  // A deferral the edit brought in (DEFERRAL_RE) goes, unless the question is one a deferral answers (a figure, a
  // date, availability). With the question unknown the edit is taken as it is. When nothing but the deferral is left,
  // the answer stays as written: a refusal is never the shipped answer to a question it can answer. A deferral
  // sentence the answer already had is left in (dropDeferrals).
  // Only a question about the speaker ("you", "your"): what a third party did or decided ("When did legal sign off?",
  // "Who owns the renewal?") is not theirs to state, and there the deferral is the honest edit (review 2026-11-30).
  if (input.question !== undefined && DEFERRAL_RE.test(edited) && !LOGISTICS_QUESTION_RE.test(input.question)
    && /\b(?:you|your|yours|yourself)\b/i.test(input.question)) {
    const rest = dropDeferrals(edited, body);
    if (rest.length < 20 || rest.split(/\s+/).filter(Boolean).length < 6) return keep('deferral_introduced');
    edited = rest;
  }
  // On a "have you used X?" in the speaker's own-record modes (the question is passed only there), a sentence that
  // only offers to walk through it goes, the answer's own included: it is never the answer to that question.
  if (input.question !== undefined && isToolExperienceQuestion(input.question)) {
    const rest = dropSentences(edited, (sentence) => OFFER_ONLY_RE.test(sentence));
    if (rest !== edited && rest.length >= 20 && rest.split(/\s+/).filter(Boolean).length >= 6) edited = rest;
  }
  // A draft that denied an offering (editMayDropNotKnownAside): a "can't confirm" or "I don't have" sentence the edit
  // brought in goes, and the rest of the edit is judged. With too little left the rails below decide as before.
  let asideHandled = false;
  if (input.dropNotKnownAside) {
    const epistemicNew = EPISTEMIC_RE.test(edited) && !EPISTEMIC_RE.test(body);
    const denialNew = !input.allowDenial && DENIAL_RE.test(edited) && !DENIAL_RE.test(body);
    if (epistemicNew || denialNew) {
      const rest = dropSentences(edited, (sentence) => !ASIDE_CHECK_RE.test(sentence)
        && ((epistemicNew && EPISTEMIC_RE.test(sentence)) || (denialNew && DENIAL_RE.test(sentence))));
      if (rest.length >= 20 && rest.split(/\s+/).filter(Boolean).length >= 6) { edited = rest; asideHandled = true; }
    }
  }
  if (YES_NO_META_RE.test(edited) && !YES_NO_META_RE.test(body)) edited = edited.replace(new RegExp(YES_NO_META_RE.source, 'gi'), '');
  // Formatting is not a claim: an edit that differs only in **highlights**,
  // quote style or spacing keeps the original, highlights and all (in-app,
  // 2026-09-30: DSALES-023's only "edit" was dropping its three bold marks).
  if (edited === body || formatInsensitive(edited) === formatInsensitive(body)) return { accepted: true, changed: false, reason: 'unchanged', text: input.original };
  // With no document at all, one discovery question is the right edit of a paragraph of invented capabilities
  // (DSALES-001: the ratio rail kept the claims); otherwise an edit never cuts a reply to under a quarter.
  const words = edited.split(/\s+/).filter(Boolean).length;
  if (edited.length < 20 || words < 6) return keep('too_short');
  if (edited.length < body.length * 0.25 && !materialHasNoDocuments(input.material)) return keep('too_short');
  if (Math.abs(nonLatinShare(edited) - nonLatinShare(body)) > 0.3) return keep('language_changed');
  if (/```/.test(edited) || /```/.test(body)) return keep('code');
  if (/^(?:MATERIAL|DRAFT REPLY|UNSUPPORTED)\s*:/im.test(edited)) return keep('echoed_prompt');
  const allowed = new Set([...nums(body), ...nums(input.material)]);
  for (const n of nums(edited)) if (!allowed.has(n)) return keep(`new_number:${n}`);
  if (!asideHandled && EPISTEMIC_RE.test(edited) && !EPISTEMIC_RE.test(body)) return keep('epistemic_introduced');
  // In the full-record interview modes the pass replaces an unsupported "yes" with "I haven't worked with it" (allowDenial).
  if (!asideHandled && !input.allowDenial && DENIAL_RE.test(edited) && !DENIAL_RE.test(body)) return keep('denial_introduced');
  if (FRESHNESS_RE.test(body) && !FRESHNESS_RE.test(edited)) return keep('freshness_dropped');
  if (SOURCE_WORD_RE.test(edited) && !SOURCE_WORD_RE.test(body)) return keep('source_exposed');
  // The old [[GIST]] chip may summarise a removed claim: the edit's own gist line replaces it (checked by the same
  // rails), else the old one stays only if every word of it survived the edit, else the answer has none.
  const gist = editedGist(editedSplit.gist, edited, body, input.material) || (gistSurvives(oldGist, edited) ? oldGist : '');
  return { accepted: true, changed: true, reason: 'edited', text: gist ? `${edited}\n[[GIST]] ${gist}` : edited };
}

const gistWords = (t: string): string[] => (String(t ?? '').toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
/** The edit's gist line, when it passes the rails the reply passed; otherwise ''. */
function editedGist(gist: string, edited: string, body: string, material: string): string {
  const g = String(gist ?? '').replace(/\*\*/g, '').trim();
  const n = gistWords(g).length;
  if (n < 2 || n > 12 || /```|\[\[|\n/.test(g)) return '';
  const allowed = new Set([...nums(body), ...nums(material), ...nums(edited)]);
  for (const x of nums(g)) if (!allowed.has(x)) return '';
  if (SOURCE_WORD_RE.test(g) || (EPISTEMIC_RE.test(g) && !EPISTEMIC_RE.test(edited)) || (DENIAL_RE.test(g) && !DENIAL_RE.test(edited))) return '';
  return g;
}
/** Every content word of the old gist (four letters or more) still appears in the edited reply. */
function gistSurvives(oldGist: string, edited: string): boolean {
  const words = gistWords(oldGist).filter((w) => w.length >= 4);
  if (!words.length) return false;
  const have = new Set(gistWords(edited));
  return words.every((w) => have.has(w));
}

// ── the pass itself, shared by both surfaces ────────────────────────────────

export interface ClaimVerifierRun { text: string; changed: boolean; outcome: string; ms: number }

export interface VerifierEditSummary {
  draftWords: number;
  editWords: number;
  /** Unanswered parts of a multi-part question, before and after the edit. Absent for a single-part question. */
  partsMissing?: { draft: number; edit: number };
}

/**
 * What an accepted edit did, as counts only: never the answer's or the
 * question's text, so it can go to the log and the trace.
 */
export function describeVerifierEdit(question: string, draft: string, edited: string): VerifierEditSummary {
  const words = (s: string) => splitGistTrailer(s).body.split(/\s+/).filter(Boolean).length;
  const summary: VerifierEditSummary = { draftWords: words(draft), editWords: words(edited) };
  const before = assessAnswerCoverage(question, splitGistTrailer(draft).body);
  if (before.multiPart) {
    summary.partsMissing = { draft: before.missing.length, edit: assessAnswerCoverage(question, splitGistTrailer(edited).body).missing.length };
  }
  return summary;
}

/**
 * Run one verification: open the stream, bound it by a TOTAL budget (the
 * first-useful deadline never switches to the stall guard because nothing is
 * "useful" until the edit is whole), and keep the answer unless the edit
 * finished and the rails accept it. Never throws.
 */
export async function runClaimVerifier(opts: {
  answer: string;
  material: string;
  budgetMs: number;
  startStream: (draftBody: string, signal: AbortSignal) => AsyncGenerator<string> | AsyncIterable<string>;
  parentSignal?: AbortSignal;
  isSuperseded?: () => boolean;
  clean?: (text: string) => string;
  observe?: StreamObserver;
  /** The question the answer is for: an edit that defers on it is held to acceptVerifiedAnswer's deferral rail. */
  question?: string;
  /** The full-record interview modes: the edit may say they have not done it (FULL_RECORD_MODES). */
  allowDenial?: boolean;
  /** The draft denied an offering (editMayDropNotKnownAside): a "can't confirm" sentence the edit brought in is dropped, not the edit. */
  dropNotKnownAside?: boolean;
}): Promise<ClaimVerifierRun> {
  const started = Date.now();
  const keep = (outcome: string): ClaimVerifierRun => ({ text: opts.answer, changed: false, outcome, ms: Date.now() - started });
  const { body } = splitGistTrailer(opts.answer);
  if (!body) return keep('empty_answer');
  const child = new AbortController();
  const onParentAbort = () => child.abort();
  opts.parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  let out = '';
  let ending = 'error';
  try {
    ending = await raceStreamWithDeadline({
      observe: opts.observe,
      stream: opts.startStream(body, child.signal) as AsyncGenerator<string>,
      firstUsefulDeadlineMs: opts.budgetMs,
      isUsefulYet: () => false,
      // The list quotes the draft and the reply repeats it: up to ~2x the draft is expected.
      shouldAbort: () => out.length > body.length * 3 + 600 || opts.parentSignal?.aborted === true || opts.isSuperseded?.() === true,
      onToken: (tok: string) => { out += tok; },
      onCleanup: (reason) => { if (reason !== 'done') child.abort(); },
    });
  } catch { ending = 'error'; }
  finally { opts.parentSignal?.removeEventListener('abort', onParentAbort); }
  if (ending !== 'done') return keep(ending);
  const reply = splitVerifierScratch(out).reply;
  const edited = opts.clean ? opts.clean(reply) : reply;
  const verdict = acceptVerifiedAnswer({ original: opts.answer, edited, material: opts.material, question: opts.question, allowDenial: opts.allowDenial, dropNotKnownAside: opts.dropNotKnownAside });
  return { text: verdict.text, changed: verdict.changed, outcome: verdict.reason, ms: Date.now() - started };
}
