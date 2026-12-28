import crypto from 'crypto';
import type { GoogleGenAI } from '@google/genai';

/**
 * Paid caches of system prompts at Google (`caches.create`), for the prompts that are worth one.
 *
 * What Google does by itself (docs read 2026-12-29): a request that begins like an earlier
 * one (from 4,096 tokens on Gemini 3 and 4, from 2,048 on 2.5) pays a tenth for that part,
 * at no charge and with no promise. A cache made here is a promise, and is paid for: the
 * prompt once at full price, and storage, for an hour as much as sending it 1.33 times
 * (Flash) or 2.25 times (3.1 Pro). So:
 *   - a prompt gets one when it comes back within a quarter of an hour, not at first sight.
 *     4 of 7 made in a recorded session of 20 questions were never read;
 *   - it is kept for a quarter of an hour, and longer only while it is in use;
 *   - Gemini 4 has none, and shorter prompts are refused: neither is asked for.
 * The two recorded sessions cost 25 to 35 % less than with a cache for every prompt.
 *
 * No question ever waits for any of this: making and extending happen beside it, and it is
 * sent with the prompt itself until the cache is there. When the server no longer knows a
 * name, the caller drops it with `invalidate(name)` and sends the prompt.
 */

interface Entry {
  /** e.g. "cachedContents/abc123"; null: only seen, or being made. */
  name: string | null;
  /** When the name stops being used. */
  until: number;
  /** From when on the next use asks for more time; Infinity while that is asked for, and after it failed. */
  extendAt: number;
  /** The last question with this prompt. */
  seenAt: number;
  /** Not before this moment is a cache asked for (it is being made, or was refused). */
  makeAt: number;
}

const KEPT_MS = 15 * 60_000;
/** The server counts from its own moment of making it: a name is not used in its last seconds. */
const MARGIN_MS = 30_000;
/** With less than this left, a use asks for the full time again. */
const EXTEND_BELOW_MS = 5 * 60_000;
const REFUSED_MS = 5 * 60_000;
const TTL = `${KEPT_MS / 1000}s`;

/** Characters below which a prompt may have fewer tokens than the model keeps (4.5 to a token); Infinity: no paid caches. */
function minimumChars(model: string): number {
  if (/^gemini-3(?:\.\d+)?(?:-|$)/.test(model)) return 4096 * 4.5;
  if (/^gemini-2\.5(?:-|$)/.test(model)) return 2048 * 4.5;
  return Infinity;
}

export class GeminiPromptCache {
  private entries = new Map<string, Entry>();

  /**
   * The name of a live cache for this prompt, at once, or null: then the caller sends the
   * prompt itself. Whatever has to be made or extended is started beside the question.
   */
  getCachedOrWarmInBackground(client: GoogleGenAI, model: string, systemPrompt: string): string | null {
    if (!systemPrompt || systemPrompt.length < minimumChars(model)) return null;

    const key = crypto.createHash('sha1').update(model).update('\0').update(systemPrompt).digest('hex');
    const now = Date.now();
    const entry = this.entries.get(key);
    if (!entry || now - entry.seenAt >= KEPT_MS) {
      this.forgetUnused(now);
      this.entries.set(key, { name: null, until: 0, extendAt: Infinity, seenAt: now, makeAt: 0 });
      return null;
    }
    entry.seenAt = now;
    if (entry.name && now < entry.until) {
      if (now >= entry.extendAt) void this.extend(client, entry);
      return entry.name;
    }
    if (now >= entry.makeAt) void this.make(client, model, systemPrompt, entry);
    return null;
  }

  /** Drops a name the server no longer knows. */
  invalidate(name: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.name === name) this.entries.delete(key);
    }
  }

  /** Drops every name: they belong to the key (project) that made them. */
  clear(): void {
    this.entries.clear();
  }

  /** How many prompts are remembered. */
  size(): number {
    return this.entries.size;
  }

  private forgetUnused(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.seenAt >= KEPT_MS) this.entries.delete(key);
    }
  }

  private lasts(entry: Entry): void {
    entry.until = Date.now() + KEPT_MS - MARGIN_MS;
    entry.extendAt = Date.now() + KEPT_MS - EXTEND_BELOW_MS;
  }

  private async make(client: GoogleGenAI, model: string, systemPrompt: string, entry: Entry): Promise<void> {
    entry.name = null;
    entry.makeAt = Infinity;
    try {
      const response = await client.caches.create({
        model,
        config: {
          // Google wants a non-empty body beside the prompt: one character.
          contents: [{ role: 'user', parts: [{ text: '_' }] }],
          systemInstruction: { parts: [{ text: systemPrompt }] },
          ttl: TTL,
          displayName: 'natively-sys',
        },
      });
      if (!response?.name) throw new Error('no name in the answer');
      entry.name = response.name;
      entry.makeAt = 0;
      this.lasts(entry);
      console.log(`[GeminiPromptCache] created ${entry.name} for model=${model} (${systemPrompt.length} chars)`);
    } catch (err: any) {
      entry.makeAt = Date.now() + REFUSED_MS;
      console.warn(`[GeminiPromptCache] caches.create failed for model=${model}: ${err?.message || err}. The prompt is sent with each question.`);
    }
  }

  private async extend(client: GoogleGenAI, entry: Entry): Promise<void> {
    const name = entry.name!;
    entry.extendAt = Infinity;
    try {
      await client.caches.update({ name, config: { ttl: TTL } });
      this.lasts(entry);
    } catch (err: any) {
      // It is used until its end, and made again if the prompt still comes back then.
      console.warn(`[GeminiPromptCache] ${name} could not be extended: ${err?.message || err}`);
    }
  }
}
