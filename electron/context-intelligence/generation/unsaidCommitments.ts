/**
 * The app's own earlier suggestion is not something that happened (2026-12-20).
 *
 * A support call. Asked "Is it too late to make a claim?", the app suggested "... I'll log the claim now while I trace
 * where the parcel is." The user said something else aloud: "No, you have thirty days from sending, so until Wednesday
 * the thirty first of March." Three questions later the answer read "your claim is already open for the rug", and after
 * that "I've noted the value you gave me on the claim". Replayed on that recording the claim was stated as under way
 * in most answers; with the unsaid sentence cut from the history, in none.
 *
 * So the history the model is given no longer carries a first-person step that changes a record ("I'll log ...",
 * "let me open ...", "I've just sent ...") from a suggestion the user answered aloud in other words. "I'll check and
 * come back to you" stays. Only such a sentence goes, and only when
 *   - the suggestion answered a question heard in the meeting,
 *   - the user has spoken since that question, and
 *   - nothing the user said aloud holds the step's verb or one that says the same ("file" for "log").
 * The figures and facts of the suggestion stay, so "that one" and "the second one" still resolve. Nothing shown to the
 * user changes: this is the history inside the next prompt. Text only, the same on macOS and Windows.
 * NATIVELY_UNSAID_COMMITMENTS=0 turns it off.
 */

const BLOCK_START_RE = /^(?:Question heard in the meeting:|Assistant:|User:|\[[^\]\n]{1,40}\]:)/;
const HEARD_RE = /^Question heard in the meeting:[ \t]*(.*)$/;
const SPEECH_RE = /^\[(ME|INTERVIEWER)\]:[ \t]*(.*)$/;

/** "I'll log", "I will check", "I'm going to send", "let me open", "I've just opened", "I'm opening ... now". */
const STEP_RE = /(?<![\p{L}'’])(?:I(?:['’]ll| will| shall|['’]m going to| am going to)\s+(?:(?:just|also|then|now|still|gladly|happily|personally)\s+)*(?:\*\*)?(\p{L}+)|let me\s+(?:(?:just|also|quickly)\s+)*(?:\*\*)?(\p{L}+)|I(?:['’]ve| have)\s+(?:just|already|now|also)\s+(?:\*\*)?(\p{L}+(?:ed|en|ged|nt))\b|I(?:['’]m| am)\s+(?:now\s+|just\s+|already\s+|still\s+)?(?:\*\*)?(\p{L}+ing)\b(?=[^.!?]*\b(?:now|right away|as we speak|at the moment)\b))/iu;
/**
 * Steps that change a record or set something going: the ones a later answer would report as done. "I'll check and
 * come back to you" is left alone: it promises an answer, a later "I'm still checking" harms nobody, and it is what
 * users usually do say in their own words. A verb missing here leaves the history as it was.
 */
const DOING = new Set(['log', 'open', 'file', 'register', 'book', 'rebook', 'send', 'resend', 'email', 'ship', 'dispatch', 'order', 'reorder', 'cancel', 'update', 'apply', 'issue', 'reissue', 'process',
  'refund', 'credit', 'charge', 'bill', 'invoice', 'create', 'schedule', 'reschedule', 'reserve', 'escalate', 'submit', 'arrange', 'transfer', 'waive', 'extend', 'upgrade', 'downgrade', 'activate',
  'deactivate', 'close', 'reopen', 'record', 'trace', 'block', 'unblock', 'reset', 'replace', 'renew', 'enrol', 'enroll', 'approve', 'authorise', 'authorize', 'assign', 'forward', 'attach', 'upload',
  'delete', 'remove', 'lodge', 'amend',
  'opened', 'logged', 'filed', 'registered', 'booked', 'sent', 'ordered', 'cancelled', 'canceled', 'updated', 'applied', 'issued', 'processed', 'refunded', 'credited', 'created', 'scheduled', 'reserved',
  'escalated', 'submitted', 'arranged', 'transferred', 'waived', 'extended', 'upgraded', 'activated', 'closed', 'recorded', 'blocked', 'reset', 'replaced', 'renewed',
  'approved', 'assigned', 'forwarded', 'attached', 'amended',
  'logging', 'opening', 'filing', 'registering', 'booking', 'sending', 'ordering', 'cancelling', 'canceling', 'updating', 'applying', 'issuing', 'processing', 'refunding', 'creating', 'scheduling', 'reserving',
  'escalating', 'submitting', 'arranging', 'transferring', 'tracing', 'recording']);
const STOP = new Set(['that', 'this', 'with', 'from', 'have', 'will', 'your', 'you', 'the', 'and', 'for', 'now', 'then', 'them', 'they', 'what', 'when', 'where', 'while', 'which', 'would', 'could', 'should', 'there', 'here', 'about', 'into', 'than', 'been', 'were', 'just', 'also', 'back', 'once', 'right', 'away', 'today', 'before', 'after', 'still', 'rather', 'guess', 'side', 'mine', 'ours', 'team', 'like', 'want', 'need', 'make', 'sure', 'know', 'tell', 'come', 'take', 'give', 'going', 'does', 'doing', 'done', 'only', 'more', 'most', 'some', 'such', 'very', 'much', 'many', 'each', 'both', 'over', 'under', 'again', 'how', 'long', 'thing', 'things', 'something', 'anything', 'everything', 'straight']);

const stem = (w: string): string => w.toLowerCase().replace(/(?:ing|ed|es|s)$/u, '').replace(/(.)\1$/u, '$1').replace(/e$/u, '');
const wordsOf = (text: string): string[] => (text.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((w) => !STOP.has(w)).map(stem);
const norm = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A first-person step in the sentence: its verb and where its clause starts. Null when there is none. */
export function stepIn(sentence: string): { verb: string; at: number } | null {
  const m = STEP_RE.exec(sentence);
  if (!m) return null;
  const verb = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').toLowerCase();
  if (!DOING.has(verb)) return null;
  const head = sentence.slice(0, m.index);
  // "I keep a map of values I've already added": the done form counts only where it opens a clause.
  if ((m[3] || m[4]) && !/(?:^|[,;:]\s+|(?<![\p{L}])(?:and|so|but|then)\s+)(?:\*\*)?$/iu.test(head)) return null;
  // "If you like, I'll ...", "Give me the order number and I'll ...", "Shall I ...?": offers, nothing is under way.
  if (/\?\s*(?:\*\*)?\s*$/.test(sentence) || /(?<![\p{L}])(?:if|once|when|whenever|unless|until|after|as soon as|give me|tell me|send me|let me know|say the word)(?![\p{L}])/iu.test(head)) return null;
  // "I'll log it with the battery fault if it falls below that": a promise for a case that has not come up.
  if (/(?<![\p{L}])if(?![\p{L}])/iu.test(sentence.slice(m.index))) return null;
  // The clause starts at the joining word before the step: ", so I'll ...", " and I'll ...".
  const join = /(?:[,;:]\s*)?(?:(?<![\p{L}])(?:and|so|but|then|which is why|while)\s+)?(?:\*\*)?$/iu.exec(head);
  return { verb, at: m.index - (join ? join[0].length : 0) };
}

/** The verb of a first-person step in the sentence, or null. */
export function stepVerb(sentence: string): string | null {
  return stepIn(sentence)?.verb ?? null;
}

/** Verbs that say the same step: the user who said "I will file it now" did say the suggested "I'll log the claim". */
const SAME_STEP: string[][] = [
  ['log', 'open', 'file', 'raise', 'register', 'lodge', 'submit', 'record', 'create', 'process', 'reopen'],
  ['send', 'resend', 'email', 'forward', 'ship', 'dispatch', 'issue', 'reissue', 'attach', 'upload'],
  ['book', 'rebook', 'schedule', 'reschedule', 'reserve', 'arrange', 'order', 'reorder'],
  ['escalate', 'assign', 'transfer'],
  ['refund', 'credit', 'waive'],
  ['trace', 'track'],
  ['update', 'amend', 'apply', 'extend', 'upgrade', 'downgrade', 'renew'],
  ['cancel', 'close', 'block', 'deactivate', 'delete', 'remove'],
].map((g) => g.map((w) => stem(w)));
const BASE_FORM: Record<string, string> = { sent: 'send', written: 'write', paid: 'pay' };

/**
 * The user said the step aloud: their own speech holds its verb, or one that says the same. A shared topic word
 * ("claim", "parcel") is not enough: every line of a call about a claim has it.
 */
function saidAloud(verb: string, own: Set<string>): boolean {
  const v = stem(BASE_FORM[verb] ?? verb);
  if (own.has(v)) return true;
  return SAME_STEP.some((g) => g.includes(v) && g.some((w) => own.has(w)));
}

/** One suggestion with the unsaid steps cut. `null` when nothing was cut. */
function cutSteps(text: string, own: Set<string>): string | null {
  const parts = text.split(/(?<=[.!?](?:\*\*)?)[ \t]+(?=(?:\*\*)?[\p{Lu}"“'])/u);
  let cut = 0;
  const kept: string[] = [];
  for (const p of parts) {
    const step = stepIn(p);
    if (!step || saidAloud(step.verb, own)) { kept.push(p); continue; }
    cut += 1;
    // What stood before the step stays when it is a statement of its own: "Sizing is 58% of returns, so I'll ...".
    const head = p.slice(0, step.at).replace(/[\s,;:]+$/, '');
    if (head.split(/\s+/).length >= 4 && (head.split('**').length % 2) === 1) kept.push(/[.!?]$/.test(head) ? head : `${head}.`);
  }
  if (!cut || kept.length === 0) return null;
  return kept.join(' ');
}

/** The conversation text with the unsaid first-person steps of answered suggestions cut. */
export function withoutUnsaidCommitments(conversation: string | undefined): string | undefined {
  if (!conversation || process.env.NATIVELY_UNSAID_COMMITMENTS === '0') return conversation;
  if (!/^Assistant:/m.test(conversation) || !/^\[ME\]:/m.test(conversation)) return conversation;
  const lines = conversation.split('\n');
  const speech: Array<{ who: string; text: string }> = [];
  for (const line of lines) { const m = SPEECH_RE.exec(line); if (m) speech.push({ who: m[1], text: m[2] }); }
  const own = new Set(speech.filter((s) => s.who === 'ME').flatMap((s) => wordsOf(s.text)));
  /** The user has spoken since this question was put. A question no longer among the recent lines was answered long ago. */
  const answered = (question: string): boolean => {
    const q = norm(question);
    if (!q) return false;
    let at = -1;
    speech.forEach((s, i) => { if (s.who !== 'ME' && (norm(s.text) === q || (q.length >= 12 && norm(s.text).endsWith(q)))) at = i; });
    if (at < 0) return true;
    return speech.slice(at + 1).some((s) => s.who === 'ME');
  };
  let changed = false;
  let heard: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const h = HEARD_RE.exec(lines[i]);
    if (h) { heard = h[1]; continue; }
    if (!lines[i].startsWith('Assistant:')) { if (BLOCK_START_RE.test(lines[i])) heard = null; continue; }
    if (heard === null || !answered(heard)) { heard = null; continue; }
    heard = null;
    // The suggestion runs to the next block; a "[[GIST]]" line and blank lines inside it stay as they are.
    for (let j = i; j < lines.length && (j === i || !BLOCK_START_RE.test(lines[j])); j += 1) {
      const head = j === i ? 'Assistant:' : '';
      const body = lines[j].slice(head.length);
      if (!body.trim() || /^\s*\[\[GIST\]\]/.test(body)) continue;
      const cut = cutSteps(body.trim(), own);
      if (cut === null) continue;
      lines[j] = `${head}${head ? ' ' : ''}${cut}`;
      changed = true;
    }
  }
  return changed ? lines.join('\n') : conversation;
}
