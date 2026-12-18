// Which kinds of Natively key this install holds right now, for the card that
// says a bought key is in the email (src/lib/keyArrival.mjs). The server keeps
// one key per kind: a pack never lands on a plan's key, nor a plan on a pack's.
// The keys themselves never leave the main process.
import { createHash } from 'node:crypto';
import type { SavedKeyKinds } from '../../src/types/savedKeyKinds';

interface Usage { plan?: string | null; billing_period?: string | null }

/** The card waits for this answer, so a slow server gets this long and no more. */
const ANSWER_WITHIN_MS = 3000;

export async function savedKeyKinds<U extends Usage>(deps: {
  mainKey?: string | null;
  /** The pack key held beside the saved key. */
  packKey?: string | null;
  /** The running free trial keeps a placeholder where the key goes: not a key. */
  isPlaceholderKey(key: string): boolean;
  fetchUsage(key: string): Promise<U>;
  familyOf(usage: U | null): 'pack' | 'subscription' | null;
  premium: boolean;
  answerWithinMs?: number;
}): Promise<SavedKeyKinds> {
  const main = deps.mainKey && !deps.isPlaceholderKey(deps.mainKey) ? deps.mainKey : null;
  const pack = deps.packKey || null;
  let family: 'pack' | 'subscription' | null = null;
  if (main) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), deps.answerWithinMs ?? ANSWER_WITHIN_MS); });
    family = deps.familyOf(await Promise.race([deps.fetchUsage(main).catch(() => null), late]));
    clearTimeout(timer);
  }
  return {
    plan: family === 'subscription',
    pack: family === 'pack' || !!pack,
    premium: deps.premium,
    mark: createHash('sha256').update(`${main ?? ''}|${pack ?? ''}`).digest('hex').slice(0, 12),
  };
}
