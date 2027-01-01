import type { ScreenUnderstandingResult } from './ScreenUnderstandingService';
import { markOnDeviceScreenText } from '../../context-intelligence/question/on-device-screen';

/**
 * The screenshot a user attached, rendered as text so it survives its own turn.
 *
 * The image itself is gone from the payload long before a follow-up arrives —
 * ScreenshotHelper unlinks past a 5-deep queue, and no path re-sends bytes for
 * an old turn — so this string is ALL a later "what was in that screenshot?"
 * has to read. That is why it is assembled here, once, rather than inline at
 * each call site: the version at ipcHandlers.ts:1488 silently omitted
 * `errors`, so the field the extraction schema names for error lines never
 * reached the conversation ring, and the single most common follow-up
 * ("what was the error code?") lost the one field written to answer it.
 *
 * FIELD ORDER IS LOAD-BEARING. Whatever truncates this — the ring's per-turn
 * cap, the mode's conversation budget — truncates the TAIL, so the sections
 * are ordered by how often a follow-up asks about them. Errors and identifiers
 * are the most-asked and the least reconstructible; a table usually is not.
 *
 * Sections are labelled because the result reaches the model days-deep in a
 * history block with no other framing, and an unlabelled wall of screen text
 * reads as prose the model may treat as its own prior claim.
 */

/**
 * Recorded when a screenshot WAS attached but could not be transcribed — the
 * vision chain had no configured provider, the call failed, or the scope was
 * denied.
 *
 * Observed live: when understand() fails, the turn still answers correctly,
 * because the raw image bytes reach the answering model on a separate path. So
 * nothing looks wrong at the time. Two turns later the follow-up said "I don't
 * have a record of a screenshot ... in our conversation history" — flatly
 * DENYING the screenshot existed, which is worse than admitting it cannot be
 * read: the user knows they sent one, so the answer reads as the assistant
 * losing their data rather than as a transcription gap.
 */
export const SCREEN_NOT_TRANSCRIBED =
  '[a screenshot was attached on this turn, but it could not be transcribed — '
  + 'its contents are NOT available here. If asked about it, say it cannot be '
  + 'read back rather than denying a screenshot was sent, and never guess what '
  + 'it showed. Otherwise ignore this note.]';

/**
 * While a turn's screen is STILL BEING READ (2026-10-01). The turn is recorded
 * the moment its answer exists; the screen's text follows, and a local model
 * can take 45 seconds over it. A follow-up asked inside that window used to be
 * told the screenshot "could not be transcribed" — a verdict, before anything
 * had failed. It is replaced by the text when it arrives, or by
 * SCREEN_NOT_TRANSCRIBED when the read really fails.
 */
//
// Both notes say what to do ONLY when the user asks about that screenshot
// (2026-11-06). Unconditional, they were obeyed on an unrelated question:
// asked "Reply with exactly: OK-3A" right after a screenshot turn, the answer
// was "The screenshot for Round 3 is still being read, so I can't…".
export const SCREEN_BEING_READ =
  '[a screenshot was attached on this turn and is still being read — its '
  + 'contents are not available yet. If asked about it, say it is still being '
  + 'read rather than denying a screenshot was sent, and never guess what it '
  + 'showed. Otherwise ignore this note.]';

/** Section labels, exported so tests and the truncation notice can name them. */
export const SCREEN_DESCRIPTION_SECTIONS = Object.freeze({
  errors: 'Errors on screen',
  summary: 'What was on screen',
  text: 'Visible text',
  code: 'Code on screen',
  tables: 'Tables on screen',
});

function section(label: string, body: string): string {
  const trimmed = body.trim();
  return trimmed ? `${label}:\n${trimmed}` : '';
}

function joinNonEmpty(values: readonly unknown[]): string {
  return values
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim())
    .join('\n\n');
}

/**
 * The texts of one question's screenshots as one text, in the question's order
 * (2026-12-25). One that could not be read says so in its place, or a follow-up
 * takes the others' text for its own. '' when none could be read.
 */
export function joinScreenDescriptions(texts: readonly string[]): string {
  if (texts.length < 2 || !texts.some(Boolean)) return texts[0] ?? '';
  return texts
    .map((text, i) => `Screenshot ${i + 1} of ${texts.length}:\n${text || SCREEN_NOT_TRANSCRIBED}`)
    .join('\n\n');
}

/** Appended when a screen transcription IS cut, so the model knows the screen
 *  continued rather than that it has seen all of it. Without this a truncated
 *  transcription is indistinguishable from a short screen, and the model
 *  answers "that is everything that was shown" about a page it half saw. */
export const SCREEN_TRUNCATION_MARKER =
  '\n[TRUNCATED: the rest of this screen transcription is NOT available. Do not infer or extrapolate anything from the missing part.]';

/**
 * Cuts a turn's screen text to `maxChars`, the marker included. Several
 * screenshots (joinScreenDescriptions) share the room, and a short one leaves
 * its rest to the others: cut at the end, the last one was gone.
 */
export function capScreenText(text: string, maxChars: number): string {
  const parts = text.split(/\n\n(?=Screenshot \d+ of \d+:\n)/);
  let room = maxChars - parts.length * SCREEN_TRUNCATION_MARKER.length - 2 * (parts.length - 1);
  [...parts.keys()].sort((a, b) => parts[a].length - parts[b].length).forEach((at, done) => {
    const share = Math.max(0, Math.floor(room / (parts.length - done)));
    room -= Math.min(share, parts[at].length);
    if (parts[at].length > share) parts[at] = parts[at].slice(0, share) + SCREEN_TRUNCATION_MARKER;
  });
  return parts.join('\n\n');
}

export function composeScreenDescription(
  result: ScreenUnderstandingResult | null | undefined,
): string {
  // `status` is the contract for "there is something to read here". A failed or
  // unavailable result can still carry partial fields, and recording those as
  // though they were a description would put a half-observed screen into the
  // history ring as fact.
  if (!result || result.status !== 'available') return '';

  const errors = joinNonEmpty(result.errors ?? []);
  const code = joinNonEmpty(result.codeBlocks ?? []);
  const tables = joinNonEmpty((result.tables ?? []).map((table) => table?.markdown));

  const text = [
    section(SCREEN_DESCRIPTION_SECTIONS.errors, errors),
    section(SCREEN_DESCRIPTION_SECTIONS.summary, result.visibleSummary ?? ''),
    section(SCREEN_DESCRIPTION_SECTIONS.text, result.extractedText ?? ''),
    section(SCREEN_DESCRIPTION_SECTIONS.code, code),
    section(SCREEN_DESCRIPTION_SECTIONS.tables, tables),
  ].filter(Boolean).join('\n\n');
  // Made while screenshots were being kept on this device: the text says so
  // itself, wherever it is stored next (the conversation ring, the description
  // cache, Direct Assist's history). See on-device-screen.ts.
  return result.keptOnDevice ? markOnDeviceScreenText(text) : text;
}
