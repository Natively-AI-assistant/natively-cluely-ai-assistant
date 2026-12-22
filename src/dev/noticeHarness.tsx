// DEV-ONLY preview for server notices (the cards the server sends, signed).
// Not part of the shipped app: vite's build input is index.html only
// (vite.config.mts), so this and noticeHarness.html exist for the dev server
// alone, and no production code imports this file. Same precedent as
// packPausedHarness.tsx.
//
//   npm run dev, then open http://127.0.0.1:5180/noticeHarness.html
//
// Draws the REAL ServerNoticeCard from a payload, light and dark side by side
// at 1:1 (600 wide cards up to 440 tall, each in its own 720 x 560 window so the dim and the
// centring are the app's). The check above the cards is the app's own:
// validatePayload, then prepareNotice.
//
// Give it a notice by any of:
//   - paste JSON into the box (a payload, or an envelope: its payload is read,
//     its signature is NOT checked here, sign.mjs does that)
//   - choose a .json file
//   - ?file=<url>  a file the dev server can serve: a path inside this repo
//     such as /scratch/payload.json. Vite refuses files outside the repo, so a
//     file in your temp folder needs the paste box or the file chooser.
//
//   - pick a built-in example (or ?example=sale|warning|update|long): a sale
//     with a picture panel, a warning with no panel (full width), an update
//     with a colour panel on the left, and every length limit at once
//
// Pictures (preview only; nothing is uploaded and the app never does this):
//   - choose picture files named <image id>.png / .jpg / .webp
//   - ?images=<url folder>  files named <image id>.<ext> served by the dev server
// An image the notice uses but you did not give is drawn as a grey placeholder.
//
// Each card lives in an iframe of this same page (?frame=light|dark), so the
// two themes are real <html data-theme> documents, as in the app.
// A `color` side panel draws `color` in the light frame and `color_dark`
// (when the payload gives one) in the dark frame, as the app does.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { ServerNoticeCard } from '../components/notices/ServerNoticeCard';
import { validatePayload } from '../lib/notices/noticeSchema.mjs';
import { prepareNotice } from '../lib/notices/noticeView.mjs';
import type { RendererNotice } from '../types/electron';

const query = new URLSearchParams(location.search);
const FRAME = query.get('frame');
const FRAME_W = 720;
const FRAME_H = 560;

// The card calls window.electronAPI?.foo?.(): quiet no-ops, and an unsubscribe for on* listeners.
(window as any).electronAPI = new Proxy({}, {
  get: (_t, name) => (String(name).startsWith('on') ? () => () => {} : async () => undefined),
});

type FramePush = { type: 'notice'; notice: RendererNotice | null };
type FrameReport = { type: 'frame-event'; theme: string; text: string } | { type: 'frame-ready' };

// ---------------------------------------------------------------- pictures

function sniffMime(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

function toDataUrl(bytes: Uint8Array): string | null {
  const mime = sniffMime(bytes);
  if (!mime) return null;
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

function placeholder(id: string): string {
  const c = document.createElement('canvas');
  c.width = 480; c.height = 880;
  const g = c.getContext('2d')!;
  g.fillStyle = '#8b8fa3'; g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 6;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(c.width, c.height); g.moveTo(c.width, 0); g.lineTo(0, c.height); g.stroke();
  g.fillStyle = '#ffffff'; g.font = '600 34px sans-serif'; g.textAlign = 'center';
  g.fillText(`placeholder: ${id}`, c.width / 2, c.height / 2);
  return c.toDataURL('image/png');
}

async function fetchImageFolder(base: string, ids: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const root = base.replace(/\/+$/, '');
  for (const id of ids) {
    for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
      try {
        const res = await fetch(`${root}/${encodeURIComponent(id)}.${ext}`);
        if (!res.ok) continue;
        const url = toDataUrl(new Uint8Array(await res.arrayBuffer()));
        if (url) { out[id] = url; break; }
      } catch { /* try the next extension */ }
    }
  }
  return out;
}

// ---------------------------------------------------------------- examples

function example(kind: string): string {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const base = {
    schema_version: 1, issued_at: iso(now), starts_at: iso(now), ends_at: iso(now + 2 * 86_400_000),
    trigger: 'launcher_shown', images: [] as unknown[],
  };
  const dismiss = (id: string, label: string) => ({ id, label, style: 'secondary', action: { type: 'dismiss' } });
  const payloads: Record<string, object> = {
    sale: {
      ...base, campaign_id: 'example-sale', images: [{ id: 'hero', url: 'https://notices.heynatively.com/i/example.jpg', sha256: '0'.repeat(64) }],
      message: {
        side_panel: { kind: 'image', image_id: 'hero' },
        blocks: [
          { type: 'eyebrow', text: 'New Year sale, two days only' },
          { type: 'heading', text: 'Pro at half price' },
          { type: 'text', text: 'Start the year with every mode unlocked, at half the usual price.' },
          { type: 'price', amount: '$9.99', was: '$19.99', period: 'per month' },
          { type: 'countdown', label: 'Ends in' },
          { type: 'buttons', items: [
            { id: 'get_offer', label: 'Get the offer', style: 'primary', action: { type: 'open_url', url: 'https://heynatively.com/' } },
            dismiss('not_now', 'Not now'),
          ] },
        ],
      },
    },
    warning: {
      ...base, campaign_id: 'example-warning',
      message: {
        blocks: [
          { type: 'eyebrow', text: 'Billing' },
          { type: 'heading', text: 'Action needed: update your payment method' },
          { type: 'text', text: 'Your last renewal did not go through. Update your card to keep Pro running without a break.' },
          { type: 'buttons', items: [
            { id: 'update_card', label: 'Update payment method', style: 'primary', action: { type: 'open_app', target: 'plans' } },
          ] },
        ],
      },
    },
    update: {
      ...base, campaign_id: 'example-update',
      message: {
        side_panel: { kind: 'color', color: '#E6E3FA', color_dark: '#2B2747', position: 'left' },
        blocks: [
          { type: 'eyebrow', text: 'Version 3.4' },
          { type: 'heading', text: 'A new version is ready' },
          { type: 'text', text: 'Faster answers in long meetings, and calendar events that start on time.' },
          { type: 'list', items: ['Answers start sooner', 'Calendar reminders fixed', 'Smaller download'] },
          { type: 'buttons', items: [
            { id: 'update_now', label: 'Update now', style: 'primary', action: { type: 'open_app', target: 'update' } },
            dismiss('later', 'Later'),
          ] },
        ],
      },
    },
  };
  // The limits at once: an 80-character heading, 400 characters of text, six
  // list items, a 28-character button label and three buttons.
  payloads.long = {
    ...base, campaign_id: 'example-long',
    message: {
      side_panel: { kind: 'color', color: '#E6E3FA', color_dark: '#2B2747' },
      blocks: [
        { type: 'eyebrow', text: 'Everything at the limits, all at once' },
        { type: 'heading', text: 'A heading that runs all the way to the eighty character limit, to see it wrap ok' },
        { type: 'text', text: 'This paragraph is four hundred characters long, the most a text block may hold. It is here to show what the card does when the words need more room than it has: the card grows to its full height, the words past it are cut, and the last lines fade out above the buttons, which always stay where they can be pressed. Nothing scrolls, and nothing spills out of the card at the bottom. That is all of it.' },
        { type: 'list', items: ['First item of six', 'Second item of six', 'Third item of six', 'Fourth item of six', 'Fifth item of six', 'Sixth item of six'] },
        { type: 'buttons', items: [
          { id: 'long_label', label: 'A label of twenty eight char', style: 'primary', action: { type: 'open_url', url: 'https://heynatively.com/' } },
          { id: 'second', label: 'See plans', style: 'secondary', action: { type: 'open_app', target: 'plans' } },
          dismiss('not_now', 'Not now'),
        ] },
      ],
    },
  };
  return payloads[kind] ? JSON.stringify(payloads[kind], null, 2) : '';
}

// ----------------------------------------------------------------- parsing

type Parsed =
  | { ok: true; payload: any; source: 'payload' | 'envelope' }
  | { ok: false; error: string };

function parseInput(text: string): Parsed {
  if (!text.trim()) return { ok: false, error: 'Nothing loaded yet.' };
  let raw: any;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, error: `Not valid JSON: ${(e as Error).message}` }; }
  if (raw && typeof raw === 'object' && typeof raw.payload === 'string' && typeof raw.sig === 'string') {
    try { return { ok: true, payload: JSON.parse(raw.payload), source: 'envelope' }; }
    catch { return { ok: false, error: 'The envelope\'s payload text is not valid JSON.' }; }
  }
  return { ok: true, payload: raw, source: 'payload' };
}

function usedImageIds(payload: any): string[] {
  const used = new Set<string>();
  const panel = payload?.message?.side_panel;
  if (panel?.kind === 'image' && typeof panel.image_id === 'string') used.add(panel.image_id);
  for (const b of payload?.message?.blocks ?? []) if (b?.type === 'image' && typeof b.image_id === 'string') used.add(b.image_id);
  return [...used];
}

// ------------------------------------------------------------------ frames

const Frame: React.FC<{ theme: 'light' | 'dark' }> = ({ theme }) => {
  const [notice, setNotice] = useState<RendererNotice | null>(null);
  const [open, setOpen] = useState(true);
  const report = useCallback((text: string) => {
    window.parent.postMessage({ type: 'frame-event', theme, text } satisfies FrameReport, location.origin);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.background = document.body.style.background = theme === 'light' ? '#e4e5ea' : '#101012';
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== window.parent) return;
      const msg = e.data as FramePush;
      if (msg?.type !== 'notice') return;
      setNotice(msg.notice);
      setOpen(true);
    };
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: 'frame-ready' } satisfies FrameReport, location.origin);
    return () => window.removeEventListener('message', onMessage);
  }, [theme]);

  return (
    <>
      {notice && (
        <ServerNoticeCard
          open={open}
          notice={notice}
          onAction={(b) => { report(`button "${b.id}" pressed: ${JSON.stringify(b.action)}`); setOpen(false); }}
          onClose={() => { report('closed without a button'); setOpen(false); }}
          onRenderFailed={(err) => report(`render_failed: ${err}`)}
        />
      )}
      {notice && !open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{ position: 'fixed', left: '50%', bottom: 16, transform: 'translateX(-50%)', font: '500 13px sans-serif', padding: '6px 14px', zIndex: 9999 }}
        >
          Show again
        </button>
      )}
    </>
  );
};

// -------------------------------------------------------------------- page

const FIELD: React.CSSProperties = { font: '12px ui-monospace, Menlo, Consolas, monospace' };

const EXAMPLES: ReadonlyArray<readonly [string, string]> = [
  ['', '(none)'],
  ['sale', 'Sale, picture panel'],
  ['warning', 'Warning, no panel'],
  ['update', 'Update, colour panel on the left'],
  ['long', 'Long text, every limit at once'],
];

const Page: React.FC = () => {
  const [picked, setPicked] = useState(() => query.get('example') ?? '');
  const [text, setText] = useState(() => example(query.get('example') ?? ''));
  const [local, setLocal] = useState<Record<string, string>>({});
  const [folder, setFolder] = useState<Record<string, string>>({});
  const [log, setLog] = useState<string[]>([]);
  const frames = useRef<Record<string, HTMLIFrameElement | null>>({ light: null, dark: null });

  const parsed = useMemo(() => parseInput(text), [text]);
  const ids = useMemo(() => (parsed.ok ? usedImageIds(parsed.payload) : []), [parsed]);

  // ?file=
  useEffect(() => {
    const file = query.get('file');
    if (!file) return;
    fetch(file)
      .then(async (res) => {
        const body = await res.text();
        if (!res.ok || body.trimStart().startsWith('<')) throw new Error(`the dev server did not serve ${file} as a file (status ${res.status}). Files outside this repo are refused: paste the JSON instead.`);
        setText(body);
      })
      .catch((e) => setLog((l) => [`?file: ${(e as Error).message}`, ...l]));
  }, []);

  // ?images=
  useEffect(() => {
    const base = query.get('images');
    if (!base || ids.length === 0) return;
    let live = true;
    fetchImageFolder(base, ids).then((m) => { if (live) setFolder(m); });
    return () => { live = false; };
  }, [ids]);

  const images = useMemo(() => {
    const out: Record<string, string> = {};
    for (const id of ids) out[id] = local[id] ?? folder[id] ?? placeholder(id);
    return out;
  }, [ids, local, folder]);
  const placeholders = ids.filter((id) => !(id in local) && !(id in folder));

  const check = useMemo(() => {
    if (!parsed.ok) return { ok: false as const, error: parsed.error, notice: null };
    const v = validatePayload(parsed.payload);
    if (!v.ok) return { ok: false as const, error: `validation failed: ${v.error}`, notice: null };
    const notice = { campaignId: v.payload.campaign_id, payload: parsed.payload, images } as RendererNotice;
    const p = prepareNotice(notice);
    if (!p.ok) return { ok: false as const, error: `the card would not be drawn: ${p.error}`, notice: null };
    return { ok: true as const, error: '', notice };
  }, [parsed, images]);

  const push = useCallback(() => {
    const msg: FramePush = { type: 'notice', notice: check.notice };
    for (const f of Object.values(frames.current)) f?.contentWindow?.postMessage(msg, location.origin);
  }, [check.notice]);
  useEffect(push, [push]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      const m = e.data as FrameReport;
      if (m?.type === 'frame-ready') push();
      else if (m?.type === 'frame-event') setLog((l) => [`${m.theme}: ${m.text}`, ...l].slice(0, 30));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [push]);

  const onJsonFile = async (f: File | undefined) => { if (f) setText(await f.text()); };
  const onImageFiles = async (files: FileList | null) => {
    const next: Record<string, string> = {};
    for (const f of Array.from(files ?? [])) {
      const url = toDataUrl(new Uint8Array(await f.arrayBuffer()));
      if (!url) { setLog((l) => [`${f.name}: not a PNG, JPEG or WebP picture`, ...l]); continue; }
      next[f.name.replace(/\.[^.]+$/, '')] = url;
    }
    setLocal((prev) => ({ ...prev, ...next }));
  };

  return (
    <div style={{ font: '13px/1.45 system-ui, sans-serif', color: '#15161a', background: '#fafafa', minHeight: '100vh', padding: 20 }}>
      <h1 style={{ font: '600 16px system-ui, sans-serif', margin: '0 0 12px' }}>Server notice preview</h1>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <textarea
          id="notice-json"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste a payload or an envelope (JSON)"
          spellCheck={false}
          style={{ ...FIELD, width: 520, height: 150 }}
        />
        <div style={{ display: 'grid', gap: 8 }}>
          {/* Buttons, not a <select>: a native popup leaks into screen shares (NoNativePopups test). */}
          <div id="notice-example" role="group" aria-label="Example" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
            Example
            {EXAMPLES.map(([value, label]) => (
              <button key={value} type="button" data-example={value} aria-pressed={picked === value} onClick={() => { setPicked(value); setText(example(value)); }}>
                {label}
              </button>
            ))}
          </div>
          <label>JSON file <input type="file" accept=".json,application/json" onChange={(e) => onJsonFile(e.target.files?.[0])} /></label>
          <label>Pictures (named by image id) <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={(e) => onImageFiles(e.target.files)} /></label>
        </div>
      </div>

      <div
        id="validation"
        data-ok={check.ok ? 'true' : 'false'}
        style={{ margin: '12px 0', padding: '8px 12px', borderRadius: 8, background: check.ok ? '#e3f6e8' : '#fde8e8', color: check.ok ? '#14532d' : '#7f1d1d' }}
      >
        {check.ok
          ? <>Valid for the app's renderer. Campaign <b>{parsed.ok ? parsed.payload.campaign_id : ''}</b>
            {parsed.ok && parsed.source === 'envelope' ? ' (read from an envelope: signature not checked here)' : ''}.
            {placeholders.length > 0 && <> Placeholder picture for: {placeholders.join(', ')}.</>}</>
          : check.error}
      </div>

      <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {(['light', 'dark'] as const).map((t) => (
          <div key={t}>
            <div style={{ margin: '0 0 4px', fontWeight: 600 }}>{t}</div>
            <iframe
              ref={(el) => { frames.current[t] = el; }}
              title={`${t} preview`}
              src={`${location.pathname}?frame=${t}`}
              width={FRAME_W}
              height={FRAME_H}
              style={{ border: '1px solid #c9cad1', borderRadius: 8, background: '#fff' }}
            />
          </div>
        ))}
      </div>

      <pre id="events" style={{ ...FIELD, marginTop: 12, whiteSpace: 'pre-wrap' }}>{log.join('\n')}</pre>
    </div>
  );
};

const root = document.getElementById('harness-root')!;
createRoot(root).render(FRAME === 'light' || FRAME === 'dark' ? <Frame theme={FRAME} /> : <Page />);
