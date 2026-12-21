import type { PendingScreenshots } from './pendingScreenshots.mjs';

export declare function runActiveWindowShot<T extends { path: string; preview: string }>(deps: {
  capture: () => Promise<T | { error: string } | null | undefined>;
  pending: PendingScreenshots<T>;
  attach: (shot: T) => void;
  failed: (error: string) => void;
}): Promise<'attached' | 'claimed' | 'failed' | 'none'>;
