export const RENDERER_WINDOWS: readonly string[];
export const RENDERER_WINDOW_VALUES: readonly string[];
export const RENDERER_GONE_REASONS: readonly string[];

export function rendererWindowName(url: unknown): string;
export function isCrashReason(reason: unknown): boolean;
/** How far a page had come when its process ended. */
export interface PageLife { lived_sec?: number; loaded?: boolean; run_sec?: number }
export function rendererGoneProps(window: string, details: unknown, life?: PageLife): Record<string, unknown>;
export function offEveryDisplay(bounds: unknown, displays: unknown, min?: number): boolean;

export interface DisplaySnapshot { count: number; primaryScale: number }

export interface WindowSignals {
  primeOverlayVisibility(shown: boolean): void;
  overlayVisibility(shown: boolean): void;
  clickThrough(on: boolean): void;
  unresponsive(window: string): void;
  responsive(window: string): void;
  rendererReset(window: string): void;
  rendererGone(window: string, details: unknown, life?: PageLife): void;
  primeDisplays(): void;
  displaysChanged(): void;
  overlayPlacement(offscreen: boolean): void;
  dispose(): void;
}

export function createWindowSignals(deps: {
  emit: (name: string, properties: Record<string, unknown>) => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  readDisplays?: () => DisplaySnapshot | null;
  afterDisplays?: () => void;
  displayGroupMs?: number;
  offscreenCap?: number;
  signalCap?: number;
}): WindowSignals;

export function acceleratorToSend(accelerator: unknown): string | undefined;
export function caughtBy(platform: string, about?: { guardEnabled?: boolean; inGuardTable?: boolean }): 'windows_guard' | 'nothing' | 'unknown';

export interface ShortcutFacts { guardEnabled?: boolean; inGuardTable?: boolean }
export interface ShortcutReporter {
  beginPass(): void;
  verdict(action: string, accelerator: string, ok: boolean, about?: ShortcutFacts | (() => ShortcutFacts)): void;
  endPass(): void;
}
export function createShortcutReporter(deps: {
  emit: (name: string, properties: Record<string, unknown>) => void;
  platform: string;
  cap?: number;
}): ShortcutReporter;
