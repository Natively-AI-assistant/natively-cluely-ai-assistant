export interface ProStandDownNoticeLike {
  modeName: string | null;
  pack: 'ai' | 'stt' | 'both' | null;
  removedResume: boolean;
  removedJd: boolean;
}
export function proStandDownCopy(
  notice: ProStandDownNoticeLike | null | undefined,
  t?: (s: string) => string,
): { title: string; message: string; action: string; tab: 'plans' | 'ai-providers' | 'audio' } | null;
