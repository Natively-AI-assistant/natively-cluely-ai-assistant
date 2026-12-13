// generateStructured.ts (Phase 7)
// A reusable, provider-agnostic "generate a validated JSON object" helper for the meeting
// notes pipeline. It never depends on provider JSON guarantees — it ALWAYS runs the ladder:
//
//   build prompt (system + JSON shape hint)
//     → LLM call (LLMHelper.generateMeetingSummary: scope-gated, provider fallback chain)
//     → extract JSON (fence-strip / first-{..last-})
//     → validate (caller-supplied schema validator with repair/coercion)
//     → if invalid: ONE repair retry (send the raw output + errors back, ask for fixed JSON)
//     → if still invalid: caller fallback() or { ok:false }
//
// This is the single choke point every meeting-note LLM call should use (chunk atoms,
// optional direct/long-context summary, follow-up draft).
//
// Privacy: this module sends only what the caller passes in `userContent`/`systemPrompt`.
// The meeting pipeline always passes summary-safe content (no raw reference-file bodies),
// and the underlying generateMeetingSummary honors providerDataScopes.post_call_summary.

import type { LLMHelper } from '../../LLMHelper';

// Shared timeout budget for the meeting-notes writing calls (prose polish, follow-up
// drafts, title naming) — everything on this pipeline that is NOT the chunk-extraction
// call. Those calls inherited the 8s default forever; on a real production run the
// sibling extraction call (ChunkSummaryGenerator, raised to 60s/'extraction') finished a
// 3.5k-char meeting in 7,996ms against the OLD 8,000ms cap — 4ms to spare. The
// non-extraction calls observed 1.8-4.2s that same run, so 30s is >7x the slowest
// observed call while still failing a stuck request well before it would stall the
// meeting save for a full minute. Deliberately lower than the 60s extraction budget:
// these are writing tasks (prose polish, drafting, naming), not the benchmarked
// structured-extraction route, and should fail back to a cheaper provider sooner than
// extraction does if something is actually wrong.
export const NOTE_CALL_TIMEOUT_MS = 30000;

export interface StructuredValidation<T> {
  ok: boolean;
  data?: T;
  errors: string[];
  repaired: boolean;
}

export interface GenerateStructuredOptions<T> {
  /** Human/schema name, used in the repair prompt. */
  schemaName: string;
  /** Example JSON appended to the prompt to anchor the shape. */
  jsonShapeHint: string;
  /** System prompt (rules). */
  systemPrompt: string;
  /** User content (the transcript chunk / summary inputs). */
  userContent: string;
  /** Validate + repair the parsed value. Must never throw. */
  validate: (raw: unknown) => StructuredValidation<T>;
  /** The LLM helper to route through. */
  llmHelper: LLMHelper;
  /** Optional deterministic fallback when the LLM cannot produce valid output. */
  fallback?: () => T;
  /** Disable the one repair retry (default: enabled). */
  disableRepairRetry?: boolean;
  /** Per-call routing/budget overrides passed straight to LLMHelper.generateMeetingSummary. */
  callOpts?: { purpose?: 'extraction'; timeoutMs?: number };
}

export interface GenerateStructuredResult<T> {
  ok: boolean;
  data?: T;
  raw: string;
  errors: string[];
  repaired: boolean;
  usedFallback: boolean;
}

/** Extract the most likely JSON object substring from a raw LLM response. */
export function extractJsonObject(raw: string): unknown | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = (fenced?.[1] || text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
      const object = candidate.slice(first, last + 1);
      try { return JSON.parse(object); } catch { /* fall through */ }
      // The object is there but its punctuation is off: a model writing a long
      // reply loses count of its closing brackets, or leaves a comma before one.
      // Measured 2026-12-13 on the benchmark corpus: 3-7% of extraction replies,
      // each costing a repair call that writes the whole reply again. Putting the
      // brackets right changes no value, so it is done here instead. Not for a
      // reply that goes on after its last "}" (it was cut off mid-item, and what
      // is missing cannot be put back): that still fails and is repaired or
      // dropped as before.
      if (/^[\s\]},]*$/.test(candidate.slice(last + 1))) {
        try { return JSON.parse(repairJsonStructure(object)); } catch { /* fall through */ }
      }
    }
    return null;
  }
}

/**
 * JSON text with its brackets and commas put right. Strings are not touched.
 *   - a closer closes back to the nearest bracket of its own kind, closing on
 *     the way what the model left open ("[1,2}" ends the list, then the object);
 *   - a closer with no bracket of its kind open is dropped, and so is one that
 *     would end the whole object while more of it follows (closed early);
 *   - a key met inside a list ends the list first (the model forgot its "]");
 *   - a comma before a closer is dropped;
 *   - one bracket still open at the end is closed (the model stopped a closer
 *     short); more than one open means the reply was cut off, and it is
 *     returned as it came.
 * A reply cut off, or wrong in any other way, still fails to parse and goes to
 * the repair call as before.
 */
export function repairJsonStructure(json: string): string {
  let out = '';
  const open: string[] = [];
  const close = () => { out = out.replace(/,\s*$/, '') + (open.pop() === '{' ? '}' : ']'); };
  /** The index after the string that starts at `from`, or -1 when it never ends. */
  const stringEnd = (from: number): number => {
    for (let j = from + 1; j < json.length; j++) {
      if (json[j] === '\\') j++;
      else if (json[j] === '"') return j + 1;
    }
    return -1;
  };
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (ch === '"') {
      const end = stringEnd(i);
      if (end === -1) return json;
      // "key": inside a list: the list was never closed.
      if (/^\s*:/.test(json.slice(end, end + 8))) {
        const hadComma = /,\s*$/.test(out);
        while (open.length > 1 && open[open.length - 1] === '[') close();
        if (hadComma && !/[,{]\s*$/.test(out)) out += ',';
      }
      out += json.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === '{' || ch === '[') { open.push(ch); out += ch; continue; }
    if (ch === '}' || ch === ']') {
      const at = open.lastIndexOf(ch === '}' ? '{' : '[');
      if (at === -1) continue;
      if (at === 0 && /[^\s}\]]/.test(json.slice(i + 1))) continue;
      while (open.length > at) close();
      continue;
    }
    out += ch;
  }
  if (open.length > 1) return json;
  while (open.length > 0) close();
  return out;
}
function buildPrompt(systemPrompt: string, jsonShapeHint: string): string {
  return `${systemPrompt}

Output ONLY a single valid JSON object. No markdown fences, no comments, no prose before or after.
Return exactly this JSON shape:
${jsonShapeHint}`;
}

export async function generateStructured<T>(opts: GenerateStructuredOptions<T>): Promise<GenerateStructuredResult<T>> {
  const system = buildPrompt(opts.systemPrompt, opts.jsonShapeHint);

  // Attempt 1: primary generation.
  let raw = '';
  try {
    raw = await opts.llmHelper.generateMeetingSummary(system, opts.userContent, system, opts.callOpts) || '';
  } catch (e) {
    raw = '';
  }

  let parsed = extractJsonObject(raw);
  let result = opts.validate(parsed);
  if (result.ok && result.data !== undefined) {
    return { ok: true, data: result.data, raw, errors: result.errors, repaired: result.repaired, usedFallback: false };
  }

  // Attempt 2: one repair retry — show the model its own (bad) output + the errors.
  // Not when nothing came back (every provider failed or timed out): the repair
  // prompt carries neither the transcript nor the notes, so with no output to
  // correct the model could only return nothing or make something up.
  if (!opts.disableRepairRetry && raw.trim()) {
    const repairSystem = `You returned JSON that failed validation for "${opts.schemaName}".
Fix it and return ONLY corrected JSON matching the required shape. No prose, no fences.

Validation errors:
${(result.errors.length ? result.errors : ['invalid or missing JSON']).map(e => `- ${e}`).join('\n')}

Required JSON shape:
${opts.jsonShapeHint}`;
    const repairUser = `Previous output to correct:\n${raw || '(empty)'}`;
    let repairRaw = '';
    try {
      repairRaw = await opts.llmHelper.generateMeetingSummary(repairSystem, repairUser, repairSystem, opts.callOpts) || '';
    } catch {
      repairRaw = '';
    }
    const repairedParsed = extractJsonObject(repairRaw);
    const repairedResult = opts.validate(repairedParsed);
    if (repairedResult.ok && repairedResult.data !== undefined) {
      return { ok: true, data: repairedResult.data, raw: repairRaw, errors: repairedResult.errors, repaired: true, usedFallback: false };
    }
    // Keep the better of the two error sets for telemetry.
    raw = repairRaw || raw;
    result = repairedResult;
  }

  // Attempt 3: deterministic fallback.
  if (opts.fallback) {
    return { ok: true, data: opts.fallback(), raw, errors: result.errors, repaired: true, usedFallback: true };
  }

  return { ok: false, raw, errors: result.errors.length ? result.errors : ['failed to produce valid JSON'], repaired: result.repaired, usedFallback: false };
}
