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
  | { type: 'open_app'; target: 'plans' | 'update' | `settings:${string}` };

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
  | { type: 'eyebrow'; text: string }
  | { type: 'heading'; text: string; size?: 'md' | 'lg' | 'xl' }
  | { type: 'text'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'price'; amount: string; was?: string; period?: string }
  | { type: 'countdown'; to: string; label?: string }
  | { type: 'divider' }
  | { type: 'spacer'; size: 'sm' | 'md' | 'lg' }
  | { type: 'image'; image_id: string; alt: string; height?: 'sm' | 'md' | 'lg' }
  | { type: 'buttons'; items: NoticeButton[] };

export interface NoticeMessage {
  style: NoticeStyle;
  /** a color panel: `color` in the light theme, `color_dark` (when given, else `color`) in the dark one */
  side_panel?: { kind: 'image'; image_id: string } | { kind: 'color'; color: string; color_dark?: string };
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

export function validatePayload(
  payload: unknown,
  opts?: { maxSchema?: number },
): { ok: true; payload: NoticePayload } | { ok: false; error: string };
