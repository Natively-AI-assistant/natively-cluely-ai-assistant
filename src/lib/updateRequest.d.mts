export const UPDATE_REQUEST_WINDOW_MS: number;
export const UPDATE_REQUEST_FALLBACK_MS: number;

/** One request for the update card (opaque; pass it back to checkFinished). */
export interface UpdateRequest { readonly at: number }

export interface UpdateRequestLatch {
  request(onNoRelease?: () => void): UpdateRequest;
  /** update-checking: a check started after the request */
  checkStarted(): void;
  /** the request's own checkForUpdates call answered; ok false = it failed */
  checkFinished(req: UpdateRequest, ok: boolean): void;
  /** the host unmounted: the request ends without its fallback */
  cancel(): void;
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
