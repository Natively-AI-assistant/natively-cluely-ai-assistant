import type { NoticePayload, NoticeAction } from './noticeSchema.mjs';

export function prepareNotice(
  notice: unknown,
): { ok: true; payload: NoticePayload; images: Record<string, string> } | { ok: false; error: string };

export function countdownMsLeft(to: string, now: number): number;
export function formatCountdown(ms: number): string;

export type NoticeRoute =
  | { kind: 'url'; url: string }
  | { kind: 'settings'; tab: string }
  | { kind: 'update' };
export function noticeActionRoute(action: NoticeAction | unknown): NoticeRoute | null;

export function parseColor(c: string): { r: number; g: number; b: number; a: number } | null;
export function withAlpha(c: string, alpha: number): string;
export function inkOn(fill: string): string;
/** The fill of a `color` side panel in that theme (`color_dark` in dark when given); null for other panels. */
export function panelColor(panel: unknown, theme: 'light' | 'dark'): string | null;

export const SPACING_GAP: Readonly<{ compact: number; normal: number; roomy: number }>;
export function spacingGap(spacing: string): number;

export function noticeIdentity(notice: { campaignId: string; version?: string; images: Record<string, string> } | null | undefined): string;
