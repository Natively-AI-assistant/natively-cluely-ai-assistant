/**
 * A one-label read of the heard question, BEFORE the answer is written (2026-11-30). OFF BY DEFAULT.
 *
 * Why it exists. Whether a question asks for something only the user knows (ownAnswerShape.ts) is decided by the
 * answering model from a conditional in a prompt of twelve thousand tokens, and on unusual wordings it still answers
 * for the user: 6 of 24 on a fresh set in the app ("would you be in the room for those or mostly dialing in?" →
 * "I'd be in the room"). Reading the question ALONE, the same model gets it right: 78 of 78 such questions labelled
 * with their topic and 0 of 54 look-alike and ordinary questions (three earlier question sets, Natively API), and about
 * 1 debatable label in 150 ordinary interview questions. Told in code that the turn is this case (the same line a
 * question form read by `asked` gets), the six missed prompts came back as two options in 24 of 24 replays.
 *
 * Why it is off. It is a second request, and the answer cannot be composed until it returns: measured alone it takes
 * 0.8 to 0.9 s (p90 1.1 s), on every heard question addressed to the candidate in the two job modes. The owner's
 * standing decision for those modes is one pass, nothing added before the first word (claimVerifier.ts), so this ships
 * behind NATIVELY_OWN_ANSWER_PRECHECK=1 for a judged comparison and is theirs to turn on.
 *
 * It never decides against the user's own material: a label whose topic their notes or their own words already
 * speak to is dropped (ownAnswerShape decidedForTurn), and a timeout, an error or an unreadable reply leaves the turn
 * exactly as it is today.
 *
 * String work and one injected call: no platform branches, the same on macOS and Windows.
 */

/** The reply labels, and the topic id (ownAnswerShape OWN_ANSWER_TOPICS) each one stands for. */
export const OWN_PRECHECK_LABELS: Readonly<Record<string, string>> = {
  OTHER_EMPLOYERS: 'other_processes',
  WORK_AUTHORIZATION: 'authorization',
  RELOCATION: 'relocation',
  SCHEDULE: 'schedule',
  PAY: 'pay',
  NOTICE_START: 'notice_start',
};

/** Longer than this and the turn goes ahead undecided. Measured alone: p50 0.8 to 0.9 s, p90 1.1 s, max 1.6 s. */
export const OWN_PRECHECK_TIMEOUT_MS = 1200;
const QUESTION_MAX_CHARS = 600;

export function ownPrecheckEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_OWN_ANSWER_PRECHECK === '1' && env.NATIVELY_OWN_ANSWER_SHAPE !== '0';
}

export function ownPrecheckPrompt(question: string): string {
  const q = String(question ?? '').replace(/\s+/g, ' ').trim().slice(0, QUESTION_MAX_CHARS);
  return 'You label one question an interviewer just asked a job candidate. Reply with JSON only: {"label":"ONE_LABEL"}.\n\n'
    + 'Use NORMAL unless a truthful answer depends on a fact about the candidate\'s own present situation or plans that only they know and that a '
    + 'résumé does not state. Then use the label that fits:\n'
    + 'OTHER_EMPLOYERS: other employers, interviews, offers or a counteroffer\n'
    + 'WORK_AUTHORIZATION: their right to work, a visa or a need for sponsorship\n'
    + 'RELOCATION: whether they would move and where they will live\n'
    + 'SCHEDULE: the days, hours, travel or meetings they can or want to do, time off, or anything else that takes up their time\n'
    + 'PAY: the pay they have, want or would accept\n'
    + 'NOTICE_START: what they owe their current employer and when they could start\n\n'
    + 'NORMAL is everything else: their past work, projects, skills and achievements, why they want the role, their goals, strengths and working '
    + 'style, how to do something, the role, the team, the company, any technical or behavioural question, even when it uses the same words (remote, '
    + 'hybrid, offer, notice, start, base, visa, move).\n\n'
    + `Question: ${q}`;
}

/** The topic id the reply names, 'normal', or null when the reply cannot be read (treated as undecided). */
export function parseOwnPrecheck(reply: string): string | null {
  const text = String(reply ?? '');
  const label = /"label"\s*:\s*"\s*([A-Za-z_]+)\s*"/.exec(text)?.[1] ?? /^\s*([A-Za-z_]+)\s*$/.exec(text)?.[1];
  if (!label) return null;
  const upper = label.toUpperCase();
  if (upper === 'NORMAL') return 'normal';
  return OWN_PRECHECK_LABELS[upper] ?? null;
}

/** The topic id of an only-the-user-knows question, or null: an ordinary question, a timeout, an error, an unreadable reply. */
export type OwnAnswerPrecheck = (question: string) => Promise<string | null>;

interface FastLabelModel { generateQueryRewrite(prompt: string, opts?: { timeoutMs?: number }): Promise<string> }

/**
 * Bound to the app's small fast call (the one the low-confidence query rewrite uses: the user's Fast Response model,
 * then the provider ladder). Undefined when the flag is off or there is no model to ask, so nothing is started.
 * Measured on the Natively API only; other fast models are unmeasured.
 */
export function bindOwnAnswerPrecheck(
  llm: FastLabelModel | null | undefined,
  deps: { env?: Record<string, string | undefined>; log?: (line: string) => void; now?: () => number } = {},
): OwnAnswerPrecheck | undefined {
  if (!ownPrecheckEnabled(deps.env) || !llm || typeof llm.generateQueryRewrite !== 'function') return undefined;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  return async (question: string) => {
    const t0 = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reply = await Promise.race([
        llm.generateQueryRewrite(ownPrecheckPrompt(question), { timeoutMs: OWN_PRECHECK_TIMEOUT_MS }),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), OWN_PRECHECK_TIMEOUT_MS); }),
      ]);
      const read = reply === null ? null : parseOwnPrecheck(reply);
      log(`[own-precheck] ${reply === null ? 'timeout' : read ?? 'unreadable'} ${now() - t0}ms`);
      return read && read !== 'normal' ? read : null;
    } catch (e) {
      log(`[own-precheck] error ${now() - t0}ms ${(e as Error)?.name ?? ''}`);
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
