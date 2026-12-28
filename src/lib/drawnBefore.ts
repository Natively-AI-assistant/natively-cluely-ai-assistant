// What has been drawn before on this computer, so that it need not be drawn unseen
// first (lib/whenDrawn.ts says what the graphics process does the first time).
//
// macOS keeps what was built, for each app: once per computer, and again when the
// app, its Chromium or macOS itself has changed. Windows keeps nothing: every start
// builds it anew, though in pieces of 8 ms where a Mac takes 100 to 200 (2026-12-28).

const SHELF = 'natively_drawn_before';

export interface DrawnBefore {
  has(what: string): boolean;
  /** `whole`: all of it was drawn. If not, it is left at that for this run, and tried again at the next start. */
  add(what: string, whole: boolean): void;
}

interface Options {
  /** This system keeps what was built from one start to the next. */
  keeps: boolean;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** What it was built for: with another stamp nothing on the shelf counts. */
  stamp: Promise<string>;
}

export function drawnBefore({ keeps, storage, stamp }: Options): DrawnBefore {
  const drawn = new Set<string>();
  const whole = new Set<string>();
  let known: string | null = null;
  const save = () => {
    if (!keeps || known === null) return;
    try { storage?.setItem(SHELF, JSON.stringify({ stamp: known, drawn: [...whole] })); } catch { /* full or off: drawn unseen again next time */ }
  };
  if (keeps) {
    stamp.then((s) => {
      known = s;
      try {
        const kept = JSON.parse(storage?.getItem(SHELF) ?? 'null');
        if (kept?.stamp === s && Array.isArray(kept.drawn)) for (const what of kept.drawn) { drawn.add(what); whole.add(what); }
      } catch { /* not ours, or broken */ }
      if (whole.size > 0) save();
    }, () => { /* unknown system: nothing is kept */ });
  }
  return {
    has: (what) => drawn.has(what),
    add: (what, all) => {
      drawn.add(what);
      if (all && !whole.has(what)) { whole.add(what); save(); }
    },
  };
}

type Hints = { getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }> };

/** The app, its Chromium and Electron, and the system: the user agent stops at "Mac OS X 10_15_7" on every Mac. */
export async function systemStamp(nav: { userAgent: string; userAgentData?: Hints } = navigator): Promise<string> {
  const { platformVersion } = await nav.userAgentData?.getHighEntropyValues?.(['platformVersion']) ?? {};
  return platformVersion ? `${nav.userAgent} ${platformVersion}` : nav.userAgent;
}

/** How a card is put on the screen: from a picture the page drew just now, from a kept one, or as its bent outline (or with no genie at all). */
export type CardWay = 'own' | 'kept' | 'outline';

/**
 * Is this card to be drawn unseen before it moves, and under which name is that
 * noted? Each way is drawn with programs of its own, and on a Mac each costs 100 ms
 * or more. On Windows all of it together is little once a picture is there (28 ms at
 * most without a new frame, measured on a laptop), so a click is answered at once.
 */
export function drawUnseenFirst({ mac, label, way, answersClick }: { mac: boolean; label: string; way: CardWay; answersClick: boolean }, drawn: Pick<DrawnBefore, 'has'>): { first: boolean; key: string } {
  const key = mac ? `${label} ${way}` : label;
  return { first: !drawn.has(key) && (mac || way !== 'kept' || !answersClick), key };
}
