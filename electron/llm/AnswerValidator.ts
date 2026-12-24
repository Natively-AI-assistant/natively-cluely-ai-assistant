import type { AnswerType } from './AnswerPlanner';
import { CODING_SECTIONS as CANONICAL_CODING_SECTIONS, stripVerificationSpec, type CodingShape } from './codingContract';
import type { ExplicitCodingContract } from './codingFollowup';

export interface CodingAnswer {
  approach: string;
  technique: string;
  language: string;
  code: string;
  dryRun: string;
  complexity: string;
  interviewerFollowUpPoints: string[];
}

export interface AnswerValidationResult {
  ok: boolean;
  missingSections: string[];
  hasCodeBlock: boolean;
  hasComplexity: boolean;
  repaired?: string;
}

// Single source of truth — shared with every prompt surface via codingContract.
const CODING_SECTIONS = [...CANONICAL_CODING_SECTIONS];

const REQUIRED_MARKDOWN_HEADINGS = CODING_SECTIONS.map(section => `## ${section}`);

// Blanks within the header's own line, and each optional part takes the blanks
// after it. As `\s*#{0,3}\s*(?:\*\*)?\s*…` they crossed line ends and a run of
// empty lines was retried in every combination: 250 empty lines in an answer (a
// small local model that loops) took 0.6 s of the main thread, 500 took 8 s.
const B = '[^\\S\\r\\n]*';
const sectionHeader = (label: string): RegExp =>
  new RegExp(`^${B}(?:#{1,3}${B})?(?:\\*\\*${B})?(?:${label})${B}(?:\\*\\*${B})?(?:[:\\-–—]${B})?$`, 'im');

// The SAME label alternations as `sectionHeader`, but requiring a real markdown
// heading (`#`..`###`) and refusing the bold form. Kept beside the aliases so
// the two cannot drift apart.
const markdownSectionHeader = (label: string): RegExp =>
  new RegExp(`^${B}#{1,3}\\s+(?:${label})${B}(?:[:\\-–—]${B})?$`, 'im');

const SECTION_LABELS: Record<string, string> = {
  Approach: 'Approach',
  // The pre-2026-09-29 heading "Technique / Data Structure / Algorithm Used" is
  // still accepted, so stored answers and custom instructions keep validating.
  Technique:
    'Technique|Data Structure|Algorithm Used|Technique \\/ Data Structure \\/ Algorithm Used',
  Code: 'Code',
  'Dry Run': 'Dry Run',
  Complexity: 'Complexity',
  'Interviewer Follow-up Points': 'Interviewer Follow-up Points|Follow-up Points|Follow-ups',
};

const SECTION_ALIASES: Record<string, RegExp[]> = Object.fromEntries(
  Object.entries(SECTION_LABELS).map(([section, label]) => [section, [sectionHeader(label)]]),
);

const SECTION_MARKDOWN_HEADERS: Record<string, RegExp[]> = Object.fromEntries(
  Object.entries(SECTION_LABELS).map(([section, label]) => [section, [markdownSectionHeader(label)]]),
);

const hasSection = (answer: string, section: string): boolean =>
  SECTION_ALIASES[section]?.some(pattern => pattern.test(answer)) ?? false;

// Strips CLOSED fences, then any UNTERMINATED trailing fence.
//
// Code-review 2026-08-13: the non-greedy `[\s\S]*?` needs a closing ``` to
// match, so an answer cut off inside its code block kept the whole block. That
// is not an edge case on this branch — MAX_STREAM_OUTPUT_CHARS (client) and
// AI_STREAM_MAX_OUTPUT_TOKENS (server) both cut mid-token, and a coding answer
// is usually inside a fence at that point. Every caller here treats the result
// as PROSE (complexity extraction, canonical-heading detection), so leaking
// code into it published a Big-O from a discarded approach — "# brute force is
// O(n^2), too slow" — as the shipped answer's official Complexity section.
const stripFencedCode = (answer: string): string =>
  answer.replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/, ' ');
// "Did the model start OUR canonical scaffold?" — a canonical section LABEL
// written as a real markdown heading. Both halves must hold on the SAME
// heading, which is what the previous two-term conjunction (any canonical label
// anywhere, in any style) AND (any `##` heading anywhere) could not express:
// a model writing `## Solution` in its own words plus a bold `**Complexity**`
// satisfied both terms separately and was fed back into the lossy repair.
const usesCanonicalSectionHeadings = (answer: string): boolean => {
  const prose = stripFencedCode(answer);
  return CODING_SECTIONS.some(section =>
    SECTION_MARKDOWN_HEADERS[section]?.some(pattern => pattern.test(prose)) ?? false,
  );
};

const hasCodeBlock = (answer: string): boolean => /```[a-zA-Z0-9+#-]*\n[\s\S]+?```/.test(answer);
const hasLanguageTaggedCodeBlock = (answer: string): boolean => /```[a-zA-Z0-9+#-]+\n[\s\S]+?```/.test(answer);
// Big-O may be wrapped in LaTeX ($O(n)$ / \(O(n)\)), backticks (`O(n)`), or bare.
// Allow an optional opener (`$`, `\(`, backtick) between the label and the O(.
const hasComplexity = (answer: string): boolean =>
  /\bTime(?:\s+Complexity)?\s*:?\s*(?:`|\$|\\\()?\s*O\s*\(/i.test(answer)
  && /\bSpace(?:\s+Complexity)?\s*:?\s*(?:`|\$|\\\()?\s*O\s*\(/i.test(answer);

const isCodingType = (answerType: AnswerType): boolean =>
  answerType === 'coding_question_answer' || answerType === 'dsa_question_answer';

/**
 * "We never classified this", NOT "we determined this is not coding"
 * (2026-08-02). AnswerPlanner assigns `unknown_answer` from a single
 * condition — `if (!question) answerType = 'unknown_answer'` (AnswerPlanner.ts
 * ~:2527) — so it is the ABSENCE of a classification, reached whenever no
 * question could be extracted (empty transcript, Ambient AI Chat suppressing
 * STT, a screen/DOM-only press with no spoken or typed question).
 *
 * That distinction is load-bearing for the two scaffold detectors below. Their
 * entire premise (see detectAndExtractScaffoldMisfire's doc comment) is that a
 * real negotiation/behavioral/lecture answer "has no reason to ever contain"
 * coding vocabulary — true of answers KNOWN to be non-coding, false of
 * unclassified ones. A user who captures a coding problem from their browser
 * and presses "What should I say?" without ever asking a question out loud gets
 * `unknown_answer` plus a legitimate coding answer carrying exactly the
 * fingerprint these detectors treat as proof of contamination: `## Approach`,
 * `## Code`, `## Complexity`, `O(n)`. Both detectors then fire on a correct
 * answer — extraction discards the real content as scaffold, and the
 * unrecovered path replaces the whole answer via bounded regeneration.
 * Observed live 2026-08-01 (two of three presses destroyed).
 *
 * Treat unclassified as out of scope for both, matching the codebase's
 * established preference for shipping intact content over silently discarding
 * real answers. `general_meeting_answer` is deliberately NOT included: it is a
 * real classification reached only when a question EXISTS, and is pinned by
 * ScaffoldMisfireExtraction_2026_07_18.test.mjs.
 */
const isUnclassifiedType = (answerType: AnswerType): boolean =>
  answerType === 'unknown_answer';

const startsWithCodeLikeContent = (answer: string): boolean => {
  const trimmed = answer.trimStart();
  return /^```/.test(trimmed)
    || /^(def|function|class|const|let|var|public|private|import|from|SELECT\b|WITH\b)\b/i.test(trimmed);
};

const headingPositions = (answer: string): number[] => REQUIRED_MARKDOWN_HEADINGS.map(heading => answer.indexOf(heading));

const hasExactMarkdownSectionOrder = (answer: string): boolean => {
  const positions = headingPositions(answer);
  if (positions.some(position => position < 0)) return false;
  return positions.every((position, index) => index === 0 || positions[index - 1] < position);
};

const containsForbiddenCodingContext = (answer: string): boolean =>
  /\b(resume|job description|salary|compensation|negotiation|Natively|as an AI|AI assistant)\b/i.test(answer);

/**
 * Deterministic, content-free coding scaffold for IMMEDIATE display while the
 * model streams. Paints the six canonical headings with neutral "working…"
 * placeholders so the user sees correct structure in <500ms and NEVER a raw
 * code-first stream (REPORT hypothesis C1 / Phase 8). The live path replaces
 * this with the validated final answer once the stream completes. Pure & local.
 */
export const buildCodingScaffold = (): string => `## Approach

_Working on the approach…_

## Technique

_Identifying the core technique…_

## Code

_Writing the solution…_

## Dry Run

_Preparing a sample walkthrough…_

## Complexity

_Analyzing time and space complexity…_

## Interviewer Follow-up Points

_Gathering likely follow-ups…_`;

export const renderCodingAnswerMarkdown = (answer: CodingAnswer): string => {
  const language = (answer.language || 'python').trim() || 'python';
  const followUps = answer.interviewerFollowUpPoints.length > 0
    ? answer.interviewerFollowUpPoints.map(point => `- ${point.trim()}`).join('\n')
    : '- Clarify edge cases and assumptions with the interviewer.';

  return `
## Approach

${answer.approach.trim()}

## Technique

${answer.technique.trim()}

## Code

\`\`\`${language}
${answer.code.trim()}
\`\`\`

## Dry Run

${answer.dryRun.trim()}

## Complexity

${answer.complexity.trim()}

## Interviewer Follow-up Points

${followUps}
`.trim();
};

const extractFirstCodeBlock = (answer: string): { language: string; code: string; block: string } | null => {
  const match = answer.match(/```([a-zA-Z0-9+#-]*)\n([\s\S]+?)```/);
  if (!match) return null;
  return {
    language: match[1]?.trim() || 'python',
    code: match[2]?.trim() || '',
    block: match[0],
  };
};

/**
 * Remove the extracted code block from prose that will be re-emitted as the
 * Approach section (the code lives in its own `## Code` section).
 *
 * Also drops the model's own lead-in heading when the block was its ONLY
 * content. Live regression (2026-08-11): the model wrote
 *
 *     **Python implementation:**
 *
 *     ```python … ```
 *
 * and removing just the fence left "**Python implementation:**" followed by
 * nothing — the user watched code appear under that heading and then vanish
 * from it. A label whose entire body was lifted out belongs with the code, not
 * stranded above an empty gap. Only a short bold/heading line immediately above
 * the block is taken, and only when nothing else separates it from the fence,
 * so ordinary prose is never removed.
 */
const CODE_LEAD_IN_RE = /(?:^|\n)[ \t]*(?:\*\*[^\n*]{0,60}?:?\*\*|#{1,6}[ \t][^\n]{0,60}?)[ \t]*:?[ \t]*\n(?:[ \t]*\n)*$/;

const stripCodeBlock = (answer: string, block?: string): string => {
  if (!block) return answer.trim();
  const at = answer.indexOf(block);
  if (at < 0) return answer.replace(block, '').trim();
  const before = answer.slice(0, at);
  const after = answer.slice(at + block.length);
  const trimmedBefore = CODE_LEAD_IN_RE.test(before) ? before.replace(CODE_LEAD_IN_RE, '\n') : before;
  return `${trimmedBefore}${after}`.replace(/\n{3,}/g, '\n\n').trim();
};

const inferLanguage = (answer: string, explicit?: string): string => {
  if (explicit && explicit.trim()) return explicit.trim();
  if (/\b(javascript|js)\b/i.test(answer)) return 'javascript';
  if (/\btypescript|\bts\b/i.test(answer)) return 'typescript';
  if (/\bjava\b/i.test(answer)) return 'java';
  if (/\bc\+\+|cpp\b/i.test(answer)) return 'cpp';
  if (/\bsql\b/i.test(answer)) return 'sql';
  // React / JSX: detect import, hooks, or JSX element signals before falling
  // back to python. Covers the common model error of fencing TSX/JSX as
  // ```python (the prior CODING_CONTRACT specified "language tag ```python").
  if (/\bimport\s+React\b|\buseState\s*\(|\buseEffect\s*\(|\buseRef\s*\(|\bclassName\s*=|<[A-Z][a-zA-Z]*[\s/>]/.test(answer)) {
    return 'tsx';
  }
  return 'python';
};

// Presentable fallbacks for genuinely-absent sections. These are written as
// real, candidate-speakable content — NOT italic self-instructions — because a
// repaired answer is shown directly to the user and an instruction like
// "_Name the data structure used._" reads as leaked prompt scaffolding. Repair
// still fabricates no problem-specific FACT (no invented Big-O, no canned code).
const MISSING_COMPLEXITY_MARKER =
  'Time Complexity: O(?) — state the actual time bound and why.\n\nSpace Complexity: O(?) — state the actual space bound and why.';
// A neutral but presentable dry-run line. Reads as a sentence, not an instruction.
const MISSING_DRY_RUN_MARKER = 'Trace a small sample input through the code step by step to confirm it produces the expected output.';
const MISSING_TECHNIQUE_MARKER = 'See the approach above for the core technique.';
const MISSING_APPROACH_MARKER = 'Solve the problem with the most direct correct method, then optimize.';
const MISSING_CODE_MARKER = '// The model did not return code. Regenerate for a complete solution.';

/**
 * Pull whatever complexity text the model actually wrote, so a correct answer
 * that merely lacked the exact `## Complexity` heading keeps ITS complexity —
 * we never overwrite a real O(...) with a fabricated one. Captures a line that
 * mentions Time/Space + O(...), plus an adjacent Space line when present.
 * Returns null when the model gave no complexity at all (→ neutral marker).
 */
// Optional leading connector that introduces a complexity clause mid-sentence
// ("…, which is O(n) time", "…running in O(n)", "…giving O(n log n)"). Captured
// as part of the complexity span so that BOTH halves of the rewrite agree: the
// connector + Big-O moves to the Complexity section, and the Approach is left
// with the clean lead clause (no dangling "which is and").
// An optional leading "This/It/That [is]" subject lets a standalone clause like
// "This runs in O(n) time." be removed whole (no stranded "This.").
const COMPLEXITY_CONNECTOR = `(?:(?:\\b(?:this|it|that)\\b\\s+(?:is\\s+)?)?,?\\s*(?:which is|which runs? in|running in|that runs? in|runs? in|giving|yielding|for a|with|in)\\s+)?`;
// Trailing complementary term so "O(n) time and O(1) space" is captured whole.
const COMPLEXITY_TAIL = `(?:\\s*(?:time|space))?(?:\\s*(?:and|,)\\s*`+'`?'+`O\\s*\\([^)]*\\)`+'`?'+`(?:\\s*(?:time|space))?)?(?:[^.\\n]*?(?:because|due to)[^.\\n]*)?`;

// Matches the full complexity CLAUSE (connector + Big-O(s) + tail), not a whole
// line and not a bare token. Two entry shapes: a labelled "Time/Space …O(...)"
// statement, or an inline "…<connector> O(...) time/space" clause.
const COMPLEXITY_FRAGMENT_RE = new RegExp(
  `(?:(?:time|space)\\s*(?:complexity)?\\s*[:=]?\\s*\`?O\\s*\\([^)]*\\)\`?${COMPLEXITY_TAIL})`
  + `|(?:${COMPLEXITY_CONNECTOR}\`?O\\s*\\([^)]*\\)\`?${COMPLEXITY_TAIL})`,
  'gi',
);
const BARE_BIGO_WITH_KIND_RE = /\bO\s*\([^)]*\)\s*(?:time|space)\b|\b(?:time|space)\s+O\s*\([^)]*\)/gi;

const extractComplexityText = (prose: string): string | null => {
  const fragments = new Set<string>();
  for (const m of prose.matchAll(COMPLEXITY_FRAGMENT_RE)) {
    // Trim a leading subject + connector/comma so the lifted Complexity text
    // reads cleanly ("This runs in O(n) time" → "O(n) time", "which is O(n)"
    // → "O(n)"). Kept in sync with COMPLEXITY_CONNECTOR (which the capture uses).
    const frag = m[0].replace(/^[\s,]*(?:(?:this|it|that)\s+(?:is\s+)?)?(?:which is|which runs? in|running in|that runs? in|runs? in|giving|yielding|for a|with|in)\s+/i, '').trim();
    if (frag) fragments.add(frag);
  }
  if (fragments.size === 0) {
    for (const m of prose.matchAll(BARE_BIGO_WITH_KIND_RE)) {
      const frag = m[0].trim();
      if (frag) fragments.add(frag);
    }
  }
  if (fragments.size > 0) return [...fragments].join('\n\n');
  // Last resort: a bare "O(n)" with no time/space label is still the model's own
  // estimate — preserve it (labelled as unverified) rather than fabricate.
  const bareBigO = prose.match(/O\s*\([^)]*\)/i);
  return bareBigO ? `Time Complexity: ${bareBigO[0]} (as stated by the model — verify).` : null;
};

export const repairCodingAnswer = (answer: string, question?: string, language?: string): string => repairCodingMarkdown(answer, question, language);

// ── Section-aware parsing ────────────────────────────────────────────────────
// The model usually DID write the right sections — just under a heading style
// the strict validator didn't accept (e.g. "Iteration with Step / List
// Comprehension" instead of "## Technique …", or `## Complexity` with LaTeX
// inside). Rather than shred the prose, repair PARSES the model's own sections
// by ANY heading style and maps them to the six canonical ones, preserving each
// section's content VERBATIM (math `$O(n)$`, code, everything). This is
// non-destructive: nothing is fabricated, nothing is corrupted.

type CanonicalKey = 'approach' | 'technique' | 'code' | 'dryRun' | 'complexity' | 'followUps';

// Map a free-form heading title to a canonical section. Returns null when the
// title doesn't clearly correspond to one (then it's treated as body text).
const headingToCanonical = (title: string): CanonicalKey | null => {
  const t = title.toLowerCase().replace(/[*_`#]/g, '').trim();
  if (/^approach\b|^intuition\b|^idea\b|^solution\b|^overview\b/.test(t)) return 'approach';
  if (/technique|data structure|algorithm|pattern|method used/.test(t)) return 'technique';
  if (/^code\b|^implementation\b|^solution code\b/.test(t)) return 'code';
  if (/dry run|walkthrough|walk through|trace|example run|step[- ]by[- ]step/.test(t)) return 'dryRun';
  if (/complexity|time.*space|big[- ]?o|analysis/.test(t)) return 'complexity';
  if (/follow[- ]?up|interviewer|edge case|gotcha|notes?\b/.test(t)) return 'followUps';
  return null;
};

// A heading line: markdown `#{1,3}`, OR bold `**Title**`, OR a short Title-case
// line ending with optional colon (no sentence punctuation). Captures the title.
const HEADING_LINE_RE = /^\s*(?:#{1,3}\s*(.+?)|\*\*(.+?)\*\*\s*:?|([A-Z][^.!?\n]{2,60}?))\s*:?\s*$/;

interface ParsedSections {
  sections: Partial<Record<CanonicalKey, string>>;
  /** Body text that appeared before/between recognized headings (no section). */
  preamble: string;
  /** How many canonical sections were confidently recognized. */
  recognized: number;
}

// Parse the answer into canonical sections by walking lines and switching the
// "current section" whenever a recognized heading appears. Content (including a
// fenced code block, which may contain heading-looking lines) is kept verbatim.
const parseModelSections = (text: string): ParsedSections => {
  const sections: Partial<Record<CanonicalKey, string>> = {};
  const preambleLines: string[] = [];
  let current: CanonicalKey | null = null;
  let buffer: string[] = [];
  let inFence = false;

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (current) {
      sections[current] = sections[current] ? `${sections[current]}\n${content}` : content;
    } else if (content) {
      preambleLines.push(content);
    }
    buffer = [];
  };

  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    // Headings are never inside a fenced code block.
    const headingMatch = !inFence ? line.match(HEADING_LINE_RE) : null;
    const title = headingMatch ? (headingMatch[1] ?? headingMatch[2] ?? headingMatch[3] ?? '') : '';
    const canonical = headingMatch ? headingToCanonical(title) : null;
    if (canonical) {
      flush();
      current = canonical;
      continue;
    }
    buffer.push(line);
  }
  flush();

  return { sections, preamble: preambleLines.join('\n').trim(), recognized: Object.keys(sections).length };
};

/**
 * Deterministic STRUCTURAL repair — NON-DESTRUCTIVE. The model almost always
 * wrote the right content; it just used a heading style the strict validator
 * rejected, or a code-first order. So we:
 *   1. PARSE the model's own sections by any heading style, preserving content
 *      verbatim (LaTeX/math/code untouched — never corrupted into `$$`).
 *   2. Map them to the six canonical sections and re-emit in order.
 *   3. For a genuinely-absent section, use a PRESENTABLE fallback line (never an
 *      italic self-instruction that reads as leaked prompt) and never fabricate
 *      a problem-specific Big-O.
 * Only when no sections can be parsed do we fall back to the legacy prose-dump.
 */
export const repairCodingMarkdown = (rawResponse: string, question?: string, language?: string): string => {
  const trimmed = rawResponse.trim();
  const codeBlock = extractFirstCodeBlock(trimmed);
  const inferredLanguage = inferLanguage(`${question || ''}\n${trimmed}`, language || codeBlock?.language);
  const code = codeBlock?.code || MISSING_CODE_MARKER;

  const parsed = parseModelSections(trimmed);

  // Approach: prefer a parsed Approach section; else the preamble (prose before
  // any heading); else a presentable fallback. Strip any code fence that landed
  // inside it (the code lives in its own section).
  const approachRaw = (parsed.sections.approach || parsed.preamble || '').trim();
  const approach = stripCodeBlock(approachRaw, codeBlock && approachRaw.includes(codeBlock.block) ? codeBlock.block : undefined).trim()
    || MISSING_APPROACH_MARKER;

  // Technique: parsed section, else a short pointer (NOT an instruction).
  const technique = (parsed.sections.technique || '').trim() || MISSING_TECHNIQUE_MARKER;

  // Dry run: parsed section, else a presentable neutral line.
  const dryRun = (parsed.sections.dryRun || '').trim() || MISSING_DRY_RUN_MARKER;

  // Complexity: prefer the model's OWN parsed Complexity section VERBATIM (keeps
  // $O(N)$ / O(n log n) intact — no fragment surgery, no `$$` corruption). Only
  // if there's no complexity section AND no extractable bound do we use the
  // honest O(?) placeholder.
  const complexitySection = (parsed.sections.complexity || '').trim();
  // Live regression (2026-08-10, real natively-api answer): the model stated
  // "runs in O(n) time and O(1) space" in prose that sat AFTER its own bold
  // heading, so it landed in a parsed section rather than the preamble — and
  // scanning only the preamble missed it, overwriting a correct bound with the
  // O(?) placeholder. Search the preamble first (most common position), then
  // the rest of the model's own text, before ever falling back to the marker.
  // Never fabricate a bound; only lift one the model actually wrote.
  // Code-review 2026-08-12: the last fallback scanned `trimmed` — the whole
  // answer, fences included — so an answer whose only Big-O sat in a comment
  // about a DISCARDED approach ("# brute force is O(n^2), too slow") had that
  // bound lifted out of the fence and published as the shipped code's official
  // Complexity section. The validation gate strips fences for exactly this
  // reason (see `proseOnly` in validateCodingMarkdown); the repairer, which
  // actually writes the user-visible line, must do the same.
  const complexity = complexitySection
    || extractComplexityText(parsed.preamble)          // bound stated inline in prose
    || extractComplexityText(stripFencedCode(trimmed)) // bound stated anywhere else in PROSE
    || MISSING_COMPLEXITY_MARKER;

  // Follow-ups: parsed section (as lines) or the standard two prompts.
  const followUpsSection = (parsed.sections.followUps || '').trim();
  const interviewerFollowUpPoints = followUpsSection
    ? followUpsSection.split('\n').map(l => l.replace(/^[-*•]\s*/, '').trim()).filter(Boolean)
    : [
        'Clarify edge cases such as empty input, duplicates, and boundary values.',
        'Be ready to justify the time and space complexity.',
      ];

  return renderCodingAnswerMarkdown({
    approach,
    technique,
    language: inferredLanguage,
    code,
    dryRun,
    complexity,
    interviewerFollowUpPoints,
  });
};

export const validateCodingMarkdown = (response: string): AnswerValidationResult => {
  const answer = response.trim();
  const missingSections = CODING_SECTIONS.filter(section => !hasSection(answer, section));
  const codeBlock = hasCodeBlock(answer);
  const complexity = hasComplexity(answer);
  const ordered = hasExactMarkdownSectionOrder(answer);
  const startsWithCode = startsWithCodeLikeContent(answer);
  const hasTaggedBlock = hasLanguageTaggedCodeBlock(answer);
  const leaksContext = containsForbiddenCodingContext(answer);

  const ok = missingSections.length === 0
    && codeBlock
    && hasTaggedBlock
    && complexity
    && ordered
    && !startsWithCode
    && !leaksContext;

  // SUBSTANTIVELY COMPLETE ANSWERS ARE NOT REWRITTEN (live regression,
  // 2026-08-10). Reproduced against the real natively-api backend on a healthy
  // ~1.7s answer — no deadline, nothing malformed: the model simply wrote a
  // correct, complete solution in its OWN format (bold pseudo-headings) instead
  // of the six `##` headings. The reformat then LOST content — it dropped the
  // second fenced block and replaced the model's own "O(n) time and O(1) space"
  // with the O(?) placeholder. 2 of 3 live coding answers hit this.
  //
  // An answer that carries working code AND a stated complexity has everything
  // the contract exists to guarantee; only its heading style differs. Rewriting
  // it can lose real content and can only ever gain cosmetics, so the trade is
  // strictly negative. The repair still runs where it genuinely helps — a
  // missing code block, a missing bound, or leaked context — which is the case
  // it was built for.
  // `hasComplexity` requires the LABELLED form ("Time Complexity: O(n)"). The
  // live answer stated its bound as natural prose — "runs in O(n) time and O(1)
  // space" — which is a real, user-visible complexity statement that the label
  // check rejects. `extractComplexityText` is the existing parser for exactly
  // that phrasing, so completeness is judged on "did the model state a bound in
  // any form", not "did it use our heading style".
  // Code-review 2026-08-12: extractComplexityText is fence-blind, so a code
  // COMMENT ("# brute force is O(n^2), too slow") satisfied this check and
  // suppressed the repair for an answer that never stated a bound TO THE USER.
  // Strip fenced blocks before asking whether the model stated its complexity.
  const proseOnly = stripFencedCode(answer);
  const statesComplexity = complexity || Boolean(extractComplexityText(proseOnly));
  // Narrow exemption: it applies only when the model used its OWN format and
  // wrote everything. An answer that already uses the canonical `##` headings
  // but puts them in the WRONG ORDER is a different case — re-ordering known
  // sections is lossless (every section is parsed and re-emitted verbatim), and
  // leading with a bare code block is a real presentation problem worth fixing.
  // So an answer that has recognized canonical sections still gets repaired;
  // only a model-formatted, complete answer is left alone.
  // Code-review 2026-08-12: this was `missingSections.length === 0`, i.e. true
  // only when ALL SIX canonical sections exist. An answer that started the
  // canonical scaffold and dropped out partway (say Approach + Code +
  // Complexity, no Dry Run / Technique / Follow-ups) therefore counted as
  // "not canonical" and was wrongly treated as model-formatted-and-complete —
  // exempting exactly the half-finished answers the contract exists to repair.
  // ANY canonical heading means the model was using our format, so the
  // exemption (which is only for a model using its OWN format) must not apply.
  //
  // Code-review 2026-08-12 (round 2): `missingSections` alone cannot express
  // that, because `sectionHeader` deliberately matches a bold `**Approach**`
  // too — so the widened test caught the model's OWN format and fed complete
  // bold-heading answers back into the lossy repair, re-opening the 2026-08-10
  // regression this exemption exists to close. Both halves are required: the
  // answer must carry a real `##` markdown heading AND at least one heading we
  // recognize as canonical.
  //
  // Code-review 2026-08-13: expressing that as two INDEPENDENT terms still
  // failed, because they could be satisfied by two DIFFERENT lines. Verified:
  // `## Solution` + `**Complexity**` on its own line makes term 1 true (via the
  // bold form) and term 2 true (via `## Solution`), so a complete, correctly
  // formatted answer was sent to `repairCodingMarkdown`, which keeps only the
  // FIRST fenced block and dropped the user's second code block. Both halves
  // must hold on the SAME heading — that is `usesCanonicalSectionHeadings`.
  const usesCanonicalHeadings = usesCanonicalSectionHeadings(answer);
  const substantivelyComplete = codeBlock
    && hasTaggedBlock
    && statesComplexity
    && !startsWithCode
    && !leaksContext
    && !usesCanonicalHeadings;

  return {
    ok,
    missingSections,
    hasCodeBlock: codeBlock,
    hasComplexity: complexity,
    repaired: (ok || substantivelyComplete) ? undefined : repairCodingMarkdown(answer),
  };
};

/**
 * Campaign 2 longsession run-022/023/024 finding (2026-07-18): MiniMax-M3
 * occasionally answers a NON-coding question (behavioral, JD-fit,
 * negotiation, technical-concept — confirmed via direct AnswerPlanner calls
 * that answerType routing is correct in every repro) using a coding-contract-
 * flavored planning scaffold ("## Approach" / "## Technique..." / etc. —
 * SHARED_CODING_RULES's headings are unconditionally present in every
 * system prompt, so the model has them in context regardless of question
 * type). `validateAnswerStructure` deliberately no-ops for non-coding
 * answerTypes (line ~407 below) since it only ever validates that a CODING
 * answer used the contract correctly — there was no counterpart check for
 * the opposite direction.
 *
 * Reading the FULL raw repro dumps (not just the truncated report preview)
 * showed the model does not always follow the rigid six-section contract —
 * it uses several loosely coding-scaffold-flavored variants — but in the
 * cases observed so far, a real, complete, well-formed answer is cleanly
 * present AFTER the scaffold, either following a trailing `---` separator
 * or under a final heading.
 *
 * Code-review 2026-07-18 HIGH fix: the first draft's trigger (≥2 headings
 * from a generic word list — Approach/Code/Complexity/Answer) was NOT a
 * strong enough signal on its own. A skeptic pass constructed several
 * plausible, real, substantive non-coding answers (negotiation framing,
 * behavioral narrative, document-grounded lecture answer echoing a paper's
 * own "Approach"/"Code" section names) that would have had real, valuable
 * content silently and unrecoverably discarded, since this function runs
 * BEFORE every other repair/validator in the pipeline and nothing
 * downstream has a signal that a truncation happened. Fixed by requiring a
 * CODING-SCAFFOLD-SPECIFIC fingerprint before extracting, not just any two
 * headings: either (a) one of the two headings that are near-unique to the
 * real coding contract and essentially never appear in a legitimate
 * non-coding structured answer ("Technique", or its pre-2026-09-29 form
 * "Technique / Data Structure / Algorithm Used", and "Dry Run"), or (b) explicit complexity/Big-O notation
 * ("O(...)"/"Time Complexity"/"Space Complexity") in the discarded head —
 * both are things a real negotiation/behavioral/lecture answer has no
 * reason to ever contain. A generic Approach/Code/Complexity/Answer
 * heading pair ALONE no longer triggers extraction.
 */
const SCAFFOLD_MISFIRE_HEADING_RE = /^\s*#{1,3}\s*(?:Approach|Technique(?:\s*\/\s*Data Structure\s*\/\s*Algorithm Used)?|Code|Dry Run|Complexity|Interviewer Follow-up Points|Key Reasoning|Key Talking Points(?:\s*\([^)]*\))?|Answer(?:\s*\([^)]*\))?)\s*$/im;

// Coding-scaffold-specific signals — near-unique to the real coding
// contract, essentially never appear in a legitimate non-coding answer.
const CODING_SCAFFOLD_UNIQUE_HEADING_RE = /^\s*#{1,3}\s*(?:Technique(?:\s*\/\s*Data Structure\s*\/\s*Algorithm Used)?|Dry Run)\s*$/im;
const CODING_SCAFFOLD_COMPLEXITY_NOTATION_RE = /\bO\([^)]{1,20}\)|\b(?:Time|Space)\s+Complexity\b/i;

const hasCodingScaffoldFingerprint = (text: string): boolean =>
  CODING_SCAFFOLD_UNIQUE_HEADING_RE.test(text) || CODING_SCAFFOLD_COMPLEXITY_NOTATION_RE.test(text);

export const detectAndExtractScaffoldMisfire = (answerType: AnswerType, answer: string): string | null => {
  if (isCodingType(answerType)) return null; // that's validateAnswerStructure's job
  if (isUnclassifiedType(answerType)) return null; // no classification ⇒ premise doesn't hold
  const text = String(answer || '');
  if (!text.trim()) return null;

  const headingMatches = [...text.matchAll(new RegExp(SCAFFOLD_MISFIRE_HEADING_RE.source, 'gim'))];
  if (headingMatches.length < 2) return null; // not a strong enough structural signal
  if (!hasCodingScaffoldFingerprint(text)) return null; // generic headings alone are not enough

  // Pattern A: a trailing `---`-separated block after the scaffold (A10's
  // shape) — take everything after the LAST standalone `---` line. Only the
  // HEAD (the discarded portion) needs the fingerprint above — the tail is
  // the real answer being recovered, so it correctly does NOT need to
  // contain coding vocabulary itself.
  const separatorMatch = [...text.matchAll(/^\s*---\s*$/gim)].pop();
  if (separatorMatch && separatorMatch.index !== undefined) {
    const head = text.slice(0, separatorMatch.index);
    const tail = text.slice(separatorMatch.index + separatorMatch[0].length).trim();
    if (hasCodingScaffoldFingerprint(head) && tail.length >= 20 && !SCAFFOLD_MISFIRE_HEADING_RE.test(tail.split('\n')[0])) {
      return tail;
    }
  }

  // Pattern B: content under the LAST recognized heading, when that heading
  // itself reads like a final-answer marker (C12's shape: "## Answer
  // (spoken, ~22s)"). Only trust this when the heading text itself signals
  // "this is the actual answer" — NOT for a generic last heading like
  // "## Interviewer Follow-up Points" (A17's shape), which is real content
  // but not a clean single answer block, so this function intentionally
  // returns null for that case rather than guessing. The discarded HEAD
  // (everything before this heading) must carry the fingerprint, mirroring
  // Pattern A.
  const lastHeading = headingMatches[headingMatches.length - 1];
  if (lastHeading.index !== undefined && /answer/i.test(lastHeading[0])) {
    const head = text.slice(0, lastHeading.index);
    const tail = text.slice(lastHeading.index + lastHeading[0].length).trim();
    if (hasCodingScaffoldFingerprint(head) && tail.length >= 20) return tail;
  }

  // Pattern C: content under a trailing BOLD-TEXT final-answer marker,
  // e.g. "**Direct Answer:**" (run-026 C15's shape — the model used real
  // `## ` headings for the scaffold portion but switched to a bold-text
  // marker for the final answer instead of another `## ` heading, so
  // Pattern B's line-start-heading match never fired even though the exact
  // same "fingerprinted scaffold, then a clean final answer" shape is
  // present).
  //
  // Code-review 2026-07-18 HIGH fix: the first draft's regex
  // (`\*\*[^*\n]*answer[^*\n]*\*\*`) matched ANY bold-wrapped text on its own
  // line merely CONTAINING "answer" anywhere — no closed vocabulary, unlike
  // Pattern B's heading match (which can only ever match
  // SCAFFOLD_MISFIRE_HEADING_RE's short, fixed word list). A skeptic pass
  // constructed a real answer containing its own internal bold rhetorical
  // aside mid-narrative ("**So what was the answer that finally worked?**")
  // and proved everything before it — genuine, valuable answer content, not
  // scaffold — would be silently discarded, since `.pop()` always takes the
  // LAST such match and the true scaffold earlier in the text still
  // satisfies the fingerprint gate regardless of where the wrong split
  // point lands. Fixed by restricting the marker to a closed set of short,
  // label-shaped phrasings (mirroring Pattern B's own closed-vocabulary
  // discipline exactly, not just its stated intent) — a marker must be
  // ONLY a label like "Direct Answer" / "Final Answer" / "Answer (spoken)",
  // never an arbitrary sentence or question that happens to contain the
  // word "answer".
  const BOLD_ANSWER_MARKER_RE = /^\s*\*\*\s*(?:direct|final|spoken|the)?\s*answer\s*(?:\([^)]{0,40}\))?\s*:?\s*\*\*:?\s*$/im;
  const boldMarkerMatch = [...text.matchAll(new RegExp(BOLD_ANSWER_MARKER_RE.source, 'gim'))].pop();
  if (boldMarkerMatch && boldMarkerMatch.index !== undefined) {
    const head = text.slice(0, boldMarkerMatch.index);
    const tail = text.slice(boldMarkerMatch.index + boldMarkerMatch[0].length).trim();
    if (hasCodingScaffoldFingerprint(head) && tail.length >= 20 && !SCAFFOLD_MISFIRE_HEADING_RE.test(tail.split('\n')[0])) {
      return tail;
    }
  }

  return null;
};

/**
 * Detection-only signal for scaffold contamination detectAndExtractScaffoldMisfire
 * could not cleanly recover from (campaign2 longsession run-039 script-a/c
 * investigation, 2026-07-19): presses A4/A5/C9 all carry the same coding-
 * scaffold fingerprint (a "Technique" heading, long or short form,
 * and/or O(...)/complexity notation) as every case
 * detectAndExtractScaffoldMisfire already handles, but the real content sits
 * under a heading NONE of that function's extraction patterns recognize
 * (e.g. A5's "## STAR story, Long-Tail aggregation at Datadog" — a model-
 * invented heading, not one of the fixed scaffold/answer labels) — so
 * extraction returns null even though the contamination is real and severe
 * (G3 judge on all three: answersQuestion=false, noMetaTalk=false, reason
 * cites literal "## Approach" / meta-commentary leakage). A 5th sample from
 * the same investigation (C8) is a different shape entirely — a fabricated
 * multi-turn [INTERVIEWER]/[APPLICANT]/[ASSISTANT] transcript ending in the
 * exact isNonAnswerSentinel string, with no coding fingerprint at all — NOT
 * covered by this detector (that shape has no scaffold heading to key off
 * of; it needs a different signal, and already partially has one: it ends in
 * the sentinel string IntelligenceEngine.isNonAnswerSentinel independently
 * catches).
 *
 * With only 5 real repros already surfacing 3+ distinct heading shapes,
 * hand-rolling a 4th/5th/Nth extraction pattern per new shape does not
 * generalize — the same lesson already learned building the answer-
 * relevance guard (see its own doc comment on phrase-matching not
 * generalizing). This function intentionally does NOT attempt extraction;
 * it only answers "is this text scaffold-contaminated AND did surgical
 * extraction already fail on it" so a caller can fall back to a bounded
 * regeneration (the same repair mechanics the answer-relevance guard and
 * profile-repair guard already use) instead of either shipping the raw
 * scaffold-and-meta-commentary text or attempting a brittle new regex.
 */
export const hasUnrecoveredScaffoldContamination = (answerType: AnswerType, answer: string): boolean => {
  if (isCodingType(answerType)) return false;
  if (isUnclassifiedType(answerType)) return false; // no classification ⇒ premise doesn't hold
  const text = String(answer || '');
  if (!text.trim()) return false;
  const headingMatches = [...text.matchAll(new RegExp(SCAFFOLD_MISFIRE_HEADING_RE.source, 'gim'))];
  if (headingMatches.length < 2) return false;
  if (!hasCodingScaffoldFingerprint(text)) return false;
  return detectAndExtractScaffoldMisfire(answerType, text) === null;
};

// ── RC-3 (live session C, 2026-08-21) ──────────────────────────────────────
// Answer types whose legitimate content overlaps the LOOSE scaffold
// fingerprint (Big-O / complexity notation is their actual subject), so the
// regeneration repair may only fire on the STRICT signal below. Mirrors the
// engine's TECHNICAL_ANSWER_TYPES_EXCLUDED_FROM_SCAFFOLD_EXTRACTION — which
// used to exclude them from repair ENTIRELY, shipping "what's a semaphore?"
// as a six-section DSA template with three literal "Not applicable,
// conceptual question." sections while the detector was returning true.
const STRICT_SCAFFOLD_SIGNAL_TYPES = new Set<AnswerType>([
  'technical_concept_answer', 'system_design_answer', 'debugging_question_answer',
]);

/**
 * STRICT scaffold signal: the coding contract's own unique headings
 * ("## Dry Run", "## Technique", either heading form) plus the
 * ≥2-recognized-headings structure. Unlike the loose fingerprint, complexity
 * notation alone can never trip this — a legitimate technical answer about
 * Big-O discusses complexity but does not emit the contract's template
 * headings.
 */
export const hasStrictCodingScaffoldSignal = (answer: string): boolean => {
  const text = String(answer || '');
  if (!text.trim()) return false;
  const headingMatches = [...text.matchAll(new RegExp(SCAFFOLD_MISFIRE_HEADING_RE.source, 'gim'))];
  return headingMatches.length >= 2 && CODING_SCAFFOLD_UNIQUE_HEADING_RE.test(text);
};

/**
 * Single policy point for the engine's scaffold-regeneration repair: should a
 * completed non-coding answer of this type be regenerated for scaffold
 * contamination? Technical types require the strict signal; everything else
 * keeps the historical loose eligibility.
 */
/**
 * Detects whether a model answer refused to solve the problem on the grounds
 * of a live test, assessment, contest, or exam (the shape seen in issue #647:
 * "I can't provide a solution for a live HackerRank test. I can explain the
 * dynamic array algorithm or help you practice with a similar problem outside
 * the assessment."). — point the ipcHandlers' refusal-triggered retry at this.
 *
 * The refusal is the MODEL's own wording, so this matches the sentence
 * patterns a refusal takes ("can't/cannot provide", "can't solve", "not
 * allowed to solve", "unable to provide", "refuse to answer") combined
 * within one another's reach with an assessment word (assessment, contest,
 * exam, live test, HackerRank, LeetCode, CodeSignal, Codility). Either order
 * counts — refusal first, platform second, or the reverse — because the
 * observed refusal flips that order across paraphrases.
 *
 * A MISSING code block is deliberately not part of this test: a refusal is
 * prose about not answering, and asking for code would wrongly catch a
 * spoken answer that mentions HackerRank in passing.
 */
export const isAssessmentRefusal = (answer: string): boolean => {
  if (!answer) return false;
  const refusal = /\b(?:can(?:not|['’]t)\s+provide|can(?:not|['’]t)\s+solve|not\s+allowed\s+to\s+solve|unable\s+to\s+provide|refuse\s+to\s+(?:answer|solve|provide))\b/i;
  const platform = /\b(?:hackerrank|leetcode|codesignal|codility|assessment|contest|exam|live\s+test)\b/i;
  if (!refusal.test(answer) || !platform.test(answer)) return false;
  // Within 240 chars of each other, so "I can't solve this problem" does not
  // match a HackerRank mention three paragraphs away.
  return new RegExp(`${refusal.source}[\\s\\S]{0,240}${platform.source}`, 'i').test(answer)
    || new RegExp(`${platform.source}[\\s\\S]{0,240}${refusal.source}`, 'i').test(answer);
};

export const isScaffoldRegenerationEligible = (answerType: AnswerType, answer: string): boolean => {
  if (!hasUnrecoveredScaffoldContamination(answerType, answer)) return false;
  if (STRICT_SCAFFOLD_SIGNAL_TYPES.has(answerType)) return hasStrictCodingScaffoldSignal(answer);
  return true;
};

/**
 * Technical Interview, incomplete problem (owner decision 2026-12-16): the answer is the one or two clarifying
 * questions for the user to read aloud to the interviewer, and no solution yet. By design it has no code and none of
 * the six sections, so the structure check must leave it alone. Without this the repair replaced it with a scaffold
 * whose code block reads "The model did not return code" and whose complexity reads "O(?)".
 *
 * Deliberately narrow: short, no code fence, no heading, one to three questions, and it ends on one. An answer that
 * started the sections and broke off, or that explains instead of asking, still gets the normal check.
 */
export const CLARIFYING_QUESTIONS_MODE = 'technical-interview';
export const isClarifyingQuestionsAnswer = (answer: string): boolean => {
  // The hidden test block a coding prompt asks for is still attached when the live path runs this check.
  const text = stripVerificationSpec(answer || '').replace(/\n?\[\[GIST\]\][^\n]*\s*$/i, '').trim();
  if (!text || text.length > 600) return false;
  if (/```/.test(text) || /^\s{0,3}#{1,6}\s/m.test(text)) return false;
  const questions = (text.match(/\?/g) ?? []).length;
  if (questions < 1 || questions > 3) return false;
  // Code review 2026-12-17: any short answer ending on a question passed, so "Use a hash map, one pass, O(n). Want me
  // to write it out?" counted as the questions, and the next turn was then read as the interviewer's reply. The
  // questions must ask about the problem, not offer to go on, and the text around them must not already solve it.
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/^[\s"'“‘(*\-•]*(?:\d+[.)]\s*)?/, '').trim()).filter(Boolean);
  const asks = sentences.filter((x) => /\?[\s"'”’)*]*$/.test(x));
  // It ends on a question, or on one sentence saying what the questions decide ("Is it sorted? That decides between
  // two pointers and a hash map."; code review 2026-12-17).
  const last = sentences[sentences.length - 1] ?? '';
  if (!asks.includes(last) && !WEIGHING_OPTIONS_RE.test(last)) return false;
  if (!asks.some((x) => !OFFER_QUESTION_RE.test(x))) return false;
  return !sentences.some((x) => !asks.includes(x) && isSolutionStatement(x));
};
/**
 * A sentence that already gives the approach. Naming the approaches a question decides between is not one (code
 * review 2026-12-17): "The answer decides between two pointers and a hash map." and "Two things decide whether this
 * is O(n)." introduce the questions, while "Use a hash map, one pass, O(n)." commits to an answer.
 */
const isSolutionStatement = (sentence: string): boolean => SOLUTION_STATEMENT_RE.test(sentence) && !WEIGHING_OPTIONS_RE.test(sentence);
/** A question that offers to go on rather than asks about the problem: "Want me to write it out?", "Does that make sense?". */
// Kept narrow on purpose: a real question it wrongly rejects is rebuilt into the "did not return code" scaffold, while
// one it wrongly accepts is now cheap (the next turn still needs the interviewer to have said something).
// "Do you want me to …" / "Want me to …" is an offer only with a verb that goes on with the answer (write it out, walk
// through, continue); "Do you want me to return the indices or the values?" asks about the problem (code review
// 2026-12-17). "Do you want me to optimize for time or memory?" asks too, so optimize is not listed.
const OFFER_QUESTION_RE = /^(?:(?:so|okay|ok|and|alright)[,\s]+)?(?:(?:(?:do|would)\s+you\s+(?:want|like)\s+me\s+to|want\s+me\s+to)(?:(?=\s*\?)|\s+(?:go\s+(?:ahead|on|deeper|further|through)|write|code|show|walk|explain|continue|implement|start|proceed|dive|move\s+on|elaborate|expand|keep\s+going|type|draft|sketch|outline|run\s+through|do\s+(?:that|it|this|so)))|(?:do|would)\s+you\s+(?:want|like)\s+to\s+see|(?:should|shall|can)\s+i\s+go\s+ahead|any\s+(?:other\s+)?questions|does\s+(?:that|this)\s+(?:make\s+sense|help|work|sound)|make\s+sense|sound\s+good|is\s+that\s+(?:ok|okay|alright|clear|fine))\b/i;
/** Words that weigh options against each other rather than pick one: "decides between", "depends on", "whether". */
const WEIGHING_OPTIONS_RE = /\b(?:decid(?:e|es|ed|ing)|depend(?:s|ing)?|between|whether|trade-?offs?|choose|choice\s+of|which\s+(?:approach|one|way))\b/i;
/** A statement that already gives the approach: a complexity, a data structure or a technique. */
const SOLUTION_STATEMENT_RE = /\bO\(|\b(?:hash\s*maps?|hashmaps?|hash\s*sets?|dictionar(?:y|ies)|two[-\s]pointers?|sliding\s+window|binary\s+search|dynamic\s+programming|memoi[sz]\w*|dfs|bfs|depth[-\s]first|breadth[-\s]first|min[-\s]heap|max[-\s]heap|priority\s+queue|one\s+pass|single\s+pass|i\s+would\s+(?:use|sort|scan|walk|iterate|loop)|i'd\s+(?:use|sort|scan|walk|iterate|loop))\b/i;

export const validateAnswerStructure = (
  answerType: AnswerType,
  answer: string,
  // When the user gave an EXPLICIT format constraint ("code only", "give the
  // complexity", "dry run this", "explain without code"), the six-section DSA
  // template MUST NOT be enforced — that was the bug where "code only" got a full
  // template force-injected by repair (task Phase 11). For an explicit contract we
  // only sanity-check the user's REQUESTED shape and never rewrite into six sections.
  explicitContract: ExplicitCodingContract = null,
  // WHAT the turn asked for (codingShape.ts), from the SAME resolver that chose
  // the prompt's contract. Only `full` (or no shape: a caller that predates
  // shapes) gets the six-section validator; every other shape asked for a
  // lighter answer, and rebuilding it into six sections fabricated sections the
  // model was told not to write. Measured live before this (2026-09-29): a
  // correct spoken dry run wrapped into a template whose code block read
  // "// The model did not return code. Regenerate for a complete solution."
  // and whose complexity read "O(?)".
  codingShape?: CodingShape,
  // The active mode's TYPE ('technical-interview', 'sales', …). Only Technical Interview has a case where a coding
  // turn is rightly answered with questions and no code (isClarifyingQuestionsAnswer).
  modeTemplateType?: string | null,
): AnswerValidationResult => {
  if (!isCodingType(answerType)) {
    return {
      ok: true,
      missingSections: [],
      hasCodeBlock: hasCodeBlock(answer),
      hasComplexity: hasComplexity(answer),
    };
  }

  // Before every shape: the mode's incomplete-problem rule comes before the coding contract in the prompt too.
  if (modeTemplateType === CLARIFYING_QUESTIONS_MODE && isClarifyingQuestionsAnswer(answer)) {
    return { ok: true, missingSections: [], hasCodeBlock: false, hasComplexity: false };
  }

  if (explicitContract) {
    return validateExplicitCodingContract(explicitContract, answer);
  }

  if (codingShape && codingShape !== 'full') {
    return validateShapedCodingAnswer(answer);
  }

  // dsa_question_answer (named algorithm problems: "reverse a linked list")
  // keeps the six-section validator. coding_question_answer (general
  // implementation: "write a React stopwatch") goes through the lighter
  // impl validator that only requires a code block and corrects a wrong
  // fence tag (the canonical bug: model fences JSX as ```python).
  if (answerType === 'coding_question_answer') {
    return validateImplAnswer(answer);
  }

  return validateCodingMarkdown(answer);
};

/**
 * A coding answer written to a non-`full` shape. Nothing is ever fabricated:
 * a missing section is the shape working, and a missing code block is a model
 * failure no repair can invent past. The one deterministic fix kept is the
 * implementation validator's fence-tag correction (JSX fenced as ```python),
 * which only ever applies when there IS a code block.
 */
const validateShapedCodingAnswer = (answer: string): AnswerValidationResult => {
  const trimmed = (answer || '').trim();
  if (!extractFirstCodeBlock(trimmed)) {
    return { ok: true, missingSections: [], hasCodeBlock: false, hasComplexity: hasComplexity(trimmed) };
  }
  return validateImplAnswer(trimmed);
};

/**
 * Light validator for general implementation answers (coding_question_answer).
 * Only requires a language-tagged code block. Detects and repairs JSX/React
 * code that the model misfenced as ```python — a contract-induced error from
 * the old CODING_CONTRACT that always said "language tag ```python".
 */
const validateImplAnswer = (answer: string): AnswerValidationResult => {
  const trimmed = (answer || '').trim();
  const codeBlock = extractFirstCodeBlock(trimmed);
  if (!codeBlock) {
    return { ok: false, missingSections: ['Code'], hasCodeBlock: false, hasComplexity: false };
  }

  // JSX detection must not fire on GENERICS. `<[A-Z][a-zA-Z]*[\s/>]` matches
  // `Stack<Character>`, `Map<Integer, Integer>`, `vector<int>` and `List<String>`,
  // so a correct Java or C++ answer had its fence rewritten to ```tsx by the
  // repair below (live benchmark 2026-08-18: Java isBalanced returned tagged
  // ```tsx). A statically-typed non-JS language is excluded outright, and the
  // bare-tag heuristic now requires a tag that actually opens or closes an
  // element rather than any `<Word`.
  const looksStaticallyTypedNonJs =
    /\bimport\s+java\.|\bpublic\s+(?:static\s+)?(?:class|int|void|boolean|String)\b|#include\s*<|\bstd::|\busing\s+namespace\b|\bfunc\s+\w+\s*\(|\bfn\s+\w+\s*\(|\bpackage\s+main\b/.test(codeBlock.code);
  const isJsx = !looksStaticallyTypedNonJs && (
    /\bimport\s+React\b|\buseState\s*\(|\buseEffect\s*\(|\buseRef\s*\(|\bclassName\s*=/.test(codeBlock.code)
    // A real element: `<Foo />`, `<Foo attr={x} />`, or a closing `</Foo>`.
    // Attributes are allowed between the name and `/>` (code review
    // 2026-08-19): requiring `/>` to follow the name immediately missed every
    // component that takes props — `<Clock time={now} />`, `<Button onClick={fn} />`
    // — so an attribute-bearing JSX answer mis-fenced as ```python kept the
    // wrong fence, which is the exact bug this repair exists for. The inner
    // `[^<>]*` cannot span a tag boundary, so Java/C++ generics
    // (`Stack<Character>`, `Map<Integer, Integer>`) stay excluded.
    || /<[A-Z][A-Za-z0-9]*(?:\s[^<>]*?)?\s*\/>|<\/[A-Z][A-Za-z0-9]*>/.test(codeBlock.code)
  );
  // Note: codeBlock.language defaults to 'python' when the fence had no tag
  // (see extractFirstCodeBlock). Treat empty/undefined as "no tag" so an
  // untagged JSX fence still triggers repair — empty-tag is as wrong as
  // mis-tagging as python.
  const langRaw = (codeBlock.language || '').toLowerCase();
  const wrongTag = isJsx && langRaw !== 'tsx' && langRaw !== 'jsx';
  if (wrongTag) {
    // Build the actual opening-fence substring from the matched block (NOT
    // from codeBlock.language — the language is the *normalized* tag and may
    // differ from the literal opening). The block begins with ```, optional
    // tag, then \n. Replace just that prefix with ```tsx\n so the body is
    // untouched.
    const openingMatch = codeBlock.block.match(/^```([^\n]*)\n/);
    const actualOpening = openingMatch ? openingMatch[0] : '```\n';
    const fixed = trimmed.replace(actualOpening, '```tsx\n');
    return { ok: false, missingSections: [], hasCodeBlock: true, hasComplexity: false, repaired: fixed };
  }

  return { ok: true, missingSections: [], hasCodeBlock: true, hasComplexity: hasComplexity(trimmed) };
};

/**
 * Validate (but do NOT template-repair) a coding answer that the user explicitly
 * constrained. The only "repair" we ever do here is the narrow, honest case where the
 * user asked for CODE ONLY and the model still wrapped it in prose/headings: we strip
 * to the first fenced code block. Every other explicit shape is accepted as-is — the
 * user's instruction wins over the default template. Never forces six sections.
 */
export const validateExplicitCodingContract = (
  explicitContract: ExplicitCodingContract,
  answer: string,
): AnswerValidationResult => {
  const trimmed = (answer || '').trim();
  const codeBlock = extractFirstCodeBlock(trimmed);

  if (explicitContract === 'code_only') {
    // Accept a clean single fenced block. If the model added prose/headings around
    // it, reduce to just the code (honoring "code only"). If there is no code block
    // at all, leave it alone (don't fabricate) — the contract prompt already told the
    // model what to do; a missing block is a model failure repair can't invent past.
    const onlyCode = codeBlock ? codeBlock.block.trim() : trimmed;
    const hasExtraProse = codeBlock
      ? trimmed.replace(codeBlock.block, '').replace(/\s+/g, '').length > 0
      : false;
    const ok = Boolean(codeBlock) && !hasExtraProse && !/^#{1,3}\s/m.test(trimmed);
    return {
      ok,
      missingSections: [],
      hasCodeBlock: Boolean(codeBlock),
      hasComplexity: hasComplexity(trimmed),
      repaired: ok ? undefined : onlyCode,
    };
  }

  // complexity_only / dry_run_only / explain_only: accept the model's shape verbatim.
  // We never inject the six-section template; the user constrained the format.
  if (explicitContract === 'explain_only') {
    // "without code" — if the model still emitted ANY fenced block(s), strip them ALL
    // (a model can emit more than one; the first-block-only strip left blocks 2+ —
    // code-review LOW 2026-06-15). Collapse the blank runs the removal leaves.
    const ok = !codeBlock;
    const stripped = trimmed.replace(/```[\s\S]*?```/g, '').replace(/\n{3,}/g, '\n\n').trim();
    return {
      ok,
      missingSections: [],
      hasCodeBlock: Boolean(codeBlock),
      hasComplexity: hasComplexity(trimmed),
      repaired: ok ? undefined : stripped,
    };
  }

  return {
    ok: true,
    missingSections: [],
    hasCodeBlock: Boolean(codeBlock),
    hasComplexity: hasComplexity(trimmed),
  };
};
