/**
 * A QUESTION ABOUT THE ASKER'S OWN SYSTEM OR SITUATION (2026-12-20)
 *
 * Technical interview: "Any idea why our checkout gets slow on Friday evenings?" The candidate has never seen their
 * checkout. The answer said "Friday evening is peak booking time, so I'd check lock contention on seat holds": the
 * busy hour stated as a fact about their traffic, and seat holds carried over from the candidate's own service (3 of
 * 3 recordings, 21 of 24 replays). A talk: "Our association in Salinas farms about 340 hectares. How much more would
 * we harvest with bokashi?" came back as "340 hectares would give you about 88,000 kg more" (flagged in 1 of 2).
 *
 * Read in code, and one line under the question says what the answer opens with. Replayed 24 times each: their busy
 * hour as fact 21 without, 0 with; "I haven't seen your checkout" 7 without, 24 with. Two earlier wordings that only
 * said to mark causes as possibilities still left "Friday evening is peak booking time" in half the answers; the one
 * kept forbids any sentence about their traffic, hours, data or results.
 *
 * Kept narrow:
 *  - a question heard in the meeting, in the two job modes and in Seminar, where "our" and "we" in a heard question
 *    are the asker's (in a team meeting they include the user; in support and sales the sheet often holds the answer);
 *  - the cause of something of theirs ("any idea why our ...", "why does our ..."), or what they would get
 *    ("how much more would we harvest ...").
 * "Why should we hire you?" and "Why do you want to join our team?" are about the user and get nothing.
 * NATIVELY_ASKERS_OWN_SIDE=0 turns it off. Text only: the same on macOS and Windows.
 */
const MODES = new Set(['looking-for-work', 'technical-interview', 'seminar']);
const RESOLVER_TAIL_RE = /\s*\(referring to:[^)]*\)\s*$/i;
const CAUSE_RE = /\b(?:any (?:idea|thoughts?|guess(?:es)?)|do you know|can you (?:tell|say)|what do you think)\b[^?]{0,40}\b(?:why|(?:what(?:'s| is)? |is |'s )?(?:causing|making|behind|wrong with))\b[^?]{0,40}\b(?:our|my|we)\b|\b(?:why|how come)\s+(?:(?:does|do|is|are|did|has|have|would|might|could)\s+)?(?:our|my)\s+[\p{L}-]+/iu;
const FORECAST_RE = /\bhow (?:much|many)\b[^?]{0,60}\b(?:would|will|could|should) (?:we|I|our [\p{L}-]+)\b[^?]{0,40}\b(?:get|harvest|save|gain|see|earn|make|lose|produce|expect)\b/iu;

export const ASKERS_OWN_CAUSE_NOTE = '\n(It asks about the speaker\'s own system or situation, which the user has not seen and nothing above describes. Say that first, in a few words. '
  + 'Then give general possibilities to check, each worded as one ("it could be ...", "I would check whether ..."). No sentence says what the speaker\'s traffic, busy hours, data or results are, '
  + 'and nothing from the user\'s own work is carried over to theirs.)';
export const ASKERS_OWN_FORECAST_NOTE = '\n(It asks what the speaker would get in their own situation, which the user has not seen and nothing above describes. Say that first, in a few words. '
  + 'A figure from the user\'s own material is then what was found there, and scaling it to theirs is arithmetic on that result, said as such, never a forecast for theirs.)';

export function askersOwnKind(question: string | undefined): 'cause' | 'forecast' | null {
  const q = String(question ?? '').replace(RESOLVER_TAIL_RE, '');
  if (!/\?/.test(q)) return null;
  if (CAUSE_RE.test(q)) return 'cause';
  return FORECAST_RE.test(q) ? 'forecast' : null;
}

export function askersOwnNote(input: { question: string | undefined; heard: boolean; modeId: string | undefined }): string {
  if (process.env.NATIVELY_ASKERS_OWN_SIDE === '0' || !input.heard || !input.modeId || !MODES.has(input.modeId)) return '';
  const kind = askersOwnKind(input.question);
  return kind === 'cause' ? ASKERS_OWN_CAUSE_NOTE : kind === 'forecast' ? ASKERS_OWN_FORECAST_NOTE : '';
}
