export const XMAS_PREF_KEY: 'natively_xmas_theme';
export function xmasSeasonOn(now: Date): boolean;
export function readXmasPref(storage: Pick<Storage, 'getItem'> | null | undefined): boolean;
export function writeXmasPref(storage: Pick<Storage, 'setItem'> | null | undefined, on: boolean): void;
