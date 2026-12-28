// electron/services/localRepos/spoken.ts
//
// What to Answer takes the last sentence that was said as the question. "The gateway could not write the result to the queue.
// What does the core see then?" is one question for a person, and its first half says what to search for.

interface Line {
  role: string;
  typed?: boolean;
  text: string;
  /** When it arrived. */
  timestamp: number;
}

const PAUSE_MS = 4500;
/** Speech is slower than this, so the time between two lines without the second one being said is never made too short. */
const MS_A_LETTER = 60;
/** More than this of a long speech is no longer about the question. */
const MAX_CHARS = 600;

/** What the same person said right before `question`, without a pause. '' for a question that was typed or stands alone. */
export function saidBefore(lines: readonly Line[], question: string): string {
  const asked = question.trim();
  const at = lines.findLastIndex((line) => line.role !== 'assistant' && !line.typed && line.text.trim() !== '' && asked.endsWith(line.text.trim()));
  const said: string[] = [];
  let next = lines[at];
  let room = MAX_CHARS - asked.length;
  for (let i = at - 1; i >= 0; i--) {
    const line = lines[i];
    const text = line.text.trim();
    if (line.role === 'assistant' || line.typed) break;
    if (line.role !== next.role) {
      // "Mhm." of the one who listens does not end it.
      if (text.split(/\s+/).length < 3) continue;
      break;
    }
    room -= text.length + 1;
    if (room < 0 || next.timestamp - line.timestamp - next.text.length * MS_A_LETTER > PAUSE_MS) break;
    // A question can itself have arrived in pieces.
    if (said.length || !asked.includes(text)) said.unshift(text);
    next = line;
  }
  return said.join(' ');
}
