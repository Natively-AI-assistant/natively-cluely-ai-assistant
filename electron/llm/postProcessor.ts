// electron/llm/postProcessor.ts
// Hard post-processing clamp to enforce constraints
// Even if Gemini misbehaves, this ensures clean output

import { replaceProseDashes, settledLength } from './proseDashes';

/**
 * Filler phrases to strip from end of responses
 */
const FILLER_PHRASES = [
    "I hope this helps",
    "Let me know if you",
    "Feel free to",
    "Does that make sense",
    "Is there anything else",
    "Hope that answers",
    "Let me know if you have",
    "I'd be happy to",
];

/**
 * Prefixes to strip from start of responses
 */
const PREFIXES = [
    "Refined (rephrase):",
    "Refined (expand):",
    "Refined answer:",
    "Refined:",
    "Answer:",
    "Response:",
    "Suggestion:",
    "Here is the answer:",
    "Here is the refined answer:",
];

/**
 * Reduce dash usage that betrays AI authorship. The prompt rules ban em/en
 * dashes in spoken passages but Llama / Gemini / GPT all generate them
 * anyway because their training distribution is saturated with them. This is
 * the deterministic backstop that strips them before the user ever sees them.
 *
 * Rules (in order):
 * - Em dash (—) and en dash (–) with any surrounding whitespace → ", ", or a hyphen
 *   where they mean "to" or "minus" ("2019–2021", "–5 °C"): proseDashes.ts
 * - ASCII hyphen used as a sentence connector ("text - more text") → ", "
 *   (Negative lookahead/lookbehind preserves compound words like "well-known",
 *   numeric ranges like "10-15", and line-start bullets like "- item".)
 * - Cleanup: double commas, comma-then-period, lowercase-after-comma fixes.
 *
 * Preserves:
 * - Anything inside fenced code blocks (```...```)
 * - Anything inside inline code (`...`)
 * - Bullet markers at line start
 * - Compound words ("real-time"), numeric ranges ("3-5"), command flags ("--flag")
 *
 * Safe to call on already-clean text (idempotent).
 */
export function reduceDashes(text: string): string {
    if (!text || typeof text !== "string") return "";

    // Stash code so we don't touch dashes inside it
    const codeBlocks: string[] = [];
    let result = text.replace(/```[\s\S]*?```/g, (m) => {
        codeBlocks.push(m);
        return `CODE${codeBlocks.length - 1}`;
    });
    const inlineCodes: string[] = [];
    result = result.replace(/`[^`\n]+`/g, (m) => {
        inlineCodes.push(m);
        return `INL${inlineCodes.length - 1}`;
    });

    // ASCII hyphen as a sentence connector: space-hyphen-space mid-line,
    // not at line start (which is bullet), not as a command-line flag prefix.
    result = result.replace(PROSE_HYPHEN_RE, ", ");

    // Em + en dash → comma, or a hyphen in a range.
    result = replaceProseDashes(result);

    // Tidy up artifacts
    result = result.replace(/,\s*,+/g, ",");      // double commas
    result = result.replace(/,\s*([.!?])/g, "$1"); // comma-then-terminator
    result = result.replace(/^,\s*/gm, "");        // line-start orphan comma

    // Restore code
    inlineCodes.forEach((c, i) => {
        result = result.replace(`INL${i}`, () => c);
    });
    codeBlocks.forEach((c, i) => {
        result = result.replace(`CODE${i}`, () => c);
    });

    return result;
}

/**
 * A hyphen that joins two stretches of prose: a word of two letters or more on each side. A single letter beside it
 * is a variable ("v - u", "x - y"), and a formula can reach this rule outside any math marks, or with its marks split
 * across two chunks of a stream. "I", the one single-letter word that opens a clause, still counts on the right.
 */
const PROSE_HYPHEN_RE = /(?<=[A-Za-z]{2}) - (?=[A-Za-z]{2}|I\b)/g;

/**
 * Stateful, streaming-safe dash reducer. The old stateless chunk reducer
 * corrupted CODE and MATH because it ran `(?<=\S) - (?=\S)` -> ", " on every
 * chunk with no fence awareness — turning streamed `nums[nums[i] - 1]` into
 * `nums[nums[i], 1]` and `$x - 1$` into `$x, 1$`. This tracks fenced-code state
 * ACROSS chunks (a ``` toggles it), skips everything inside a code block, and
 * within prose only rewrites a hyphen that is unambiguously a PROSE connector
 * (letter - letter — never a digit/bracket/operator neighbour, never inside
 * inline code or inline math). Correctness of code/math beats the cosmetic
 * anti-dash rule. Use ONE instance per stream.
 */
export class StreamingDashReducer {
    private inFence = false;
    /** The end of a piece that the next one decides: "40–" may become "40-50". */
    private held = "";
    /** The line being written, as far as it was returned. */
    private line = "";

    reduce(chunk: string): string {
        if (!chunk) return chunk;
        const text = this.held + chunk;
        this.held = "";
        // Split on ``` fences (kept as tokens) so we can flip fence state and
        // skip dash reduction for anything inside a fenced code block.
        const parts = text.split(/(```)/);
        let out = "";
        parts.forEach((part, i) => {
            if (part === "```") { this.inFence = !this.inFence; this.line += part; out += part; return; }
            const ready = i < parts.length - 1 ? part.length
                : startsFence(part, this.line) ?? (this.inFence ? part.length : settledLength(part, this.line));
            this.held = part.slice(ready);
            out += this.write(part.slice(0, ready));
        });
        return out;
    }

    /** What is still held when the stream ends. */
    flush(): string {
        const rest = this.held;
        this.held = "";
        return this.write(rest);
    }

    private write(text: string): string {
        if (!text) return "";
        const out = this.inFence ? text : reduceProseDashes(text, this.line);
        this.line = (this.line + text).slice(-400).split("\n").pop() ?? "";
        return out;
    }
}

/** Where a line begins with one or two backticks at the end of a piece: the rest of a ``` mark may follow. */
function startsFence(part: string, line: string): number | null {
    const mark = /(?:^|\n)[ \t]*(`{1,2})$/.exec(part);
    if (!mark || (mark.index === 0 && part[0] !== "\n" && line.trim())) return null;
    return part.length - mark[1].length;
}

// Reduce dashes in a NON-fenced prose segment, protecting inline code (`...`)
// and inline math ($...$), and only converting a letter-space-hyphen-space-
// letter prose connector (never a code/math/numeric minus).
function reduceProseDashes(segment: string, context = ""): string {
    const inline: string[] = [];
    // NO space padding around the placeholders (2026-09-07). They used to be
    // padded so the prose-connector rule could not see the letters around a
    // code span — but that rule needs a LETTER on each side, and the control
    // byte that frames the placeholder is not one, so the pads bought nothing
    // and cost a live defect: `\s*[—–]\s*` → ", " ate a pad whenever a span
    // was followed by a dash ("`03_debugging_scenarios.md` — Section"), the
    // exact-string restore no longer matched, and the raw placeholder reached
    // the user ("**Source:** \u0001INL0\u0001, Section DEBUG-201").
    let s = segment.replace(/`[^`\n]+`/g, (m) => { inline.push(m); return `INL${inline.length - 1}`; });
    const math: string[] = [];
    // "$120k–$150k" is not math: a closing $ has no figure behind it.
    // "\(a = (v - u)/t\)" is math too (2026-12-20: a lecture answer was shown "(v, u)/t").
    s = s.replace(/\$(?!\s)[^$\n]+(?<!\s)\$(?!\d)|\\\([^\n]*?\\\)|\\\[[^\n]*?\\\]/g, (m) => { math.push(m); return `MATH${math.length - 1}`; });
    s = replaceProseDashes(s.replace(PROSE_HYPHEN_RE, ", "), context);
    math.forEach((m, i) => { s = s.replace(`MATH${i}`, () => m); });
    inline.forEach((c, i) => { s = s.replace(`INL${i}`, () => c); });
    return s;
}

/**
 * Stateless streaming-safe variant (backwards-compatible signature). Cannot see
 * fenced-code state across chunk boundaries, so it conservatively protects
 * inline code/math within the chunk and only converts an unambiguous PROSE
 * connector (letter - letter). A code/math/numeric minus ("nums[i] - 1",
 * "x - 1") is NEVER rewritten. Prefer `StreamingDashReducer` for full fence
 * safety across multi-chunk code blocks.
 */
export function reduceDashesInChunk(chunk: string): string {
    if (!chunk) return chunk;
    return reduceProseDashes(chunk);
}

/**
 * Clamp response to strict interview copilot constraints
 * @param text - Raw LLM response
 * @param maxSentences - Maximum sentences allowed (default 3)
 * @param maxWords - Maximum words allowed (default 60)
 * @returns Clean, clamped plain text
 */
export function clampResponse(
    text: string,
    maxSentences: number = 3,
    maxWords: number = 45
): string {
    if (!text || typeof text !== "string") {
        return "";
    }

    let result = text.trim();

    // Step 0: Reduce dashes (em/en/connector hyphen → comma). Backstop for
    // the prompt-level anti-tell rule that providers don't fully respect.
    result = reduceDashes(result);

    // Step 1: Strip markdown
    result = stripMarkdown(result);

    // Step 2: Strip prefixes (labels)
    result = stripPrefixes(result);

    // Step 3: Remove filler phrases from end
    result = stripFillerPhrases(result);

    // CRITICAL: If code blocks were found (preserved from stripMarkdown), DO NOT CLAMP.
    // Code answers need to be full length.
    const hasCodeBlocks = /```/.test(result);

    if (!hasCodeBlocks) {
        // Step 4: Enforce sentence limit (only for prose)
        result = limitSentences(result, maxSentences);

        // Step 5: Enforce word limit (only for prose)
        result = limitWords(result, maxWords);
    }

    // Step 6: Final cleanup
    result = result.trim();

    return result;
}

/**
 * Strip all markdown formatting
 */
/**
 * Strip all markdown formatting but PRESERVE code blocks
 */
function stripMarkdown(text: string): string {
    const codeBlocks: string[] = [];
    let result = text;

    // Extract code blocks to protect them
    result = result.replace(/```[\s\S]*?```/g, (match) => {
        codeBlocks.push(match);
        return `CODEBLOCK${codeBlocks.length - 1}`;
    });

    // Remove headers (# ## ### etc.)
    result = result.replace(/^#{1,6}\s+/gm, "");

    // Remove bold (**text** or __text__)
    result = result.replace(/\*\*([^*]+)\*\*/g, "$1");
    result = result.replace(/__([^_]+)__/g, "$1");

    // Remove italic (*text* or _text_)
    result = result.replace(/\*([^*]+)\*/g, "$1");
    result = result.replace(/_([^_]+)_/g, "$1");

    // Remove inline code (`text`) - keep content
    result = result.replace(/`([^`]+)`/g, "$1");

    // Remove EMPTY bullet lines first ("*", "* ", "-", "•" with no content) —
    // the old regex required trailing whitespace+content so a lone "*" survived
    // to the UI as an orphan bullet (manual regression 2026-06-12).
    result = result.replace(/^[\s]*[-*•]+[\s]*$/gm, "");
    // Remove bullet points (-, *, •)
    result = result.replace(/^[\s]*[-*•]\s+/gm, "");

    // Remove numbered lists
    result = result.replace(/^[\s]*\d+\.\s+/gm, "");

    // Remove blockquotes
    result = result.replace(/^>\s+/gm, "");

    // Remove horizontal rules
    result = result.replace(/^[-*_]{3,}$/gm, "");

    // Remove links [text](url) -> text
    result = result.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

    // Collapse multiple newlines to single space (but preserve structure around blocks later?)
    // We should be careful collapsing newlines around placeholders
    result = result.replace(/\n+/g, " ");

    // Collapse multiple spaces
    result = result.replace(/\s+/g, " ");

    // Restore code blocks
    // Add newlines around them for better formatting
    codeBlocks.forEach((block, index) => {
        result = result.replace(`CODEBLOCK${index}`, () => `\n${block}\n`);
    });

    return result.trim();
}

/**
 * Remove trailing filler phrases that add no value
 */
function stripFillerPhrases(text: string): string {
    let result = text;

    for (const phrase of FILLER_PHRASES) {
        const regex = new RegExp(`[.!?]?\\s*${phrase}[^.!?]*[.!?]?\\s*$`, "i");
        result = result.replace(regex, ".");
    }

    // Clean up trailing punctuation issues
    result = result.replace(/\.+$/, ".");
    result = result.replace(/\s+\.$/, ".");

    return result.trim();
}

/**
 * Limit to N sentences
 */
function limitSentences(text: string, maxSentences: number): string {
    // Split on sentence boundaries (., !, ?)
    const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];

    if (sentences.length <= maxSentences) {
        return text;
    }

    // Take first N sentences
    return sentences.slice(0, maxSentences).join(" ").trim();
}

/**
 * Limit to N words
 */
function limitWords(text: string, maxWords: number): string {
    const words = text.split(/\s+/);

    if (words.length <= maxWords) {
        return text;
    }

    // Take first N words
    let result = words.slice(0, maxWords).join(" ");

    // Try to end at a sentence boundary
    const lastPunctuation = result.search(/[.!?][^.!?]*$/);
    if (lastPunctuation > result.length * 0.6) {
        result = result.substring(0, lastPunctuation + 1);
    } else {
        // Add ellipsis if we cut mid-sentence
        result = result.replace(/[,;:]?\s*$/, "...");
    }

    return result.trim();
}

/**
 * Validate response meets constraints
 * Returns true if valid, false if clamping was needed
 */
export function validateResponse(
    text: string,
    maxSentences: number = 3,
    maxWords: number = 60
): { valid: boolean; issues: string[] } {
    const issues: string[] = [];

    // Check for markdown
    if (/[#*_`]/.test(text)) {
        issues.push("Contains markdown");
    }

    // Check sentence count
    const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
    if (sentences.length > maxSentences) {
        issues.push(`Too many sentences (${sentences.length}/${maxSentences})`);
    }

    // Check word count
    const words = text.split(/\s+/);
    if (words.length > maxWords) {
        issues.push(`Too many words (${words.length}/${maxWords})`);
    }

    return {
        valid: issues.length === 0,
        issues,
    };
}

/**
 * Strip common prefixes/labels
 */
function stripPrefixes(text: string): string {
    let result = text;
    for (const prefix of PREFIXES) {
        if (result.toLowerCase().startsWith(prefix.toLowerCase())) {
            result = result.substring(prefix.length).trim();
        }
    }
    // Handle "Refined (...):" regex pattern
    result = result.replace(/^Refined \([^)]+\):\s*/i, "");

    return result.trim();
}
