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
import { withoutInsertedSecrets } from './secrets';
import { MAX_TERMS, asksAboutPerson, asksWhatFolderIs, couldBeGeneral, namesFolder, readAsWords, searchTerms, wordsNeeded, type SearchTerm } from './terms';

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

/** A file with words of the question in it, together or not, for a list somebody chooses from. */
export interface FoundFile {
  repo: string;
  file: string;
  /** What it says of itself: its first comment, or the first thing it declares. */
  about: string[];
  excerpts: Excerpt[];
  /** All of it, when it is short. */
  whole?: Excerpt;
  score: number;
  /** How many different words of the question it has. */
  words: number;
}

/** What is read for a list to choose from besides the files where the words of the question stand together: always the ones that
 *  have some of them, or only when in one of the folders the words do stand together, or never. */
export type ListedFiles = 'always' | 'when words meet' | 'never';

const MAX_GIT_AT_ONCE = 8;
const FILES_PER_FOLDER = 6;
/** For the list. */
const LISTED_PER_FOLDER = 24;
/** Larger ones are dumps, bundles and generated code. */
const MAX_FILE_BYTES = 1024 * 1024;
/** All that is read of a folder for one question. */
const MAX_READ_BYTES = 6 * MAX_FILE_BYTES;
/** Read for a name from code: many files can use it, and the one that declares it is wanted. */
const MAX_FILES_WITH_A_NAME = 200;
const WINDOWS_PER_FILE = 2;
const SHORT_FILE_LINES = 120;
const SHORT_FILE_CHARS = 4500;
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

/** How it looks, and never what it does. */
const LOOKS_RE = /\.(?:css|scss|sass|less|styl)$/;
/** Tests, notes, data and what a program wrote repeat a feature's words without being the feature. */
const LESS_LIKELY_RE = new RegExp([
  /(?:^|\/)(?:tests?|__tests__|specs?|docs?|examples?|samples?|fixtures|mocks?|\w*mock|benchmarks?)\/|[._-](?:test|spec)\.|(?:_test|Test)\.|\.(?:md|adoc|rst|txt|json|xml|ya?ml|html?)$|changelog/,
  /\.pb(?:\.gw)?\.\w+$|_pb2(?:_grpc)?\.pyi?$|_(?:grpc_)?pb\.(?:js|d\.ts|rb)$|\.(?:g|designer|generated)\.\w+$/,
].map((re) => re.source).join('|'), 'i');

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
  // Neither the lines before nor those after it reach into the ones already taken.
  const from = Math.max(taken && best.from >= taken.to ? taken.to : 0, best.from - LINES_BEFORE);
  const to = Math.min(taken && best.from < taken.from ? taken.from : lines.length, best.to + LINES_AFTER);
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

const LICENCE_RE = /copyright|licen[cs]e|spdx/i;
/** Lines of a comment that say nothing about the file: a path, a rule for a linter, a tag, a ruler. */
const NOT_ABOUT_RE = /eslint|^[@{<!]|^[\w@./-]+\.\w{1,5}$|^[-=*#\s]*$/i;
const COMMENT_RE = /^\s*(?:\/\*\*?|\*(?!\/)|\/\/[/!]?|#(?!!|include|region|\[)|--|"""|<!--)(.*)$/;
const DECLARES_RE = new RegExp(`^(?!\\s*(?:[/*#]|--)).*\\b(?:${DECLARING})\\s+[\\w*(]`);

/** The first comment of a file that is not its licence, or else the first line that declares something. */
function aboutFile(lines: readonly string[]): string[] {
  for (let from = 0, to; from < Math.min(lines.length, 80); from = to + 1) {
    const after = lines.findIndex((line, i) => i >= from && !COMMENT_RE.test(line));
    to = after < 0 ? lines.length : after;
    const comment = lines.slice(from, to);
    const says = comment.findIndex((line) => { const said = COMMENT_RE.exec(line)![1].trim(); return said && !NOT_ABOUT_RE.test(said); });
    if (says >= 0 && !comment.some((line) => LICENCE_RE.test(line))) return comment.slice(says, says + 3);
  }
  return lines.slice(0, 400).filter((line) => line.length < LONG_LINE && DECLARES_RE.test(line)).slice(0, 1);
}

/** For folders searched at the same time: true as soon as one of them says so, false when none of them has. */
function ifAny(folders: number): { any: Promise<boolean>; tell: (here: boolean) => void } {
  let left = folders;
  let settle!: (any: boolean) => void;
  const any = new Promise<boolean>((resolve) => { settle = resolve; });
  return { any, tell: (here) => { left--; if (here || !left) settle(here); } };
}

/** Lets the app go on: all files in one go would hold it up. */
const nextTurn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

/** `wantsList` is told whether the words stand together in a file of this folder. */
async function searchFolder(
  git: string, folder: string, repo: string, terms: readonly SearchTerm[], needed: number, general: boolean,
  signal: AbortSignal, run: <T>(work: () => Promise<T>) => Promise<T>, wantsList: (here: boolean) => Promise<boolean>,
): Promise<{ excerpts: Excerpt[]; files: FoundFile[]; issue?: FolderIssue }> {
  const ask = (args: string[], maxBytes: number, input?: string) => runGit(git, folder, args, { signal, maxBytes, input });
  const head = await run(() => ask(['rev-parse', '--show-toplevel', '--verify', 'HEAD^{commit}'], 8192));
  const [, top, commit] = /^(.+)\r?\n([0-9a-f]{40,64})\r?\n$/.exec(head.out.toString('utf8')) ?? [];
  // Without a .git of its own any more, Git would read the checkout around the folder, which nobody picked.
  if (head.code !== 0 || !commit || realPath(top) !== realPath(folder)) return { excerpts: [], files: [], issue: issueOf(head, signal) };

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
  const nothing = (files: FoundFile[] = []) => ({ excerpts: [], files, issue: issue ?? (entries.some((entry) => entry.startsWith('160000 ')) ? 'submodules' as const : undefined) });
  const matching = [...byFile]
    .filter(([file, met]) => enough(file, words.filter((t) => met.has(t.text)).length) || named.some((t) => met.has(t.text)))
    .map(([file, met]) => ({ file, object: files.get(file)!, score: scoreOf(file, met) }))
    .sort((a, b) => b.score - a.score || a.file.split('/').length - b.file.split('/').length || a.file.localeCompare(b.file));
  // The list takes files where the words need not stand together, by how telling the words are and whether the folder or the
  // path has them.
  const rough = ({ needle, weight }: Looked, file: string, met: ReadonlySet<string>, text: string) =>
    (met.has(text) ? weight : 0) * (readAsWords(`${repo}/${file}`).includes(needle) ? 2.3 : 1);
  const wide = !await wantsList(matching.length > 0) ? [] : [...byFile]
    .map(([file, met]) => ({ file, object: files.get(file)!, score: looked.reduce((sum, t) => sum + rough(t, file, met, t.text), 0) * (LESS_LIKELY_RE.test(file) ? 0.6 : 1) }))
    .filter(({ file }) => !LOOKS_RE.test(file)).sort((a, b) => b.score - a.score).slice(0, LISTED_PER_FOLDER);
  if (!(matching.length || wide.length) || signal.aborted) return nothing();
  if (named.length && matching.length > MAX_FILES_WITH_A_NAME) {
    // Not all of them can be read, and the one that declares the name is wanted: first those where a space stands before
    // the name, as in "void setLook(", and not a dot. Plain text, because Git is several times slower with a pattern.
    const forms = named.flatMap(({ text }) => ['(', ' =', ':', ' {'].map((end) => ` ${text}${end}`));
    const likely = await run(() => ask(['grep', '-l', '-z', '-I', '-F', '--no-textconv', '--no-color', '--full-name', '--no-recurse-submodules',
      ...forms.flatMap((form) => ['-e', form]), commit, ...GIT_SCOPE], MAX_NAMES_BYTES));
    const first = new Set(likely.out.toString('utf8').split('\0').map((hit) => hit.slice(commit.length + 1)));
    matching.sort((a, b) => Number(first.has(b.file)) - Number(first.has(a.file)));
  }
  const close = matching.slice(0, named.length ? MAX_FILES_WITH_A_NAME : FILES_PER_FOLDER);
  const together = new Set(close.map(({ file }) => file));
  const ranked = [...close, ...wide.filter(({ file }) => !together.has(file))].map((file, order) => ({ ...file, order }));

  // Read past the queue: a folder whose search is done gives its lines even when the others do not finish. The sizes
  // come first, as one large file would use up what is read of all of them. A partial clone may not have them.
  const sizes = await ask(['cat-file', '--batch-check=%(objectname) %(objectsize)'], 64 * 1024, ranked.map(({ object }) => `${object}\n`).join(''));
  const size = new Map(sizes.out.toString('utf8').split('\n').map((line) => line.split(' ')).map(([object, bytes]) => [object, Number(bytes)] as const));
  const wanted = ranked.filter(({ file }) => together.has(file));
  if (sizes.code !== 0 || wanted.some(({ object }) => Number.isNaN(size.get(object) ?? NaN))) issue ??= sizes.code === 0 ? 'objects' : issueOf(sizes, signal);
  if (wanted.some(({ object }) => size.get(object)! > MAX_FILE_BYTES)) issue ??= 'size';
  // For a name the small files go first: as many as there is room for, since any of them can be the one that declares it.
  if (named.length) ranked.sort((a, b) => Number(together.has(b.file)) - Number(together.has(a.file)) || size.get(a.object)! - size.get(b.object)!);
  let room = MAX_READ_BYTES;
  const candidates = ranked.filter(({ object }) => size.get(object)! <= MAX_FILE_BYTES && (room -= size.get(object)!) >= 0);
  const blobs = await ask(['cat-file', '--batch'], MAX_READ_BYTES + ranked.length * 256, candidates.map(({ object }) => `${object}\n`).join(''));
  if (blobs.code !== 0) return { excerpts: [], files: [], issue: issue ?? issueOf(blobs, signal) };
  let at = 0;
  const read: Array<{ file: string; lines: string[]; low: string[]; declares: boolean; order: number; score: number }> = [];
  for (const { file, object, score, order } of candidates) {
    await nextTurn();
    at = blobs.out.indexOf(10, at) + 1;
    const text = withoutInsertedSecrets(blobs.out.toString('utf8', at, at + size.get(object)!));
    at += size.get(object)! + 1;
    const [lines, low] = [text, readAsWords(text)].map((t) => t.split(/\r?\n/));
    const declares = named.length > 0 && lines.some((line, i) => named.some((t) => introduces(line, low[i], t)));
    read.push({ file, lines, low, declares, order, score: declares ? score + DECLARING_FILE : score });
  }
  read.sort((a, b) => b.score - a.score || a.order - b.order);
  const readClose = read.filter(({ file }) => together.has(file));
  // The place that declares the name can be in what was not read.
  if (named.length && matching.length > readClose.length && !readClose.some((r) => r.declares)) issue ??= 'size';
  const introduced = named.map(({ text }) => introducedAs(text));
  const chosen = new Set([...readClose.slice(0, FILES_PER_FOLDER), ...wide].map(({ file }) => file));
  const kept = read.filter(({ file }) => chosen.has(file)).map((r) => ({ ...r, introduces: r.lines.some((line) => introduced.some((isIt) => isIt(line))) }));
  const best = kept.filter(({ file }) => together.has(file)).slice(0, FILES_PER_FOLDER);
  const placeAt = ({ file, lines, low, introduces }: (typeof kept)[number], from: number, to: number, terms: readonly Looked[] = looked): Excerpt => ({
    repo, commit: commit.slice(0, 7), file, line: from + 1, lines: lines.slice(from, to), score: 0,
    at: low.slice(from, to).map((line) => (line.length > LONG_LINE ? densest(line, terms) : 0)),
    above: lines.slice(Math.max(0, from - LINES_ABOVE), from),
    introduces,
  });
  const windowsOf = async (terms: readonly Looked[], from = best, anywhere = false): Promise<Excerpt[]> => {
    const found: Excerpt[] = [];
    for (const r of from) {
      await nextTurn();
      let taken: { from: number; to: number } | null = null;
      // A second place in the same file only fills room the other files left.
      for (let n = 0; n < WINDOWS_PER_FILE; n++) {
        const window = bestWindow(r.file, r.lines, r.low, terms, taken);
        if (!window || !(anywhere || window.sure || enough(r.file, window.met))) break;
        found.push({ ...placeAt(r, window.from, window.to, terms), score: n ? 0 : r.score + window.score });
        taken = window;
      }
    }
    return found;
  };
  let excerpts = await windowsOf(looked);
  // Declared in another repository, or in a way declarationOf() does not know: then the places that use the name. One
  // file is not enough, as a product can be named in passing.
  if (!excerpts.length) excerpts = await windowsOf(looked.map((t) => (t.kind === 'name' && t.inFiles > 1 ? { ...t, kind: 'symbol' } : t)));
  // How often a word stands in a file says more than that it does, and less in a long one.
  const middle = read.reduce((sum, { low }) => sum + low.length, 0) / (read.length || 1);
  const forList: FoundFile[] = [];
  for (const r of kept) {
    // A picture is found by its name, and its bytes say nothing.
    if (r.lines.some((line) => line.includes('\0'))) continue;
    const text = r.low.join('\n');
    let words = 0;
    const score = looked.reduce((sum, t) => {
      const times = text.split(t.needle).length - 1;
      const inPath = readAsWords(`${repo}/${r.file}`).includes(t.needle);
      if (t.kind !== 'hint' && (times || inPath)) words++;
      return sum + t.weight * (times * 2.2 / (times + 1.2 * (0.35 + 0.65 * Math.min(4, r.low.length / middle))) + (inPath ? 1.3 : 0));
    }, 0);
    const found = await windowsOf(looked, [r], true);
    // Named for a word it does not repeat: then its beginning.
    const excerpts = found.length ? found : [placeAt(r, 0, Math.min(r.lines.length, WINDOW_LINES))];
    // The imports at its top say little.
    const from = r.lines.findIndex((line) => line.trim() && !IMPORT_RE.test(line));
    const rest = r.lines.slice(Math.max(0, from));
    const whole = rest.length <= SHORT_FILE_LINES && rest.join('\n').length <= SHORT_FILE_CHARS ? placeAt(r, Math.max(0, from), r.lines.length) : undefined;
    forList.push({ repo, file: r.file, about: aboutFile(r.lines), excerpts, whole, words, score: score * (LESS_LIKELY_RE.test(r.file) ? 0.6 : 1) });
  }
  if (excerpts.length) return { excerpts, files: forList, issue };
  if (matching.length > best.length) issue ??= 'size';
  return nothing(forList);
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

/** `more`: words to look for as well, from whoever put the question into English. Each word is one run of Git in every folder,
 *  so with them there are no more than without. */
export async function findInLocalRepos(
  git: string, folders: readonly string[], question: string, signal: AbortSignal, list: ListedFiles = 'always', more: readonly SearchTerm[] = [],
): Promise<SearchResult & { files: FoundFile[] }> {
  const own = searchTerms(question);
  const isName = (t: SearchTerm) => t.kind === 'symbol' || t.kind === 'name';
  const taken = new Set<string>();
  // Measured on questions about five public projects: in this order they find the most. A name can be in the question and
  // among the words, and would be looked for twice.
  const terms = !more.length ? own : [...own.filter(isName), ...more, ...own.filter((t) => !isName(t))]
    .filter(({ text }) => !taken.has(text.toLowerCase()) && taken.add(text.toLowerCase())).slice(0, MAX_TERMS);
  const aboutFolder = folders.some((folder) => asksWhatFolderIs(question, own, path.basename(folder)));
  const names = folderNames(folders);
  const run = limiter(MAX_GIT_AT_ONCE);
  const meet = ifAny(folders.length);
  const results = await Promise.all(folders.map((folder, i) => ({ folder, repo: names[i], isNamed: namesFolder(question, path.basename(folder)) }))
    // The folder the question names goes first, in case there is no time for all.
    .sort((a, b) => Number(b.isNamed) - Number(a.isNamed)).map(async ({ folder, repo, isNamed }) => {
      const whole = asksWhatFolderIs(question, own, path.basename(folder));
      const needed = whole ? 1 : wordsNeeded(question, own, path.basename(folder));
      const general = !isNamed && couldBeGeneral(question, own);
      let told = false;
      const tell = (here: boolean) => { if (!told) meet.tell(here); told = true; };
      const wantsList = async (here: boolean) => { tell(here); return !whole && list !== 'never' && (list === 'always' || await meet.any); };
      const { excerpts, files, issue } = needed || (more.length && !aboutFolder && !asksAboutPerson(question))
        ? await searchFolder(git, folder, repo, whole ? [{ text: 'README.md', kind: 'symbol' }] : terms, needed || 3, general, signal, run, wantsList)
        : { excerpts: [], files: [], issue: undefined };
      // The others wait for a word from every folder, also from one that was not searched or could not be.
      tell(false);
      return { excerpts: excerpts.map((e) => (isNamed ? { ...e, score: e.score * 1.5 } : e)), files, issues: issue ? [{ repo, issue }] : [] };
    }));
  return {
    excerpts: results.flatMap((r) => r.excerpts).sort((a, b) => b.score - a.score).slice(0, MAX_EXCERPTS),
    files: results.flatMap((r) => r.files).sort((a, b) => b.score - a.score),
    issues: results.flatMap((r) => r.issues),
  };
}
