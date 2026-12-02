export interface OwnKeyRefusedNoticeLike {
  provider: string;
  reason: 'no_credit' | 'invalid';
}
export function ownKeyRefusedCopy(
  notice: OwnKeyRefusedNoticeLike | null | undefined,
  t?: (s: string) => string,
): { title: string; message: string; action: string; tab: 'ai-providers' } | null;
