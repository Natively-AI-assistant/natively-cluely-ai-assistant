/**
 * LOAD FIGURES TURNED INTO A PER-SECOND RATE BY CODE (2026-12-22). "About four thousand orders an hour at the dinner peak and two
 * thousand 400 couriers online, each sending a GPS ping every ten seconds": the right rates are 240 pings a second and about 1.1
 * orders a second. Live, the answer said "roughly eleven location writes a second" (new build, both runs) and "6,700 pings a second"
 * (another run): serious in the error definition (a wrong fact worked out). The division is done here and given as a worked-out line.
 *
 * Read in code, kept narrow: the question states a count of things that each do something "every N seconds/minutes" ("2,400
 * couriers ... every ten seconds"), or a count per hour/minute/day ("4,000 orders an hour"). Digits with commas or spoken numbers
 * up to millions. Said as figures from the question only, nothing from the documents. NATIVELY_RATE_PER_SECOND=0 turns it off.
 * Text only: the same on macOS and Windows.
 */
const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUM_WORD = Object.keys(UNITS).join('|');
const NUMBER = String.raw`(?:\d[\d,]*(?:\.\d+)?(?:\s*(?:thousand|million|k))?|(?:(?:${NUM_WORD})(?:[\s-]+(?:${NUM_WORD}))*\s+)?(?:hundred|thousand|million)?(?:[\s-]+(?:${NUM_WORD}|\d+|hundred|thousand|and))*|(?:${NUM_WORD}))`;

/** A spoken or written number to a value, or null. Handles "2,400", "two thousand 400", "four thousand", "twenty five hundred", "1.5 million". */
export function numberValue(raw: string): number | null {
  const s = raw.toLowerCase().replace(/,/g, '').trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?\s*(?:k|thousand|million)?$/.test(s)) {
    const n = parseFloat(s); return /million/.test(s) ? n * 1e6 : /thousand|k$/.test(s) ? n * 1e3 : n;
  }
  let total = 0; let current = 0; let seen = false;
  // "fifteen three" is not a number ("fifteen thousand three hundred" is): a unit or teen right after a unit or teen, with no
  // hundred or thousand between, makes the phrase unreadable, not 18.
  let prev = '';
  for (const w of s.split(/[\s-]+/)) {
    const kind = w in UNITS ? (UNITS[w] >= 20 ? 'tens' : UNITS[w] >= 10 ? 'teen' : 'unit') : /^\d+$/.test(w) ? 'digits' : w;
    if ((prev === 'unit' || prev === 'teen') && (kind === 'unit' || kind === 'teen' || kind === 'tens')) return null;
    if (prev === 'tens' && (kind === 'teen' || kind === 'tens')) return null;
    if (w !== 'and') prev = kind;
    if (w === 'and') continue;
    if (/^\d+$/.test(w)) { current += parseInt(w, 10); seen = true; continue; }
    if (w in UNITS) { current += UNITS[w]; seen = true; continue; }
    if (w === 'hundred') { current = (current || 1) * 100; seen = true; continue; }
    if (w === 'thousand') { total += (current || 1) * 1000; current = 0; seen = true; continue; }
    if (w === 'million') { total += (current || 1) * 1e6; current = 0; seen = true; continue; }
    return null;
  }
  return seen ? total + current : null;
}

const THINGS = 'couriers?|drivers?|riders?|users?|devices?|sensors?|clients?|cars?|vehicles?|phones?|trucks?|bikes?|players?|machines?|servers?|customers?|shoppers?|scooters?|cabs?';
const EVENTS = 'orders?|requests?|rides?|events?|messages?|jobs?|transactions?|queries|trips?|calls?|deliveries|bookings?|pings?|writes?|reads?|clicks?|logins?|signups?|payments?|uploads?|downloads?';
const FLEET_RE = new RegExp(String.raw`(?<![\d.])(${NUMBER})\s+(${THINGS})\b[^.?!]{0,90}?\bevery\s+(?:(${NUMBER}|a|one)\s+)?(second|seconds|minute|minutes)\b`, 'i');
const PER_PERIOD_RE = new RegExp(String.raw`(?<![\d.])(${NUMBER})\s+(${EVENTS})\s+(?:an?|per|each|every)\s+(hour|minute|day)\b`, 'ig');

const fmt = (n: number): string => (n >= 100 ? Math.round(n).toLocaleString('en-US') : String(Number(n.toPrecision(3))));
const WHOLE = (n: number): string => Math.round(n).toLocaleString('en-US');

export function ratePerSecondNote(input: { question: string | undefined; heard: boolean }): string {
  if (process.env.NATIVELY_RATE_PER_SECOND === '0' || !input.heard) return '';
  const q = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!q || q.length > 600) return '';
  const lines: string[] = [];
  const fleet = FLEET_RE.exec(q);
  if (fleet) {
    const count = numberValue(fleet[1]); const every = !fleet[3] || /^(?:a|one)$/i.test(fleet[3]) ? 1 : numberValue(fleet[3]);
    if (count && every) {
      const seconds = every * (/^minute/i.test(fleet[4]) ? 60 : 1);
      lines.push(`${WHOLE(count)} ${fleet[2].toLowerCase()}, each once every ${WHOLE(every)} ${fleet[4].toLowerCase().replace(/s$/, '')}${every === 1 ? '' : 's'}, is ${fmt(count / seconds)} a second in all`);
    }
  }
  for (const m of q.matchAll(PER_PERIOD_RE)) {
    const n = numberValue(m[1]); if (!n) continue;
    const seconds = /^hour/i.test(m[3]) ? 3600 : /^minute/i.test(m[3]) ? 60 : 86400;
    lines.push(`${WHOLE(n)} ${m[2].toLowerCase()} a${/^hour/i.test(m[3]) ? 'n' : ''} ${m[3].toLowerCase()} is about ${fmt(n / seconds)} a second`);
  }
  return lines.length ? `\n(Worked out in code: ${lines.join('; ')}.)` : '';
}
