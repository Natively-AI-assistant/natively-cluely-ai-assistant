// electron/audio/whisper/cohere/tokenizer.ts
//
// The two things the engine needs from the export's tokenizer.json: the
// decoder prompt's token ids, and token ids back to text. Text is never
// encoded (the model takes no free-form prompt), so the BPE merges are unused.
//
// Decoding follows the file's own decoder chain: "▁" becomes a space, byte
// fallback tokens (<0xNN>) are joined into UTF-8, and one leading space is
// dropped. Every added token in this vocabulary is a special token
// (<|startoftranscript|>, <|en|>, <|endoftext|>, ...) and is left out.
//
// Pure module: fs only, safe in the worker thread and testable under plain node.

import fs from 'fs';

const WORD_BOUNDARY = '▁'; // "▁"
const BYTE_TOKEN = /^<0x([0-9A-Fa-f]{2})>$/;

export type CohereTranscriptMode = 'verbatim' | 'clean';

interface TokenizerJson {
  model?: { vocab?: Record<string, number> };
  added_tokens?: Array<{ id: number; content: string; special?: boolean }>;
}

export class CohereTokenizer {
  private readonly idToToken: string[] = [];
  private readonly tokenToId = new Map<string, number>();
  private readonly specialIds = new Set<number>();
  public readonly eosId: number;
  public readonly vocabSize: number;

  constructor(json: TokenizerJson) {
    const vocab = json?.model?.vocab;
    if (!vocab || typeof vocab !== 'object') throw new Error('Cohere tokenizer: tokenizer.json has no model.vocab');
    for (const [token, id] of Object.entries(vocab)) {
      this.idToToken[id] = token;
      this.tokenToId.set(token, id);
    }
    for (const added of json.added_tokens ?? []) {
      this.idToToken[added.id] = added.content;
      this.tokenToId.set(added.content, added.id);
      if (added.special) this.specialIds.add(added.id);
    }
    this.vocabSize = this.idToToken.length;
    this.eosId = this.requireId('<|endoftext|>');
  }

  public static fromFile(tokenizerJsonPath: string): CohereTokenizer {
    return new CohereTokenizer(JSON.parse(fs.readFileSync(tokenizerJsonPath, 'utf8')));
  }

  private requireId(token: string): number {
    const id = this.tokenToId.get(token);
    if (id === undefined) throw new Error(`Cohere tokenizer: no token ${token}`);
    return id;
  }

  /**
   * The decoder prompt, processor_config.json's `prompt_template`:
   *   ▁ <|startofcontext|> <|startoftranscript|> <|pnc|> <|{mode}|> <|{language}|>
   * `language` null is the model's own detection (`<|unklang|>`).
   */
  public promptIds(language: string | null, mode: CohereTranscriptMode = 'verbatim'): number[] {
    return [
      WORD_BOUNDARY,
      '<|startofcontext|>',
      '<|startoftranscript|>',
      '<|pnc|>',
      `<|${mode}|>`,
      `<|${language ?? 'unklang'}|>`,
    ].map((token) => this.requireId(token));
  }

  public decode(ids: ArrayLike<number>): string {
    const bytes: number[] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (this.specialIds.has(id)) continue;
      const token = this.idToToken[id];
      if (token === undefined) continue;
      const byte = BYTE_TOKEN.exec(token);
      if (byte) {
        bytes.push(parseInt(byte[1], 16));
        continue;
      }
      const piece = Buffer.from(token.split(WORD_BOUNDARY).join(' '), 'utf8');
      for (let b = 0; b < piece.length; b++) bytes.push(piece[b]);
    }
    return Buffer.from(bytes).toString('utf8').replace(/^ /, '');
  }
}
