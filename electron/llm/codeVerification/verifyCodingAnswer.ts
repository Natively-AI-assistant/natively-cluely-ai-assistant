// electron/llm/codeVerification/verifyCodingAnswer.ts
//
// Orchestrates verified code execution for a coding answer:
//   extract → execute (local now, cloud later) → judge → (one-shot correct).
//
// It is dependency-injected: the model-correction call is passed in as a
// `CorrectionFn` so this module stays pure-ish (no LLMHelper import, no cycle)
// and fully unit-testable with a fake corrector + fake runner. The live wiring
// in IntelligenceEngine supplies the real correction + emits telemetry/events.

import type { TestCase, Verdict, VerificationOutcome, VerifyLanguage, RunResult, SqlSpec } from './types';
import {
  extractCodeBlock, extractVerificationSpec, parseProblemExamples,
  mergeTestCases, inferLanguageFromText, normalizeLanguage, acceptsAnyOrder,
} from './extractTests';
import { isLocallyRunnable, smokeCase } from './drivers';
import { runCase as defaultRunCase, localLanguageAvailable as defaultLangAvailable, runSqlCase as defaultRunSql } from './localRunner';
import { renderValue } from './judge';
import { stripVerificationSpec, type CodingShape } from '../codingContract';
import { UNKNOWN_AI, aiErrorFields } from '../../services/telemetry/userRunAi.mjs';

/** Injected model-correction: given a repair prompt, return the corrected full answer. */
export type CorrectionFn = (repairPrompt: string) => Promise<string>;

/** Optional per-arg/return structure hints (Python/JS list/tree problems). */
export interface StructHints { argTypes?: ('value' | 'list' | 'tree')[]; retType?: 'value' | 'list' | 'tree'; }

/** Injected runner (defaults to the real local sandbox; fakes used in tests). */
export type RunCaseFn = (lang: VerifyLanguage, code: string, entry: string, tc: TestCase, hints?: StructHints) => Promise<RunResult>;
/** Injected SQL runner (query + schema/seeds/expected → RunResult). */
export type RunSqlFn = (query: string, spec: SqlSpec) => Promise<RunResult>;

export interface VerifyCodingOptions {
  /** The full answer markdown (may still contain the <verification_spec>). */
  answer: string;
  /** The user's question / problem statement (for problem-example parsing + correction). */
  question?: string;
  /** Screen OCR text, if any (another source of problem examples). */
  screenText?: string;
  /** Called to regenerate corrected code on failure. Omit to skip correction. */
  correct?: CorrectionFn;
  /** Test-only override of the executor. */
  runCase?: RunCaseFn;
  /** Test-only override of the SQL executor. */
  runSql?: RunSqlFn;
  /** Test-only override of language availability. */
  languageAvailable?: (lang: VerifyLanguage) => Promise<boolean>;
  /** Telemetry sink (metadata only — never raw code/answer). */
  onEvent?: (name: string, props?: Record<string, unknown>) => void;
  /** The error fields of an event, from the caller, who knows which AI was asked (answerTrace.ts callErrorFields).
   *  Without it the AI may be one the user runs, so nothing of the error's own words is sent. */
  errorFieldsOf?: (error: unknown) => Record<string, unknown>;
  /** The turn's coding shape (codingShape.ts). A correction keeps the answer's
   *  own shape; only a 'full' turn is told to keep the six sections. */
  codingShape?: CodingShape | null;
}

/** How a correction must keep its format: the six sections only when the turn
 *  asked for the full walkthrough, otherwise whatever the previous answer had. */
export const repairFormatInstruction = (codingShape?: CodingShape | null): string =>
  codingShape === 'full'
    ? 'Keep the same six-section coding format'
    : 'Keep the SAME format and sections as your previous answer (add none, drop none)';

const emptyVerdict = (skipReason: NonNullable<Verdict['skipReason']>, language?: VerifyLanguage): Verdict => ({
  passed: false, skipped: true, skipReason, language, results: [], total: 0, passedCount: 0,
});

/** Run all cases, short-circuiting the verdict shape. */
const executeAll = async (
  language: VerifyLanguage, code: string, entry: string, cases: TestCase[], run: RunCaseFn, hints?: StructHints,
): Promise<Verdict> => {
  const results: RunResult[] = [];
  for (const tc of cases) {
    const r = await run(language, code, entry, tc, hints);
    results.push(r);
    // The rest would hit the same wall (every case compiles the same code with
    // the same toolchain); don't hold a runner slot for N more timeouts.
    if (r.unverifiable) break;
  }
  // A real failure (the code ran or compiled and was wrong) drives the
  // correction. A run that says nothing about the code (RunResult.unverifiable)
  // never does: with no real failure, the answer is unverified, not wrong.
  const firstFailure = results.find(r => r.status !== 'pass' && !r.unverifiable);
  const passedCount = results.filter(r => r.status === 'pass').length;
  if (!firstFailure && results.some(r => r.unverifiable)) {
    return { ...emptyVerdict('unverifiable', language), backend: 'local', results, total: results.length, passedCount };
  }
  return {
    passed: results.length > 0 && !firstFailure,
    skipped: false,
    language,
    backend: 'local',
    results,
    firstFailure,
    total: results.length,
    passedCount,
  };
};

/** Build the one-shot repair prompt from the first failing run. */
const buildRepairPrompt = (question: string | undefined, code: string, language: VerifyLanguage, failure: RunResult, codingShape?: CodingShape | null): string => {
  const f = failure;
  const what = f.status === 'error'
    ? `it failed to run: ${f.error}`
    : `for input ${renderValue(f.case.input)} it returned ${renderValue(f.actual)} but the correct output is ${renderValue(f.case.expected)}`;
  return `Your previous ${language} solution is INCORRECT — ${what}.

${question ? `Problem:\n${question}\n\n` : ''}Your code:
\`\`\`${language}
${code}
\`\`\`

Fix ONLY the bug so the function returns the correct output for that input (and all others). ${repairFormatInstruction(codingShape)} and re-emit the hidden <verification_spec> with the same cases. Do not change the function name. Output the full corrected answer.`;
};

/** One-shot repair prompt for a SQL answer whose result set was wrong. */
const buildSqlRepairPrompt = (question: string | undefined, query: string, expected: unknown, actual: unknown, codingShape?: CodingShape | null): string =>
  `Your SQL query returned a different result set than expected.

${question ? `Problem:\n${question}\n\n` : ''}Your query:
\`\`\`sql
${query}
\`\`\`

Expected rows: ${renderValue(expected, 400)}
Your query returned: ${renderValue(actual, 400)}

Fix the query to produce EXACTLY the expected rows. ${repairFormatInstruction(codingShape)} and re-emit the hidden <verification_spec> with the same schema/seeds/expected (language "sql"). Output the full corrected answer.`;

/**
 * Verify a coding answer end-to-end. Returns a VerificationOutcome describing
 * the verdict and any correction. NEVER throws — verification failure must not
 * break the answer flow. The caller decides UI: badge on pass, new message on
 * a successful correction, warning flag otherwise.
 */
export const verifyCodingAnswer = async (opts: VerifyCodingOptions): Promise<VerificationOutcome> => {
  const run = opts.runCase ?? defaultRunCase;
  const runSql = opts.runSql ?? defaultRunSql;
  const langAvailable = opts.languageAvailable ?? defaultLangAvailable;
  const emit = opts.onEvent ?? (() => { /* noop */ });
  const errorFieldsOf = opts.errorFieldsOf ?? ((e: unknown) => aiErrorFields(e, { provider: UNKNOWN_AI }));

  try {
    emit('code_verify_started');

    const { spec } = extractVerificationSpec(opts.answer);
    const codeBlock = extractCodeBlock(opts.answer);
    if (!codeBlock.code) {
      emit('code_verify_skipped', { reason: 'no_code' });
      return { verdict: emptyVerdict('no_code') };
    }

    // Resolve language. CRITICAL: if the model EXPLICITLY declared a language
    // (in the spec or the fenced code tag) but it's not one we model
    // (`normalizeLanguage` → null), that's an UNSUPPORTED language — skip
    // immediately. We must NOT fall through to inferLanguageFromText, which would
    // guess a wrong language (e.g. PHP→javascript, Ruby→python) and run foreign
    // code in the wrong interpreter. Inference is only for when NO language was
    // declared at all.
    // Use the spec's RAW declared language (NOT spec.language, which defaults to
    // 'python' for unknowns) and the fenced tag. Either being present-but-
    // unrecognized means "unsupported" → skip without inferring.
    const declaredRaw = (spec?.declaredLanguageRaw ?? '').trim() || (codeBlock.declaredTag ?? '').trim();
    const declaredLang = declaredRaw ? normalizeLanguage(declaredRaw) : null;
    if (declaredRaw && !declaredLang) {
      emit('code_verify_skipped', { reason: 'unsupported_language', declared: declaredRaw.slice(0, 24) });
      return { verdict: emptyVerdict('unsupported_language') };
    }
    const language: VerifyLanguage | null =
      declaredLang ||
      inferLanguageFromText(`${opts.question || ''}\n${opts.answer}`);
    if (!language) {
      emit('code_verify_skipped', { reason: 'unknown_language' });
      return { verdict: emptyVerdict('unsupported_language') };
    }

    // ── SQL: a structurally different path (no entry/args; query vs result set).
    // Routed before the entry(args) machinery. Skips cleanly when sqlite3 is
    // absent or the spec lacks schema/expected — never a false verdict.
    if (language === 'sql') {
      if (!spec?.sql || !Array.isArray(spec.sql.schema) || spec.sql.schema.length === 0
          || !Array.isArray(spec.sql.expected)) {
        emit('code_verify_skipped', { reason: 'no_sql_spec' });
        return { verdict: emptyVerdict('no_spec', 'sql') };
      }
      if (!(await langAvailable('sql'))) {
        emit('code_verify_skipped', { reason: 'runtime_unavailable', language: 'sql' });
        return { verdict: emptyVerdict('runtime_unavailable', 'sql') };
      }
      emit('tests_extracted', { count: 1, language: 'sql', rows: spec.sql.expected.length });
      const t0sql = nowMs();
      const sqlResult = await runSql(codeBlock.code, spec.sql);
      emit('code_executed', { language: 'sql', backend: 'local', ms: nowMs() - t0sql, status: sqlResult.status });
      const sqlVerdict: Verdict = {
        passed: sqlResult.status === 'pass',
        skipped: false, language: 'sql', backend: 'local',
        results: [sqlResult], firstFailure: sqlResult.status === 'pass' ? undefined : sqlResult,
        total: 1, passedCount: sqlResult.status === 'pass' ? 1 : 0,
      };
      if (sqlVerdict.passed) { emit('code_verify_passed', { language: 'sql', total: 1 }); return { verdict: sqlVerdict }; }
      // A SQL 'error' (dialect/parse) is a SKIP-equivalent — never offer a
      // correction for an unverifiable query; only a real 'fail' (ran, wrong
      // rows) is worth correcting.
      emit('code_verify_failed', { language: 'sql', firstFailureStatus: sqlResult.status });
      if (sqlResult.status !== 'fail' || !opts.correct) return { verdict: sqlVerdict };
      emit('code_correction_used', { language: 'sql' });
      const sqlRepair = buildSqlRepairPrompt(opts.question, codeBlock.code, spec.sql.expected, sqlResult.actual, opts.codingShape);
      let correctedSqlAnswer = '';
      try { correctedSqlAnswer = await opts.correct(sqlRepair); }
      catch (e: any) { emit('code_correction_error', errorFieldsOf(e)); return { verdict: sqlVerdict }; }
      if (!correctedSqlAnswer.trim()) return { verdict: sqlVerdict };
      const reCode = extractCodeBlock(correctedSqlAnswer);
      const reSpec = extractVerificationSpec(correctedSqlAnswer).spec;
      let reOk = false;
      if (reCode.code && reSpec?.sql) {
        const reRes = await runSql(reCode.code, reSpec.sql);
        reOk = reRes.status === 'pass';
        emit('code_correction_reverified', { passed: reOk });
      }
      return {
        verdict: sqlVerdict,
        corrected: {
          answer: correctedSqlAnswer,
          reVerifiedPassed: reOk,
          note: reOk ? 'Corrected: the previous query returned a different result set.' : 'The previous query was wrong; this revision may still need review.',
        },
      };
    }

    // Local slice: python/js/cpp/java execute locally (compiled langs gated on
    // toolchain). Cloud languages are a clean skip until cloud is enabled.
    if (!isLocallyRunnable(language)) {
      emit('code_verify_skipped', { reason: 'cloud_language_pending', language });
      return { verdict: emptyVerdict('unsupported_language', language) };
    }
    if (!(await langAvailable(language))) {
      emit('code_verify_skipped', { reason: 'runtime_unavailable', language });
      return { verdict: emptyVerdict('runtime_unavailable', language) };
    }

    // Build the case list: problem examples (ground truth) + model cases, deduped.
    const problemCases = [
      ...parseProblemExamples(opts.question),
      ...parseProblemExamples(opts.screenText),
    ];
    const modelCases = spec?.cases ?? [];

    // Entry: spec wins; otherwise best-effort guess from the code.
    const guessed = spec?.entry ? [] : guessEntries(codeBlock.code, language, (problemCases[0] ?? modelCases[0])?.input.length);
    const entry = spec?.entry || guessed[0];
    if (!entry) {
      emit('code_verify_skipped', { reason: 'no_entry', language });
      return { verdict: emptyVerdict('no_spec', language) };
    }

    let cases = mergeTestCases(problemCases, modelCases);
    // No real cases anywhere → smoke test (the code is only loaded) still catches
    // syntax/compile errors like the ", 1" bug.
    if (cases.length === 0) cases = [smokeCase()];
    if (acceptsAnyOrder(opts.question) || acceptsAnyOrder(opts.screenText)) cases = cases.map(c => ({ ...c, anyOrder: true }));

    emit('tests_extracted', { count: cases.length, problem: problemCases.length, model: modelCases.length, language });

    // Structure hints (Python/JS linked-list/tree problems). From the spec only;
    // C++ derives these from the signature and ignores them. Absent → all 'value'.
    const hints: StructHints = { argTypes: spec?.argTypes, retType: spec?.retType };

    const t0 = nowMs();
    let verdict = await executeAll(language, codeBlock.code, entry, cases, run, hints);
    emit('code_executed', { language, backend: 'local', ms: nowMs() - t0, total: verdict.total, passed: verdict.passedCount });
    if (verdict.skipped) {
      emit('code_verify_skipped', { reason: 'unverifiable', language });
      return { verdict };
    }

    // The function was a guess and gives something else: before the code is called wrong, the
    // others get the same cases. One that gives every expected output is the one asked for,
    // unless any helper could give it ("true", "2"): then nothing is said about the code.
    if (!verdict.passed && cases.every((c) => c.source !== 'smoke')) {
      for (const other of guessed.slice(1, 1 + MOST_OTHER_FUNCTIONS)) {
        const results: RunResult[] = [];
        for (const tc of cases) {
          results.push(await run(language, codeBlock.code, other, tc, hints));
          if (results[results.length - 1].status !== 'pass') break;
        }
        if (results.some((r) => r.status !== 'pass')) continue;
        if (!cases.some((c) => isTelling(c.expected))) {
          emit('code_verify_skipped', { reason: 'entry_unclear', language });
          return { verdict: emptyVerdict('no_spec', language) };
        }
        verdict = { passed: true, skipped: false, language, backend: 'local', results, total: results.length, passedCount: results.length };
        break;
      }
    }

    // Code that only loads was not tested: no "1/1 test case passed" (2026-12-25).
    if (verdict.passed && cases.every((c) => c.source === 'smoke')) {
      emit('code_verify_skipped', { reason: 'no_test_cases', language });
      return { verdict: emptyVerdict('no_spec', language) };
    }

    if (verdict.passed) {
      emit('code_verify_passed', { language, total: verdict.total });
      return { verdict };
    }
    emit('code_verify_failed', { language, firstFailureStatus: verdict.firstFailure?.status });

    // ── One-shot correction (bounded, no loops) ──────────────────────────────
    if (!opts.correct || !verdict.firstFailure) {
      return { verdict };
    }
    emit('code_correction_used', { language });
    const repairPrompt = buildRepairPrompt(opts.question, codeBlock.code, language, verdict.firstFailure, opts.codingShape);
    let correctedAnswer = '';
    try {
      correctedAnswer = await opts.correct(repairPrompt);
    } catch (e: any) {
      emit('code_correction_error', errorFieldsOf(e));
      return { verdict };
    }
    if (!correctedAnswer || !correctedAnswer.trim()) return { verdict };

    // Re-verify the corrected code against the SAME cases.
    const correctedCode = extractCodeBlock(correctedAnswer);
    const correctedSpec = extractVerificationSpec(correctedAnswer);
    const correctedEntry = correctedSpec.spec?.entry || entry;
    let reVerifiedPassed = false;
    if (correctedCode.code) {
      // Prefer the corrected spec's hints if it re-declared them, else reuse.
      const reHints: StructHints = { argTypes: correctedSpec.spec?.argTypes ?? hints.argTypes, retType: correctedSpec.spec?.retType ?? hints.retType };
      const reVerdict = await executeAll(language, correctedCode.code, correctedEntry, cases, run, reHints);
      reVerifiedPassed = reVerdict.passed;
      emit('code_correction_reverified', { passed: reVerifiedPassed, total: reVerdict.total });
    }

    const f = verdict.firstFailure;
    const note = reVerifiedPassed
      ? `Corrected: the previous code ${f.status === 'error' ? 'failed to run' : `returned ${renderValue(f.actual)} for input ${renderValue(f.case.input)}`}.`
      : `The previous code ${f.status === 'error' ? 'failed to run' : `was wrong for input ${renderValue(f.case.input)}`}; this revision may still need review.`;

    return { verdict, corrected: { answer: correctedAnswer, reVerifiedPassed, note } };
  } catch (e: any) {
    emit('code_verify_error', errorFieldsOf(e));
    return { verdict: emptyVerdict('no_spec') };
  }
};

/**
 * The correction that may take the place of the answer on the screen: its code
 * passed the same cases, and every code block in it is closed. Anything else is
 * not shown (a cut or still wrong one replaced a whole answer until 2026-12-24).
 */
export const correctionToShow = (outcome: VerificationOutcome): { answer: string; note: string; reVerified: true } | null => {
  const c = outcome.corrected;
  if (!c?.reVerifiedPassed || (c.answer.match(/```/g) ?? []).length % 2 !== 0) return null;
  return { answer: stripVerificationSpec(c.answer), note: c.note, reVerified: true };
};

const PYTHON_FUNCTION = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/;
const JS_FUNCTION = new RegExp([
  String.raw`^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(`,
  String.raw`^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|\($)`,
  String.raw`^\s*(?:async\s+)?(?!(?:if|for|while|switch|catch|function|constructor)\b)([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{`,
].join('|'));

/** How many arguments the parameter list that starts behind `from` takes: [fewest, most]. */
const parameterCount = (code: string, from: number, comment: string): [number, number] => {
  let nesting = 0;
  let quote = '';
  const parts = [''];
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (code.startsWith(comment, i)) {
      i = code.indexOf('\n', i);
      if (i < 0) break;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (nesting === 0 && c === ')') break;
    if ('([{'.includes(c)) nesting++;
    if (')]}'.includes(c)) nesting--;
    if (nesting === 0 && c === ',') parts.push(''); else parts[parts.length - 1] += c;
  }
  const given = parts.map((p) => p.trim()).filter((p) => p && !/^(?:self|cls|\/|\*)$/.test(p));
  const rest = given.some((p) => /^(?:\*|\.\.\.)/.test(p));
  const needed = given.filter((p) => !/^(?:\*|\.\.\.)/.test(p) && !p.includes('=') && !/^\w+\?/.test(p));
  return [needed.length, rest ? Infinity : given.length];
};
const FOR_TRYING_OUT = /^_*(?:(?:main|demo|driver|examples?)(?:_?\d*$|_(?:code|usage|run))|(?:run_?)?tests?(?=_|$|[A-Z\d])|assert)/;
/** Gives something back: `return x`, `yield x`, `(x) => x`. */
const GIVES_BACK: Partial<Record<VerifyLanguage, RegExp>> = {
  python: /(?:^|:)\s*(?:return|yield)\b[ \t]*(?!None\b)[^\s#]/m,
  javascript: /\breturn\b[ \t]*[^;\s}]|^[^\n]*=>\s*(?!\{|\s|console\.)/,
};
const SHOWS = /\b(?:print|assert|raise|throw|console|stdout|logging|logger)\b/;

const MOST_OTHER_FUNCTIONS = 4;
/** An output that a helper does not give by chance: no true, null, "", [] or one digit. */
const isTelling = (expected: unknown): boolean =>
  typeof expected !== 'boolean' && expected !== null && (JSON.stringify(expected) ?? '').length > 2;

/**
 * The functions to call when the model named none, the likeliest first: one that
 * no other function of the code uses. A helper written above the solver was
 * called in its place, and right code counted as wrong (2026-12-25). Empty when
 * the code has no function. A function's text is its own line, the decorators on
 * it and the deeper indented lines under it.
 *
 * `inputs` is how many inputs the example has. A function that cannot take them
 * is not the solver, and its calls do not make the solver a helper: `main()`, or
 * `check(nums, target, want)`, which tries the solver out. Nor is one that only
 * prints: `show(nums, target)`.
 */
const guessEntries = (code: string, language: VerifyLanguage, inputs?: number): string[] => {
  const define = language === 'python' ? PYTHON_FUNCTION : language === 'javascript' || language === 'typescript' ? JS_FUNCTION : null;
  if (!define) return [];
  const comment = language === 'python' ? '#' : '//';
  const givesBack = GIVES_BACK[language === 'python' ? 'python' : 'javascript'] as RegExp;
  const lines = code.split('\n');
  const depth = (line: string): number => line.search(/\S/);
  let lineStart = 0;
  const all = lines.flatMap((line, i) => {
    const start = lineStart;
    lineStart += line.length + 1;
    const name = define.exec(line)?.slice(1).find(Boolean);
    if (!name || name === '__init__') return [];
    let top = i;
    while (top > 0 && /^\s*@/.test(lines[top - 1])) top--;
    let end = i + 1;
    while (end < lines.length && (!lines[end].trim() || depth(lines[end]) > depth(line))) end++;
    // The list opens behind the name; `x => …` has one parameter and no bracket.
    const behind = line.indexOf(name) + name.length;
    const open = line.indexOf('(', behind);
    const arrow = line.indexOf('=>', behind);
    const takes: [number, number] = arrow >= 0 && (open < 0 || arrow < open) ? [1, 1] : open < 0 ? [0, Infinity] : parameterCount(code, start + open + 1, comment);
    const text = lines.slice(i, end).join('\n');
    const triesOut = FOR_TRYING_OUT.test(name) || (SHOWS.test(text) && !givesBack.test(text));
    return [{ name, takes, triesOut, text: lines.slice(top, end).join('\n') }];
  });
  const fitting = inputs === undefined ? [] : all.filter((f) => f.takes[0] <= inputs && inputs <= f.takes[1] && !f.triesOut);
  const functions = fitting.length > 0 ? fitting : all;
  const uses = (text: string, name: string): boolean => new RegExp(String.raw`(?<![\w$])${name.replace(/\$/g, '\\$')}(?![\w$])`).test(text);
  const unused = functions.filter((f) => !functions.some((other) => other.name !== f.name && uses(other.text, f.name)));
  const names = [unused, functions, all.filter((f) => !f.triesOut)].flatMap((some) => {
    const [hidden, open] = [some.filter((f) => f.name.startsWith('_')), some.filter((f) => !f.name.startsWith('_'))];
    return [...open, ...hidden].map((f) => f.name);
  });
  return [...new Set(names)];
};

// performance.now via globalThis (Node test env has it); falls back to 0 deltas
// when unavailable so this never throws.
const nowMs = (): number => {
  try { const p: any = (globalThis as any).performance; if (p?.now) return p.now(); } catch { /* noop */ }
  return Date.now();
};
