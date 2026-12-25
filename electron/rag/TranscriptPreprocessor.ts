// electron/rag/TranscriptPreprocessor.ts
// Enhanced transcript cleaning for RAG - extends existing transcriptCleaner.ts patterns
// Adds semantic detection (questions, decisions, action items)

export interface RawSegment {
    speaker: string;
    text: string;
    timestamp: number;  // ms
}

export interface CleanedSegment {
    speaker: string;
    text: string;
    startMs: number;
    endMs: number;
    isQuestion: boolean;
    isDecision: boolean;
    isActionItem: boolean;
}

/**
 * Sounds, not words, in any language. "um", "er" and "ah" are missing on
 * purpose: German "um zehn Uhr" and "er sagt", Portuguese "um milhão".
 */
const SOUNDS = new Set(['uh', 'uhh', 'uhm', 'umm', 'erm', 'hm', 'hmm', 'hmmm', 'mm', 'mmm', 'mhm', 'mm-hm', 'mm-hmm', 'uh-huh']);

/** A turn made of nothing else says "go on", unless it answers a question. */
const NOD = /^(?:(?:okay|ok|yeah|yep|yes|right|sure|got it|gotcha|cool|great|nice|perfect|alright|all right|i see|um|er|ah|oh|so|well|like|basically|actually|anyways?)(?: |$))+$/;

// Detection patterns for semantic markers
const QUESTION_PATTERNS = [
    /[?？؟]["'”’」』)）]*$/,
    /^(what|who|when|where|why|how|can|could|would|should|is|are|do|does|did)\b/i
];

const DECISION_PATTERNS = [
    /\b(decided|agreed|confirmed|approved|let's go with|we'll do|going with)\b/i
];

const ACTION_PATTERNS = [
    /\b(will|going to|need to|should|must|action item|todo|follow up|follow-up)\b/i,
    /\b(by|before|deadline|next week|tomorrow|end of day|eod)\b/i
];

const bare = (word: string): string => word.toLowerCase().replace(/[.,!?;:…。、！？]/g, '');

/**
 * "Mm, I see" and "well, umm, no" are sounds; "12 mm", "$40 MM", "an MMM" (marketing mix model),
 * "Umm Qasr" and ", mm. kuvat" (Finnish: among others) are words.
 */
function isSound(word: string, i: number, all: string[]): boolean {
    const sound = bare(word);
    if (!SOUNDS.has(sound)) return false;
    if (sound.includes('-')) return true;
    if (/^\P{L}*\p{Lu}{2}/u.test(word)) return false;
    const before = all[i - 1] ?? '';
    const after = all[i + 1] ?? '';
    if (/^mm+$/.test(sound)) {
        const apart = !before || (/[^\p{L}\p{N}]$/u.test(before) && !/\d\W*$/.test(before));
        return apart && (all.length === 1 || /^M|\P{L}$/u.test(word)) && !(word.endsWith('.') && /^\p{Ll}/u.test(after));
    }
    return !(word === 'Umm' && /^\p{Lu}(?!['’]|$)/u.test(after));
}

/**
 * The words as they were said, without the sounds between them.
 *
 * Until 2026-12-25 "like", "right", "sure", "yes" and others were deleted
 * wherever they stood ("I'm not sure" was stored as "I'm not"), and this text
 * is what the answers about a meeting are written from.
 */
function cleanText(text: string): string {
    return text.trim().split(/\s+/).filter((word, i, all) => !isSound(word, i, all)).join(' ')
        .replace(/\s+([.,!?;:])/g, '$1')
        .replace(/([.,!?;:])\1+/g, '$1');
}

const isNod = (text: string): boolean => NOD.test(bare(text));
/** Also when a sentence follows the question: "Is Friday okay? Monday works too." */
const asks = (seg: CleanedSegment): boolean => seg.isQuestion || /[?？؟]/.test(seg.text.slice(-200));

/**
 * Normalize speaker labels for consistency
 */
function normalizeSpeaker(speaker: string): string {
    const lower = speaker.toLowerCase();
    if (lower === 'interviewer' || lower === 'speaker') {
        return 'Speaker';
    }
    if (lower === 'user' || lower === 'me') {
        return 'You';
    }
    if (lower === 'assistant' || lower === 'natively') {
        return 'Natively';
    }
    // Keep original if it looks like a name
    return speaker;
}

/**
 * Check if text contains a question
 */
function detectQuestion(text: string): boolean {
    return QUESTION_PATTERNS.some(pattern => pattern.test(text));
}

/**
 * Check if text contains a decision marker
 */
function detectDecision(text: string): boolean {
    return DECISION_PATTERNS.some(pattern => pattern.test(text));
}

/**
 * Check if text contains an action item marker
 */
function detectActionItem(text: string): boolean {
    return ACTION_PATTERNS.some(pattern => pattern.test(text));
}

/** Longer than this a turn is not merged on: somebody who hardly pauses would make one piece of an hour, and search returns none over 1,500. */
const MERGED_TURN_TOKENS = 200;

/**
 * Merge consecutive segments from the same speaker
 * This reduces fragmentation from real-time transcription
 */
function mergeConsecutiveSpeakerSegments(
    segments: RawSegment[]
): { speaker: string; text: string; startMs: number; endMs: number }[] {
    if (segments.length === 0) return [];

    const merged: { speaker: string; text: string; startMs: number; endMs: number }[] = [];
    let current = {
        speaker: segments[0].speaker,
        text: segments[0].text,
        startMs: segments[0].timestamp,
        endMs: segments[0].timestamp
    };

    for (let i = 1; i < segments.length; i++) {
        const seg = segments[i];
        const gap = seg.timestamp - current.endMs;

        // Merge if same speaker and gap < 5 seconds
        if (seg.speaker === current.speaker && gap < 5000 && estimateTokens(current.text) + estimateTokens(seg.text) <= MERGED_TURN_TOKENS) {
            current.text += ' ' + seg.text;
            current.endMs = seg.timestamp;
        } else {
            merged.push(current);
            current = {
                speaker: seg.speaker,
                text: seg.text,
                startMs: seg.timestamp,
                endMs: seg.timestamp
            };
        }
    }

    merged.push(current);
    return merged;
}

/**
 * Main preprocessing pipeline
 * Takes raw transcript segments and returns cleaned, annotated segments
 *
 * A short turn stays: "Friday." is the answer to "When is the deadline?".
 * Turns of fewer than three words were left out until 2026-12-25, counted by
 * the spaces between them. Chinese, Japanese and Thai have none, so about 93 %
 * of a meeting in those languages never reached the search. Only a bare nod
 * ("Yeah.", "Okay, great.") that answers nothing is left out, unless the reader
 * wants every turn (`everyNod`: the whole meeting goes to the model).
 */
export function preprocessTranscript(segments: RawSegment[], opts: { everyNod?: boolean } = {}): CleanedSegment[] {
    if (segments.length === 0) return [];

    // 1. Merge consecutive segments from same speaker
    const merged = mergeConsecutiveSpeakerSegments(segments);

    // 2. Clean and annotate each segment
    const cleaned: CleanedSegment[] = [];

    for (const seg of merged) {
        const text = cleanText(seg.text);
        if (!/[\p{L}\p{N}]/u.test(text)) continue;

        const speaker = normalizeSpeaker(seg.speaker);
        const before = cleaned[cleaned.length - 1];
        if (!opts.everyNod && isNod(text) && !(before && before.speaker !== speaker && asks(before))) continue;

        cleaned.push({
            speaker,
            text,
            startMs: seg.startMs,
            endMs: seg.endMs,
            isQuestion: detectQuestion(text),
            isDecision: detectDecision(text),
            isActionItem: detectActionItem(text)
        });
    }

    return cleaned;
}

/** A letter of these is about a token of its own: Chinese and Japanese. */
const TOKEN_EACH = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/g;
/** Two of these make a token: Thai, Lao, Burmese, Khmer. */
const HALF_EACH = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/g;

/**
 * Estimate token count for a text string
 * Rough estimate: 1 token ≈ 4 characters for English
 */
export function estimateTokens(text: string): number {
    const whole = text.match(TOKEN_EACH)?.length ?? 0;
    const half = text.match(HALF_EACH)?.length ?? 0;
    return Math.ceil((text.length - whole - half) / 4 + whole + half / 2);
}
