/**
 * A heard question that asks whether the user has done, used or worked with something ("have you used Kafka?",
 * "what's your experience with Go?", "how comfortable are you with Spark?", "do you know MongoDB?").
 *
 * One pattern for both places that act on it, so they cannot drift apart: the answer prompt's experience notice
 * (prompt-composer personalCommitmentNotice) and the claim verifier's gate in the interview modes (claimVerifierKind).
 * The notice alone was not enough: live 2026-11-26 in Looking for work and Technical Interview with a résumé loaded
 * (deepseek-flash, Natively API), it reached 73 prompts and the answers still said "I haven't used X" for nearly every
 * tool the résumé does not name, and once "Yes, I've worked with Jest" with Jest nowhere in the material.
 * String work only: no platform branches, same on macOS and Windows.
 */
export const EXPERIENCE_QUESTION_RE = /\bhave you (?:ever )?(?:used|run|built|worked|done|managed|led|shipped|deployed|written|dealt|handled|operated|taken|studied|completed|attended)\b|\b(?:your|any|much|some) (?:\w+ )?experience (?:with|in|using|on)\b|\bhow (?:comfortable|familiar|experienced|proficient|confident|strong) are you (?:with|in|using|at)\b|\bdo you (?:know|use)\s+(?!(?:what|how|where|who|whom|why|when|which|if|whether|about|anyone|someone|anything|anybody|somebody|that|this|it|them|him|her|me|us|each|the answer|yet|already)\b)[\w.+#-]+(?:\s[\w.+#-]+)?\s*\??\s*$|\bhow long have you (?:been|worked|done)\b|\b(?:what'?s|tell me about|what is) your (?:own )?background\b|\bwere you (?:ever )?(?:an?|in)\b|\bare you familiar with\b|\bare you (?:comfortable|experienced|proficient|confident|good|strong) (?:with|in|using|at) (?!(?:the|a|an|that|this|it|them|us|me|him|her|being|working|travel\w*|relocat\w*|remote|hybrid|on-?site|weekends?|overtime|nights?|shifts?|ambiguity|change|feedback|conflict|pressure|deadlines?|people|teams?|leading|managing|public)\b)(?![\w-]+ing\b)|\bdo you know (?:much about )?(?:the |our )?\w+ (?:space|industry|market|well)\b/i;

export function isExperienceQuestion(question: string): boolean {
  return EXPERIENCE_QUESTION_RE.test(String(question ?? ''));
}

/**
 * What a question is about when it is not a tool: a skill, people, a situation or the user's own past ("your
 * experience with difficult stakeholders", "have you managed people?", "have you led a team?"). Those stay out of
 * the interview-mode claim verifier, which the owner opened for "have you used X?" only (2026-11-26).
 */
const NOT_A_TOOL = new Set([
  'a', 'an', 'any', 'some', 'your', 'my', 'our', 'their', 'his', 'her', 'each', 'other', 'others', 'people', 'person', 'teams', 'team', 'leadership', 'leading', 'managing', 'management',
  'mentoring', 'mentorship', 'stakeholders', 'stakeholder', 'conflict', 'conflicts', 'clients', 'client', 'customers',
  'customer', 'users', 'deadlines', 'deadline', 'pressure', 'failure', 'feedback', 'hiring', 'interviewing',
  'difficult', 'working', 'presenting', 'communication', 'collaboration', 'ambiguity', 'remote', 'startups',
  'startup', 'agile', 'scrum', 'production', 'outages', 'incidents', 'on-call', 'oncall', 'budgets', 'vendors',
]);

/** The first word of what an experience question asks about ("kafka", "it", "people"), or '' when it is none. */
function experienceObject(q: string): { object: string; index: number } {
  const m = EXPERIENCE_QUESTION_RE.exec(q);
  if (!m) return { object: '', index: -1 };
  const after = q.slice(m.index + m[0].length).replace(/^\s*(?:with|in|on|using|anything with|something with|any)?\s*/i, '');
  // "do you know X" ends the match at the question's end: X is inside it.
  const object = (after || m[0].replace(/^.*\bdo you (?:know|use)\s+/i, '')).trim().split(/\s+/)[0]?.toLowerCase().replace(/[?.!,]+$/, '') ?? '';
  return { object, index: m.index };
}

/**
 * A "have you used X?" whose X could be a tool, a language or a platform; never a skill, people or a situation. A
 * pronoun counts as a tool: in an interview "We run Kafka here. Have you used it?" is about the tool just named.
 */
export function isToolExperienceQuestion(question: string): boolean {
  const { object } = experienceObject(String(question ?? ''));
  return object !== '' && !NOT_A_TOOL.has(object);
}

const POINTING = new Set(['it', 'that', 'this', 'them', 'those', 'these']);
const NOT_A_NAME = new Set(['I', 'We', 'Our', 'You', 'Your', 'So', 'And', 'But', 'Okay', 'OK', 'Right', 'Great', 'Cool', 'Here', 'There', 'The', 'This', 'That', 'Have']);
/**
 * The name a "have you used it?" points back to inside the same question: "We run Kafka heavily here. Have you used
 * it?" -> { pronoun: 'it', subject: 'Kafka' }; null when the question names nothing before it (lowercase speech
 * included). Live 2026-11-27: twice, right after "Have you used Docker?", the answer to "...Kafka. Have you used it?"
 * opened "I've used Docker" and only then turned to Kafka, the earlier question's tool read as the "it".
 */
export function pronounExperienceSubject(question: string): { pronoun: string; subject: string } | null {
  const q = String(question ?? '');
  const { object, index } = experienceObject(q);
  if (!POINTING.has(object)) return null;
  let subject = '';
  for (const sentence of q.slice(0, index).split(/(?<=[.!?])\s+/)) {
    // A run of capitalised or dotted words, not the sentence's first word ("Apache Spark", "Node.js", "AWS Lambda").
    const words = sentence.split(/\s+/).map((w) => w.replace(/^[("']+|[)"',;:.!?]+$/g, ''));
    let run: string[] = [];
    for (let i = 1; i < words.length; i++) {
      const w = words[i];
      if (w && !NOT_A_NAME.has(w) && (/^[A-Z][\w.+#-]*$/.test(w) || /^[a-z][\w-]*[.+#][\w.+#]*$/.test(w))) run.push(w);
      else if (run.length) { subject = run.join(' '); run = []; }
    }
    if (run.length) subject = run.join(' ');
  }
  return subject ? { pronoun: object, subject } : null;
}

const THING_STOP = /^(?:for|with|in|on|at|to|here|there|and|or|before|at all|much|much of|day|before\?)$/i;
/**
 * The name a tool question asks about ("Have you used Jest for testing?" -> "Jest", "...AWS Lambda?" -> "AWS Lambda",
 * "We run Kafka here. Have you used it?" -> "Kafka"), or '' when it cannot be told.
 */
export function experienceThing(question: string): string {
  const q = String(question ?? '');
  const pointing = pronounExperienceSubject(q);
  if (pointing) return pointing.subject;
  const m = EXPERIENCE_QUESTION_RE.exec(q);
  if (!m) return '';
  const after = q.slice(m.index + m[0].length).replace(/^\s*(?:with|in|on|using|anything with|something with|any)?\s*/i, '');
  const text = after || m[0].replace(/^.*\bdo you (?:know|use)\s+/i, '');
  const words: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const w = raw.replace(/^[("']+|[)"',;:!?]+$/g, '').replace(/\.$/, '');
    if (!w || THING_STOP.test(w) || POINTING.has(w.toLowerCase())) break;
    if (/^(?:the|a|an|our|your)$/i.test(w) && !words.length) continue;
    words.push(w);
    if (words.length === 3 || /[.!?]$/.test(raw)) break;
  }
  return words.join(' ');
}

/**
 * The material's record lines only: not the meeting's transcript ("[INTERVIEWER]: Have you used Docker?", "ME: ..."),
 * not a question, and not the answer instructions ("(This asks whether ...", whose example names Kafka, and "(Checked
 * for you: Docker is in the user's skills list ...", which names the asked tool in a sentence). Live
 * 2026-11-27 the answer's user message carries all three, so a tool the interviewer asked about read as named.
 */
export function recordText(material: string): string {
  return String(material ?? '').split(/\n/).filter((line) => {
    const t = line.trim();
    return !/^\(?(?:This asks whether|Checked for you:)/.test(t)
      && !/^\[?(?:INTERVIEWER|ME|THEM|USER|YOU|CANDIDATE|ASSISTANT|SPEAKER[^\]:]{0,12})\]?\s*:/i.test(t)
      && !/^#+\s*Question\b/i.test(t)
      && !/\?\s*$/.test(t);
  }).join('\n');
}

const SAYS_USED_IT_RE = /^\W*(?:yes|yeah|yep|absolutely|definitely|of course)\b|\bI(?:'ve| have) (?:used|worked (?:with|on)|built (?:with|on)|run|deployed|shipped|set up|been using|written|done)\b|\bI used\b|\bI(?:'ve| have) (?:a lot of|plenty of|solid|some|good|hands-on) experience\b|\bI(?:'m| am) (?:comfortable|experienced|proficient|familiar) with\b/i;
/** A line that is only a list of names ("Node.js, Express, FastAPI, Redis, Docker"), with an optional "Label:" first. */
const LIST_LINE_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:[\w &/+.-]{1,30}:)?(?:\*\*)?\s*(?:[^,.!?\n]|\.(?=\S)){1,40}(?:,\s*(?:[^,.!?\n]|\.(?=\S)){1,40}){2,}\.?\s*$/;
/** A list that belongs to the project above it ("**Tools:** React, Node.js, Express, MongoDB, Redis, Stripe."). */
const PROJECT_LIST_RE = /^\s*(?:[-*]\s*\**|\*\*)(?:tools|tech(?:nolog(?:y|ies))?(?: used)?|stack|tech stack|built with)\s*:/i;
/** "Devops Skills: The candidate lists the following devops skills: Docker.", "devops: Docker." (the résumé's skills summary). */
const SKILLS_SENTENCE_RE = /^\s*[^.:]{0,60}\b(?:skills?|languages|frameworks|tools|technologies|devops|databases|cloud|ml|stack|platforms|libraries)\b[^.:]{0,60}:\s*(?:[^.:]{0,80}:\s*)?[^:]*$/i;
const OPENS_NO_RE = /^\W*(?:no\b|not\b|I (?:haven'?t|have not|never|don'?t))/i;
const SAYS_USES_IT_RE = /\bI use\b|\b(?:on|in|part of) my (?:stack|toolkit)\b/i;
const GENERIC_WORK_WORDS = new Set(['real-time', 'user-facing', 'open-source', 'cross-platform', 'ai-assisted', 'well-known', 'high-performance',
  // Résumé section, role and title words: "Full Stack Engineer Intern" names no work ("Docker's on my stack").
  'summary', 'experience', 'projects', 'project', 'technologies', 'skills', 'languages', 'education', 'leadership', 'achievements',
  'awards', 'certifications', 'stack', 'full', 'engineer', 'engineering', 'intern', 'internship', 'software', 'developer', 'senior',
  'junior', 'lead', 'head', 'manager', 'executive', 'technical', 'platform', 'interview', 'meeting', 'scholar', 'exchange', 'open',
  'source', 'science', 'portfolio', 'cloud', 'frontend', 'backend', 'systems', 'product', 'products', 'tools', 'work', 'engine']);

/**
 * The draft says yes to a tool the material names only in a skills list, and ties it to a named employer, project or
 * piece of work from the material: live 2026-11-27, the résumé lists Docker once, under "Backend & Systems", and 4 of
 * 26 answers said "like the FastAPI backend I built for the kiosk". The prompt rule against it was not followed, so the
 * work is cut from the answer in code (dropUnlinkedWork). A tool a project line or a sentence names (Redis in ShopCache) is linked
 * and left alone, and so is a yes that names no work.
 */
function unlinkedWorkWords(question: string, draft: string, material: string): string[] {
  const text = String(draft ?? '');
  if (!experienceThing(question) || OPENS_NO_RE.test(text)) return [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (!sentences.some((s, i) => SAYS_USED_IT_RE.test(s) || SAYS_USES_IT_RE.test(s) || (i === 0 && /^\W*(?:yes|yeah|yep)\b/i.test(s)))) return [];
  return unlinkedWorkCandidates(question, material).filter((w) => wordRe(w).test(text.toLowerCase()));
}

const escWord = (w: string) => w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escWord(w)}(?![\\p{L}\\p{N}])`, 'u');

/**
 * The named work of the material that a yes about this question's tool must not be tied to, whatever the answer says:
 * empty unless the material names the tool only in a skills list. The answer stream is held on these words before it
 * is shown (experienceStreamGate), so the part that does not depend on the answer is its own function.
 */
export function unlinkedWorkCandidates(question: string, material: string): string[] {
  const thing = experienceThing(question);
  if (!thing) return [];
  const names = (line: string) => thing.split(/\s+/).every((w) => wordRe(w).test(line.toLowerCase()));
  const lines = recordText(material).split(/\n+/).flatMap((l) => (LIST_LINE_RE.test(l) ? [l] : l.split(/(?<=[.!?])\s+/)));
  const isList = (l: string) => (LIST_LINE_RE.test(l) || SKILLS_SENTENCE_RE.test(l)) && !PROJECT_LIST_RE.test(l);
  const withThing = lines.filter(names);
  // Linked to work somewhere (a sentence or a project's tool list), or not in the material at all: not this case.
  if (!withThing.length || !withThing.every(isList)) return [];
  // Named work: a capitalised or hyphenated word of the material's prose and headings that no skills list has.
  const listWords = new Set(lines.filter((l) => LIST_LINE_RE.test(l) || SKILLS_SENTENCE_RE.test(l)).join(' ').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? []);
  const asked = String(question ?? '').toLowerCase();
  const work = new Set<string>();
  for (const line of lines) {
    if (LIST_LINE_RE.test(line) || SKILLS_SENTENCE_RE.test(line)) continue;
    const body = line.replace(/^[\s#>*-]+/, '');
    for (const m of body.matchAll(/(?<=\s|^|[(*"'_])([\p{Lu}][\p{L}\p{N}]*(?:-[\p{L}\p{N}]+)*|[\p{Ll}]+(?:-[\p{L}\p{N}]+)+)/gu)) {
      if ((m.index ?? 0) === 0 && !/^#/.test(line.trim())) continue; // a sentence's first word
      const w = m[1].toLowerCase();
      if (w.length < 4 || listWords.has(w) || GENERIC_WORK_WORDS.has(w) || asked.includes(w) || /^(?:the|this|that|with|from|built|owned|led)$/.test(w)) continue;
      work.add(w);
    }
  }
  return [...work];
}

export function tiesListedSkillToWork(question: string, draft: string, material: string): boolean {
  return unlinkedWorkWords(question, draft, material).length > 0;
}

/** ", like the FastAPI backend I built for the kiosk", ", such as ...", ", mostly around ..." up to the next comma. */
const EXAMPLE_CLAUSE_RE = /,\s+(?:like|such as|including|e\.g\.,?|for example|mostly around|especially|notably)\s[^,.!?]*/gi;

/**
 * The draft without the named work it ties a skills-list tool to (owner 2026-11-27: the checker's rewrite kept it,
 * "Docker is in my toolkit. The closest work is the kiosk build at Brightwave"). Deterministic: an example clause
 * naming that work is cut, else a later sentence naming it is dropped; the opening sentence and everything else stay
 * word for word. Returned as it is when nothing applies or the rest would be under four words.
 */
export function dropUnlinkedWork(question: string, draft: string, material: string): string {
  const words = unlinkedWorkWords(question, draft, material);
  if (!words.length) return draft;
  const text = String(draft ?? '');
  const gistAt = text.indexOf('[[GIST]]');
  const body = (gistAt >= 0 ? text.slice(0, gistAt) : text).trim();
  const tail = gistAt >= 0 ? text.slice(gistAt) : '';
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = (t: string) => words.some((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'iu').test(t));
  const kept: string[] = [];
  body.split(/(?<=[.!?])\s+/).forEach((sentence, i) => {
    if (!named(sentence)) { kept.push(sentence); return; }
    const cut = sentence.replace(EXAMPLE_CLAUSE_RE, (clause) => (named(clause) ? '' : clause)).replace(/\s*,?\s*$/, '').replace(/([^.!?])$/, '$1.');
    if (!named(cut)) kept.push(cut);
    else if (i === 0) kept.push(sentence);
  });
  const out = kept.join(' ').trim();
  if (out === body || out.split(/\s+/).filter(Boolean).length < 4) return draft;
  return tail ? `${out}\n${tail}` : out;
}

/**
 * What the user's record says about the tool a "have you used X?" question asks about, decided in code (2026-11-29).
 * The answer prompt used to ask the model to work this out from one long conditional notice, among some forty other
 * rules, and live it missed a part of it in 2 to 6 of 26 answers a run whatever the wording. `absent`: the record never
 * names it. `listed`: only a skills list does. `used`: a sentence or a project's tool list names it, and `where` holds
 * up to two of those lines with the heading they sit under.
 */
export type ToolRecordVerdict = { thing: string; verdict: 'absent' | 'listed' | 'used'; where: string[] };

export function toolRecordVerdict(question: string, record: string): ToolRecordVerdict | null {
  const thing = experienceThing(question);
  if (!thing || !String(record ?? '').trim()) return null;
  const esc = (w: string) => w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = (line: string) => thing.split(/\s+/).every((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'u').test(line.toLowerCase()));
  const plain = (line: string) => line.replace(/^[\s#>*-]+/, '').replace(/\*\*/g, '').trim();
  let heading = '';
  let listed = false;
  const where: string[] = [];
  for (const raw of recordText(record).split(/\n+/)) {
    if (/^\s*#{1,6}\s/.test(raw)) { heading = plain(raw); if (!names(raw)) continue; }
    const parts = LIST_LINE_RE.test(raw) ? [raw] : raw.split(/(?<=[.!?])\s+/);
    for (const part of parts) {
      if (!names(part)) continue;
      if ((LIST_LINE_RE.test(part) || SKILLS_SENTENCE_RE.test(part)) && !PROJECT_LIST_RE.test(part)) { listed = true; continue; }
      const text = plain(part).slice(0, 220);
      const entry = heading && heading !== text ? `${heading}: ${text}` : text;
      if (where.length < 2 && !where.includes(entry)) where.push(entry);
    }
  }
  if (where.length) return { thing, verdict: 'used', where };
  return { thing, verdict: listed ? 'listed' : 'absent', where: [] };
}

/** How the answer prompt says the record never names the tool (prompt-composer toolVerdictNotice). denyUnbackedYes reads it back. */
export const absentVerdictLead = (thing: string): string => `Checked for you: ${thing} is nowhere in the user's record above`;
const ABSENT_VERDICT_RE = /\(Checked for you: (.{1,80}?) is nowhere in the user's record above/;

/**
 * How the "no" is worded for a tool the record never names (owner 2026-11-30: one fixed "I haven't worked with X
 * directly." on every such answer read as a template). The sentence follows how the question was asked ("how
 * comfortable are you with X?" is not answered the way "have you used X?" is) and, within one way of asking, changes
 * with the tool, so three such questions in a meeting do not open alike. Picked in code and quoted to the model:
 * every one says plainly that they have not, none says "in production" or "much" (which say they have, a little), and
 * each opens in a way unbackedYesOpening reads as a no, so the stream shows it at once.
 */
const ABSENT_OPENINGS: Array<{ asked: RegExp; say: Array<(t: string) => string> }> = [
  { asked: /\bhow (?:comfortable|familiar|experienced|proficient|confident|strong) are you\b|\bare you (?:comfortable|familiar|experienced|proficient|confident)\b/i,
    say: [(t) => `Honestly, I'm not hands-on with ${t}.`, (t) => `Not hands-on, I haven't used ${t} myself.`, (t) => `I haven't used ${t} myself, so not very.`] },
  { asked: /\bexperience (?:with|in|using|on)\b/i,
    say: [(t) => `I don't have hands-on experience with ${t}.`, (t) => `No hands-on experience with ${t}, honestly.`, (t) => `I haven't had hands-on time with ${t}.`] },
  { asked: /\bdo you know\b/i,
    say: [(t) => `I know what ${t} is, but I haven't built with it.`, (t) => `I know of ${t}, but I haven't used it myself.`, (t) => `Only from the outside, I haven't used ${t} myself.`] },
  { asked: /\b(?:worked|working|work) (?:with|on|in)\b/i,
    say: [(t) => `No, I haven't worked with ${t}.`, (t) => `I haven't worked with ${t} myself.`, (t) => `${t} isn't something I've worked with yet.`, (t) => `Honestly, I haven't worked with ${t}.`] },
  { asked: /\b(?:run|deployed|operated|shipped)\b/i,
    say: [(t) => `No, I haven't run ${t} myself.`, (t) => `I haven't run ${t} myself.`, (t) => `${t} isn't something I've run yet.`] },
];
const ABSENT_OPENINGS_USED: Array<(t: string) => string> = [
  (t) => `No, I haven't used ${t}.`, (t) => `I haven't used ${t} myself.`, (t) => `${t} isn't something I've used yet.`, (t) => `Honestly, I haven't used ${t}.`,
];
/** How the sentence about the nearest real work starts: the same lead on every such answer read as a template too. */
const CLOSEST_LEADS = ["The closest I've done is", "The closest thing I've worked on is", "The nearest I've come is", "The closest work I've done is"];

/** A small stable number from the tool's name: the same tool always gets the same wording, different tools differ. */
function wordingIndex(thing: string, salt: number, size: number): number {
  let h = salt;
  for (const ch of thing.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) % 9973;
  return h % size;
}

/** The opening sentence for a tool the record never names, fitted to how the question was asked. */
export function absentOpening(question: string, thing: string): string {
  // The question itself, not what the interviewer said before it ("We run Kafka here. Have you used it?").
  // and not anything that follows it: the last sentence that asks, else the last sentence.
  const sentences = String(question ?? '').split(/(?<=[.!?])\s+/).filter(Boolean);
  const asked = sentences.filter((x) => EXPERIENCE_QUESTION_RE.test(x)).pop() ?? sentences.pop() ?? '';
  const pool = ABSENT_OPENINGS.find((o) => o.asked.test(asked))?.say ?? ABSENT_OPENINGS_USED;
  return pool[wordingIndex(thing, 7, pool.length)](thing);
}

/** How the sentence about the nearest real work starts for this tool. */
export function closestLead(thing: string): string {
  return CLOSEST_LEADS[wordingIndex(thing, 3, CLOSEST_LEADS.length)];
}

/** The opening the answer prompt quoted for a tool nowhere in the record, or '' when it quoted none. */
export function absentVerdictOpening(material: string): string {
  const m = /\(Checked for you: .{1,80}? is nowhere in the user's record above[^)]{0,400}?\bFirst: "([^"\n]{4,160})"/.exec(String(material ?? ''));
  return m?.[1] ?? '';
}
const OPENS_YES_RE = /^\W*(?:yes|yeah|yep|absolutely|definitely|of course)\b/i;
const NEGATES_RE = /\b(?:haven'?t|have not|hasn'?t|never|not (?:directly|yet|used|worked|hands-on|something I)|isn'?t (?:something|in my|part of my)|no (?:direct|hands-on|production))\b/i;
const FIRST_PERSON_RE = /\b(?:I|I'm|I've|I'd|I'll|my|we|we've|our)\b/;
/** A sentence about the nearest real work, however it starts (closestLead). */
const CLOSEST_SENTENCE_RE = /^\W*(?:the |my )?(?:closest|nearest)\b/i;

/** The tool the answer prompt said is nowhere in the record, or '' when it said no such thing. */
export function absentVerdictThing(material: string): string {
  return ABSENT_VERDICT_RE.exec(String(material ?? ''))?.[1] ?? '';
}

export const opensWithNo = (text: string): boolean => OPENS_NO_RE.test(String(text ?? ''));

function unbackedYesRules(thing: string) {
  const names = (s: string) => thing.split(/\s+/).every((w) => wordRe(w).test(s.toLowerCase()));
  // The yes has to be about the asked tool, with the tool (or, in the opening sentence, "it") as what was used:
  // "I've used Docker a lot. Kafka itself I haven't run." and "Cassandra is a different world from the SQL work I've
  // done" are not one. Measured on 1,369 live answers from the earlier runs: this fired on none that did not say it.
  const t = thing.split(/\s+/).map(escWord).join('\\s+');
  const obj = (i: number) => (i === 0 ? `(?:${t}|it|that|them)` : `(?:${t})`);
  const says = (i: number) => new RegExp(
    `\\bI(?:'ve| have)? (?:also |mostly |mainly )?(?:used?|worked (?:with|on|in)|built (?:with|on|in)|run|ran|deployed (?:to|on|with)|shipped (?:with|on)|set up|been using|written|wrote)(?: [\\w-]+){0,2}? ${obj(i)}(?![\\p{L}\\p{N}])`
    + `|\\bI(?:'m| am) (?:very |quite |pretty |fairly )?(?:comfortable|experienced|proficient|familiar|fluent) (?:with|in) ${obj(i)}(?![\\p{L}\\p{N}])`
    + `|\\b(?:I(?:'ve| have) |my )(?:[\\w-]+ ){0,3}experience (?:with|in) ${obj(i)}(?![\\p{L}\\p{N}])`, 'iu');
  const claims = (s: string, i: number) => (i === 0 && OPENS_YES_RE.test(s)) || (!NEGATES_RE.test(s) && says(i).test(s));
  // After a made-up yes the sentences around it describe the made-up use, so only two kinds stay: what the tool is
  // ("It's a ...", "Jest is a ...") and the closest real work ("The closest I've done is ...").
  const defines = new RegExp(`^\\W*(?:it(?:'s| is)|${t}(?:'s| is)) `, 'iu');
  const kept = (s: string, i: number) => !claims(s, i) && !/\?\s*$/.test(s)
    && ((defines.test(s) && !FIRST_PERSON_RE.test(s)) || (CLOSEST_SENTENCE_RE.test(s) && !names(s)));
  return { claims, kept };
}

/**
 * How an answer opens when the answer prompt said the tool is nowhere in the record: `none` when it said no such
 * thing, `no` when the opening sentence says they have not and claims nothing (denyUnbackedYes then leaves the answer
 * alone), `yes` when the opening sentence claims it, `neither` otherwise (a later sentence may still claim it). The answer stream decides
 * from this what it may show before the answer has finished (experienceStreamGate).
 */
export function unbackedYesOpening(text: string, material: string): 'none' | 'no' | 'yes' | 'neither' {
  const thing = absentVerdictThing(material);
  if (!thing) return 'none';
  const body = String(text ?? '').trim();
  const first = body.split(/(?<=[.!?])\s+/)[0] ?? '';
  const claims = unbackedYesRules(thing).claims(first, 0);
  if (OPENS_NO_RE.test(body) || (NEGATES_RE.test(first) && !claims)) return 'no';
  return claims ? 'yes' : 'neither';
}

/**
 * The answer said yes about a tool the answer prompt had just been told is nowhere in the record: the yes is replaced
 * in code with the "no" the prompt quoted for that question (absentOpening), keeping only the sentences that say what it is and the closest
 * real work. No model call (owner's decision 2026-11-29: the right answer without a second pass,
 * which is why the claim verifier no longer runs here). Live on the code-decided prompt it did not happen in 39
 * answers; before it, "I've worked with GraphQL on the client side, wiring React frontends to it" did, and another
 * model may do it more. Only when the prompt carried that verdict: with no verdict, or a "listed" or "used" one, the
 * answer is returned as it is. The [[GIST]] line summarised the yes and goes with it.
 */
export function denyUnbackedYes(answer: string, material: string): string {
  const thing = absentVerdictThing(material);
  if (!thing) return answer;
  const text = String(answer ?? '');
  const gistAt = text.indexOf('[[GIST]]');
  const body = (gistAt >= 0 ? text.slice(0, gistAt) : text).trim();
  // An opening that says they have not ("I haven't...", "Honestly, I haven't worked with it") is the answer asked for:
  // left alone whatever follows, which also lets the stream show it at once (unbackedYesOpening).
  if (!body || /```/.test(body) || unbackedYesOpening(body, material) === 'no') return answer;
  const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
  const { claims, kept } = unbackedYesRules(thing);
  if (!sentences.some(claims)) return answer;
  return [absentVerdictOpening(material) || `I haven't worked with ${thing} directly.`, ...sentences.filter(kept)].join(' ');
}
