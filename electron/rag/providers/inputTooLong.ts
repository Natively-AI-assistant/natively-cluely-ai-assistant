// A text over the embedding model's input limit (2026-12-24).
//
// OpenAI (8,192 tokens), Ollama (the model's window, 256 to 8,192) and most
// OpenAI-compatible servers refuse such a text, and the whole batch it came in
// with it. Sent again as it was, it was refused on every retry and on every
// question that needed its file, the file never got its vectors, and five
// refusals in a row moved all files to the on-device model.
//
// The start of a long text still says what it is about, so that is embedded
// instead; its words are searched in full either way. Natively's own server and
// the on-device models shorten it themselves.

/** What is sent of a refused text: within 8,192 tokens in any script, then within 512, then within 256. */
const SHORTER_CHARS = [8_000, 2_000, 800];

/** Ollama and older llama.cpp servers answer 500, so only their words tell this from a failure worth retrying. */
const TOO_LONG_RE = /context (?:length|size)|too (?:long|large)|batch size/i;

export const refusesInput = (status: number, body = ''): boolean =>
  status === 400 || status === 413 || status === 422 || (status === 500 && TOO_LONG_RE.test(body));

/** `send`, and when the texts are refused, `send` with the long ones shortened. */
export async function sendToFit<T>(texts: string[], send: (texts: string[]) => Promise<T>): Promise<T> {
  let refusal: unknown;
  for (const cap of [Infinity, ...SHORTER_CHARS]) {
    if (refusal !== undefined && !texts.some((t) => t.length > cap)) continue;   // would be the same request
    try {
      // Never half of a two-part character at the end.
      return await send(texts.map((t) => (t.length > cap ? t.slice(0, cap).replace(/[\ud800-\udbff]$/, '') : t)));
    } catch (err) {
      const e = err as { status?: number; inputRefused?: boolean } | null;
      if (!e?.inputRefused && !refusesInput(e?.status ?? 0)) throw err;
      refusal ??= err;
    }
  }
  throw refusal;
}
