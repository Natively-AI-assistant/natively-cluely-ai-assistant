/**
 * "AND YOUR FRENCH, IS IT AT B2?" WHEN THE RÉSUMÉ SAYS B1 (2026-12-20).
 *
 * The résumé: "Languages: English (fluent), Twi (native), French (B1)". The posting asks for German or French at B2.
 * The answer gave the level right ("No, my French is at B1, not B2") and then softened the shortfall with something
 * about the user that no document holds: "I'm working on it" in 5 of 13 recordings, and in 3 of 13 on "Do you speak
 * any German?" just before. Whether the user is taking lessons is a fact about them, and here an invented one.
 *
 * What code can know: the question names a spoken language and asks how well the user speaks it; the record lists
 * that language at a level, or lists languages and not this one; and nothing in the record or in what the user said
 * aloud speaks of learning it. Then one line under the question says so. It names only the claim to leave out. An
 * offer ("I'd be glad to learn it if the role needs it") is the user's to make and stays.
 *
 * Only in the modes where a loaded résumé is the full record, only for a heard question, only when the whole résumé is
 * in the prompt and it lists at least one language. NATIVELY_SPOKEN_LANGUAGE_NOTE=0 turns it off.
 */
const RECORD_MODES: ReadonlySet<string> = new Set(['looking-for-work', 'technical-interview']);
const RESOLVER_TAIL_RE = /\s*\((?:referring to|follow-up to|rephrasing request|about|meaning|i\.e\.|context):[^)]*\)\s*$/i;

/** Spoken languages by their English names. "English" is in the list so a résumé's own list can be read. */
export const SPOKEN_LANGUAGES: readonly string[] = ['English', 'French', 'German', 'Spanish', 'Italian', 'Portuguese', 'Dutch', 'Flemish', 'Polish',
  'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Icelandic', 'Russian', 'Ukrainian', 'Czech', 'Slovak', 'Greek', 'Turkish', 'Arabic', 'Hebrew', 'Persian',
  'Farsi', 'Hindi', 'Urdu', 'Bengali', 'Tamil', 'Telugu', 'Malayalam', 'Kannada', 'Marathi', 'Gujarati', 'Punjabi', 'Nepali', 'Sinhala', 'Mandarin',
  'Cantonese', 'Japanese', 'Korean', 'Vietnamese', 'Thai', 'Indonesian', 'Tagalog', 'Filipino', 'Swahili', 'Twi', 'Yoruba', 'Igbo', 'Hausa', 'Amharic',
  'Zulu', 'Xhosa', 'Afrikaans', 'Romanian', 'Bulgarian', 'Serbian', 'Croatian', 'Hungarian', 'Catalan', 'Lithuanian', 'Latvian', 'Estonian'];
const LANG_ALT = SPOKEN_LANGUAGES.join('|');
const LANG_RE = new RegExp(`(?<![\\p{L}])(${LANG_ALT})(?![\\p{L}])`, 'gu');
/** The question is about how well the user speaks it, not about a French client or a German office. */
const SPEAKING_CUE_RE = new RegExp(`\\b(?:speak(?:s|ing)?|spoken|fluent(?:ly)?|fluency|proficien\\w+|conversational|native|mother tongue|bilingual|languages?|[ABC][12])\\b`
  + `|\\b(?:your|you(?:r)? level (?:of|in)|level of|level in|how(?:'s|’s| is| good is)(?: your)?)\\s+(?:${LANG_ALT})\\b`, 'i');
const LEVEL = '(?:A1|A2|B1|B2|C1|C2|native(?: speaker)?|mother tongue|bilingual|fluent|near[- ]native|proficient|full professional|professional(?: working)?|'
  + 'business(?: level)?|advanced|upper[- ]intermediate|intermediate|conversational|working knowledge|limited working|elementary|basic|beginner)';
const STUDY_RE = /\b(?:learn(?:ing|t)?|study(?:ing)?|stud(?:ied|ies)|lessons?|classes|class|courses?|tutor|evening school|improving|working on|practi[sc]ing|enrolled|duolingo|babbel)\b/i;

export interface SpokenLanguageInRecord { language: string; listed: boolean; level: string | null; study: boolean }

/** The clause of a text that carries a word: from the comma, semicolon, bullet or full stop before it to the one after. */
function clausesWith(text: string, language: string): string[] {
  const re = new RegExp(`(?<![\\p{L}])${language}(?![\\p{L}])`, 'u');
  // " - " starts a new bullet when the material arrives as one line, but not in "German - C1".
  return String(text ?? '').split(new RegExp(`\\n|\\s[-–]\\s(?!${LEVEL}(?![\\p{L}\\p{N}]))|;|\\.(?:\\s|$)|,(?![^()]*\\))`, 'iu')).filter((c) => re.test(c));
}

/** The spoken languages a question asks about, as the list writes them; none when it is not about speaking them. */
export function spokenLanguagesAsked(question: string): string[] {
  const q = String(question ?? '').replace(RESOLVER_TAIL_RE, '');
  if (!SPEAKING_CUE_RE.test(q)) return [];
  const out: string[] = [];
  for (const m of q.matchAll(LANG_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** Every spoken language a record names, in the order it names them. */
export function languagesInRecord(record: string): string[] {
  const out: string[] = [];
  for (const m of String(record ?? '').matchAll(LANG_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** What a record says about one language: listed or not, the level beside it, and whether it speaks of learning it. */
export function spokenLanguageInRecord(record: string, language: string): SpokenLanguageInRecord {
  const clauses = clausesWith(record, language);
  let level: string | null = null;
  for (const c of clauses) {
    const after = new RegExp(`${language}\\s*(?:\\(|:|,|-|–|at|is|level)?\\s*(?:level\\s+)?(${LEVEL})(?![\\p{L}\\p{N}])`, 'iu').exec(c);
    const before = new RegExp(`(${LEVEL})\\s+(?:in\\s+|level\\s+(?:in\\s+)?)?${language}(?![\\p{L}])`, 'iu').exec(c);
    const found = after?.[1] ?? before?.[1];
    if (found) { level = /^[abc][12]$/i.test(found) ? found.toUpperCase() : found.toLowerCase(); break; }
  }
  return { language, listed: clauses.length > 0, level, study: clauses.some((c) => STUDY_RE.test(c)) };
}

/** What the user said aloud about learning the language: their own lines of the conversation. */
function userSpokeOfLearning(conversation: string | undefined, language: string): boolean {
  const re = new RegExp(`(?<![\\p{L}])${language}(?![\\p{L}])`, 'u');
  return String(conversation ?? '').split('\n').some((l) => /^\s*\[ME\]:/.test(l) && re.test(l) && STUDY_RE.test(l));
}

export function spokenLanguageNote(input: { question: string; heard: boolean; modeId: string | undefined; record: string; wholeRecord: boolean;
  conversation?: string; env?: Record<string, string | undefined> }): string {
  if ((input.env ?? process.env).NATIVELY_SPOKEN_LANGUAGE_NOTE === '0') return '';
  if (!input.heard || !input.modeId || !RECORD_MODES.has(input.modeId) || !input.wholeRecord) return '';
  const asked = spokenLanguagesAsked(input.question);
  if (asked.length === 0 || asked.length > 2) return '';
  const record = String(input.record ?? '');
  const listed = languagesInRecord(record);
  if (listed.length === 0) return '';
  const parts: string[] = [];
  for (const language of asked) {
    const found = spokenLanguageInRecord(record, language);
    if (found.study || userSpokeOfLearning(input.conversation, language)) return '';
    if (found.listed && found.level) parts.push(`gives the user's ${language} as ${found.level}`);
    else if (!found.listed) parts.push(`lists ${listed.join(', ')} and no ${language}`);
    else return '';
  }
  return `\n(Checked for you: the user's record above ${parts.join(', and ')}. Nothing above says they are learning or improving ${asked.length > 1 ? 'either' : 'it'}, `
    + 'so the answer makes no such claim about them.)';
}
