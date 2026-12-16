export const MAINLAND_CHINA_TIME_ZONES: ReadonlyArray<string>;
export const WECHAT_OVERRIDE_KEY: string;
export function looksLikeMainlandChina(env?: {
  timeZone?: string | null;
  languages?: ReadonlyArray<string> | null;
  override?: string | null;
  ipCountry?: string | null;
}): boolean;
export function detectWeChatBuyer(): boolean;
export function readWeChatOverride(): string | null;
export function resolveWeChatBuyer(
  getIpCountry: () => Promise<string | null | undefined> | string | null | undefined,
): Promise<boolean>;
export function oneTimeLinkLabel(span: 'month' | 'year'): string;
