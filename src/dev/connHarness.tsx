// DEV-ONLY visual harness for Settings › Connectors. Not shipped; deleted after use.
//   theme=light|dark   page=<connector key>   state=fresh|connected
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { ConnectionsSettings } from '../components/settings/ConnectionsSettings';
import { IntelligenceSettings } from '../components/settings/IntelligenceSettings';
import { OverlaySettings } from '../components/settings/OverlaySettings';
import NotesWindow from '../components/NotesWindow';
import type { MeetingInterfaceTheme } from '../lib/meetingInterfaceTheme';
import ModesSettings from '../components/settings/ModesSettings';
import { noteTemplateById } from '../../electron/services/meeting/noteTemplates';

const q = new URLSearchParams(location.search);
const theme = q.get('theme') === 'light' ? 'light' : 'dark';
const connected = q.get('state') === 'connected';
document.documentElement.setAttribute('data-theme', theme);

const status = {
  secureStorage: true,
  slack: { webhooks: connected ? [{ id: 's1', label: '#team-updates' }, { id: 's2', label: '#sales' }] : [] },
  notion: { connected, account: 'Acme HQ', parent: connected ? { title: 'Meeting notes', type: 'database' } : undefined },
  hubspot: { connected, account: 'Acme Inc' },
  attio: { connected: false },
  affinity: { connected: false },
  salesforce: { connected: false },
  pipedrive: { connected: false },
  clearbit: { connected: false },
  mcp: { enabled: connected, running: connected, port: 51234, url: 'http://127.0.0.1:51234/mcp', token: connected ? 'tok_abc' : undefined,
    snippets: connected ? { claudeCode: 'claude mcp add natively http://127.0.0.1:51234/mcp', cursor: '{\n  "mcpServers": {}\n}', claudeDesktop: '{}', codex: '[mcp_servers.natively]' } : undefined },
};
const ok = async () => ({ ok: true });
const proxy = (base: Record<string, unknown>) => new Proxy(base, { get: (o, k: string) => (k in o ? o[k] : ok) });
const now = Date.now();
const tokenCbs: any[] = [];
const doneCbs: any[] = [];
// page=notes&w=500&h=923: Granola's notes window size, for side-by-side checks.
const NOTES_W = Number(q.get('w')) || 460;
const NOTES_H = Number(q.get('h')) || 900;
const hookStateCbs: any[] = [];
const hookKeyCbs: any[] = [];
(window as any).__key = (keyCode: number, chars = '') => hookKeyCbs.forEach((cb) => cb({ keyCode, chars, flags: 0, isKeyDown: true }));
(window as any).electronAPI = {
  openExternal: () => {},
  getMeetingSurface: async () => (q.get('surface') === 'notepad' ? 'notepad' : 'overlay'),
  setMeetingSurface: async () => ({ success: true }),
  // page=notes&ask=1: Ask streams a canned answer.
  streamGeminiChat: async () => {
    const parts = ['Maya said she would **draft the release note** by Friday, ', 'and you offered to send her the ', 'screenshots for the docs page first.'];
    parts.forEach((p, i) => setTimeout(() => tokenCbs.forEach((cb) => cb(p)), 150 * (i + 1)));
    setTimeout(() => doneCbs.forEach((cb) => cb({})), 600);
  },
  onGeminiStreamToken: (cb: any) => { tokenCbs.push(cb); return () => {}; },
  onGeminiStreamDone: (cb: any) => { doneCbs.push(cb); return () => {}; },
  onGeminiStreamError: () => () => {},
  // page=notes   phase=live|ended|idle   notes=1 (typed notes)   transcript=1
  liveNotesGetState: async () => ({
    phase: q.get('phase') || 'live', meetingId: 'm1',
    text: q.get('notes') ? '# Pricing\n\n- Annual plan, **20% off** if signed this month\n- Needs SSO before rollout\n\n## Next steps\n\n- [ ] Send the security doc to Priya\n- [x] Share the pricing sheet\n\n' : '',
  }),
  liveNotesSetText: (t: string) => { (window as any).__lastText = t; },
  // page=notes&hook=1: a pretend keyboard hook (window.__key sends one key).
  ...(q.get('hook') ? {
    platform: 'win32',
    stealthTapAvailable: async () => true,
    stealthTapShouldAutoEngage: async () => true,
    stealthTapStart: async () => { setTimeout(() => hookStateCbs.forEach((cb) => cb({ active: true, target: 'notes' })), 10); return { ok: true }; },
    onStealthTapState: (cb: any) => { hookStateCbs.push(cb); return () => {}; },
    onStealthKeyCaptured: (cb: any) => { hookKeyCbs.push(cb); return () => {}; },
  } : {}),
  liveNotesMeetingInfo: async () => ({
    live: true, title: q.get('title') ?? 'Acme × Natively, pricing call', people: Number(q.get('people')) || 3,
    event: { id: 'e1', title: 'Acme × Natively, pricing call', startTime: new Date(now - 10 * 60000).toISOString(), endTime: new Date(now + 20 * 60000).toISOString(), link: 'https://meet.google.com/abc-defg-hij' },
    attendees: [{ email: 'evin@natively.ai', name: 'Evin' }, { email: 'priya@acme.io', name: 'Priya Shah' }, { email: 'maya@acme.io', name: null }].slice(0, Number(q.get('people')) || 3),
    selfEmail: 'evin@natively.ai', speakers: { me: 'You', them: 'Priya' },
  }),
  liveNotesSetTitle: async (t: string) => ({ success: true, title: t }),
  // The transcript panel's pickers (stt=<provider> picks the speech provider).
  getInputDevices: async () => [{ id: 'default', name: 'Default Microphone' }, { id: 'airpods', name: 'AirPods (Bluetooth)' }, { id: 'builtin', name: 'MacBook Pro Microphone' }, { id: 'NativelySystemAudioTap', name: 'NativelySystemAudioTap' }],
  setMeetingInputDevice: async (id: string | null) => { (window as any).__mic = id; return { success: true }; },
  onDeviceSelectionApplied: () => () => {},
  getSttProvider: async () => q.get('provider') || 'natively',
  getRecognitionLanguages: async () => ({ auto: { label: 'Auto Detect', group: 'Auto' }, 'english-us': { label: 'English (United States)', group: 'English' }, 'english-uk': { label: 'English (United Kingdom)', group: 'English' }, french: { label: 'French', group: 'French' }, german: { label: 'German', group: 'German' }, spanish: { label: 'Spanish', group: 'Spanish' }, croatian: { label: 'Croatian', group: 'Croatian' } }),
  getSttLanguage: async () => 'english-us',
  setRecognitionLanguage: async (k: string) => { (window as any).__lang = k; return { success: true }; },
  openSettingsTab: async (t: string) => { (window as any).__settingsTab = t; },
  liveNotesAttachImage: async () => ({ count: 1 }),
  liveNotesCalendarCandidates: async () => [
    { id: 'e1', title: 'Acme × Natively, pricing call', startTime: new Date(now - 10 * 60000).toISOString(), endTime: new Date(now + 20 * 60000).toISOString(), people: 3 },
    { id: 'e2', title: 'Design review', startTime: new Date(now + 40 * 60000).toISOString(), endTime: new Date(now + 70 * 60000).toISOString(), people: 5 },
  ],
  liveNotesLinkEvent: async () => ({ success: true }),
  liveNotesSetAttendees: async () => ({ success: true }),
  // Note templates: pro=0 refuses a template as main's gate does without Pro.
  liveNotesGetTemplate: async () => (window as any).__tpl ?? null,
  liveNotesSetTemplate: async (id: string | null) => {
    if (id && q.get('pro') === '0') return { success: false, error: 'pro_required' };
    (window as any).__tpl = id; return { success: true };
  },
  regenerateMeetingSummary: async (_id: string, opts: any) => { (window as any).__regen = opts; return { success: true }; },
  notesWindowCopyText: async () => ({ success: true }),
  getTranscriptionPaused: async () => q.get('paused') === '1',
  setTranscriptionPaused: async (p: boolean) => ({ success: true, paused: p }),
  onTranscriptionPaused: () => () => {},
  onMeetingAudioLevel: (cb: any) => { const t = setInterval(() => cb(Math.random() * 0.25), 120); return () => clearInterval(t); },
  onMeetingAutoStopNotice: (cb: any) => { if (q.get('stop')) setTimeout(() => cb({ stopsAt: now + 60000 }), 50); return () => {}; },
  onSttStatusChanged: (cb: any) => { if (q.get('stt')) setTimeout(() => cb({ state: 'reconnecting', provider: 'deepgram', channel: 'interviewer' }), 50); return () => {}; },
  onAudioCaptureFailed: () => () => {},
  generateLiveHelper: async () => { await new Promise((r) => setTimeout(r, 400)); return { text: 'Priya asked what forty seats come to on the annual plan. You said twenty percent off the list price with the launch discount, and that SSO is included on that tier.' }; },
  onMeetingsUpdated: () => () => {},
  modesGetAll: async () => [{ id: 'g', name: 'General', templateType: 'general' }, { id: 's', name: 'Sales call', templateType: 'sales' }],
  getMeetingDetails: async () => ({
    id: 'm1', title: 'Acme pricing call', transcript: [{}],
    detailedSummary: {
      schemaVersion: 3, overview: 'Acme walked through pricing for the **annual plan** and what has to ship before rollout.\n\nSSO is the one blocker; the audit log is already included.', tldr: ['Acme will sign the annual plan for forty seats if SSO ships before rollout.'],
      mode: { selectedModeId: 's', selectedModeName: 'Sales call', selectedTemplateType: 'sales' },
      sectionsV3: [
        { id: 'a', title: 'Pricing', bullets: [{ text: 'Annual plan, 20% off if signed this month', fromUserNotes: true }, { text: 'Forty seats at the launch discount, with the audit log included' }] },
        { id: 'b', title: 'Next steps', bullets: [{ text: 'Send the security doc to Priya', fromUserNotes: true }, { text: 'Maya drafts the release note by Friday' }] },
      ],
    },
  }),
  onLiveNotesState: () => () => {},
  onNativeAudioTranscript: (cb: any) => {
    if (!q.get('transcript')) return () => {};
    if (q.get('transcript') === 'overlap') {
      // Both sides talking at once: words stream in for each, interleaved, then each finalises.
      const them = 'So the annual plan for forty seats comes to what exactly'.split(' ');
      const me = 'Right and that includes SSO and the audit log'.split(' ');
      const timers: ReturnType<typeof setTimeout>[] = [];
      const start = Date.now();
      them.forEach((_, i) => timers.push(setTimeout(() => cb({ speaker: 'them', text: them.slice(0, i + 1).join(' '), final: false, timestamp: start }), 100 + i * 180)));
      me.forEach((_, i) => timers.push(setTimeout(() => cb({ speaker: 'user', text: me.slice(0, i + 1).join(' '), final: false, timestamp: start + 300 }), 190 + i * 210)));
      timers.push(setTimeout(() => cb({ speaker: 'user', text: me.join(' ') + '.', final: true, timestamp: start + 300 }), 190 + me.length * 210 + 100));
      timers.push(setTimeout(() => cb({ speaker: 'them', text: them.join(' ') + '?', final: true, timestamp: start }), 100 + them.length * 180 + 400));
      return () => timers.forEach(clearTimeout);
    }
    const lines = [
      ['them', 'Maya will draft the release note by Friday for the docs page.'],
      ['user', 'Great, I will send her the screenshots for the docs page first.'],
      ['them', 'So the annual plan, what does that come to for forty seats?'],
      ['user', 'With the launch discount it is twenty percent off the list price.'],
      ['them', 'And SSO is included on that tier?'],
    ];
    const t = setTimeout(() => { lines.forEach(([speaker, text]) => cb({ speaker, text, final: true })); cb({ speaker: 'user', text: 'Yes, SSO and the audit log both', final: false }); }, 50);
    return () => clearTimeout(t);
  },
  meetingOutputs: proxy({
    getConnections: async () => status,
    oauthServices: async () => ({ slack: true, notion: true, hubspot: false, salesforce: true, pipedrive: false, attio: true }),
    connectWithBrowser: () => new Promise(() => {}),
  }),
  connectors: proxy({
    listWebhooks: async () => connected ? [{ id: 'w1', kind: 'zapier', label: 'CRM sync', urlHost: 'hooks.zapier.com', events: ['note.ready'], folderId: null, includeTranscript: false, enabled: true, createdAt: now, lastDelivery: { status: 'success', at: now - 600000, meetingTitle: 'Weekly sync' } }] : [],
    listAutoSendRules: async () => connected ? [{ id: 'r1', destination: { kind: 'crm', service: 'hubspot' }, folderId: null, enabled: true, createdAt: now, lastDelivery: { status: 'success', at: now - 3600000, meetingTitle: 'Acme intro' } }] : [],
    listFolders: async () => [{ id: 'f1', name: 'Sales' }, { id: 'f2', name: 'Hiring' }],
    getGmailStatus: async () => ({ available: true, connected, account: 'evin@acme.com', briefsEnabled: true }),
  }),
};

function OverlayPage() {
  const [style, setStyle] = React.useState<MeetingInterfaceTheme>((q.get('style') as MeetingInterfaceTheme) || 'default');
  const [op, setOp] = React.useState(theme === 'light' ? 0.7 : 0.8);
  const card = (
    <div className={`${theme === 'light' ? 'bg-bg-card' : 'bg-bg-item-surface'} rounded-xl p-5 border border-border-subtle`}>
      <div className="flex items-center justify-between mb-3">
        <label className="flex items-center gap-2 text-xs font-medium text-text-secondary uppercase tracking-wide">Interface Opacity</label>
        <span className="text-xs font-semibold text-text-primary tabular-nums">{Math.round(op * 100)}%</span>
      </div>
      <input type="range" min={0.35} max={1} step={0.01} value={op} onChange={(e) => setOp(parseFloat(e.target.value))} className="lg-slider w-full h-1.5 rounded-full appearance-none bg-bg-input" />
      <div className="flex justify-between mt-1.5"><span className="text-[10px] text-text-tertiary">More Stealth</span><span className="text-[10px] text-text-tertiary">Fully Visible</span></div>
      <p className="text-xs text-text-tertiary mt-2">Controls the visibility of the in-meeting overlay. <span className="text-text-secondary">Hold the slider to preview.</span></p>
    </div>
  );
  return <OverlaySettings opacity={op} theme={style} onThemeChange={setStyle} opacityControl={card} />;
}

// page=modes: the Modes Manager with one Sales call mode and its sections
// (Notes template › Use a template). Unknown calls get a no-op.
if (q.get('page') === 'modes') {
  const api = (window as any).electronAPI;
  // Sales' own defaults (ModesManager TEMPLATE_NOTE_SECTIONS.sales, first three).
  const salesDefault = [
    { title: 'Account context', description: 'Company, stakeholders, use case, team size, current workflow, and business context.' },
    { title: 'Pain points', description: 'Customer pain, needs, current gaps, and why the problem matters.' },
    { title: 'Buying signals', description: 'Positive intent, urgency, evaluation signals, pilot/trial interest, or expansion signals.' },
  ];
  let sections = q.get('removed') ? [] : [{ id: 'a', modeId: 's', title: 'Pricing', description: 'Prices, discounts and terms discussed.', sortOrder: 0 }];
  Object.assign(api, {
    modesGetAll: async () => [{ id: 's', name: 'Sales call', templateType: 'sales', customContext: '', isActive: true, createdAt: '', referenceFileCount: 0 }],
    modesGetNoteSections: async () => sections,
    modesGetReferenceFiles: async () => [],
    modesGetDefaultNoteSections: async () => salesDefault,
    modesApplyNoteTemplate: async (modeId: string, id: string) => {
      const t = id === 'mode-default' ? { sections: salesDefault } : noteTemplateById(id);
      if (!t) return { success: false, error: 'unknown_template' };
      // ?applyMs= slows the write, to watch the old sections step back.
      await new Promise((r) => setTimeout(r, Number(new URLSearchParams(location.search).get('applyMs') || 0)));
      (window as any).__applied = id;
      sections = t.sections.map((s, i) => ({ id: `${id}-${i}`, modeId, title: s.title, description: s.description, sortOrder: i }));
      return { success: true, sections };
    },
  });
  // Both an unsubscribe and a promise of nothing, for on*() and invoke calls.
  const nothing: any = () => {};
  nothing.then = (a?: any, b?: any) => Promise.resolve(undefined).then(a, b);
  nothing.catch = (b?: any) => Promise.resolve(undefined).catch(b);
  const noop = () => nothing;
  (window as any).electronAPI = new Proxy(api, { get: (o, k: string) => (k in o ? o[k] : noop) });
}

function Harness() {
  const page = q.get('page');
  if (page === 'modes') {
    return (
      <div style={{ width: 820, height: 600 }} className="relative overflow-hidden rounded-2xl">
        <ModesSettings onClose={() => {}} isPremium isLoaded />
      </div>
    );
  }
  if (page === 'notes') {
    return (
      <div style={{ width: NOTES_W, height: NOTES_H, overflow: 'hidden', borderRadius: 12 }} className="relative">
        <style>{`.h-screen{height:${NOTES_H}px!important}.w-screen{width:${NOTES_W}px!important}`}</style>
        <NotesWindow />
      </div>
    );
  }
  React.useEffect(() => {
    if (!page || page === 'intel' || page === 'overlay' || page === 'notes' || page === 'modes') return;
    const tick = setInterval(() => {
      const row = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().toLowerCase().startsWith(page));
      if (row) { row.click(); clearInterval(tick); }
    }, 100);
    return () => clearInterval(tick);
  }, [page]);
  return (
    <div data-settings-theme="periwinkle" className="bg-bg-main" style={{ minHeight: '100vh' }}>
      <div className="p-8" style={{ width: 574 + 64, margin: '0 auto' }}>
        {page === 'overlay' ? <OverlayPage /> : page === 'intel' ? <IntelligenceSettings /> : <ConnectionsSettings />}
      </div>
    </div>
  );
}
createRoot(document.getElementById('harness-root')!).render(<Harness />);
