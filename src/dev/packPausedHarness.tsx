// Dev-only, not shipped: the Profile Intelligence and Modes paywalls for a Pro
// pack whose Pro is paused (2026-12-08), on the real components, at the manager
// panel's size. electronAPI is a stand-in: license:get-details answers a paused
// pack, license:resume-pack-pro succeeds (or fails with ?fail) after a beat.
//   ?panel=pi|modes   ?theme=dark|light   ?cause=fast|model|stt|model,stt   ?fail   ?plain (not paused)
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { ProfileIntelligenceSettings } from '../components/ProfileIntelligenceSettings';
import ModesSettings from '../components/settings/ModesSettings';

const q = new URLSearchParams(location.search);
const theme = q.get('theme') === 'light' ? 'light' : 'dark';
const panel = q.get('panel') === 'modes' ? 'modes' : 'pi';
const causes = new Set((q.get('cause') ?? 'fast').split(','));
const by = { model: causes.has('model'), fast: causes.has('fast'), stt: causes.has('stt') };
const plain = q.has('plain');
document.documentElement.setAttribute('data-theme', theme);
document.documentElement.style.background = document.body.style.background = theme === 'light' ? '#d9d9de' : '#0a0a0a';

let premium = false;
const listeners = new Set<(d: { isPremium: boolean }) => void>();
const known: Record<string, unknown> = {
  licenseGetDetails: async () => premium || plain
    ? { isPremium: premium, plan: premium ? 'pack_heavy' : '' }
    : { isPremium: false, plan: 'pack_heavy', provider: 'natively_api', packProPaused: by.stt && (by.model || by.fast) ? 'both' : by.stt ? 'stt' : 'ai', packProPausedBy: by },
  licenseResumePackPro: async () => {
    await new Promise((r) => setTimeout(r, 1200));
    if (q.has('fail')) return { success: false, isPremium: false, packProPaused: 'ai', packProPausedBy: by };
    premium = true;
    listeners.forEach((l) => l({ isPremium: true }));
    return { success: true, isPremium: true, packProPaused: null, packProPausedBy: null };
  },
  onLicenseStatusChanged: (cb: (d: { isPremium: boolean }) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
  profileGetStatus: async () => ({ hasProfile: false, profileMode: false }),
  profileGetProfile: async () => null,
  getThemeMode: async () => ({ mode: theme, resolved: theme }),
  getResolvedTheme: async () => theme,
};
// Anything else: a quiet async no-op, or an unsubscribe for on* listeners.
(window as any).electronAPI = new Proxy(known, {
  get: (t, k: string) => (k in t ? t[k] : k.startsWith('on') ? () => () => {} : async () => undefined),
});

class Boundary extends React.Component<{ children: React.ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { err: String((e as Error)?.stack ?? e) }; }
  render() { return this.state.err ? <pre id="harness-error" style={{ color: 'red', whiteSpace: 'pre-wrap', fontSize: 11 }}>{this.state.err}</pre> : this.props.children; }
}

function Modes() {
  const [isPremium, setIsPremium] = React.useState(false);
  React.useEffect(() => (window as any).electronAPI.onLicenseStatusChanged((d: { isPremium: boolean }) => setIsPremium(d.isPremium)), []);
  return <ModesSettings onClose={() => {}} isPremium={isPremium} isLoaded onOpenNativelyAPI={() => {}} />;
}

createRoot(document.getElementById('harness-root')!).render(
  <div style={{ padding: 40 }}>
    <div id="panel" style={{ width: 820, height: 620, borderRadius: 24, overflow: 'hidden', boxShadow: '0 30px 80px -20px rgba(0,0,0,0.6)' }}>
      <Boundary>{panel === 'modes' ? <Modes /> : <ProfileIntelligenceSettings onClose={() => {}} onOpenNativelyAPI={() => {}} />}</Boundary>
    </div>
  </div>,
);
