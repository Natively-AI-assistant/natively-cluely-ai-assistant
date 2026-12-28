// electron/context-intelligence/question/local-repo-text.ts
//
// Text that came from the user's own Git folders (services/localRepos).
//
// The user allows each AI provider by name, and every other provider must never get that code.
//   • In a prompt the code stands between two marks. They are in the text, for the reason on-device-screen.ts gives:
//     a flag beside the text would be one more place to forget. The last boundary before a provider looks for them.
//   • An answer about it can name or quote it, and answers travel: into the next prompts, the transcript, the
//     meeting notes. Such an answer is shown whole to the user: on the screen, on a phone that mirrors it and on the saved
//     meeting's own page. Everything else that reads a record gets LOCAL_REPO_ANSWER_NOTE in its place. The stores ask
//     answerForRecord() themselves, so no way out of a turn can forget to.
// Pure: no imports, so the prompt code and the transport can both use it.

/** Leads everything in a prompt that came from the user's folders. */
export const LOCAL_REPO_MARK = '[from folders on this computer · only for the AI providers the user allowed]';
const LOCAL_REPO_END = '[end of what came from folders on this computer]';
/** Second line of a block that holds an answer written from the code, in a request about that very answer. */
const ANSWER_ITSELF = '[an answer written from them]';
/** Second line of a block that the question asked for: the answer is about it, whatever words it uses. */
const ASKED_FOR = '[the question is about them]';

/** What a record keeps in place of an answer about the user's code. */
export const LOCAL_REPO_ANSWER_NOTE = '[answered from code in local folders, so the answer is left out here]';

/** What the user is told when a request about such an answer cannot be sent. */
export const LOCAL_REPO_REFUSED_MESSAGE =
  'That answer comes from code in your local Git folders, so it was not sent. In Settings > Retrieval > Local Git folders, '
  + 'check that the folder is still there and that the AI provider in use is allowed.';

/** `body` between the marks. A file can contain a mark, which would end the block early: it is replaced, not removed,
 *  so that what is left around it cannot join into another one. `asked`: the request is about what is in it. */
export function markLocalRepoText(body: string, asked = false): string {
  return [LOCAL_REPO_MARK, ...(asked ? [ASKED_FOR] : []), body.replaceAll(LOCAL_REPO_MARK, '[...]').replaceAll(LOCAL_REPO_END, '[...]'), LOCAL_REPO_END].join('\n');
}

/** An answer written from the code, for a request that rewords, checks or repairs it. */
export function markLocalRepoAnswer(answer: string): string {
  return markLocalRepoText(`${ANSWER_ITSELF}\n${answer}`);
}

export function hasLocalRepoText(text: unknown): boolean {
  return typeof text === 'string' && text.includes(LOCAL_REPO_MARK);
}

/** Without the answer it is about, such a request asks for nothing. */
export function isAboutLocalRepoAnswer(text: unknown): boolean {
  return hasLocalRepoText(text) && (text as string).includes(ANSWER_ITSELF);
}

/** The text cut at the marks: what is outside them, and what is between them. A block without its end runs to the end. */
function cut(text: string): { outside: string; inside: string } {
  const [before, ...blocks] = text.split(LOCAL_REPO_MARK).map((part, i) => (i ? part.split(LOCAL_REPO_END) : [part]));
  return {
    outside: before[0] + blocks.map(([, ...after]) => after.join(LOCAL_REPO_END)).join(''),
    inside: blocks.map(([body]) => body).join('\n'),
  };
}

/** The same text for a provider that may not have the code. */
export function withoutLocalRepoText(text: string): string {
  return cut(text).outside;
}

// ── answers about the code ──────────────────────────────────────────────────
//
// The answer to a question about the code is one, whatever its words. Code found for any other question can match by
// accident, and then the answer is one when it names or quotes the code. What it is found out from is the prompt.

/** A prompt with the code in it, cut at the marks, and the answer to it as it comes in. */
interface FollowedAnswer {
  inside: string;
  outside: string;
  asked: boolean;
  answer: string;
  /** Worked out when somebody first asks, the second again when the answer has grown. */
  only?: OnlyInCode;
  read?: { length: number; wording: Wording; showsCode: boolean };
}

/** What only the code in that prompt has, and not what the user typed or what was said: that is theirs, also when the
 *  code has it. */
interface OnlyInCode {
  telling: Set<string>;
  oneWord: Set<string>;
  places: string[];
  code: string;
  elsewhere: string;
}

// On globalThis for the reason conversation-state-store.ts gives: this module is inlined into several bundles.
const STORE_KEY = '__nativelyLocalRepoAnswersV1__';
const MAX_KEPT = { given: 100, saved: 300 };
type Kept = Record<keyof typeof MAX_KEPT, FollowedAnswer[]>;
const kept = (): Kept => ((globalThis as unknown as Record<string, Kept>)[STORE_KEY] ??= { given: [], saved: [] });

/** Returns the one there is no more room for. */
function keep(where: keyof Kept, entry: FollowedAnswer): FollowedAnswer | undefined {
  const all = kept()[where];
  return all.push(entry) > MAX_KEPT[where] ? all.shift() : undefined;
}

/** The number that stands before each line of code: no answer quotes that. */
const withoutLineNumbers = (inside: string): string => inside.replace(/^\d+\| /gm, '');

/** Call before a prompt with the code goes out, and what it returns with every piece of the answer. */
export function followLocalRepoAnswer(prompt: readonly unknown[]): (piece: string) => void {
  const parts = prompt.filter((part) => typeof part === 'string').map(cut);
  const inside = parts.map((p) => p.inside).join('\n');
  const entry: FollowedAnswer = {
    inside: withoutLineNumbers(inside),
    outside: parts.map((p) => p.outside).join('\n'),
    asked: [ASKED_FOR, ANSWER_ITSELF].some((line) => inside.includes(line)),
    answer: '',
  };
  const oldest = keep('given', entry);
  // Its prompt is let go. The answer is not, when it is about the code: a window can still show it.
  if (oldest && isAboutCode(oldest)) recallLocalRepoAnswer(oldest.answer);
  return (piece) => { entry.answer += piece; };
}

/** Call when somebody who got this prompt without the code begins to answer it: a spare that may not have it. */
export function answeredWithoutLocalRepos(prompt: string): void {
  const inside = withoutLineNumbers(cut(prompt).inside).trim();
  const waiting = kept().given.filter((entry) => !entry.answer && entry.inside.includes(inside));
  // Two at once, a question and what was prepared for it: nobody can say which of them this is.
  if (waiting.length === 1) waiting[0].asked = false;
}

/** Such an answer without its prompt: one read back from a saved meeting, which another run of the app may have written. */
export function recallLocalRepoAnswer(answer: string): void {
  if (!kept().saved.some((entry) => entry.answer === answer)) keep('saved', { inside: answer, outside: '', asked: true, answer });
}

const FILE = String.raw`[cm]?[jt]sx?|py|go|java|kts?|rs|rb|php|cs|cc?|cpp|hh?|hpp|swift|scala|sql|json|ya?ml|toml|md|sh|proto|gradle|xml|html?|css|vue|svelte|tf|exs?|dart|lua`;
const LATIN = String.raw`\p{Script=Latin}\p{N}_$`;
/** Written without spaces between the words, and around a name from code. */
const UNSPACED = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30fc`;
/** A name from code or a file with its ending, a word of another alphabet, and each sign of a language without spaces. */
const WORD_RE = new RegExp(String.raw`[${LATIN}]+(?:\.(?:${FILE})(?![${LATIN}]))?|[${UNSPACED}]|(?:(?![${LATIN}${UNSPACED}])\p{L})+`, 'gu');
/** retry_limit, retryLimit, HTTPClient, pay.ts, and a commit. */
const NAME_RE = new RegExp(String.raw`\p{L}_+\p{L}|\p{Ll}\p{Lu}|\p{Lu}{2}\p{Ll}{2}|\.|^(?=.*\d)(?=.*[a-f])[\da-f]{7,}$`, 'u');
/** order.paid, Ledger.Settle */
const DOTTED_RE = /[\p{Script=Latin}_$][\p{Script=Latin}\p{N}_$]*(?:\.[\p{Script=Latin}_$][\p{Script=Latin}\p{N}_$]*)+/gu;
/** Names that look like that and say nothing of whose code it is. */
const EVERYONES_RE = new RegExp([
  /[A-Z][a-z]+\.js|(?:index|main|mod|app|readme|package|config|setup|test|types|utils?)\.\w+/,
  /JavaScript|TypeScript|Git(?:Hub|Lab)|LinkedIn|YouTube|WhatsApp|LeetCode|(?:Power|My|No|Postgre|Dynamo|Mongo|Maria|Cockroach)(?:Shell|Point|SQL|DB)|GraphQL|RabbitMQ|SQLite|(?:Elastic|Open)Search|ClickHouse|OAuth2?|OpenID|(?:Node|Next|Nest|React|Vue|Angular)JS/,
  /PayPal|HubSpot|DataDog|PagerDuty|WordPress|TikTok|FaceTime|jQuery|CircleCI|WebSockets?|WebRTC|(?:mac|iPad)OS|iPhones?|MacBook|(?:Dev|ML)Ops|(?:Open|Fast)AP?I|ChatGPT|DeepSeek|PyTorch|TensorFlow|Cloud(?:Front|Watch|Formation)|BigQuery|OpenTelemetry|SharePoint|StackOverflow|SendGrid|LangChain|MapReduce/,
  /(?:access|refresh|id)_token|client_(?:id|secret|credentials)|(?:grant|response)_type|redirect_uri|authorization_code|offline_access|code_(?:verifier|challenge)/,
  // Of the standard libraries, which any code uses.
  /(?:Linked|Concurrent)?Hash(?:Map|Set)|Tree(?:Map|Set)|(?:Array|Linked)List|ThreadPoolExecutor|ExecutorService|CompletableFuture|StringBuilder|ObjectMapper|BigDecimal|LocalDate(?:Time)?/,
  /(?:NullPointer|IllegalArgument|IllegalState|Runtime|IO)Exception|(?:Input|Output)Stream|(?:Reentrant|ReadWrite)Lock|CountDownLatch|AtomicInteger|JpaRepository|RestController|DataFrame/,
  /use(?:State|Effect|Memo|Callback|Ref)|set(?:Timeout|Interval)|addEventListener|(?:local|session)Storage|forEach|indexOf|toString|parseInt|WaitGroup|defaultdict|(?:camel|Pascal)Case|snake_case/,
  /(?:console|fmt|json|math|system|promise|react)\.[\w.]+|(?:process\.env|sync|context|errors|time)\.[A-Z]\w+|[\w.]+\.(?:com|org|net|io|dev|ai)/,
].map((re) => re.source).join('|').replace(/^/, '^(?:').replace(/$/, ')$'), 'i');
export const isEveryonesName = (name: string): boolean => EVERYONES_RE.test(name);
/** Words that code of any kind is full of, and those of the instructions beside the code. */
const EVERY_PROGRAM_RE = new RegExp(`^(?:${[
  'true|false|null|nil|none|undefined|void|u?int(?:eger)?\\d*|long|float\\d*|double|str|string|char|byte|bool(?:ean)?|number|any|object|array|list|map|set|dict|tuple',
  'if|else|elif|for|while|do|switch|case|default|break|continue|return|yield|try|catch|except|finally|throws?|raise|class|struct|enum|interface|type|func|function|def|fn',
  'const|let|var|val|final|static|public|private|protected|new|delete|this|self|super|import|from|export|package|module|require|async|await|select|where|join|and|or|not|as|with',
  'err|errors?|exception|main|args?|index|items?|key|value|data|name|print|log|test|code|git|commit|file|path|folder|line|repository|source|question|answer',
].join('|')})$|^\\d+$|^.{1,2}$`, 'i');

/** Scheduler, Enqueue, TIMEOUT: names of one word, where the code introduces them. One it only uses, as in Optional.of(),
 *  is as often from a library. One after the other: in "func (s *Scheduler) Enqueue(" there are two. */
const ONE_WORD_RES = [
  /\b(?:class|struct|interface|type|enum|trait|record|object|module|service|message|def|fun|fn|function)\s+(\p{Lu}\p{Ll}{2,})(?![\p{L}\p{N}_])/gu,
  /\bfunc\s+\(\w+\s+\*?(\p{Lu}\p{Ll}{2,})\)/gu, /\bfunc\s+(?:\([^)]*\)\s*)?(\p{Lu}\p{Ll}{2,})\s*[(<[]/gu,
  /^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|abstract|final)\s+)+(?:[\w<>,.?[\]]+\s+)?(\p{Lu}\p{Ll}{2,})\s*\(/gmu,
  /^[^\S\n]*(?:[\w<>:]+[^\S\n]+)*(\p{Lu}{5,})[^\S\n]*(?::[^=\n]*)?=/gmu,
];
/** The same in an answer: in a sentence, where the capital letter is not that of its first word, in bold, as the label of a
 *  line, and anywhere in a drawing. */
const CAPITAL_RE = /(?:(?<=[\p{Ll}\p{N},)] )|(?<=\p{Lo} ?)|(?<=\*\*))\p{Lu}\p{Ll}{2,}(?![\p{Script=Latin}\p{N}_])|(?<=^\s*(?:[-*+]|\d+[.)])\s+)\p{Lu}\p{Ll}{2,}(?=\s*:)|(?<![\p{L}\p{N}_])\p{Lu}{5,}(?![\p{L}\p{N}_])/gmu;
const DRAWING_RE = /```mermaid[^\n]*\n([\s\S]*?)(?:```|$)|^\s*((?:flowchart|graph|\w+Diagram(?:-v2)?|mindmap|C4\w+)\b[\s\S]*)$/g;
const capitalsIn = (text: string): string[] => [
  ...(text.match(CAPITAL_RE) ?? []),
  ...[...text.matchAll(DRAWING_RE)].flatMap(([, block, bare]) => (block ?? bare).match(/(?<![\p{L}\p{N}_])\p{Lu}\p{Ll}{2,}(?![\p{L}\p{N}_])/gu) ?? []),
];
const EVERYONES_WORD_RE = /^(?:HTTPS|OAUTH|MYSQL|NOSQL|POSIX|ASCII|SELECT|INSERT|UPDATE|DELETE|WHERE|The|This|That|When|If|See|Note|User|Request|Response|Server|Client|Context|Date|Time|Math|Promise|Thread|System|Console|Get|Post|Put|Run|Start|Stop|Open|Close|Read|Write|Http|Json|Java|Python|Docker|Redis|Kafka|Google|Linux|Windows|Android|React|Angular|Spring)$/;

const UNSPACED_RE = new RegExp(`^[${UNSPACED}]$`, 'u');
const wordsOf = (text: string): string[] => text.match(WORD_RE) ?? [];
const runs = (words: readonly string[], length: number) =>
  (words.length < length ? [] : words.slice(length - 1).map((_, i) => words.slice(i, i + length)));
/** Word by word, so that neither the spaces nor the signs between them matter when one is looked for in another. */
const inWords = (words: readonly string[]) => ` ${words.join(' ')} `;

/** What tells one text from another: its names, and six words in a row that are more than "for (let i = 0; i <". */
function telling(text: string): string[] {
  const words = wordsOf(text);
  return [
    ...[...words.filter((word) => NAME_RE.test(word)), ...(text.match(DOTTED_RE) ?? [])].filter((name) => name.length > 4 && !EVERYONES_RE.test(name)),
    ...runs(words, 6).filter((run) => new Set(run.filter((word) => word.length > 3)).size > 2).map((run) => run.join(' ')),
    // As much of a comment in a language without spaces.
    ...runs(words, 12).filter((run) => run.every((sign) => UNSPACED_RE.test(sign))).map((run) => run.join(' ')),
  ];
}

/** What a text shows as code, `settle` or a line of a block, where it is more than any program has. */
function shownAsCode(text: string): string[] {
  const lines = [...text.matchAll(/```[^\n]*\n([\s\S]*?)(?:```|$)/g)].flatMap(([, block]) => block.split('\n'));
  const inline = [...text.matchAll(/`([^`\n]+)`/g)].map(([, code]) => code);
  return [...lines, ...inline].map(wordsOf).filter((words) => words.some((word) => !EVERY_PROGRAM_RE.test(word) && !EVERYONES_RE.test(word))).map(inWords);
}

function onlyInCode(entry: FollowedAnswer): OnlyInCode {
  const { inside, outside } = entry;
  const elsewhere = new Set(telling(outside));
  // The repository with the path, the path alone when it is more than a file's name, and the commit.
  const places = [...inside.matchAll(/ source="([^/"\n]+\/([^"\n]+))" commit="([^"\n]+)"/g)]
    .flatMap(([, source, file, commit]) => [source, commit, ...(file.includes('/') ? [file] : [])]);
  const words = inWords(wordsOf(outside));
  const oneWord = ONE_WORD_RES.flatMap((re) => [...inside.matchAll(re)].map(([, name]) => name));
  // The prompt can hold earlier answers, where nothing tells that such a name is one: it was the code's in their prompt.
  const { given } = kept();
  const here = wordingOf(inside);
  for (const before of given.slice(0, Math.max(0, given.indexOf(entry)))) {
    if (isAboutCode(before) && sameWording(here, read(before).wording)) oneWord.push(...(before.only ??= onlyInCode(before)).oneWord);
  }
  return {
    telling: new Set(telling(inside).filter((item) => !elsewhere.has(item))),
    oneWord: new Set(oneWord.filter((name) => !EVERY_PROGRAM_RE.test(name) && !EVERYONES_WORD_RE.test(name) && !words.includes(` ${name} `))),
    places: places.filter((place) => !outside.includes(place)),
    code: inWords(wordsOf(inside)),
    elsewhere: words,
  };
}

/** Does the answer name or quote what only the code in its prompt has? */
function showsCode(entry: FollowedAnswer): boolean {
  const { answer } = entry;
  const only = (entry.only ??= onlyInCode(entry));
  return telling(answer).some((item) => only.telling.has(item))
    || capitalsIn(answer).some((word) => only.oneWord.has(word))
    || only.places.some((place) => answer.includes(place))
    || shownAsCode(answer).some((code) => only.code.includes(code) && !only.elsewhere.includes(code));
}

const RUN = 3;
interface Wording { words: string[]; runs: Set<string> }
const runSet = (words: readonly string[], length: number) => new Set(runs(words, length).map((run) => run.join(' ')));
function wordingOf(text: string): Wording {
  const words = wordsOf(text.toLowerCase());
  return { words, runs: runSet(words, RUN) };
}

function read(entry: FollowedAnswer): NonNullable<FollowedAnswer['read']> {
  if (entry.read?.length !== entry.answer.length) {
    entry.read = { length: entry.answer.length, wording: wordingOf(entry.answer), showsCode: showsCode(entry) };
  }
  return entry.read;
}

const isAboutCode = (entry: FollowedAnswer): boolean => entry.answer.trim() !== '' && (entry.asked || read(entry).showsCode);

/** Most of the one text's wording is in the other. A record gets an answer trimmed and corrected here and there, so they
 *  are not compared letter by letter. */
function isIn(part: Wording, whole: Wording): boolean {
  const length = Math.min(RUN, part.words.length);
  if (!length) return false;
  const [wanted, there] = length < RUN ? [part, whole].map(({ words }) => runSet(words, length)) : [part.runs, whole.runs];
  return [...wanted].filter((run) => there.has(run)).length >= wanted.size * 0.6;
}

/** One is the other, or holds it. A few words can stand in any text. */
function sameWording(a: Wording, b: Wording): boolean {
  const [short, long] = a.words.length <= b.words.length ? [a, b] : [b, a];
  return (short.words.length >= 8 || long.words.length <= short.words.length * 3) && isIn(short, long);
}

/** Is the text this answer, a part of it, or something that holds it? */
function isThatAnswer(text: string, wording: Wording, entry: FollowedAnswer): boolean {
  const [said, answer] = [text.trim(), entry.answer.trim()];
  const tells = (part: string) => part.length > 20;
  return (tells(said) && answer.includes(said)) || ((tells(answer) || read(entry).showsCode) && said.includes(answer))
    || sameWording(wording, read(entry).wording);
}

/** The answers about the user's code that this text is, holds, or is a part of. */
function* suchAnswersIn(text: string): Generator<FollowedAnswer> {
  const { given, saved } = kept();
  if (!text.trim() || !(given.length || saved.length)) return;
  const wording = wordingOf(text);
  for (const entry of [...given, ...saved]) if (isAboutCode(entry) && isThatAnswer(text, wording, entry)) yield entry;
}

export function isLocalRepoAnswer(text: unknown): boolean {
  return typeof text === 'string' && !suchAnswersIn(text).next().done;
}

/** The answer as a record of the session may keep it. */
export function answerForRecord<T>(answer: T): T | string {
  return isLocalRepoAnswer(answer) ? LOCAL_REPO_ANSWER_NOTE : answer;
}

const paragraphsOf = (text: string): string[] => text.split(/(?=\n{2,})/);

/** The end of a text that holds such an answer: the paragraphs after it, as the rules a window puts below the conversation. */
function afterAnswers(text: string, answers: readonly FollowedAnswer[]): string {
  const paragraphs = paragraphsOf(text);
  let end = paragraphs.length;
  const isPart = (part: string) => answers.some((entry) => isIn(wordingOf(part), read(entry).wording));
  while (end > 1 && !isPart(paragraphs[end - 1])) end--;
  return paragraphs.slice(end).join('');
}

/** A line of what an answer quotes can look like the start of a turn: without what stands word for word in an answer. */
function withoutQuoted(turn: string, answers: readonly FollowedAnswer[]): string {
  const paragraphs = paragraphsOf(turn);
  for (let end = paragraphs.length; end > 0; end--) {
    const start = paragraphs.slice(0, end).join('').trim();
    if (start && answers.some(({ answer }) => answer.includes(start))) return paragraphs.slice(end).join('');
  }
  return turn;
}

const SPEAKER = '(?:User|Interviewer|Assistant): ';

/** A conversation as a window shows it ("User: …", "Assistant: …") and sends it along with the next question. */
export function conversationForPrompt<T>(conversation: T): T | string {
  if (typeof conversation !== 'string') return conversation;
  const turns = conversation.split(new RegExp(`^(?=${SPEAKER})`, 'm')).map((turn) => {
    const speaker = new RegExp(`^${SPEAKER}`).exec(turn)?.[0] ?? '';
    const said = turn.slice(speaker.length);
    return { turn, speaker, said, answers: [...suchAnswersIn(said)] };
  });
  const all = turns.flatMap((t) => t.answers);
  return turns.map(({ turn, speaker, said, answers }) => {
    if (answers.length) return `${speaker}${LOCAL_REPO_ANSWER_NOTE}${afterAnswers(said, answers) || '\n'}`;
    return speaker ? withoutQuoted(turn, all) : turn;
  }).join('');
}
