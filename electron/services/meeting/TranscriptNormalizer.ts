import type { NormalizedTranscript, NormalizedTranscriptSegment } from './types';

export interface RawTranscriptSegment {
  speaker?: string;
  speakerId?: string;
  text?: string;
  timestamp?: number;
  segmentId?: string;
  /** Provenance tag (SessionTracker.TranscriptOrigin). 'assistant' turns are AI output. */
  origin?: string;
  /** An assistant turn that answers typed chat (SessionTracker.chatReply). */
  chatReply?: boolean;
}

/** Speaker names for the two kinds of line that were not said in the meeting. */
export const TYPED_SPEAKER = 'Me (typed)';
export const ASSISTANT_REPLY_SPEAKER = 'Assistant';

const FILLER_WORDS = new Set(['uh', 'ah', 'hmm', 'erm']);
const UNKNOWN_SPEAKER_RE = /^(unknown|speaker|participant|audio|system|ai|assistant|model)$/i;
// AI-generated turns (Defect B, 2026-08-01). NOTE: 'system' is deliberately NOT here —
// in this codebase 'system' means the system-AUDIO channel (a real remote human;
// main.ts labels mic='user' and system audio='interviewer'), not the AI.
const AI_SPEAKER_RE = /^(assistant|ai|model)$/i;
export function isAssistantTurn(seg: Pick<RawTranscriptSegment, 'speaker' | 'origin'> | null | undefined): boolean {
  if (!seg) return false;
  if (seg.origin === 'assistant') return true;
  return AI_SPEAKER_RE.test(String(seg.speaker || '').trim());
}

// What is part of a word, in every alphabet. \b takes é or ü for the end of one:
// until 2026-12-24 "créer un compte" lost its "er" and "ahí" its "ah".
const IN_WORD = '[\\p{L}\\p{N}\\p{M}_]';
const REPEATED_WORD_RE = new RegExp(`(?<!${IN_WORD})(\\w+)(\\s+\\1(?!${IN_WORD})){2,}`, 'giu');
/** Read out one by one in a phone or account number: "4 4 4 7" is not "4 7". */
const NUMBER_WORDS = new Set(('zero one two three four five six seven eight nine null eins zwei drei vier sechs sieben acht neun '
  + 'nul twee drie vijf zes zeven negen deux trois quatre cinq sept huit neuf cero uno dos tres cuatro cinco seis siete ocho nueve '
  + 'dois quatro sete oito nove due tre quattro cinque sei sette otto').split(' '));
/** Not one half of "uh-huh". */
const fillers = (sounds: string) => new RegExp(`(?<!${IN_WORD}|\\p{L}-)(${sounds})(?!${IN_WORD}|-\\p{L})[,.]?\\s*`, 'giu');
const ENGLISH_FILLERS_RE = fillers('uh|um|ah|hmm|er|erm');
/** "um" and "er" are words elsewhere: German "er" (he) and "um" (at), Danish "er" (is), Portuguese "um" (a). */
const OTHER_FILLERS_RE = fillers('uh|ah|hmm|erm');
/**
 * "You know" only when set off as a filler ("late, you know, again"), not in
 * "do you know the deadline"; "I mean" where a sentence starts, not in "what I
 * mean is" or "I mean it".
 */
const LEADS_IN = '(?:^|[.,!?;:…–—-]|\\b(?:and|but|or|well|yeah|like|because))\\s*';
const YOU_KNOW_RE = new RegExp(`\\byou know\\b(?<=${LEADS_IN}you know)(?=\\s*(?:[.,!?;:…–—]|$))[,.]?\\s*`, 'gi');
const I_MEAN_RE = new RegExp(`\\bi mean\\b(?<=(?:${LEADS_IN}|\\bso\\s+)i mean)(?!\\s+(?:it|that)(?:\\s+(?:when|if|in|as|and|with)\\b|\\s*(?:[.,!?;:…]|$)))[,.]?\\s*`, 'gi');

export function cleanTranscriptLine(text: string, inEnglish = isEnglish([text || ''])): string {
  return (text || '')
    .replace(REPEATED_WORD_RE, (all, word) => (/\d/.test(word) || NUMBER_WORDS.has(word.toLowerCase()) ? all : word))
    // "The ER" and "an ER diagram" are not hesitations.
    .replace(inEnglish ? ENGLISH_FILLERS_RE : OTHER_FILLERS_RE, (all, sound) => (sound === 'ER' ? all : ''))
    .replace(YOU_KNOW_RE, '')
    .replace(I_MEAN_RE, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

const ENGLISH_WORDS_RE = /\b(?:the|and|you|your|that|this|with|they|what|when|how|would|should|could|are|were|from|there|about|because|just|think|know|our|not|but|can|yes|yeah|it's|that's|i'm|don't)\b/gi;
const OTHER_WORDS_RE = /(?![\x00-\x7f])\p{L}|\b(?:und|der|das|ist|nicht|ein|eine|ich|wir|sie|mit|auf|auch|aber|oder|wird|uns|het|een|dat|niet|ik|wij|zijn|voor|ook|maar|og|det|ikke|jeg|til|av|som|har|och|att|inte|jag|que|uma|para|mais|isso|ele|ela|por)\b/giu;
/** Whether the meeting is in English, so that "um" and "er" are fillers. True when nothing tells. */
function isEnglish(lines: string[]): boolean {
  const count = (re: RegExp) => lines.reduce((sum, line) => sum + (line.match(re)?.length ?? 0), 0);
  return count(ENGLISH_WORDS_RE) >= count(OTHER_WORDS_RE);
}

// Map a raw transcript speaker string to a stable canonical speaker id + display name.
// Canonical ids are the contract used by SpeakerLabelService and evidence refs.
export function canonicalSpeaker(speaker?: string): { speaker: string; speakerId: string; uncertainSpeaker: boolean } {
  const raw = (speaker || '').trim();
  // Defect B (2026-08-01): AI turns are labeled AS the assistant — never presented as
  // a human remote speaker ("Speaker 1"), which let assistant answers masquerade as
  // meeting participants in the V3 notes path. (normalize() additionally EXCLUDES
  // these turns from evidence-bearing extraction input entirely — see below.)
  if (AI_SPEAKER_RE.test(raw)) return { speaker: 'Assistant', speakerId: 'assistant', uncertainSpeaker: false };
  if (!raw || UNKNOWN_SPEAKER_RE.test(raw)) {
    // 'system'/'audio' (system-AUDIO channel = real remote human) default to the
    // first remote speaker bucket.
    if (/^(system|audio)$/i.test(raw)) return { speaker: 'Speaker 1', speakerId: 'speaker_1', uncertainSpeaker: true };
    return { speaker: raw || 'Unknown', speakerId: 'unknown', uncertainSpeaker: true };
  }
  if (/^(user|me)$/i.test(raw)) return { speaker: 'Me', speakerId: 'me', uncertainSpeaker: false };
  if (/^(interviewer|them|other)$/i.test(raw)) return { speaker: 'Speaker 1', speakerId: 'speaker_1', uncertainSpeaker: false };
  // A named speaker — derive a stable id from the name.
  const id = raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'speaker';
  return { speaker: raw, speakerId: id, uncertainSpeaker: raw.length <= 2 };
}

// Default display name for a canonical speaker id (e.g. "speaker_2" → "Speaker 2"). Falls
// back to the channel-derived name for ids that aren't the speaker_N shape.
function displayNameForId(speakerId: string, fallback: string): string {
  if (speakerId === 'me') return 'Me';
  const m = /^speaker_(\d+)$/.exec(speakerId);
  if (m) return `Speaker ${m[1]}`;
  return fallback;
}

function isInterimNoise(text: string): boolean {
  const stripped = text.toLowerCase().replace(/[\s.,!?;:]/g, '');
  if (!stripped) return true;
  if (FILLER_WORDS.has(stripped)) return true;
  // A single Latin letter is a broken-off word. A digit, or one character of
  // Chinese or Korean, is an answer ("对" is "yes").
  return stripped.length <= 1 && !/^(?:\p{N}|(?!\p{Script=Latin})\p{L})$/u.test(stripped);
}

export class TranscriptNormalizer {
  normalize(segments: RawTranscriptSegment[]): NormalizedTranscript {
    const normalized: NormalizedTranscriptSegment[] = [];
    const warnings: string[] = [];
    let previousKey = '';
    let dropped = 0;
    let uncertainSpeakers = 0;
    let longGaps = 0;
    let lastTimestamp: number | undefined;

    let assistantExcluded = 0;
    const inEnglish = isEnglish((Array.isArray(segments) ? segments : []).filter(raw => !isAssistantTurn(raw)).map(raw => String(raw?.text || '')));

    for (let i = 0; i < (Array.isArray(segments) ? segments.length : 0); i++) {
      const raw = segments[i];
      // Defect B (2026-08-01): AI-generated turns are NOT meeting evidence. The
      // normalizer is the single entry point for the V3 notes path
      // (MeetingContextAssembler.assembleSummary → chunker → LLM), so excluding
      // them here keeps assistant answers out of every downstream evidence
      // surface (atoms, owners, quotes) in one place.
      //
      // One exception (2026-10-04, owner decision): the assistant's REPLY to
      // something the user typed is kept, labelled as the assistant. Typed
      // questions were always in the notes input, so with their answers
      // removed the notes reported them as "left unanswered". Live
      // suggestions (What to Answer, Auto Answer) stay excluded — nobody said
      // them and nobody asked for them in writing. The extraction prompt and
      // the validator keep these lines out of decisions, owners and quotes.
      const isChatReply = isAssistantTurn(raw) && raw?.chatReply === true;
      if (isAssistantTurn(raw) && !isChatReply) {
        assistantExcluded++;
        continue;
      }
      const isTyped = !isChatReply && raw?.origin === 'manual_chat';
      const text = cleanTranscriptLine(raw?.text || '', inEnglish);
      // A typed line is deliberate, so a one-word message ("hi", "ok") is
      // dropped only when empty — the interim-noise rule is for STT fragments.
      if (!text || (!isTyped && !isChatReply && isInterimNoise(text))) {
        dropped++;
        continue;
      }

      const base = isChatReply
        ? { speaker: ASSISTANT_REPLY_SPEAKER, speakerId: 'assistant', uncertainSpeaker: false }
        : isTyped
          ? { speaker: TYPED_SPEAKER, speakerId: 'me', uncertainSpeaker: false }
          : canonicalSpeaker(raw?.speaker);
      const uncertainSpeaker = base.uncertainSpeaker;
      // Provider diarization id (e.g. "speaker_2") wins over the channel-derived id, and its
      // display name follows from it ("Speaker 2") rather than the channel default. A name
      // already on the line (a rename, the call's, the calendar's) stays (2026-12-24).
      const resolvedSpeakerId = raw?.speakerId || base.speakerId;
      const speakerId = resolvedSpeakerId;
      const isNamed = !/^(me|unknown|assistant|speaker_\d+)$/.test(base.speakerId);
      const speaker = raw?.speakerId && !isTyped && !isChatReply && !isNamed ? displayNameForId(resolvedSpeakerId, base.speaker) : base.speaker;
      const timestamp = typeof raw?.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : 0;
      const key = `${speaker.toLowerCase()}::${text.toLowerCase()}`;
      if (key === previousKey) {
        dropped++;
        continue;
      }
      previousKey = key;

      if (uncertainSpeaker) uncertainSpeakers++;
      if (lastTimestamp !== undefined && timestamp > 0 && timestamp - lastTimestamp > 7 * 60 * 1000) longGaps++;
      if (timestamp > 0) lastTimestamp = timestamp;

      normalized.push({
        segmentId: raw?.segmentId || `seg_${i}`,
        speaker,
        speakerId,
        text,
        timestamp,
        uncertainSpeaker,
        originalIndex: i,
        ...(isChatReply ? { chat: 'assistant_reply' as const } : isTyped ? { chat: 'typed' as const } : {}),
      });
    }

    // Time into the meeting, measured from its first stamped line. Timestamps
    // are clock time (Date.now()), so printing them raw put "[1791118297s]" in
    // front of every line the notes model read.
    let meetingStartMs = 0;
    for (const segment of normalized) {
      if (segment.timestamp > 0 && (meetingStartMs === 0 || segment.timestamp < meetingStartMs)) meetingStartMs = segment.timestamp;
    }
    if (meetingStartMs > 0) {
      for (const segment of normalized) {
        if (segment.timestamp > 0) segment.elapsedMs = segment.timestamp - meetingStartMs;
      }
    }

    const text = normalized.map(segment => formatNormalizedSegment(segment)).join('\n');
    // Speaker quality is about the meeting's voices; chat lines are not voices.
    const spoken = normalized.filter(s => !s.chat);
    const uniqueSpeakers = new Set(spoken.map(s => s.speakerId)).size;
    const uncertainRatio = spoken.length ? uncertainSpeakers / spoken.length : (normalized.length ? 0 : 1);

    let speakerQuality: NormalizedTranscript['speakerQuality'] = 'good';
    if (normalized.length === 0 || uncertainRatio > 0.5) speakerQuality = 'poor';
    else if (uncertainRatio > 0.15 || uniqueSpeakers <= 1) speakerQuality = 'mixed';

    if (dropped > 0) warnings.push(`Removed ${dropped} empty, duplicate, or interim transcript segment${dropped === 1 ? '' : 's'}.`);
    if (assistantExcluded > 0) warnings.push(`Excluded ${assistantExcluded} AI-assistant turn${assistantExcluded === 1 ? '' : 's'} from meeting-notes evidence.`);
    if (speakerQuality === 'mixed') warnings.push('Speaker labels are incomplete or mixed; evidence may be less precise.');
    if (speakerQuality === 'poor') warnings.push('Speaker labels are low quality; verify owners and quotes before sharing.');
    if (longGaps > 0) warnings.push(`Detected ${longGaps} long transcript gap${longGaps === 1 ? '' : 's'}; note coverage may be incomplete.`);

    return {
      segments: normalized,
      text,
      totalChars: text.length,
      totalTokensEstimate: Math.ceil(text.length / 4),
      qualityWarnings: warnings,
      speakerQuality,
    };
  }
}

/**
 * One transcript line as the notes model reads it: "[125s] Speaker 2: text",
 * where 125 is seconds INTO THE MEETING. The model's cited times come back in
 * the same scale and are turned into clock time by anchorAtomTimes.
 */
export function formatNormalizedSegment(segment: NormalizedTranscriptSegment): string {
  const timestamp = typeof segment.elapsedMs === 'number' ? `[${Math.floor(segment.elapsedMs / 1000)}s] ` : '';
  return `${timestamp}${segment.speaker}: ${segment.text}`;
}
