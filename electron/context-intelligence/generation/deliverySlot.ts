/**
 * THE NEXT DELIVERY DAY AND ITS ORDER DEADLINE, WORKED OUT IN CODE (2026-12-21).
 *
 * A price sheet: "Deliveries to St Elizabeth on Tuesdays and Fridays; the order must be in by 12:00 at least two
 * working days before." Asked on Thursday "If we order today, when does it come?", the answers named Tuesday 16 March
 * rightly and then pushed for "the noon cut-off today" (it is noon on Friday 12 March), in three answers of one
 * recording. Counting working days back from each delivery day is calendar work the model gets wrong.
 *
 * Read in code, kept narrow:
 *  - exactly one line of the evidence names delivery weekdays in the plural ("on Tuesdays and Fridays") and a lead
 *    time of N working days (or days) before, with an optional cut-off time ("by 12:00", "by noon");
 *  - the question asks when something comes or can be delivered ("when does it come", "when would it arrive",
 *    "when can you deliver", "if we order today");
 *  - it shares a word with that line (deliver, order, arrive) or asks about "it".
 * The note gives the first delivery day an order placed now can make and that day's deadline, and says when the
 * nearer delivery day's deadline was. Weekends are not working days; holidays are not known here, so a line that
 * names one is left alone. NATIVELY_DELIVERY_SLOT=0 turns it off. Calendar arithmetic only: the same on macOS and
 * Windows.
 */

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

const PLURAL_DAYS_RE = /\b(Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays)\b/g;
const LEAD_RE = /\b(\d|one|two|three|four|five|six|seven)\s+(working |business )?days?\s+(?:before|ahead|in advance|prior)\b/i;
const CUTOFF_RE = /\bby\s+(?:(noon|midday)|([01]?\d|2[0-3])[:.]([0-5]\d)|(1[0-2]|[1-9])\s*(am|pm|a\.m\.|p\.m\.))/i;
const HOLIDAY_RE = /\b(?:holiday|bank holiday|public holiday|closed on)\b/i;
const ASK_RE = /\b(?:when (?:does|do|would|will|could|can) (?:it|they|that|the \w+|we|you) (?:come|arrive|get here|be delivered|land|deliver|turn up)|when (?:can|could|would|will) you deliver|when(?:'s| is) (?:the )?(?:next )?delivery|(?:if|when) (?:we|I) order (?:today|now|this)|how soon (?:can|could|would) (?:it|you|we))\b/i;

const label = (d: Date): string => `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

function back(from: Date, count: number, working: boolean): Date {
  if (!working) return addDays(from, -count);
  let d = from; let left = count;
  while (left > 0) { d = addDays(d, -1); if (d.getDay() !== 0 && d.getDay() !== 6) left -= 1; }
  return d;
}

export function deliverySlotNote(input: { question: string | undefined; heard: boolean; material: string; now?: Date }): string {
  if (process.env.NATIVELY_DELIVERY_SLOT === '0' || !input.heard) return '';
  const question = String(input.question ?? '');
  if (!ASK_RE.test(question)) return '';
  const lines = String(input.material ?? '').split('\n').filter((l) => !/^\s*(?:Assistant:|\[(?:ME|INTERVIEWER)\]:|Question heard)/.test(l) && /\bdeliver/i.test(l) && LEAD_RE.test(l) && (l.match(PLURAL_DAYS_RE) ?? []).length > 0);
  PLURAL_DAYS_RE.lastIndex = 0;
  if (lines.length !== 1 || HOLIDAY_RE.test(lines[0])) return '';
  const line = lines[0];
  // About this delivery: "the <thing>" asked about must be a word of the delivery line ("When will the refund arrive?"
  // is not), and an order placed on another day ("If we order on Monday ...") is not counted from now.
  const stem = (w: string) => w.toLowerCase().slice(0, 5);
  const lineStems = new Set((line.match(/\p{L}{4,}/gu) ?? []).map(stem));
  const thing = question.match(/\bwhen (?:does|do|would|will|could|can) the (\p{L}+)/iu)?.[1];
  if (thing && !lineStems.has(stem(thing)) && !/^(?:order|goods|stock|feed|parcel|package|shipment|items?|bags?|boxes?|pallets?)$/i.test(thing)) return '';
  if (/\b(?:order|ordered|ordering|place it|put it in)\b[^?.]{0,30}\b(?:on|by|next) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|month)\b|\b(?:on|by) (?:the )?\d{1,2}(?:st|nd|rd|th)?\b/i.test(question)) return '';
  const days = [...new Set((line.match(PLURAL_DAYS_RE) ?? []).map((w) => WEEKDAYS.findIndex((x) => x === w.slice(0, -1))))].filter((i) => i >= 0);
  const lead = line.match(LEAD_RE)!;
  const count = NUM[lead[1].toLowerCase()] ?? Number(lead[1]);
  const working = Boolean(lead[2]);
  const cut = line.match(CUTOFF_RE);
  let ch = 23; let cm = 59; let cutLabel = '';
  if (cut) {
    if (cut[1]) { ch = 12; cm = 0; } else if (cut[2]) { ch = Number(cut[2]); cm = Number(cut[3]); } else { ch = Number(cut[4]) % 12 + (/^p/i.test(cut[5]) ? 12 : 0); cm = 0; }
    cutLabel = ` at ${String(ch).padStart(2, '0')}:${String(cm).padStart(2, '0')}`;
  }
  const now = input.now ?? new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const slots: Array<{ day: Date; deadline: Date }> = [];
  for (let k = 0; k <= 21 && slots.length < 3; k += 1) {
    const day = addDays(today, k);
    if (!days.includes(day.getDay())) continue;
    const dl = back(day, count, working);
    slots.push({ day, deadline: new Date(dl.getFullYear(), dl.getMonth(), dl.getDate(), ch, cm) });
  }
  const first = slots.find((s) => s.deadline.getTime() >= now.getTime());
  if (!first) return '';
  const missed = slots.filter((s) => s.day < first.day && s.day.getTime() >= today.getTime()).pop();
  const missedText = missed ? ` ${label(missed.day)} would have needed the order by ${label(missed.deadline)}${cutLabel}, already past.` : '';
  const sameDay = first.deadline.toDateString() === now.toDateString() ? ' (today)' : '';
  return `\n(Worked out in code: the first delivery an order placed now can make is ${label(first.day)}; the order must be in by ${label(first.deadline)}${cutLabel}${sameDay}.${missedText})`;
}
