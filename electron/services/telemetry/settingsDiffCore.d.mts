export type SettingName = 'ai_route' | 'stt_route' | 'auto_answer' | 'mode' | 'undetectable';
export type SettingChangedBy = 'user' | 'app';

export const SETTINGS: readonly SettingName[];
export const SETTING_VALUES: readonly string[];

export function aiRoute(model: unknown, about?: { local?: boolean }): 'natively' | 'own' | 'local' | 'none';
export function modeValue(mode: unknown): string;
export function settingChange(
  setting: string,
  from: unknown,
  to: unknown,
  by?: unknown,
): { setting: SettingName; from: string; to: string; by: SettingChangedBy } | null;
