export const IDLE_SUPPRESSION: string;
export function suppressionKeyForArm(streamingId: string | null): string;
export function isAutoScrollSuppressed(suppressedId: string | null): boolean;
export function detectExternalUpwardScroll(input: {
  scrollTop: number;
  lastScrollTop: number;
  maxScroll: number;
  tolerancePx?: number;
  viewportResized?: boolean;
}): boolean;
export function shouldArmFromWheel(input: {
  deltaX: number;
  deltaY: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean;
export function canScrollUp(input: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean;
export function isClampToBottom(input: {
  scrollTop: number;
  lastScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  tolerancePx?: number;
}): boolean;
export const ANSWER_START_TOP_GAP_PX: number;
export function answerStartFollowTarget(input: {
  maxScroll: number;
  anchorTop: number | null;
  gapPx?: number;
}): number;
export function answerStartHoldState(input: {
  holdId: string | null;
  streamingId: string | null;
}): 'none' | 'active' | 'stale';
export function detectExternalDownwardScroll(input: {
  scrollTop: number;
  lastScrollTop: number;
  tolerancePx?: number;
  viewportResized?: boolean;
}): boolean;
