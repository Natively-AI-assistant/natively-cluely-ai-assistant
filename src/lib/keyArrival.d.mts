import type { OpenedCheckout } from '../types/openedCheckout';
import type { SavedKeyKinds } from '../types/savedKeyKinds';
export const KEY_ARRIVAL_MIN_AWAY_MS: number;
export function keyIsComing(checkout: OpenedCheckout | null | undefined, before: SavedKeyKinds | null, now: SavedKeyKinds | null): boolean;
export type KeyScene = 'standard' | 'pro' | 'max' | 'ultra' | 'unlimited' | 'pack-light' | 'pack-heavy';
export function keyCardOf(product: string | null | undefined): { scene: KeyScene; name: string | null; night: boolean };
export function askForKey(target?: EventTarget): void;
export function onKeyAsked(heard: () => void, target?: EventTarget): () => void;
export function savePastedKey(
  pasted: string,
  api: {
    setNativelyApiKey?: (key: string) => Promise<{ success: boolean; error?: string; proPending?: boolean }>;
    licenseActivate?: (key: string) => Promise<{ success: boolean; error?: string }>;
  } | null | undefined,
): Promise<{ ok: boolean; proPending: boolean; error: string | null }>;
