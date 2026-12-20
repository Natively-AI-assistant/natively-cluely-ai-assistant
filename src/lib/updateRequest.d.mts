export const UPDATE_REQUEST_WINDOW_MS: number;
export const UPDATE_REQUEST_FALLBACK_MS: number;

export interface UpdateRequestLatch {
  request(onNoRelease?: () => void): void;
  available(): boolean;
  noRelease(): void;
}

export function createUpdateRequestLatch(opts?: {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  windowMs?: number;
  fallbackMs?: number;
}): UpdateRequestLatch;
