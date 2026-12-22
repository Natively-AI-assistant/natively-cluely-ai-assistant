/**
 * AN AGE ON A DATE, FROM A BIRTH DATE IN THE NOTES (2026-12-22). "How old will Timur be on the first day of each session?" with
 * "Timur: born 14 July 2013" in the notes. Live, the answer was wrong in two of three runs ("Timur
 * turns 13 on 14 July that year, so he's still 12", when 2027 minus 2013 is 14: he is 13 on 5 July and 14 on 2 August), and the
 * wrong age then carried into the two questions after it (which group, which session). The model places the birthday in the wrong
 * year. The ages are listed here by period, so the answer only has to put a date into a period.
 *
 * Read in code, kept narrow: a heard question that asks "how old" / "what age", a person named in it whose birth date the
 * notes give ("<Name> ... born 14 July 2013", "born: 14 July 2013", "born July 14, 2013"). The note lists the age from today and
 * the next two birthdays. NATIVELY_AGE_ON_DATE=0 turns it off. Text only: the same on macOS and Windows.
 */
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = MONTHS.join('|');
const BORN_DMY = new RegExp(String.raw`(\p{Lu}[\p{L}'’-]+)[^\n]{0,40}?\bborn(?:\s+on)?:?\s+(?:on\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_RE})\s+(\d{4})`, 'giu');
const BORN_MDY = new RegExp(String.raw`(\p{Lu}[\p{L}'’-]+)[^\n]{0,40}?\bborn(?:\s+on)?:?\s+(?:on\s+)?(${MONTH_RE})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})`, 'giu');

interface Birth { name: string; day: number; month: number; year: number }

function births(material: string): Birth[] {
  const out: Birth[] = [];
  for (const m of material.matchAll(BORN_DMY)) out.push({ name: m[1], day: Number(m[2]), month: MONTHS.indexOf(m[3].toLowerCase()), year: Number(m[4]) });
  for (const m of material.matchAll(BORN_MDY)) out.push({ name: m[1], day: Number(m[3]), month: MONTHS.indexOf(m[2].toLowerCase()), year: Number(m[4]) });
  return out.filter((b) => b.day >= 1 && b.day <= 31 && b.month >= 0);
}

const dayLabel = (day: number, month: number, year: number): string => `${day} ${MONTHS[month][0].toUpperCase()}${MONTHS[month].slice(1)} ${year}`;

export function ageOnDateNote(input: { question: string | undefined; heard: boolean; material: string | undefined; now?: Date }): string {
  if (process.env.NATIVELY_AGE_ON_DATE === '0' || !input.heard) return '';
  const q = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!q || q.length > 400 || !/\bhow old\b|\bwhat age\b|\bhow many years old\b/i.test(q)) return '';
  const material = String(input.material ?? '');
  if (!/\bborn\b/i.test(material)) return '';
  const named = births(material).filter((b, i, all) => all.findIndex((x) => x.name === b.name && x.year === b.year && x.month === b.month && x.day === b.day) === i)
    .filter((b) => new RegExp(String.raw`(?<![\p{L}])${b.name}(?![\p{L}])`, 'u').test(q));
  const names = new Set(named.map((b) => b.name));
  if (names.size !== 1) return ''; // none, or two people: nothing is said about which
  const b = named[0];
  const now = input.now ?? new Date();
  let age = now.getFullYear() - b.year;
  const hadBirthday = now.getMonth() > b.month || (now.getMonth() === b.month && now.getDate() >= b.day);
  if (!hadBirthday) age -= 1;
  if (age < 0 || age > 120) return '';
  const nextYear = now.getFullYear() + (hadBirthday ? 1 : 0);
  const pieces: string[] = [`${b.name} (born ${dayLabel(b.day, b.month, b.year)}) is ${age} today`];
  for (let i = 0; i < 2; i++) {
    const y = nextYear + i;
    const prevDay = new Date(y, b.month, b.day - 1);
    pieces.push(`is ${age + 1 + i} from ${dayLabel(b.day, b.month, y)} (a date up to ${dayLabel(prevDay.getDate(), prevDay.getMonth(), prevDay.getFullYear())} still has ${age + i})`);
  }
  return `\n(Worked out in code: ${pieces[0]}, ${pieces[1]}, and ${pieces[2]}. An age on a date is the age of the period that date falls in: a date before the birthday that year has the age of the year before. Work the age out of that, not out of the year alone.)`;
}
