// electron/services/localRepos/search.ts
//
// Finds the lines of code a question is about in the user's own Git folders.
// Committed files at HEAD only; nothing is written and nothing leaves the
// computer from here.
//
// A search that did not reach the end must never read as "the code does not have
// it". Every folder that was not read whole comes back in `issues` with the reason.

import * as path from 'node:path';
import { realPath, runGit, type GitResult } from './git';
import { asksWhatFolderIs, couldBeGeneral, namesFolder, readAsWords, searchTerms, wordsNeeded, type SearchTerm } from './terms';

export type FolderIssue =
  /** Ran out of time. */ | 'time'
  /** More there, or larger files, than is read for one question. */ | 'size'
  /** Git has only part of the history here (a partial clone) and may not download the rest. */ | 'objects'
  /** Git refuses a folder that belongs to another user of this computer. */ | 'owner'
  /** Moved, deleted, no longer the top of a checkout, or without a single commit. */ | 'unreadable'
  /** Nothing found, and it has submodules: other repositories, which are not read with it. */ | 'submodules'
  /** Git is not installed. */ | 'no_git';

export interface Excerpt {
  repo: string;
  commit: string;
  file: string;
  /** Number of the first line. */
  line: number;
  lines: string[];
  /** Where in a long line the words of the question stand: only a part of it is shown. 0 for the others. */
  at: number[];
  /** The few before them, which can tell that a line holds a password (secrets.ts). They are not shown. */
  above: string[];
  /** The file introduces a name that the question says, so the question is about this code. */
  introduces: boolean;
  score: number;
}

export interface SearchResult {
  excerpts: Excerpt[];
  issues: Array<{ repo: string; issue: FolderIssue }>;
}

const MAX_GIT_AT_ONCE = 8;
const FILES_PER_FOLDER = 6;
/** Larger ones are dumps, bundles and generated code. */
const MAX_FILE_BYTES = 1024 * 1024;
/** All that is read of a folder for one question. */
const MAX_READ_BYTES = 6 * MAX_FILE_BYTES;
/** Read for a name from code: many files can use it, and the one that declares it is wanted. */
const MAX_FILES_WITH_A_NAME = 200;
const WINDOWS_PER_FILE = 2;
const MAX_EXCERPTS = 8;
const WINDOW_LINES = 25;
const LINES_BEFORE = 6;
const LINES_AFTER = 16;
const LINES_ABOVE = 5;
const LONG_LINE = 200;
/** Of the names of files a word is in: 60,000 of them fit. */
const MAX_NAMES_BYTES = 32 * 1024 * 1024;

// Other people's code, and places for credentials. Build output is rarely committed, and "out" or "build" is as often a
// package of the project.
const SKIPPED_FOLDERS = ['node_modules', 'third_party', '__pycache__', '.venv', '.aws', '.ssh', '.docker', '.kube', '.gnupg'];
/** The same at the top of a repository or of a part of it. Under src/ a vendor is as often somebody who sells things. */
const SKIPPED_AT_THE_TOP = ['vendor', 'dist'];
const GIT_SCOPE = ['--', '.', ...SKIPPED_FOLDERS.map((dir) => `:(exclude,glob)**/${dir}/**`),
  ...SKIPPED_AT_THE_TOP.flatMap((dir) => [`:(exclude,glob)${dir}/**`, `:(exclude,glob)*/${dir}/**`])];
const SKIPPED_PATH_RE = new RegExp(`(?:^|/)(?:${SKIPPED_FOLDERS.map((d) => d.replace('.', '\\.')).join('|')})/`
  + `|^(?!(?:.*/)?src/[^/]+/)(?:.*/)?(?:${SKIPPED_AT_THE_TOP.join('|')})/`);
const SKIPPED_FILE_RE = new RegExp([
  /\.(?:min\.[a-z]+|map|lock|svg|csv|tsv|jsonl|ndjson|log|ipynb|snap)$/, /^(?:package-lock\.json|pnpm-lock\.yaml|go(?:\.work)?\.sum)$/,
  // Files that hold credentials rather than code.
  /^\.(?:env|npmrc|netrc|pgpass|git-credentials|pypirc|htpasswd|dockercfg|my\.cnf)/, /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|env)$/, /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /(?:secret|credential|passw(?:or)?d)[^.]*(?:\.(?:json|ya?ml|properties|toml|ini|txt|xml|env|conf))?$/,
].map((re) => `(?:${re.source})`).join('|'), 'i');

export function isSearchable(file: string): boolean {
  return !SKIPPED_PATH_RE.test(file) && !SKIPPED_FILE_RE.test(file.slice(file.lastIndexOf('/') + 1));
}

/** Tests, notes and data repeat a feature's words without being the feature. */
const LESS_LIKELY_RE = /(?:^|\/)(?:tests?|__tests__|specs?|docs?|examples?|samples?|fixtures|mocks?|\w*mock|benchmarks?)\/|[._-](?:test|spec)\.|(?:_test|Test)\.|\.(?:md|adoc|rst|txt|json|xml|ya?ml|html?)$|changelog/i;

/** "retry" in src/jobs/RetryPolicy.java, and not "link" in flink/ or "java" in src/main/java/. */
const PATH_WORDS_RE = /[\p{Lu}]?[\p{Ll}\p{N}]+|[\p{Lu}]+(?![\p{Ll}])|[^\x00-\x7f]+/gu;
const EVERY_PATH_RE = /^(?:src|main|java|kotlin|test|tests|lib|app|apps|com|org|io|internal|core|common|shared|utils?|docs?|resources|index|messages|properties)$/;
const isIn = (file: string, needle: string): boolean => (file.match(PATH_WORDS_RE) ?? [])
  .some((word) => readAsWords(word).startsWith(needle) && !EVERY_PATH_RE.test(word.toLowerCase()));

function limiter(max: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= max) await new Promise<void>((go) => waiting.push(go));
    running++;
    try { return await work(); } finally { running--; waiting.shift()?.(); }
  };
}

const DECLARING = 'class|interface|struct|type|enum|trait|object|record|def|func?|fn|function|const|let|var|val|protocol|table|view|procedure|index|message|rpc|service|module|namespace|define'
  + '|extension|actor|model|input|contract|defmodule|mixin|using|sub|macro_rules!|typedef|event|property|resource\\s+"\\w+"';
const NOT_A_TYPE = 'return|new|await|throws?|else|case|yield|go|defer|delete|not|and|or|in|import|from|using|package|extends|implements|instanceof|typeof|if|while|for';
const START = '^\\s*(?![*#/-])';
/** What can stand between the start of a line and a name it introduces: "public async Task<bool>". Not a comment. */
const TYPES = `${START}(?:(?!(?:${NOT_A_TYPE})\\b)[\\w<>\\[\\],.?&*:]+\\s+)`;
/** [dbo].[OrderItem], "OrderItem", and what a method is declared on: Order.x, pay::x */
const QUOTED_NAME = (it: string) => `(?:[\\["\`]?\\w+[\\]"\`]?(?:\\.|::))?[\\["\`]?${it}(?![\\w$])`;

/** A line that introduces the name rather than uses it, in the languages people keep in one company. */
function declarationOf(name: string): RegExp {
  const it = name.replace(/[^\w]/g, '\\$&');
  // Scheduler is a class, and `const scheduler =` one more variable.
  const oneWord = /^[A-Z][a-z]+$/.test(name);
  return new RegExp([
    // class X, class EXPORTED X, func (w *Worker) X, fun Order.x, create table if not exists x
    `\\b(?:${DECLARING})\\s+(?:if\\s+not\\s+exists\\s+|[A-Z][A-Z\\d_]+\\s+)?(?:\\([^)]*\\)\\s*)?${QUOTED_NAME(it)}`,
    // public async Task<bool> X(, void Cart::X(
    `${TYPES}+[*&]?(?:\\w+::)*${it}\\s*(?:<[^>]*>)?\\(`,
    // x(job) { in a class, x = 3, module.exports.X =
    `^\\s*${it}\\s*(?:<[^>]*>)?\\(.*\\{\\s*$`,
    `${TYPES}*(?:module\\.|exports\\.|this\\.|self\\.|\\w+\\.prototype\\.)*${it}\\s*(?::[^=]*)?=(?![=>])`,
    // public int X { get; }, event Handler X;
    `${START}(?:(?!(?:${NOT_A_TYPE})\\b)[\\w<>\\[\\],.?&*]+\\s+)+${it}\\s*[{;]`,
    // X: function () {}, X: in a schema, and in Go X int `json:"x"`, X struct {, X(ctx context.Context) error
    ...(/^[A-Z]/.test(name) ? [`^\\s*["']?${it}["']?:(?!:)`, `^\\s*${it}(?:\\(.*\\))?\\s+(?:[*\\[\\]\\w.<>]+|\\(.*\\))(?:\\s*\\{|\\s+\`[^\`]*\`)?\\s*(?://.*)?$`] : []),
  ].join('|'), oneWord ? '' : 'i');
}

/** The same without doubt, for a name written as it is in the question: OAuth is not `const oauth =`, "retry_limit: 5" is a
 *  setting, and a list with "Slack:" in it is no reason to take a question about Slack for one about the code. */
function introducedAs(name: string): (line: string) => boolean {
  const it = name.replace(/[^\w]/g, '\\$&');
  const declared = /^[A-Z][a-z]+$/.test(name) ? new RegExp(`\\b(?:${DECLARING})\\s+(?:\\([^)]*\\)\\s*)?${it}(?![\\w$])`) : declarationOf(name);
  const key = new RegExp(`^\\s*["']?${it}["']?\\s*[:=](?![:=])`);
  return (line) => line.includes(name) && [declared, ...(/^[A-Z]/.test(name) ? [] : [key])].some((re) => re.test(line.slice(0, 400)));
}

const IMPORT_RE = /^\s*(?:import|from|using|use|package|#include|require|export\s*\{|\}\s*from)\b|\brequire\(/;
/** Less than a telling word weighs (up to 1): of the places with the same words, the one that introduces the name. */
const DECLARING_LINE = 0.3;
/** As much as one word: that file is worth showing although others repeat the name more. */
const DECLARING_FILE = 1;

/** A word of the question in one folder. */
interface Looked extends SearchTerm {
  needle: string;
  weight: number;
  inFiles: number;
  /** For a name from code. */
  declared?: RegExp;
}

/** `low` is the line read as words: a search goes over every line of many files. */
const introduces = (line: string, low: string, { needle, declared }: Looked): boolean =>
  declared !== undefined && low.includes(needle) && declared.test(line.slice(0, 400));

/** The place in a file where the most of the question comes together, outside the lines already `taken`. */
function bestWindow(
  file: string, lines: readonly string[], low: readonly string[], looked: readonly Looked[], taken: { from: number; to: number } | null,
) {
  const name = readAsWords(file.slice(file.lastIndexOf('/') + 1));
  const base = name.replace(/\.[^.]+$/, '');
  // A file kept under a word is about it, whether or not these lines repeat it.
  const inPath = looked.map(({ needle }) => readAsWords(file).includes(needle));
  /** The nearest line with each word, from the line being looked at down. */
  const next = looked.map(() => Infinity);
  // A file asked for by its name is shown from the top when nothing else of the question is in it.
  let best = { from: 0, to: 0, score: !taken && looked.some(({ needle }) => needle === name) ? Number.MIN_VALUE : 0, met: 0 };
  for (let i = lines.length - 1; i >= 0; i--) {
    if (taken && i >= taken.from && i < taken.to) continue;
    let here = false;
    looked.forEach(({ needle }, n) => { if (low[i].includes(needle)) { next[n] = i; here = true; } });
    if (!here) continue;
    let score = 0;
    let met = 0;
    let last = i;
    looked.forEach((t, n) => {
      const near = next[n] < i + WINDOW_LINES;
      if (near) last = Math.max(last, next[n]);
      if (!near && !inPath[n]) return;
      score += t.weight;
      if (t.kind !== 'hint') met++;
    });
    if (looked.some((t) => introduces(lines[i], low[i], t))) score += DECLARING_LINE;
    else if (IMPORT_RE.test(lines[i])) score *= 0.9;
    // Of two equal places the first one.
    if (score >= best.score) best = { from: i, to: last, score, met };
  }
  if (!best.score) return null;
  const from = Math.max(0, best.from - LINES_BEFORE);
  const to = Math.min(lines.length, best.to + LINES_AFTER);
  const shown = lines.slice(from, to);
  const sure = looked.some((t) => (t.kind === 'symbol' && (t.needle === name || low.slice(from, to).some((line) => line.includes(t.needle))))
    || (t.kind === 'name' && (t.needle === base || shown.some((line, i) => introduces(line, low[from + i], t)))));
  return { ...best, from, to, lines: shown, sure };
}

/** The place in a long line with the most of these words close together. */
function densest(low: string, looked: readonly Looked[]): number {
  const hits = looked.flatMap(({ needle }) => {
    const found: Array<{ at: number; needle: string }> = [];
    for (let at = low.indexOf(needle); at >= 0 && found.length < 20; at = low.indexOf(needle, at + 1)) found.push({ at, needle });
    return found;
  }).sort((a, b) => a.at - b.at);
  let best = { at: 0, met: 0 };
  for (const { at } of hits) {
    const met = new Set(hits.filter((h) => h.at >= at && h.at < at + LONG_LINE / 2).map((h) => h.needle)).size;
    if (met > best.met) best = { at, met };
  }
  return best.at;
}

function issueOf(result: GitResult, signal: AbortSignal): FolderIssue {
  if (signal.aborted) return 'time';
  if (result.capped) return 'size';
  if (/dubious ownership/i.test(result.err)) return 'owner';
  return /missing|promisor|unable to read|bad object/i.test(result.err) ? 'objects' : 'unreadable';
}

async function searchFolder(
  git: string, folder: string, repo: string, terms: readonly SearchTerm[], needed: number, general: boolean,
  signal: AbortSignal, run: <T>(work: () => Promise<T>) => Promise<T>,
): Promise<{ excerpts: Excerpt[]; issue?: FolderIssue }> {
  const ask = (args: string[], maxBytes: number, input?: string) => runGit(git, folder, args, { signal, maxBytes, input });
  const head = await run(() => ask(['rev-parse', '--show-toplevel', '--verify', 'HEAD^{commit}'], 8192));
  const [, top, commit] = /^(.+)\r?\n([0-9a-f]{40,64})\r?\n$/.exec(head.out.toString('utf8')) ?? [];
  // Without a .git of its own any more, Git would read the checkout around the folder, which nobody picked.
  if (head.code !== 0 || !commit || realPath(top) !== realPath(folder)) return { excerpts: [], issue: issueOf(head, signal) };

  // Only the names of the files each word is in: Git stops reading a file at its first match.
  const [tree, ...found] = await Promise.all([
    run(() => ask(['ls-tree', '-r', '--full-tree', '-z', commit], MAX_NAMES_BYTES)),
    ...terms.map(({ text }) => {
      // Git compares letters byte by byte, so -i does not fold a word that is not ASCII.
      const forms = !/^[\x20-\x7e]+$/.test(text) ? [text, text[0].toUpperCase() + text.slice(1)]
        : /[b-df-hj-np-tv-z]y$/.test(text) ? [text, `${text.slice(0, -1)}ie`] : [text];
      return run(() => ask(['grep', '-l', '-z', '-I', '-i', '-F', '--no-textconv', '--no-color', '--full-name', '--no-recurse-submodules',
        ...forms.flatMap((form) => ['-e', form]), commit, ...GIT_SCOPE], MAX_NAMES_BYTES));
    }),
  ]);
  // Git answers 1 when nothing matched. A missing object still ends with 0: only the complaint tells.
  const failed = [tree, ...found].find((r, i) => r.code === null || r.code > (i ? 1 : 0) || /missing|promisor|unable to read/i.test(r.err));
  let issue = failed && issueOf(failed, signal);

  // "<mode> blob <object>\t<path>". A submodule is a commit of another repository, which is not here to be read.
  const entries = tree.out.toString('utf8').split('\0');
  const files = new Map(entries.flatMap((entry) => {
    const [, object, file] = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry) ?? [];
    return file && isSearchable(file) ? [[file, object] as const] : [];
  }));
  const byFile = new Map<string, Set<string>>();
  const note = (file: string, term: string) => {
    if (!files.has(file)) return;
    const set = byFile.get(file);
    if (set) set.add(term); else byFile.set(file, new Set([term]));
  };
  const asWords = [...files.keys()].map((file) => [file, readAsWords(file)] as const);
  terms.forEach((term, i) => {
    for (const hit of found[i].out.toString('utf8').split('\0')) if (hit) note(hit.slice(commit.length + 1), term.text);
    const needle = readAsWords(term.text);
    for (const [file, path] of asWords) if (path.includes(needle)) note(file, term.text);
  });
  // A word in every other file says little about which one is meant. Divided by the most a word can weigh here, so
  // a small folder and a large one can be compared.
  const looked = terms.map((term): Looked => {
    const inFiles = [...byFile.values()].filter((set) => set.has(term.text)).length;
    return {
      ...term, needle: readAsWords(term.text), inFiles,
      weight: (Math.log(1 + files.size / (1 + inFiles)) / Math.log(2 + files.size)) * (term.kind === 'symbol' ? 3 : term.kind === 'hint' ? 0.5 : 1),
      ...(term.kind === 'symbol' || term.kind === 'name' ? { declared: declarationOf(term.text) } : {}),
    };
  });
  const scoreOf = (file: string, met: ReadonlySet<string>) => {
    const name = readAsWords(file.slice(file.lastIndexOf('/') + 1));
    const score = looked.reduce((sum, t) => sum + (met.has(t.text) ? t.weight * (name.includes(t.needle) ? 1.6 : 1) : 0), 0);
    return LESS_LIKELY_RE.test(file) ? score * 0.5 : score;
  };
  const named = looked.filter((t) => t.declared);
  const words = looked.filter((t) => t.kind !== 'hint');
  // Three ordinary words meet somewhere in any large folder. A question that could be about anything counts as one about
  // this code when the file is kept under one of its words, or when there are more of them and all meet.
  const enough = (file: string, met: number) => met >= needed
    && (!general || (met === words.length && met > 3) || words.some((t) => isIn(file, t.needle)));
  const nothing = () => ({ excerpts: [], issue: issue ?? (entries.some((entry) => entry.startsWith('160000 ')) ? 'submodules' as const : undefined) });
  const matching = [...byFile]
    .filter(([file, met]) => enough(file, words.filter((t) => met.has(t.text)).length) || named.some((t) => met.has(t.text)))
    .map(([file, met]) => ({ file, object: files.get(file)!, score: scoreOf(file, met) }))
    .sort((a, b) => b.score - a.score || a.file.split('/').length - b.file.split('/').length || a.file.localeCompare(b.file));
  if (!matching.length || signal.aborted) return nothing();
  if (named.length && matching.length > MAX_FILES_WITH_A_NAME) {
    // Not all of them can be read, and the one that declares the name is wanted: first those where a space stands before
    // the name, as in "void setLook(", and not a dot. Plain text, because Git is several times slower with a pattern.
    const forms = named.flatMap(({ text }) => ['(', ' =', ':', ' {'].map((end) => ` ${text}${end}`));
    const likely = await run(() => ask(['grep', '-l', '-z', '-I', '-F', '--no-textconv', '--no-color', '--full-name', '--no-recurse-submodules',
      ...forms.flatMap((form) => ['-e', form]), commit, ...GIT_SCOPE], MAX_NAMES_BYTES));
    const first = new Set(likely.out.toString('utf8').split('\0').map((hit) => hit.slice(commit.length + 1)));
    matching.sort((a, b) => Number(first.has(b.file)) - Number(first.has(a.file)));
  }
  const ranked = matching.slice(0, named.length ? MAX_FILES_WITH_A_NAME : FILES_PER_FOLDER).map((file, order) => ({ ...file, order }));

  // Read past the queue: a folder whose search is done gives its lines even when the others do not finish. The sizes
  // come first, as one large file would use up what is read of all of them. A partial clone may not have them.
  const sizes = await ask(['cat-file', '--batch-check=%(objectname) %(objectsize)'], 64 * 1024, ranked.map(({ object }) => `${object}\n`).join(''));
  const size = new Map(sizes.out.toString('utf8').split('\n').map((line) => line.split(' ')).map(([object, bytes]) => [object, Number(bytes)] as const));
  if (sizes.code !== 0 || ranked.some(({ object }) => Number.isNaN(size.get(object) ?? NaN))) issue ??= sizes.code === 0 ? 'objects' : issueOf(sizes, signal);
  if (ranked.some(({ object }) => size.get(object)! > MAX_FILE_BYTES)) issue ??= 'size';
  // For a name the small files go first: as many as there is room for, since any of them can be the one that declares it.
  if (named.length) ranked.sort((a, b) => size.get(a.object)! - size.get(b.object)!);
  let room = MAX_READ_BYTES;
  const candidates = ranked.filter(({ object }) => size.get(object)! <= MAX_FILE_BYTES && (room -= size.get(object)!) >= 0);
  const blobs = await ask(['cat-file', '--batch'], MAX_READ_BYTES + ranked.length * 256, candidates.map(({ object }) => `${object}\n`).join(''));
  if (blobs.code !== 0) return { excerpts: [], issue: issue ?? issueOf(blobs, signal) };
  let at = 0;
  const read = candidates.map(({ file, object, score, order }) => {
    at = blobs.out.indexOf(10, at) + 1;
    const text = blobs.out.toString('utf8', at, at + size.get(object)!);
    at += size.get(object)! + 1;
    const [lines, low] = [text, readAsWords(text)].map((t) => t.split(/\r?\n/));
    const declares = named.length > 0 && lines.some((line, i) => named.some((t) => introduces(line, low[i], t)));
    return { file, lines, low, declares, order, score: declares ? score + DECLARING_FILE : score };
  }).sort((a, b) => b.score - a.score || a.order - b.order);
  // The place that declares the name can be in what was not read.
  if (named.length && matching.length > read.length && !read.some((r) => r.declares)) issue ??= 'size';
  const best = read.slice(0, FILES_PER_FOLDER);
  const introduced = named.map(({ text }) => introducedAs(text));
  const windowsOf = (terms: readonly Looked[]): Excerpt[] => best.flatMap(({ file, lines, low, score }) => {
    const introduces = lines.some((line) => introduced.some((isIt) => isIt(line)));
    const found: Excerpt[] = [];
    let taken: { from: number; to: number } | null = null;
    // A second place in the same file only fills room the other files left.
    for (let n = 0; n < WINDOWS_PER_FILE; n++) {
      const window = bestWindow(file, lines, low, terms, taken);
      if (!window || !(window.sure || enough(file, window.met))) break;
      found.push({
        repo, commit: commit.slice(0, 7), file, line: window.from + 1, lines: window.lines, score: n ? 0 : score + window.score,
        at: low.slice(window.from, window.to).map((line) => (line.length > LONG_LINE ? densest(line, terms) : 0)),
        above: lines.slice(Math.max(0, window.from - LINES_ABOVE), window.from),
        introduces,
      });
      taken = window;
    }
    return found;
  });
  let excerpts = windowsOf(looked);
  // Declared in another repository, or in a way declarationOf() does not know: then the places that use the name. One
  // file is not enough, as a product can be named in passing.
  if (!excerpts.length) excerpts = windowsOf(looked.map((t) => (t.kind === 'name' && t.inFiles > 1 ? { ...t, kind: 'symbol' } : t)));
  if (excerpts.length) return { excerpts, issue };
  if (matching.length > best.length) issue ??= 'size';
  return nothing();
}

/** The folder's own name, with as many of the folders above it as tell it from the others. */
export function folderNames(folders: readonly string[]): string[] {
  const parts = folders.map((folder) => folder.split(path.sep).filter(Boolean));
  return parts.map((own) => {
    for (let n = 1; n < own.length; n++) {
      const name = own.slice(-n).join('/');
      if (parts.filter((other) => other.slice(-n).join('/') === name).length === 1) return name;
    }
    return own.join('/');
  });
}

export async function searchLocalRepos(git: string, folders: readonly string[], question: string, signal: AbortSignal): Promise<SearchResult> {
  const terms = searchTerms(question);
  const names = folderNames(folders);
  const run = limiter(MAX_GIT_AT_ONCE);
  const results = await Promise.all(folders.map((folder, i) => ({ folder, repo: names[i], isNamed: namesFolder(question, path.basename(folder)) }))
    // The folder the question names goes first, in case there is no time for all.
    .sort((a, b) => Number(b.isNamed) - Number(a.isNamed)).map(async ({ folder, repo, isNamed }) => {
      const whole = asksWhatFolderIs(question, terms, path.basename(folder));
      const needed = whole ? 1 : wordsNeeded(question, terms, path.basename(folder));
      const general = !isNamed && couldBeGeneral(question, terms);
      const { excerpts, issue } = needed
        ? await searchFolder(git, folder, repo, whole ? [{ text: 'README.md', kind: 'symbol' }] : terms, needed, general, signal, run)
        : { excerpts: [], issue: undefined };
      return { excerpts: excerpts.map((e) => (isNamed ? { ...e, score: e.score * 1.5 } : e)), issues: issue ? [{ repo, issue }] : [] };
    }));
  return {
    excerpts: results.flatMap((r) => r.excerpts).sort((a, b) => b.score - a.score).slice(0, MAX_EXCERPTS),
    issues: results.flatMap((r) => r.issues),
  };
}
