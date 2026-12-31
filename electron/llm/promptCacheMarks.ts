/**
 * Where a prompt is cut so that a provider can keep the part that comes back.
 *
 * A provider reads a prompt again at a tenth of the price or less, but only from its first
 * character up to a mark, and only when every character before the mark is the same. The
 * system prompt changes in two places: `<active_action` (which button was pressed) and
 * `# Grounding` (what this question may be answered from). With one mark at its end, each of
 * the two wrote the whole prompt to the cache again, at 1.25 times the price.
 *
 * Nothing here changes a word: the pieces joined are the text that came in.
 */

const SYSTEM_CUTS = ['<active_action', '\n# Grounding'];

/** Where the part of a user message begins that is new with every question. */
const CONVERSATION = /<evidence source_type="MEETING_TRANSCRIPT"|\n# Conversation so far/;

/**
 * Documents sent whole are the same text at every question; picked passages are not. Below
 * this many characters it is passages, or too little to be worth the price of keeping it.
 */
const WHOLE_DOCUMENTS_MIN_CHARS = 20_000;

/** The system prompt in pieces; each but a too short last one is worth a mark at its end. */
export function systemCachePieces(system: string, minChars: number): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const cut of SYSTEM_CUTS) {
    const at = system.indexOf(cut);
    // The provider counts from the first character of the prompt, not from the last mark.
    if (at <= from || at < minChars) continue;
    pieces.push(system.slice(from, at));
    from = at;
  }
  pieces.push(system.slice(from));
  return pieces;
}

/** How many characters of a user message are documents sent whole; 0 when none are. */
export function wholeDocumentsEnd(user: string): number {
  if (user.length < WHOLE_DOCUMENTS_MIN_CHARS || !user.includes('<evidence source_type="REFERENCE_FILE"')) return 0;
  const at = user.search(CONVERSATION);
  return at >= WHOLE_DOCUMENTS_MIN_CHARS ? at : 0;
}

/**
 * GPT-5.6 and later charge 1.25 times the price for what they keep, and without a mark they
 * keep the whole message, which never comes back. Earlier models charge nothing for it and
 * refuse the fields.
 */
export function takesOpenAiCacheMarks(model: string): boolean {
  const version = /^gpt-(\d+)(?:\.(\d+))?(?=-|$)/.exec(model.toLowerCase());
  if (!version) return false;
  const major = Number(version[1]);
  return major > 5 || (major === 5 && Number(version[2] ?? 0) >= 6);
}

/** What the questions of a mode have in common: OpenAI looks for a kept prompt by a key made of it. */
export function openAiCacheScope(system: string): string {
  const at = system.indexOf(SYSTEM_CUTS[0]);
  return at > 0 ? system.slice(0, at) : system;
}

/** OpenAI keeps nothing below 1,024 tokens. */
const OPENAI_MIN_CHARS = 1024 * 4;

type OpenAiPart = { type: string; text?: string; prompt_cache_breakpoint?: { mode: 'explicit' } };
type OpenAiRequest = { model: string; messages: Array<{ role: string; content: unknown }> };

/** The same request with marks, or the request itself when there is nothing to mark. */
export function withOpenAiCacheMarks<T extends OpenAiRequest>(request: T): T {
  const mark = { mode: 'explicit' as const };
  const messages = request.messages.map((message) => {
    if (message.role === 'system' && typeof message.content === 'string' && message.content.length >= OPENAI_MIN_CHARS) {
      return { ...message, content: systemCachePieces(message.content, OPENAI_MIN_CHARS).map((text): OpenAiPart => ({ type: 'text', text, prompt_cache_breakpoint: mark })) };
    }
    if (message.role !== 'user') return message;
    const parts: OpenAiPart[] = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : (message.content as OpenAiPart[]);
    const text = parts[0]?.type === 'text' ? parts[0].text ?? '' : '';
    const end = wholeDocumentsEnd(text);
    if (!end) return message;
    return { ...message, content: [{ type: 'text', text: text.slice(0, end), prompt_cache_breakpoint: mark }, { type: 'text', text: text.slice(end) }, ...parts.slice(1)] };
  });
  return { ...request, messages, prompt_cache_options: mark } as T;
}

/** A server that does not know the fields says so by name. */
export function refusesOpenAiCacheMarks(error: unknown): boolean {
  const e = error as { status?: number; message?: string } | null;
  return e?.status === 400 && /prompt_cache_(?:options|breakpoint)/.test(String(e.message ?? ''));
}
