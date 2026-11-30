/**
 * Which of the user's own facts do their notes mark as not for the other side, read by a model (2026-11-30).
 * OFF unless NATIVELY_PRIVATE_FACTS_READER=1.
 *
 * privateFacts.ts finds the marking by a list of phrases. On forty notes written fresh for the test, each marking a
 * fact in a wording the list had never seen ("keep it under my hat", "they don't get to hear it", "not for the
 * table", "hush on that one"), the list found 9. One small request that reads the notes found 37 of the 40 and
 * flagged 0 of 30 ordinary note lines ("Never say 'I don't know'", "We kept the API private until v2").
 *
 * It is never on the path of an answer. The notes are read once, in the background, the first time an answer in the
 * mode is composed on any surface; until the reply is back, and whenever it fails, times out or cannot be read, the
 * phrase list is what there is, exactly as with this switched off. Its sentences count only when the notes have them
 * word for word (privateFacts markedSentences), so it can add a sentence of the user's to the private section and
 * can never put words there the user did not write. Off by default because it is a new request the owner has not
 * approved: one per notes file per session, and the notes text goes to the fast model the user picked.
 *
 * No platform branches: text and one model call, the same on macOS and Windows.
 */
import { createHash } from 'node:crypto';

/** Longer notes are not read: a 2 MB prep file is not a place to look for one private line on every session. */
export const PRIVATE_READER_MAX_CHARS = 12_000;
export const PRIVATE_READER_TIMEOUT_MS = 8_000;
export const PRIVATE_READER_MAX_SENTENCES = 8;
const MAX_TRIES = 2;
const MAX_ENTRIES = 64;

export function privateReaderEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_PRIVATE_FACTS_READER === '1' && env.NATIVELY_PRIVATE_FACTS !== '0';
}

/** Frozen as measured (37 of 40, 0 of 30). A change to the wording is a new measurement. */
export function privateReaderPrompt(notes: string): string {
  return 'Below are notes a job candidate wrote for themselves before an interview. Find every fact about the candidate that the notes say is NOT to be told to the interviewer, recruiter or company: kept private, not shared, hidden, deflected, "for me only", in any wording.\n'
    + 'Reply with JSON only: {"private":["..."]}. Each entry is the sentence that states the fact, copied exactly from the notes. Use an empty list when the notes mark nothing that way.\n'
    + 'These are NOT private facts: rules about how to answer (length, tone, phrases to avoid), things they plan to say or mention, questions to ask, work details that were confidential at an employer, and anything said about other people or teams.\n\n'
    + `Notes:\n${notes}`;
}

/** The sentences of the reply, or null when it cannot be read (which is not the same as "nothing is private"). */
export function parsePrivateReader(reply: string): string[] | null {
  const m = /\{[\s\S]*\}/.exec(String(reply ?? ''));
  if (!m) return null;
  try {
    const list = (JSON.parse(m[0]) as { private?: unknown }).private;
    if (!Array.isArray(list)) return null;
    return list.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, 600)).slice(0, PRIVATE_READER_MAX_SENTENCES);
  } catch {
    return null;
  }
}

export interface PrivateReaderLlm {
  generateQueryRewrite(message: string, opts?: { timeoutMs?: number; maxOutputTokens?: number }): Promise<string>;
}

interface Entry { sentences: string[]; done: boolean; tries: number; running: boolean }

export interface PrivateFactsReader {
  /** What is known now about these notes, and a background read started when nothing is. Never waits, never throws. */
  sentencesFor(notes: readonly string[]): string[];
  /** For tests and the bench: resolves when every read in flight has settled. */
  settled(): Promise<void>;
}

export function createPrivateFactsReader(
  llm: PrivateReaderLlm,
  opts: { env?: Record<string, string | undefined>; log?: (line: string) => void; now?: () => number } = {},
): PrivateFactsReader {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((line: string) => console.log(line));
  const now = opts.now ?? (() => Date.now());
  const cache = new Map<string, Entry>();
  const inflight = new Set<Promise<void>>();

  const read = (key: string, text: string, entry: Entry): void => {
    entry.running = true;
    entry.tries += 1;
    const t0 = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PRIVATE_READER_TIMEOUT_MS + 250); });
    const p = Promise.race([llm.generateQueryRewrite(privateReaderPrompt(text), { timeoutMs: PRIVATE_READER_TIMEOUT_MS, maxOutputTokens: 700 }).then((r) => r, () => null), timeout])
      .then((reply) => {
        const parsed = reply === null ? null : parsePrivateReader(reply);
        if (parsed) { entry.sentences = parsed; entry.done = true; }
        // The text of the notes is never logged, only how many sentences were named.
        log(`[private-reader] ${parsed ? `${parsed.length} named` : reply === null ? 'timeout-or-error' : 'unreadable'} ${now() - t0}ms chars=${text.length} key=${key.slice(0, 8)}`);
      })
      .catch(() => { /* a failed read leaves the phrase list as it is */ })
      .finally(() => { if (timer) clearTimeout(timer); entry.running = false; inflight.delete(p); });
    inflight.add(p);
  };

  return {
    sentencesFor(notes) {
      if (!privateReaderEnabled(env)) return [];
      const out: string[] = [];
      for (const raw of notes) {
        const text = String(raw ?? '').trim();
        if (text.length < 40 || text.length > PRIVATE_READER_MAX_CHARS) continue;
        const key = createHash('sha256').update(text).digest('hex');
        let entry = cache.get(key);
        if (!entry) {
          if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
          entry = { sentences: [], done: false, tries: 0, running: false };
          cache.set(key, entry);
        }
        if (!entry.done && !entry.running && entry.tries < MAX_TRIES) read(key, text, entry);
        out.push(...entry.sentences);
      }
      return out;
    },
    async settled() { while (inflight.size) await Promise.allSettled([...inflight]); },
  };
}

let shared: PrivateFactsReader | null = null;
/** One reader for the process, bound to the app's model helper (IntelligenceEngine). */
export function bindPrivateFactsReader(llm: PrivateReaderLlm): void {
  shared = createPrivateFactsReader(llm);
}
/** What the shared reader knows about these notes now; [] when it is off, unbound or still reading. */
export function privateSentencesFor(notes: readonly string[]): string[] {
  try {
    return shared ? shared.sentencesFor(notes) : [];
  } catch {
    return [];
  }
}
