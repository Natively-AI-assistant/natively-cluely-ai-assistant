import { useEffect, useState } from 'react';
import { detectWeChatBuyer, resolveWeChatBuyer } from '../lib/wechatCheckout.mjs';

/**
 * Whether to offer the one-time WeChat Pay / Alipay plans (2026-12-16).
 *
 * Time zone and language answer at once (first paint). When they say no, the
 * internet address is asked through the main process (window.electronAPI
 * .getIpCountry, src/lib/ipCountry.mjs) and the link appears if it is in
 * China. It only ever turns on: a slow or failed lookup leaves the plans as
 * they were.
 */
export function useWeChatBuyer(): boolean {
  const [on, setOn] = useState(() => detectWeChatBuyer());
  useEffect(() => {
    if (on) return;
    let live = true;
    void resolveWeChatBuyer(() => window.electronAPI?.getIpCountry?.() ?? null).then((yes) => {
      if (live && yes) setOn(true);
    });
    return () => {
      live = false;
    };
    // Asked once per mount; `on` only ever goes from false to true.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return on;
}
