export const RENDERER_SCHEMA_VERSION: 1;
export const SETTINGS_TAB_IDS: readonly string[];

export interface Palette {
  background: string;
  text: string;
  muted: string;
  accent: string;
}
export interface NoticeStyle {
  light: Palette;
  dark: Palette;
  align: 'left' | 'center';
  spacing: 'compact' | 'normal' | 'roomy';
}
export const DEFAULT_STYLE: Readonly<NoticeStyle & { align: 'left'; spacing: 'normal' }>;

export type NoticeAction =
  | { type: 'open_url'; url: string }
  | { type: 'open_app'; target: 'plans' | 'update' | `settings:${string}` }
  /** closes the card and records it as closed, like the X */
  | { type: 'dismiss' };

/** Text size of a block; absent = 'md', today's look. */
export type NoticeTextSize = 'sm' | 'md' | 'lg';

export interface NoticeButton {
  id: string;
  label: string;
  style: 'primary' | 'secondary' | 'plain';
  retires: boolean;
  action: NoticeAction;
}

export interface NoticeImageRef {
  id: string;
  url: string;
  sha256: string;
}

export type NoticeBlock =
  /** plain small line by default, as on the other toasters; caps = spaced capitals */
  | { type: 'eyebrow'; text: string; size?: NoticeTextSize; caps?: true }
  /** weight defaults to 'light', as on the other toasters */
  | { type: 'heading'; text: string; size?: 'md' | 'lg' | 'xl'; weight?: 'light' | 'bold' }
  | { type: 'text'; text: string; size?: NoticeTextSize }
  | { type: 'list'; items: string[]; size?: NoticeTextSize }
  | { type: 'price'; amount: string; was?: string; period?: string; size?: NoticeTextSize }
  /** the label is plain by default, like the eyebrow; caps = spaced capitals */
  | { type: 'countdown'; to: string; label?: string; size?: NoticeTextSize; caps?: true }
  | { type: 'divider' }
  | { type: 'spacer'; size: 'sm' | 'md' | 'lg' }
  | { type: 'image'; image_id: string; alt: string; height?: 'sm' | 'md' | 'lg' }
  | { type: 'buttons'; items: NoticeButton[] };

export interface NoticeMessage {
  style: NoticeStyle;
  /** a color panel: `color` in the light theme, `color_dark` (when given, else `color`) in the dark one */
  /** position: absent = right */
  side_panel?: ({ kind: 'image'; image_id: string } | { kind: 'color'; color: string; color_dark?: string }) & { position?: 'left' };
  blocks: NoticeBlock[];
}

export interface NoticePayload {
  campaign_id: string;
  schema_version: number;
  issued_at: string;
  starts_at: string;
  ends_at: string;
  trigger: 'launcher_shown';
  priority: number;
  max_shows: number;
  gap_hours: number;
  test_install_ids?: string[];
  images: NoticeImageRef[];
  message: NoticeMessage;
}

export const PALETTE_LIMITS: Readonly<{
  lightBackgroundMin: number;
  darkBackgroundMax: number;
  text: number;
  muted: number;
  accent: number;
}>;

export function paletteProblem(
  palette: { background: string; text: string; muted: string; accent: string },
  mode: 'light' | 'dark',
): { key: 'background' | 'text' | 'muted' | 'accent'; reason: string } | null;

export function validatePayload(
  payload: unknown,
  opts?: { maxSchema?: number; strictStyle?: boolean },
): { ok: true; payload: NoticePayload } | { ok: false; error: string };
