// Dev-only, not shipped: "Paid? Your key is in your email." on its own. Needs a page
// with <div id="root"> that loads this file; then trip(90) in the console.
// ?theme=light, ?lang=ru|zh|ja|es|pt, ?pending (Pro not confirmed yet). The key "bad" is refused.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { LanguageProvider } from '../i18n';
import { KeyArrivalPrompt } from '../components/KeyArrivalPrompt';

const q = new URLSearchParams(location.search);
const theme = q.get('theme') === 'light' ? 'light' : 'dark';
document.documentElement.setAttribute('data-theme', theme);
document.body.style.background = theme === 'light' ? '#E9EAF1' : '#0F0F11';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let opened: ((c: { product: string | null }) => void)[] = [];
const calls: string[] = [];
const api: Record<string, unknown> = {
  onCheckoutOpened: (cb: (typeof opened)[number]) => { opened.push(cb); return () => { opened = opened.filter((x) => x !== cb); }; },
  getSavedKeyKinds: async () => ({ plan: false, pack: false, premium: false, mark: '', ...(window as any).saved }),
  getCheckoutGeo: async () => ({ country: q.get('country') || 'GB', noCheckout: ['RU', 'BY', 'UA'] }),
  getMeetingActive: async () => false,
  setNativelyApiKey: async (k: string) => { calls.push('key'); await wait(400); return k.includes('bad') ? { success: false, error: 'This key was not recognised.' } : { success: true, proPending: q.has('pending') }; },
  licenseActivate: async () => { calls.push('licence'); await wait(400); return { success: true }; },
};
(window as any).electronAPI = new Proxy(api, { get: (o, p: string) => (p === 'then' ? undefined : p in o ? o[p] : p.startsWith('on') ? () => () => {} : async () => undefined) });
// Set before the card mounts: it keeps the clock it finds.
const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;
/** Open a checkout, stay away `secs`, come back. */
(window as any).trip = (secs: number, checkout = { product: 'api_pro' }) => {
  opened.forEach((cb) => cb(checkout));
  window.dispatchEvent(new Event('blur'));
  skew += secs * 1000;
  window.dispatchEvent(new Event('focus'));
  return calls;
};
createRoot(document.getElementById('root')!).render(<LanguageProvider><KeyArrivalPrompt /></LanguageProvider>);
