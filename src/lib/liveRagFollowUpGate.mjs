/**
 * Gate for the legacy voice-path JIT RAG pre-flight (issue #552).
 *
 * Typed chat already removed its RAG pre-flight: V3 carries conversation
 * history plus live-meeting evidence. The Answer Now / voice path still uses
 * `ragQueryLive`, which answers from transcript chunks alone and never sees
 * prior chat turns — so a follow-up like "do via stack" or "explain that more"
 * loses its referent whenever RAG succeeds.
 *
 * When prior chat exists and the spoken turn looks like a follow-up, skip
 * live RAG and let the speaking prompt carry `conversationContext` instead.
 */

// Demonstratives that name a NEW subject ("this week", "that meeting") are
// not references to the prior answer — strip them before the deictic check
// (same idea as FollowUpResolver's NEW_SUBJECT_DEMONSTRATIVE_RE).
const NEW_SUBJECT_DEMONSTRATIVE_RE =
  /\b(?:this|that|these|those)\s+(?:week|month|quarter|year|morning|afternoon|meeting|call|conversation|discussion|session|transcript|interview|lecture|class|chat|thread|document|doc|file|deck|slide|page|screen|email|agenda)\b/gi;

const DEICTIC_OR_REFINEMENT_RE =
  /\b(it|this|that|these|those|above|previous|prior|earlier|again|more detail|elaborate|expand|explain(?:\s+that|\s+more|\s+further)?|why|how so|what about|and\s+then|you said|as mentioned|same|via|instead|shorter|longer|simpler)\b/i;

/**
 * @param {string} question Spoken / typed follow-up candidate
 * @param {{ hasPriorChat: boolean }} opts
 * @returns {boolean} true → skip `ragQueryLive` and answer with conversation context
 */
export function shouldSkipLiveRagForChatFollowUp(question, { hasPriorChat }) {
  if (!hasPriorChat) return false;
  const trimmed = typeof question === 'string' ? question.trim() : '';
  if (!trimmed) return false;

  const words = trimmed.split(/\s+/).filter(Boolean);
  // Very short turns with prior chat are almost always referential
  // ("do via stack", "explain more", "and then?") and are the worst
  // embedding queries — they match random transcript chunks.
  if (words.length <= 5) return true;

  const forDeixis = trimmed.replace(NEW_SUBJECT_DEMONSTRATIVE_RE, ' ');
  if (words.length <= 12 && DEICTIC_OR_REFINEMENT_RE.test(forDeixis)) return true;

  return false;
}

// A spoken turn that asks ABOUT the meeting: what someone said, what was
// decided, a recap, the action items. Only these go to `ragQueryLive`, whose
// prompt answers from transcript excerpts. Anything else (an interview
// question read out, "how would you shard this?") is a request for an ANSWER:
// sent to the transcript search it came back as a description of the meeting
// ("The meeting is a system design interview prompt… no answer given yet",
// customer video 2026-12-12). Those take the speaking prompt, which still
// carries the recent live transcript. Patterns follow MEETING_PATTERNS
// (electron/llm/answerPlannerPatterns.ts) and RAGRetriever's speaker lookup.
const MEETING_NOUN = '(?:meeting|call|conversation|discussion|session|interview|lecture|class|standup|sync)';
const SPEECH_VERB = '(?:said|mentioned|asked|recommended|suggested|proposed|brought up|raised|talked about|promised|committed to|agreed to|decided|wanted|meant)';
const ABOUT_THE_MEETING_RES = [
  // Action items / to-dos / next steps OF the meeting (a "to-do list app" is a design question).
  new RegExp(`\\b(action items?|to-?dos?|next steps?|takeaways?|follow-?ups?)\\b.*\\b(from|of|in|for|after) (the|this|our|today'?s) ${MEETING_NOUN}\\b`, 'i'),
  /\b(what are|list|give me) (the|our|my) (action items?|to-?dos?)\b/i,
  /^\s*(what are the )?action items\??\s*$/i,
  // "what did we/they/he/she/the interviewer say/decide…" (not "what did you mean": that is asked OF the candidate).
  /\bwhat did (we|they|he|she|the (interviewer|client|customer|team|group|speaker|professor|manager|recruiter|panel))\s+(decide|agree|conclude|discuss|cover|say|ask|mention|mean|want|propose|suggest|talk about|bring up|raise|recommend)\b/i,
  /\bwhat did i (just )?(say|mention|ask)\b/i,
  // A named person and a verb of speech: "what did John say", "which database did Priya recommend". Case-insensitive,
  // since speech-to-text often writes names in lower case ("what did john say"); you, I, it, that and this are not
  // someone in the meeting ("what did you mean" is asked OF the candidate).
  /\bwhat did (?!(?:you|i|it|that|this|your|the|a|an)\b)[a-z]+\s+(say|ask|mention|mean|want|propose|suggest|raise|bring up|talk about|recommend)\b/i,
  /\b(did|does) (?!(?:you|i|it|that|this|your|the|a|an)\b)[a-z]+ (say|mention|recommend|suggest|propose|ask|want|bring up|agree)\b/i,
  /\bwhat (was|were|has been|have been) (said|decided|agreed|discussed|covered|asked|mentioned)\b/i,
  /\bwho (said|mentioned|asked|brought up|raised|suggested|proposed|recommended|agreed)\b/i,
  /\bdid (anyone|anybody|someone|they|he|she|we|the (interviewer|client|customer)) (say|mention|ask|bring up|talk about|agree)\b/i,
  // "the deadline we set", "the budget they agreed on".
  /\bthe [a-z]+ (we|they) (set|agreed|picked|chose|decided|settled)\b/i,
  new RegExp(`\\b(earlier|before|so far|just now|a (minute|moment|few minutes) ago)\\s+(in|on|during) (the|this) ${MEETING_NOUN}\\b`, 'i'),
  new RegExp(`\\b(in|on|during) (the|this) ${MEETING_NOUN}\\b.*\\b(said|mentioned|asked|discussed|decided|covered)\\b`, 'i'),
  // Recap / summary OF the meeting ("recap the CAP theorem" is a question).
  new RegExp(`\\b(recap|summari[sz]e|sum up|go over)\\s+(the |this |our |today'?s )?(${MEETING_NOUN}|last|previous|past|what (was|we|they|he|she))\\b`, 'i'),
  /\b(catch me up|what did i miss)\b/i,
  /^\s*(can you |could you |please )?(give me a )?recap( please)?\??\s*$/i,
  /\b[Rr]emind me (what|who|when) (we|they|he|she|[A-Z][a-z]+|the)\b/,
  new RegExp(`\\bwhat (is|was|are|were) (the|this) ${MEETING_NOUN} (about|on)\\b`, 'i'),
];

/**
 * @param {string} question Spoken turn
 * @returns {boolean} true → the turn asks about the meeting; `ragQueryLive` may answer it
 */
// LOOSE recall shapes: someone and a verb of speech ("the deadline John
// mentioned", "the interviewer asked about sharding"). They also open
// questions put TO the candidate ("Amazon mentioned leadership principles,
// which one fits you best?", "the interviewer asked about X, how would you
// answer?"), so they count only when the turn does not address the user.
const LOOSE_RECALL_RES = [
  // A capitalised word that is not a pronoun ("We decided to use Kafka…" opens a design question).
  new RegExp(`\\b(?!(?:We|They|He|She|It|I|You|This|That|There|So|And|But|Then|If|When)\\b)[A-Z][a-z]+ ${SPEECH_VERB}\\b`),
  new RegExp(`\\bthe (interviewer|client|customer|recruiter|professor|manager|panel) ${SPEECH_VERB}\\b`, 'i'),
];
// The turn asks the user for their own answer, opinion or experience.
const ADDRESSES_THE_USER_RE = /\b(you|your|yours|yourself)\b/i;
// A loose shape counts only inside a recall question (what, which, who, when, where, did, remind me) and never in a
// task put to the user: "Tell me about a time the client asked for something out of scope", "Describe a situation
// where the customer wanted a refund", "Netflix said they use chaos engineering, how does that work" (review
// 2026-12-13: these went to the transcript search and came back as a meeting summary).
const RECALL_FRAME_RE = /\b(what|which|who|whom|when|where|did|remind me|recall|repeat)\b/i;
const TASK_OPENER_RE = /\b(tell (me|us) about|describe|walk (me|us) through|how (would|does|do|could|can|should|will|is|are|might)|explain|give (me|us) an? (example|instance|story)|share an? (example|time|story)|why (would|does|do|is|are|should))\b/i;

export function spokenTurnAsksAboutMeeting(question) {
  const trimmed = typeof question === 'string' ? question.trim() : '';
  if (!trimmed) return false;
  if (ABOUT_THE_MEETING_RES.some((re) => re.test(trimmed))) return true;
  return !ADDRESSES_THE_USER_RE.test(trimmed) && RECALL_FRAME_RE.test(trimmed) && !TASK_OPENER_RE.test(trimmed)
    && LOOSE_RECALL_RES.some((re) => re.test(trimmed));
}
