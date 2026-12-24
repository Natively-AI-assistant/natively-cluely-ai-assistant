// electron/llm/answerPolish.ts
//
// FINAL-BOUNDARY ANSWER POLISH + DIVERSITY GUARD (manual regression 2026-06-12).
//
// Two real-session product-feel failures live here:
//   1. EMPTY BULLET MARKERS — models emit "* " lines with no content; the
//      streaming path has no markdown post-processing, so lone "*" lines reach
//      the UI. cleanAnswerArtifacts() runs at the final-answer boundary (cheap,
//      regex-only) and never touches code blocks.
//   2. REPEATED ANSWERS — over a 200-question session the same intro/scaffold/
//      first-sentence reappears across unrelated prompts and reads as canned.
//      AnswerDiversityGuard keeps the last N answer fingerprints per session
//      and classifies a new answer as repeated (same first sentence, same
//      visible template labels, near-duplicate token overlap). Callers use the
//      verdict to pick an alternate deterministic variant or run one short
//      LLM repair ("rewrite naturally, don't reuse the previous shape").
//
// Pure logic, no I/O, no LLM — callers own any regeneration.

import { isProviderRejectionLine } from './providerErrorClassifier';
import { isProviderErrorProse } from './streamFallbackEngine';

// ── Artifact cleanup ─────────────────────────────────────────────────────────

// A fenced block, in either CommonMark fence character. A model that writes
// `~~~mermaid` is as fenced as one that writes backticks, and everything that
// protects a block from prose clean-up has to see it.
const CODE_FENCE_RE = /(```|~~~)[\s\S]*?\1/g;

/**
 * Remove rendering artifacts from a final answer:
 *  - lines that are ONLY a bullet marker ("*", "* ", "-", "•", "+")
 *  - duplicate blank lines left behind by removed bullets
 *  - a trailing orphan bullet at the very end ("...text *")
 * Code blocks are preserved byte-for-byte.
 */
/** A whole answer that is nothing but a JSON-schema stub the model leaked instead
 *  of prose — e.g. ```json\n{"type":"object"}\n``` or a bare {"type":"object",
 *  "properties":{}}. Observed on the live MiniMax path (E2E campaign p08 Q3).
 *  Matching means the generation failed to produce an answer; we blank it so the
 *  caller's empty-answer path (retry / fallback) takes over instead of surfacing
 *  the stub. Deliberately narrow: only fires when the ENTIRE payload is the stub,
 *  never when JSON is part of a real answer. */
const SCHEMA_STUB_RE = /^\s*(?:```(?:json)?\s*)?\{\s*"(?:type|\$schema|properties|required)"\s*:[\s\S]*?\}\s*(?:```)?\s*$/i;

/**
 * Campaign 2 longsession runs 022/025/026/027 (2026-07-18): a SIBLING
 * failure to the JSON-SCHEMA stub above — MiniMax-M3 also occasionally
 * leaks a plausible-looking, syntactically valid JSON "API response"
 * ENVELOPE instead of prose (6 live instances, no two using the same
 * keys: `{"key_facts": []}`, `{"name": "noop", "arguments": {}}`,
 * `{"answer": "Skipping this turn, bro.", "chat_id": 0}`, etc.). Grepped the
 * entire source tree for every distinctive key across all 6 instances —
 * zero matches anywhere in the app's own code, ruling out a real internal-
 * schema/prompt leak; this is model hallucination of a generic JSON shape,
 * the same general failure class as the coding-scaffold misfire (defaulting
 * to a wrong-but-plausible OUTPUT FORMAT instead of free text), just with a
 * different attractor. `isLeakedSchemaStub`'s key-name allowlist
 * (type/$schema/properties/etc.) is the wrong tool for this — there is no
 * fixed key set to enumerate. Detects the SHAPE instead: the entire trimmed
 * answer parses as a JSON object/array with no genuine human-facing prose
 * value anywhere in it (recursively) — i.e. every leaf is empty, a short
 * enum-like token, a number, or a nested no-prose container. A string long
 * enough and shaped like natural language (has a space-separated multi-word
 * run past PROSE_MIN_CHARS) counts as real content and blocks the match, so
 * a genuine answer that happens to legitimately discuss/quote JSON survives.
 */
const PROSE_MIN_CHARS = 20;
const looksLikeProse = (value: unknown): boolean => {
  if (typeof value === 'string') return value.trim().length >= PROSE_MIN_CHARS && /\s/.test(value.trim());
  if (Array.isArray(value)) return value.some(looksLikeProse);
  if (value && typeof value === 'object') return Object.values(value).some(looksLikeProse);
  return false;
};

export function isLeakedJsonEnvelope(text: string): boolean {
  if (!text) return false;
  const t = text.trim();
  if (t.length > 240) return false; // real answers with JSON are longer than a bare envelope
  const inner = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  if (!/^[[{]/.test(inner) || !/[\]}]$/.test(inner)) return false; // must look like a whole JSON value
  try {
    const parsed = JSON.parse(inner);
    if (!parsed || typeof parsed !== 'object') return false;
    return !looksLikeProse(parsed);
  } catch {
    return false; // not valid JSON — SCHEMA_STUB_RE's near-miss handling covers malformed schema stubs; this generalized check requires a clean parse to avoid false-firing on non-JSON text that merely starts with a brace.
  }
}

/**
 * Companion to isLeakedJsonEnvelope: TWO live instances (run-026 C2,
 * run-027 A18) wrapped a REAL, on-topic, substantive answer inside a JSON
 * envelope with an "answer" key (`{"answer": "...", "chat_id": 0}`) rather
 * than emitting no real content at all. Unlike the empty/no-prose envelopes
 * isLeakedJsonEnvelope detects (which the caller should blank and fall back
 * on), these have genuine content worth recovering — matching this
 * campaign's established preference (see the coding-scaffold-misfire
 * extraction) for extracting real content over discarding it whenever a
 * confident, narrow extraction exists. Deliberately narrow: only recognizes
 * the literal key "answer" (the one real, observed shape) holding a string
 * that itself looks like prose; returns null (no guessing) for every other
 * JSON shape, including the genuinely-empty envelopes above.
 */
export function extractAnswerFromJsonEnvelope(text: string): string | null {
  if (!text) return null;
  const t = text.trim();
  if (t.length > 4000) return null; // real answers are usually well under this; avoids parsing huge unrelated JSON blobs
  const inner = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  if (!/^\{/.test(inner) || !/\}$/.test(inner)) return null;
  try {
    const parsed = JSON.parse(inner);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const answer = (parsed as Record<string, unknown>).answer;
    // Code-review 2026-07-18 HIGH fix: use the SAME prose test as
    // isLeakedJsonEnvelope (looksLikeProse, which requires whitespace — i.e.
    // real multi-word text) rather than a bare length check. A length-only
    // check would extract and ship a non-prose garbage/placeholder token
    // (a hash, UUID, snake_case sentinel) under "answer" as if it were a
    // real answer — exactly the kind of hallucinated-token value this
    // failure family already produces elsewhere in the same envelope
    // (observed: "name":"noop", "chat_id":0).
    if (typeof answer === 'string' && looksLikeProse(answer)) return answer.trim();
    return null;
  } catch {
    return null;
  }
}

// Restructured 2026-07-18 to the same `if (test) { ... }` shape as the code
// that follows it, but deliberately kept INDEPENDENT of isLeakedJsonEnvelope
// — an earlier draft had this fall through to `isLeakedJsonEnvelope(t)`
// unconditionally, which silently defeated the call site's own scoping of
// that broader, riskier check away from technical/coding answerTypes (see
// IntelligenceEngine.ts's jsonAnswerLikelyAnswerTypes gate) — a real
// terse-JSON technical answer got blanked via THIS function even though the
// call site correctly excluded the isLeakedJsonEnvelope branch, because this
// function called it anyway internally. Each check must stay independently
// callable so the caller's own scoping decision is the only one that
// applies — not duplicated or bypassed a layer down.
export function isLeakedSchemaStub(text: string): boolean {
  if (!text) return false;
  const t = text.trim();
  if (t.length > 240) return false; // real answers with JSON are longer than a bare stub
  if (!SCHEMA_STUB_RE.test(t)) return false;
  // Confirm it parses (or nearly) to an object with only schema-ish keys and no
  // human-facing string values — i.e. it carries no actual answer content.
  const inner = t.replace(/^```(?:json)?/i, '').replace(/```$/,'').trim();
  try {
    const o = JSON.parse(inner);
    if (o && typeof o === 'object') {
      const keys = Object.keys(o);
      const schemaKeys = new Set(['type', '$schema', 'properties', 'required', 'items', 'additionalProperties', 'title', 'description']);
      return keys.length > 0 && keys.every((k) => schemaKeys.has(k));
    }
  } catch { /* not valid JSON but matched the stub shape → still a leak */ return true; }
  return false;
}

/** A whole answer that OPENS with a leaked internal instruction/state block —
 *  a snake_case/underscore-shaped pseudo-XML tag the model reproduced from its
 *  own prompt scaffolding (real examples seen live: `<injected_context>`,
 *  `<active_mode>`, `<answer_contract>`, `<conversation_state>`,
 *  `<rewrite_instructions>`, `<context_intelligence_check>`) OR invented in
 *  the same style (`<answerShapeSpec>`, `<rewrite_directive>`,
 *  `<rewrite_rules_for_self_check>` — none of these literal names exist
 *  anywhere in this codebase's prompts, yet the model produced them). A
 *  CLOSED list of known real tag names is the wrong tool here: at least 9 of
 *  12 live-caught occurrences across `test/harness-longsession/reports/`
 *  runs 001-023 used a tag name that is NOT one of the real prompt-structure
 *  blocks — the model is reliably reproducing the SHAPE (a leading
 *  snake_case/camelCase pseudo-tag followed by meta/instructional prose) even
 *  when it doesn't recall the exact name. Detection keys on that shape
 *  instead: the first non-whitespace content is an opening tag whose name
 *  looks like an internal identifier (snake_case or camelCase, never a plain
 *  HTML element name a real spoken answer would use), AND either the tag is
 *  self-closing-with-body-then-more-tags or the immediately following prose
 *  reads like meta-instruction rather than a spoken first-person answer. Kept
 *  deliberately narrow to the OPENING position only — a real answer that
 *  later happens to mention or discuss a tag in prose is untouched, matching
 *  the same leading-only precedent `isLeakedSchemaStub` and the meta-preamble
 *  stripper above already use. */
const SNAKE_KEBAB_TAG_RE = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+$/i;    // injected_context, active-mode
const CAMEL_CASE_TAG_RE = /^[a-z]+[A-Z][a-zA-Z0-9]*$/;                // answerShapeSpec
const KNOWN_SINGLE_WORD_INTERNAL_TAGS = new Set(['resume', 'persona']);
export function isLeakedInternalTagBlock(text: string): boolean {
  if (!text) return false;
  const t = text.trim();
  const m = t.match(/^<([a-zA-Z][a-zA-Z0-9_:-]*)\b[^>]*>/);
  if (!m) return false;
  const rawTagName = m[1]; // case preserved for camelCase check
  const tagName = rawTagName.toLowerCase();
  const looksInternal = SNAKE_KEBAB_TAG_RE.test(rawTagName)
    || CAMEL_CASE_TAG_RE.test(rawTagName)
    || KNOWN_SINGLE_WORD_INTERNAL_TAGS.has(tagName);
  if (!looksInternal) return false;
  // Never a real spoken answer's opener — real answers in this app are
  // first-person prose, not markup. The rest of the answer being long/short
  // doesn't matter; ANY answer whose first token is an internal-shaped tag is
  // a leak, since a genuine speakable answer never legitimately opens this way.
  return true;
}

/**
 * Whole-answer artifact re-validation for a REGENERATED repair candidate.
 *
 * Found 2026-07-19 while independently reviewing the (uncommitted, in-flight
 * at the time) answer-relevance guard: `IntelligenceEngine.ts` has THREE
 * distinct repair sites (profile-repair, doc-grounded repair, answer-
 * relevance repair) that each run ONE bounded LLM regeneration and accept
 * `repairedTrim` into `fullAnswer` after checking ONLY their own domain-
 * specific validator (`validateProfileEvidence`, `validateDocumentGroundedAnswer`,
 * `checkAnswerRelevance` respectively) — none of them re-run the whole-answer
 * artifact guards (`isLeakedSchemaStub`/`isLeakedJsonEnvelope`/
 * `isLeakedInternalTagBlock`) that DO run on the ORIGINAL `fullAnswer` earlier
 * in the same method. Live-reproduced the gap: a synthetic repro of run-023
 * press A7's exact fabricated "Vaibhav Singh" resume-leak text scores
 * `relevant: true` (confidence 0.76) from `checkAnswerRelevance` against a
 * Datadog-protocol question — the leaked block happens to mention enough
 * plausible technical-sounding content that the semantic relevance check
 * cannot tell it apart from a real answer, even though
 * `isLeakedInternalTagBlock` correctly flags it. Since a repair prompt is
 * itself the SAME shape (`<rewrite_instructions>...</rewrite_instructions>`)
 * that has ALREADY been observed leaking back verbatim in this exact
 * codebase (see `isLeakedInternalTagBlock`'s own doc comment — the model has
 * a demonstrated, live-proven tendency to echo instruction blocks it's told
 * not to repeat), an answer-relevance regeneration is at LEAST as exposed to
 * this failure mode as the original generation was, yet had zero coverage.
 * Callers should reject a repair candidate that fails this check with the
 * same discipline as `!stillCritical`/`.ok` from their own domain validator —
 * treat it as a failed repair, not accept it.
 */
export function isLeakedAnswerArtifact(text: string, opts?: { allowJsonEnvelope?: boolean }): boolean {
  if (!text) return false;
  if (isLeakedSchemaStub(text)) return true;
  if (isLeakedInternalTagBlock(text)) return true;
  if (!opts?.allowJsonEnvelope && isLeakedJsonEnvelope(text)) return true;
  // Provider-transport-error literal (campaign2 iteration 55, run-053 finding):
  // a repair regeneration that itself hit a transient provider failure
  // (expired key, 429, billing) yields the EXACT string
  // `isProviderTransportError` matches — a fixed, deterministic sentinel
  // that is NEVER a real answer to the user's question. Live-reproduced
  // regression in run-053: script-b B2 was G3-passing in run-047
  // ("6 layers"); the answer-relevance guard fired its regeneration, the
  // repair call hit a rate-limit, the resulting literal overwrote the
  // passing original answer (judge flipped to FAIL because the literal
  // obviously doesn't answer the question). Adding this check here means
  // ANY repair site that calls `isLeakedAnswerArtifact` as its accept/
  // reject gate (answer-relevance, profile-repair, doc-grounded-repair,
  // answer-relevance-recheck, scaffold-contamination-recheck) now
  // automatically rejects a provider-error repair and keeps the
  // pre-existing original answer — mirroring the existing
  // `isLeakedAnswerArtifact`-based rejection of bare schema-stub /
  // internal-tag-block / json-envelope repair outputs. The check is
  // exact-string (per `isProviderTransportError`'s own doc), so it can
  // never false-positive on a real answer that happens to discuss API
  // keys or rate limits.
  if (isProviderTransportError(text)) return true;
  // Fabricated-transcript-only regeneration (campaign2 iteration 52,
  // 2026-07-19/20) — see isFabricatedTranscriptOnly's own doc comment
  // (defined below; function declarations hoist, so this forward reference
  // is safe). A repair that produces ONLY a fabricated "[SPEAKER]: ..."
  // line with no real content (run-012 C10's exact shape) must be rejected
  // the same way a bare leaked schema-stub/tag-block already is.
  if (isFabricatedTranscriptOnly(text)) return true;
  return false;
}

/** The exact provider-transport-error message WhatToAnswerLLM.generateStream's
 *  catch block yields when the stream itself fails (expired key, 429 rate
 *  limit, billing) — see WhatToAnswerLLM.ts's `isProviderFailure` branch. This
 *  is a deliberately user-facing, actionable error string, NOT a real answer
 *  to the question that was asked. Campaign 2 (longsession, 2026-07-17) —
 *  live-proven on a real 30-minute benchmark run: when a transient provider
 *  error fires mid-session, the caller (IntelligenceEngine.runWhatShouldISay)
 *  had no way to recognize this string and persisted it into session history
 *  via the default 'store_conversational_only' write policy — the SAME
 *  precedent the leaked-schema-stub guard above already exists for. On a
 *  LATER press, the poisoned `[ASSISTANT]: I couldn't reach the AI
 *  provider...` turn re-enters the prompt as if it were a legitimate prior
 *  answer, and the model — reasonably, given what it was shown — treats the
 *  session as mid error-recovery instead of answering the fresh question
 *  (observed: "That context wasn't part of a meeting transcript, so I don't
 *  have a clarifying question to respond to. What would you like help with?"
 *  on an unrelated later press, traces2/harness-script-a-press-A12.txt).
 *  Matching is exact (the string is a fixed literal, not model-generated
 *  prose), so this can never false-positive on a real answer that happens to
 *  discuss API keys or rate limits. */
const PROVIDER_TRANSPORT_ERROR_TEXT =
  "I couldn't reach the AI provider — this looks like an API key or rate-limit issue. Check your API keys / plan in Settings and try again.";
export function isProviderTransportError(text: string): boolean {
  if (!text) return false;
  // The permanent-rejection line (issue #543) carries the provider's own
  // explanation, so it is matched by its fixed app-authored prefix. So are the
  // sentences a failing custom endpoint or Ollama leaves instead of an answer
  // (2026-12-24): kept as one, "Error: Custom Provider returned HTTP 503" was
  // the last answer the next prompt read, and could replace a good answer as its repair.
  return text.trim() === PROVIDER_TRANSPORT_ERROR_TEXT || isProviderRejectionLine(text) || isProviderErrorProse(text);
}

/** A leading META-COMMENTARY preamble the model sometimes emits before the real
 *  answer — narrating the task instead of just answering. Observed live (E2E
 *  campaign): "No identity question was actually asked. If I'm asking for a
 *  self-introduction, here it is: I'm a critical care nurse…", "The interviewer
 *  is asking about your interest in the role, so you should respond as the
 *  candidate…". We strip a SINGLE leading meta sentence ONLY when substantive
 *  content clearly follows (a colon hand-off, or ≥60 chars of answer after it),
 *  so a real answer that happens to start with a clause is never truncated.
 *
 *  This runs on the FINAL text only, after the answer has streamed, so a
 *  sentence it removes was already on screen. The question branch therefore
 *  takes only the narration the streaming gate holds back too
 *  (planningPreamble.ts: "the/this question is asking / asks / wants / is
 *  looking for"). It used to take any "This is …" / "The question is …"
 *  sentence: "This is Problem 2, merging overlapping bookings." streamed and
 *  was then cut from the shown answer (2026-10-15 benchmark). */
const META_PREAMBLE_RE = /^\s*(?:no (?:identity |actual )?question (?:was|is)[^.:!?]*[.:!?]\s*|(?:the )?interviewer is (?:asking|looking)[^.:!?]*[.:!?]\s*|(?:it )?looks like (?:there'?s|the message)[^.:!?]*[.:!?]\s*|if (?:i'?m|you'?re) asking (?:me )?(?:for|about)[^:]*:\s*|(?:the|this) question (?:is (?:really |basically |essentially |just )?asking|asks|wants|is looking for)[^.:!?]*[.:!?]\s*)+/i;
export function stripMetaPreamble(text: string): string {
  if (!text) return text;
  const m = text.match(META_PREAMBLE_RE);
  if (!m) return text;
  const rest = text.slice(m[0].length).trim();
  // Only strip if a substantive answer remains (avoid turning a short honest
  // "no question was asked" into an empty string).
  if (rest.length >= 60 || /^(i'?m|i |my |here'?s|sure|yeah|so\b)/i.test(rest)) return rest;
  return text;
}

/** A leading FABRICATED-TRANSCRIPT preamble — the model echoes back a
 *  bracket-labeled speaker line ("[INTERVIEWER]: ...", "[ME]: ...",
 *  "[ASSISTANT]: ...") as if continuing the app's own transcript-formatting
 *  convention (this exact `[SPEAKER]: text` shape is real, live prompt
 *  formatting — see ipcHandlers.ts's `[ME]:`/`[INTERVIEWER]:` transcript
 *  turns) instead of producing a plain spoken answer. Campaign 2 longsession
 *  (2026-07-19/20, iteration 52): confirmed live across 6 separate runs
 *  spanning the whole campaign (run-006 B13, run-012 C10, run-028 A13,
 *  run-039 C8, run-044 A13/A17) — the model re-quotes the interviewer's
 *  question back as a fabricated `[INTERVIEWER]:` line, sometimes invents an
 *  entirely fictional prior exchange (`[ME]: ...` / `[ASSISTANT]: ...` turns
 *  that never happened, occasionally using a label that ISN'T one of the
 *  app's real ones, e.g. `[APPLICANT]:` — the model reproducing the SHAPE of
 *  its own transcript formatting even when it invents the exact label),
 *  then — in the cases with real content following — a genuine, substantive
 *  answer. Distinct from `isLeakedInternalTagBlock` (that one matches
 *  snake_case/camelCase pseudo-XML tags like `<injected_context>`; this is
 *  bracket-bare-word speaker labels, a different shape entirely) and from
 *  `META_PREAMBLE_RE` above (that one matches narrating-the-task prose, not
 *  a literal transcript-formatted line). Strip ONE OR MORE leading bracket-
 *  speaker lines/paragraphs ONLY when real, substantive content clearly
 *  follows (mirrors `stripMetaPreamble`'s own "never touch a genuinely
 *  fabricated-but-otherwise-real answer's real content" discipline) — if
 *  the fabricated block is the WHOLE answer (e.g. run-012 C10's bare
 *  `[ASSISTANT]: what would you like help with?`), leave it untouched here;
 *  `isLeakedAnswerArtifact` below catches that whole-answer case instead so
 *  the caller's empty-answer/regeneration path takes over rather than this
 *  cleanup silently blanking a non-empty string. */
// Matches ONE leading "[LABEL]:" or "[LABEL ...]:" tag (the label itself
// only — up to and including the colon and any immediately-following
// spaces — NOT the rest of the line/paragraph, since a real answer's
// content can legitimately span multiple lines with no early newline and
// must never be swallowed as if it were "part of the label's line"; a
// first, over-eager draft of this function did exactly that and silently
// discarded real paragraphs, caught by this file's own test suite before
// shipping). SPEAKER is a short bare word/phrase, optionally with a
// parenthetical (e.g. "[ASSISTANT (PREVIOUS SUGGESTION)]:") — deliberately
// excludes anything that reads like a real prompt-structure XML/snake_case
// tag (that's `isLeakedInternalTagBlock`'s job) by requiring plain
// letters/spaces only inside the brackets.
const FABRICATED_SPEAKER_LABEL_RE = /^\s*\[([A-Za-z][A-Za-z ]{0,30})(?:\([^)]{0,60}\))?\]\s*:\s*/;
// A label that marks the START of the model's own answer, once found —
// everything after it (however long, however many paragraphs) is kept
// verbatim as real content; only the label itself is removed.
const ANSWER_MARKER_LABEL_RE = /^assistant$/i;

/** Strip a leading run of fabricated `[SPEAKER]:` transcript blocks.
 *
 *  Two distinct behaviors depending on the label found, applied in a
 *  bounded loop (max 6 leading blocks — this shape has never been observed
 *  with more than 2-3 fabricated turns):
 *    - A non-answer label (`[INTERVIEWER]:`, `[ME]:`, `[APPLICANT]:`, or
 *      anything else that isn't recognized as the answer marker) is a
 *      fabricated re-quoted question or fabricated prior turn — discard
 *      the WHOLE paragraph it opens (up to the next blank line or the next
 *      bracket-label line), then keep scanning for more leading blocks.
 *    - An answer-marker label (`[ASSISTANT]:`) means everything AFTER the
 *      label — however long, spanning any number of paragraphs — is kept
 *      byte-for-byte as the real answer; only the label prefix itself is
 *      removed, and scanning stops immediately (this is where the real
 *      content is presumed to start).
 *
 *  Campaign 2 longsession (2026-07-19/20, iteration 52): confirmed live
 *  across 6 separate runs spanning the whole campaign (run-006 B13,
 *  run-012 C10, run-028 A13, run-039 C8, run-044 A13/A17) — the model
 *  re-quotes the interviewer's question as a fabricated `[INTERVIEWER]:`
 *  line (this exact `[SPEAKER]: text` shape is real, live prompt
 *  formatting — see ipcHandlers.ts's `[ME]:`/`[INTERVIEWER]:` transcript
 *  turns — the model is reproducing its own prompt's formatting
 *  convention), sometimes invents an entirely fictional prior exchange,
 *  then — in the cases with real content following — a genuine,
 *  substantive answer, frequently itself opened with a fabricated
 *  `[ASSISTANT]:` label (run-044 A13's exact shape). Distinct from
 *  `isLeakedInternalTagBlock` (matches snake_case/camelCase pseudo-XML
 *  tags like `<injected_context>`; this is bracket-bare-word speaker
 *  labels, a different shape) and from `META_PREAMBLE_RE` above (matches
 *  narrating-the-task prose, not a literal transcript-formatted line).
 *
 *  Returns the ORIGINAL text unchanged if, after discarding every
 *  non-answer block found, no answer-marker was seen AND the remaining
 *  text is too short to be a real answer (mirrors `stripMetaPreamble`'s
 *  own length gate — the SAME 60-char threshold, so `stripFabricated
 *  TranscriptPreamble`/`isFabricatedTranscriptOnly` never disagree on
 *  where "real content" begins) — the whole-answer fabricated-only case
 *  (no real content at all, e.g. run-012 C10's bare `[ASSISTANT]: what
 *  would you like help with?` — 31 chars after the label, below the
 *  threshold) is intentionally left for `isLeakedAnswerArtifact`/
 *  `isFabricatedTranscriptOnly` to catch instead, so this cleanup never
 *  silently blanks a non-empty string down to nothing. */
const MIN_REAL_ANSWER_CHARS_AFTER_STRIP = 60;

/** Shared scan: strips leading fabricated `[SPEAKER]:` blocks per the rules
 *  documented on `stripFabricatedTranscriptPreamble` above, and reports
 *  whether anything was stripped alongside the remaining text — the single
 *  source of truth both public functions below build on, so they can never
 *  disagree about where the "real answer" boundary is. */
function scanFabricatedTranscriptPrefix(text: string): { strippedAny: boolean; rest: string } {
  let rest = text;
  let strippedAny = false;
  for (let i = 0; i < 6; i++) {
    const m = rest.match(FABRICATED_SPEAKER_LABEL_RE);
    if (!m) break;
    strippedAny = true;
    const label = m[1].trim();
    if (ANSWER_MARKER_LABEL_RE.test(label)) {
      // Answer marker found — strip ONLY the label, keep every remaining
      // byte (however long) as the real answer, stop scanning.
      rest = rest.slice(m[0].length);
      break;
    }
    // Non-answer label — discard the whole paragraph it opens (up to the
    // next blank line, or immediately if the very next char starts a new
    // bracket-label line with no separating blank line, as in A17's
    // stacked-turns shape).
    const afterLabel = rest.slice(m[0].length);
    const paraEnd = afterLabel.search(/\n\s*\n|\n(?=\s*\[)/);
    rest = paraEnd === -1 ? '' : afterLabel.slice(paraEnd).replace(/^\s*\n+/, '');
  }
  return { strippedAny, rest };
}

export function stripFabricatedTranscriptPreamble(text: string): string {
  if (!text) return text;
  const { strippedAny, rest } = scanFabricatedTranscriptPrefix(text);
  if (!strippedAny) return text;
  const trimmedRest = rest.trim();
  if (trimmedRest.length >= MIN_REAL_ANSWER_CHARS_AFTER_STRIP) return trimmedRest;
  return text;
}

/** Whole-answer version of the above: true when the ENTIRE answer (after
 *  trimming) is nothing but fabricated `[SPEAKER]:` transcript line(s) with
 *  no real content following — e.g. run-012 C10's bare `[ASSISTANT]: what
 *  would you like help with?`. Used by `isLeakedAnswerArtifact` so a
 *  regeneration that produces only this shape is rejected, mirroring how
 *  that function already rejects a bare leaked schema-stub/tag-block. */
export function isFabricatedTranscriptOnly(text: string): boolean {
  if (!text) return false;
  const { strippedAny, rest } = scanFabricatedTranscriptPrefix(text.trim());
  return strippedAny && rest.trim().length < MIN_REAL_ANSWER_CHARS_AFTER_STRIP;
}

/**
 * A **mark pair that faces the wrong way: the first mark closes a word and the second opens one ("two-week** cycle is
 * the **typical rhythm"). Markdown renders neither as bold, so both showed as literal asterisks (live, What to Answer
 * on the Natively API, 2026-11-21: 1 of 512 answers). Marks are paired in order, as markdown pairs them; only a pair of
 * exactly that shape on one line loses its marks. Inline code, "2**8" and "a ** b" are left alone.
 */
export function dropInvertedBoldPairs(text: string): string {
  const s = String(text ?? '');
  const marks: number[] = [];
  let ticks = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '`') ticks++;
    else if (s[i] === '*' && s[i + 1] === '*' && s[i + 2] !== '*' && s[i - 1] !== '*') { if (ticks % 2 === 0) marks.push(i); i++; }
  }
  const drop = new Set<number>();
  for (let k = 0; k + 1 < marks.length; k += 2) {
    const a = marks[k], b = marks[k + 1];
    const inverted = /\S/.test(s[a - 1] ?? '') && /\s/.test(s[a + 2] ?? '')
      && /\s/.test(s[b - 1] ?? '') && /\S/.test(s[b + 2] ?? '') && !s.slice(a, b).includes('\n');
    if (inverted) { drop.add(a); drop.add(b); }
  }
  if (!drop.size) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) { if (drop.has(i)) { i++; continue; } out += s[i]; }
  return out;
}

export function cleanAnswerArtifacts(text: string): string {
  if (!text) return text;
  // A leaked JSON-schema stub carries no answer — blank it so the empty-answer
  // retry/fallback path handles it rather than showing "{"type":"object"}".
  if (isLeakedSchemaStub(text)) return '';
  // Strip a leading fabricated-transcript preamble (e.g. "[INTERVIEWER]: ...")
  // when a real answer follows — BEFORE the meta-preamble strip, since a
  // fabricated speaker tag is a structurally distinct leak from narrating-
  // the-task prose and the two can legitimately stack (a fabricated
  // "[INTERVIEWER]: ..." line followed by "The interviewer is asking...").
  text = stripFabricatedTranscriptPreamble(text);
  // Strip a leading meta-commentary preamble when a real answer follows.
  text = stripMetaPreamble(text);
  const fences: string[] = [];
  let out = text.replace(CODE_FENCE_RE, (m) => {
    fences.push(m);
    return `FENCE${fences.length - 1}`;
  });

  // Empty bullet lines (just a marker, optionally repeated: "* *", "- -").
  out = out.replace(/^[ \t]*(?:[-*•+][ \t]*)+$/gm, '');
  // A bullet marker dangling at the end of the whole answer.
  out = out.replace(/(?:\s)[-*•+][ \t]*$/g, '');
  // Bullet lines whose content is only punctuation ("* .", "- :").
  out = out.replace(/^[ \t]*[-*•+][ \t]+[.,:;]*[ \t]*$/gm, '');
  // Collapse the blank-line runs the removals leave behind.
  out = out.replace(/\n{3,}/g, '\n\n');
  out = dropInvertedBoldPairs(out);

  fences.forEach((f, i) => { out = out.replace(`FENCE${i}`, () => f); });
  return out.trim();
}

// ── Diversity guard ──────────────────────────────────────────────────────────

/** Visible scaffold labels users reported as robotic. Used both to DETECT
 *  template reuse and to strip labels in speakable compression. */
export const SCAFFOLD_LABEL_RE = /^[ \t]*(?:\*\*)?(The Honest Gap|Why It'?s Manageable|How I'?d Close It|Speakable Final Answer|Short Fit Summary|Matching Experience|Matching Skills\/Projects|Why This Role|Direct Answer|Strong Example(?:\s*\/\s*STAR)?|Why It Matters For This Role|Short Closing Line|Best \/ Relevant Project|What I Built|Tech Stack|My Role|Impact \/ Why It Matters|Polite Opening|Flexible Range \/ Expectation|Justification)(?:\*\*)?\s*:/gim;

/** Grounding-campaign2 (2026-07-22): a model-invented bold pseudo-header
 *  ("**Generalization beyond translation:**") that is NOT in the closed
 *  SCAFFOLD_LABEL_RE list above, but is stripped by the exact same generic
 *  rule inside compressToSpeakable (see there). Exported so callers can
 *  decide whether to invoke compressToSpeakable without duplicating the
 *  pattern — this is what fixed the B14 harness failure (a raw bold header
 *  leaking into the spoken answer because SCAFFOLD_LABEL_RE never matched
 *  it, so compressToSpeakable's own generic strip never got a chance to run). */
export const BOLD_PSEUDO_HEADER_RE = /^[ \t]*\*\*([^*\n]{1,40}?):\*\*[ \t]*/gm;

const WORD_RE = /[a-z0-9']+/g;

const firstSentence = (text: string): string => {
  const t = text.trim().replace(CODE_FENCE_RE, '');
  const m = t.match(/^[^.!?\n]{8,200}[.!?]/);
  return (m ? m[0] : t.slice(0, 120)).toLowerCase().replace(/\s+/g, ' ').trim();
};

const tokenSet = (text: string): Set<string> => {
  const set = new Set<string>();
  const lower = text.toLowerCase().replace(CODE_FENCE_RE, '');
  for (const m of lower.match(WORD_RE) || []) if (m.length > 2) set.add(m);
  return set;
};

const jaccard = (a: Set<string>, b: Set<string>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
};

// ── Stronger-repetition helpers (spoken-answer-quality sprint, 2026-06-15) ─────

/** The normalized first 8 spoken words (fence-stripped) — the "opening window". Eight
 *  words is the stem two answers share when they "start the same way" even if word 9+
 *  diverges ("I think the useful part of my background is …"). */
const OPENING_WINDOW_WORDS = 8;
const openingWindow = (text: string): string => {
  const t = text.replace(CODE_FENCE_RE, ' ').toLowerCase();
  const words = (t.match(/[a-z0-9']+/g) || []).slice(0, OPENING_WINDOW_WORDS);
  return words.join(' ');
};

/** A coarse sentence skeleton: per sentence (first word + a length bucket), joined. Two
 *  answers with the same skeleton open the same way and run the same lengths — a canned
 *  shape even when the nouns differ. */
const sentenceSkeleton = (text: string): string => {
  const t = text.replace(CODE_FENCE_RE, ' ').trim();
  const sentences = t.split(/[.!?]+\s+/).filter((s) => s.trim().length > 0).slice(0, 6);
  return sentences
    .map((s) => {
      const words = s.toLowerCase().match(/[a-z0-9']+/g) || [];
      const first = words[0] || '';
      const bucket = words.length <= 6 ? 's' : words.length <= 14 ? 'm' : 'l';
      return `${first}:${bucket}`;
    })
    .join('|');
};

/** Corporate-phrase cluster fingerprint (reuses the humanizer's banned-filler set). */
const CORPORATE_CLUSTER_RE: ReadonlyArray<RegExp> = [
  /\bunique blend\b/i, /\btechnical rigor\b/i, /\bdata[- ]driven\b/i, /\bactionable insights?\b/i,
  /\bbusiness objectives\b/i, /\bproven track record\b/i, /\bmove the needle\b/i, /\bbridge the gap\b/i,
  /\bhigh[- ]impact\b/i, /\brobust and scalable\b/i, /\bstrategic mindset\b/i, /\bbest[- ]in[- ]class\b/i,
  /\bhigh[- ]performance\b/i, /\bseamless\b/i, /\bdeep expertise\b/i, /\bresults[- ]oriented\b/i,
];
const corporateCluster = (text: string): string => {
  const hits: string[] = [];
  for (const re of CORPORATE_CLUSTER_RE) { const m = text.match(re); if (m) hits.push(m[0].toLowerCase()); }
  return hits.sort().join('|');
};

/** Which of the known projects this answer leans on (first mention wins). Case-insensitive
 *  whole-word match. Used to detect "same project reused when another was available". */
const projectMentionedIn = (text: string, projects?: string[]): string | undefined => {
  if (!projects || projects.length === 0) return undefined;
  const lower = text.toLowerCase();
  for (const p of projects) {
    const name = (p || '').trim();
    if (name.length < 2) continue;
    const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(lower)) return name.toLowerCase();
  }
  return undefined;
};

export interface AnswerFingerprint {
  firstSentence: string;
  tokens: Set<string>;
  scaffoldLabels: string;     // sorted labels joined — template signature
  answerType: string;
  question: string;
  // Stronger-repetition signals (2026-06-15):
  opening: string;            // first 8-12 spoken words
  skeleton: string;           // sentence skeleton (first word + length bucket per sentence)
  corporate: string;          // sorted corporate-phrase cluster
  project?: string;           // dominant grounded project leaned on (when projects supplied)
}

export type RepetitionReason =
  | 'same_first_sentence'
  | 'same_scaffold'
  | 'near_duplicate'
  | 'same_opening_window'
  | 'same_skeleton'
  | 'same_corporate_cluster'
  | 'same_project_reused';

export interface RepetitionVerdict {
  repeated: boolean;
  reason?: RepetitionReason;
  /** Jaccard similarity to the closest prior answer (debug only). */
  similarity: number;
  /** When reason==='same_project_reused', an unused grounded project to prefer instead. */
  suggestedProject?: string;
}

export interface DiversityCheckOpts {
  /** Grounded project names available this session (for same_project_reused detection). */
  availableProjects?: string[];
}

const fingerprint = (answer: string, answerType: string, question: string, projects?: string[]): AnswerFingerprint => {
  SCAFFOLD_LABEL_RE.lastIndex = 0;
  const labels = [...answer.matchAll(SCAFFOLD_LABEL_RE)].map(m => m[1].toLowerCase()).sort().join('|');
  return {
    firstSentence: firstSentence(answer),
    tokens: tokenSet(answer),
    scaffoldLabels: labels,
    answerType,
    question: question.toLowerCase().trim(),
    opening: openingWindow(answer),
    skeleton: sentenceSkeleton(answer),
    corporate: corporateCluster(answer),
    project: projectMentionedIn(answer, projects),
  };
};

/** Structured / code-bearing answers are never repetition-checked (their shape is
 *  intentional). Mirrors the fence guard used elsewhere. */
const CODE_OR_STRUCTURED_TYPES = new Set([
  'coding_question_answer', 'dsa_question_answer', 'system_design_answer',
  'debugging_question_answer', 'lecture_answer',
]);
const isStructuredOrCode = (answer: string, answerType: string): boolean => {
  if (CODE_OR_STRUCTURED_TYPES.has(answerType)) return true;
  CODE_FENCE_RE.lastIndex = 0;
  return CODE_FENCE_RE.test(answer);
};

/**
 * Are two questions the SAME ASK phrased differently? ("what are your main
 * skills?" / "what are your technical skills?") A factual answer legitimately
 * repeats for synonymous questions — only flag reuse across genuinely
 * DIFFERENT asks. Token-Jaccard over content words, ≥0.6 = same ask.
 */
export const isSameAsk = (a: string, b: string): boolean => {
  if (a === b) return true;
  const ta = tokenSet(a); const tb = tokenSet(b);
  return jaccard(ta, tb) >= 0.6;
};

/** Near-duplicate threshold — two answers to DIFFERENT questions sharing >72%
 *  of their content words read as the same canned answer. */
const NEAR_DUP_JACCARD = 0.72;

/** How many recent answers the OPENING / SKELETON / CORPORATE / PROJECT checks compare
 *  against (the sprint asks for "last 3 spoken answers"). Near-duplicate keeps the full
 *  window since it benefits from more history. */
const RECENT_WINDOW = 3;

export class AnswerDiversityGuard {
  private history: AnswerFingerprint[] = [];
  constructor(private maxItems = 20) {}

  /**
   * Classify a candidate answer against session history. Does NOT record.
   * `opts.availableProjects` enables the "same project reused when another was available"
   * check. Structured/code answers short-circuit to not-repeated (their shape is intentional).
   */
  check(answer: string, answerType: string, question: string, opts?: DiversityCheckOpts): RepetitionVerdict {
    if (isStructuredOrCode(answer, answerType)) return { repeated: false, similarity: 0 };

    const fp = fingerprint(answer, answerType, question, opts?.availableProjects);
    const recent = this.history.slice(-RECENT_WINDOW);
    let maxSim = 0;

    for (const prev of this.history) {
      // The SAME ASK (exact repeat or a synonymous phrasing) legitimately re-yields the
      // same factual answer. Only flag reuse across genuinely DIFFERENT asks.
      if (isSameAsk(prev.question, fp.question)) continue;
      const sim = jaccard(prev.tokens, fp.tokens);
      if (sim > maxSim) maxSim = sim;
      if (fp.firstSentence.length >= 12 && prev.firstSentence === fp.firstSentence) {
        return { repeated: true, reason: 'same_first_sentence', similarity: sim };
      }
      if (fp.scaffoldLabels && prev.scaffoldLabels === fp.scaffoldLabels && sim >= 0.45) {
        return { repeated: true, reason: 'same_scaffold', similarity: sim };
      }
      if (sim >= NEAR_DUP_JACCARD) {
        return { repeated: true, reason: 'near_duplicate', similarity: sim };
      }
    }

    // Stronger checks against the LAST 3 only. Each requires non-trivial token overlap so
    // two genuinely different answers that merely share a stock opener aren't over-flagged.
    for (const prev of recent) {
      if (isSameAsk(prev.question, fp.question)) continue;
      const sim = jaccard(prev.tokens, fp.tokens);
      // Same opening window (first 8 words) — the "every answer starts the same" tell.
      if (fp.opening && fp.opening === prev.opening && fp.opening.split(' ').length >= OPENING_WINDOW_WORDS) {
        return { repeated: true, reason: 'same_opening_window', similarity: sim };
      }
      // Same sentence skeleton + meaningful overlap — a canned shape.
      if (fp.skeleton && fp.skeleton === prev.skeleton && fp.skeleton.includes('|') && sim >= 0.3) {
        return { repeated: true, reason: 'same_skeleton', similarity: sim };
      }
      // Same corporate-phrase cluster (2+ shared filler phrases) — robotic repetition.
      if (fp.corporate && fp.corporate === prev.corporate && fp.corporate.includes('|')) {
        return { repeated: true, reason: 'same_corporate_cluster', similarity: sim };
      }
      // Same project reused when a DIFFERENT grounded project is available.
      if (fp.project && prev.project === fp.project && opts?.availableProjects?.length) {
        const unused = opts.availableProjects.find(
          (p) => p && p.toLowerCase() !== fp.project && !this.history.some((h) => h.project === p.toLowerCase()),
        );
        if (unused) {
          return { repeated: true, reason: 'same_project_reused', similarity: sim, suggestedProject: unused };
        }
      }
    }

    return { repeated: false, similarity: maxSim };
  }

  /** Record a delivered answer. */
  record(answer: string, answerType: string, question: string, opts?: DiversityCheckOpts): void {
    this.history.push(fingerprint(answer, answerType, question, opts?.availableProjects));
    if (this.history.length > this.maxItems) this.history.splice(0, this.history.length - this.maxItems);
  }

  reset(): void { this.history = []; }
  get size(): number { return this.history.length; }
}

/**
 * Deterministically vary a repeated spoken answer's OPENING so back-to-back answers don't
 * start identically. Rotates the leading clause to a different natural opener based on a
 * stable index, WITHOUT changing any facts after the first sentence. Fence-safe (returns
 * input untouched if a code block is present). Used when an LLM repair isn't worth a
 * round-trip. The goal is just to break the "every answer opens the same" tell.
 */
const NATURAL_OPENERS = [
  'Honestly, ', 'The way I\'d put it, ', 'For me, ', 'In practice, ', 'Realistically, ',
];
export function varySpokenOpening(answer: string, rotation: number): string {
  if (!answer) return answer;
  CODE_FENCE_RE.lastIndex = 0;
  if (CODE_FENCE_RE.test(answer)) return answer;
  const trimmed = answer.trimStart();
  // Don't stack openers: if it already starts with a hedge/opener, leave it.
  if (/^(honestly|the way|for me|in practice|realistically|i think|the honest|i'?d be upfront|what i)\b/i.test(trimmed)) {
    return answer;
  }
  const opener = NATURAL_OPENERS[((rotation % NATURAL_OPENERS.length) + NATURAL_OPENERS.length) % NATURAL_OPENERS.length];
  // Lowercase the first letter of the original lead so the opener reads naturally.
  const rest = trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
  return opener + rest;
}

/** The one-shot LLM repair instruction for a repeated answer. */
export const DIVERSITY_REPAIR_INSTRUCTION =
  'Rewrite the answer naturally. Do not reuse the previous answer\'s shape, opening sentence, or section labels. No headings unless the user asked for structure. Keep the same facts and grounding.';

/**
 * Last-resort compression: strip visible scaffold labels and collapse a
 * templated answer into speakable prose. Deterministic — used when a repair
 * still repeats or no LLM is available.
 */
export function compressToSpeakable(answer: string): string {
  if (!answer) return answer;
  // FENCE SAFETY (2026-06-14): speakable compression strips scaffold labels + bullets +
  // newlines to make prose. If the answer contains a fenced code block (``` … ```) or
  // a Mermaid/diagram block, compressing would DELETE the code (the old behavior:
  // `replace(CODE_FENCE_RE, '')`) and mangle the rest. A code/diagram answer is never
  // "speakable prose" anyway, so leave it untouched.
  CODE_FENCE_RE.lastIndex = 0;
  if (CODE_FENCE_RE.test(answer)) return answer;
  let out = answer;
  // Prefer the "Speakable Final Answer" body when present — it IS the prose form.
  const speakable = out.match(/Speakable Final Answer\s*:?\s*\n?([\s\S]+?)(?=\n[A-Z][\w /]+:|$)/i);
  if (speakable && speakable[1].trim().length >= 40) {
    out = speakable[1];
  } else {
    SCAFFOLD_LABEL_RE.lastIndex = 0;
    out = out.replace(SCAFFOLD_LABEL_RE, '');
  }
  // Audit 2026-06-16 (H2): SCAFFOLD_LABEL_RE is a CLOSED list — a model that invents
  // its OWN markdown structure (`## headers`, `**Summary:**`, markdown tables) slips
  // past it into a "spoken" answer. A spoken answer is read aloud, so headings/tables
  // are never appropriate here. Strip them generically (this runs ONLY after the
  // fence-safety early return above, so real code/diagram answers are untouched):
  //  - ATX headers (`#`..`######` at line start) → drop the marker, keep the text
  //  - markdown table separator rows (`|---|---|`) → drop the row
  //  - table cell rows (`| a | b |`) → flatten the pipes to ", " so the content survives as prose
  //  - leading bold "label:" emphasis the model uses as a pseudo-header (`**Use cases:**`)
  BOLD_PSEUDO_HEADER_RE.lastIndex = 0;
  out = out
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')              // ATX header markers
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/gm, '') // table separator rows
    .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_m, cells) => String(cells).split('|').map((c) => c.trim()).filter(Boolean).join(', ')) // table data rows → prose
    .replace(BOLD_PSEUDO_HEADER_RE, '');  // bold pseudo-header "**Label:**"
  out = out.replace(/^[ \t]*[-*•+][ \t]+/gm, '').replace(/\n{2,}/g, ' ').replace(/\s+/g, ' ').trim();
  return cleanAnswerArtifacts(out);
}
