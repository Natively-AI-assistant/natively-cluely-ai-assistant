import { isMac } from '../utils/platformUtils';
import { drawnBefore, systemStamp } from './drawnBefore';

/** What this window has drawn before on this computer. One for all: they share one shelf. */
export const drawnHere = drawnBefore({ keeps: isMac, storage: localStorage, stamp: systemStamp() });
