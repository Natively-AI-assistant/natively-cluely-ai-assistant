// DEV-ONLY design prototype for the first-run guide (not imported by the app).
// Mounted from the console / CDP:  (await import('/src/dev/guideProto.tsx')).show({...})
// Uses the onboarding's own pieces (Keycaps, LavenderButton, the welcome theme),
// so what it shows is the real app's look, laid over the real windows.
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Keycaps, LavenderButton, WELCOME_FONT, useWelcomeTheme } from '../components/onboarding/welcomeShared';
import '../components/onboarding/onboardingMotion.css';

export interface GuideStep {
  /** CSS selector of the real control to light up; none = centred card. */
  anchor?: string;
  /** Where the card sits relative to the anchor. */
  place?: 'below' | 'above' | 'left' | 'right';
  step: number;
  total?: number;
  eyebrow: string;
  title: string;
  body: string;
  keys?: string[][];
  keyLabels?: string[];
  /** Action steps wait for the real thing; others show a Next button. */
  waiting?: string;
  done?: boolean;
  next?: string;
  width?: number;
  /** Extra offset for the card, px. */
  dx?: number;
  dy?: number;
  /** Put the guide in the window's own layout, before this element (selector or text:...). */
  inlineBefore?: string;
  /** A short checklist: [label, state] with state 'done' | 'now' | 'todo'. */
  list?: [string, 'done' | 'now' | 'todo', string?][];
  /** Dim the rest of the window. */
  dim?: boolean;
}

const LAV = '#7C5CFF';

function useRect(sel?: string) {
  const [r, setR] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!sel) { document.querySelectorAll('[data-guide-lit]').forEach(x => x.removeAttribute('data-guide-lit')); setR(null); return; }
    let raf = 0;
    const tick = () => {
      const el = sel.startsWith('text:')
        ? [...document.querySelectorAll<HTMLElement>('button,[role=button],a,[role=tab],div,span')]
            .filter(e => e.textContent?.trim() === sel.slice(5) && !e.closest('#guide-proto'))
            .map(e => ({ e, b: e.getBoundingClientRect() }))
            .filter(({ b }) => b.width > 0 && b.height > 0 && b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth)
            .sort((x, y) => (y.b.width * y.b.height) - (x.b.width * x.b.height))[0]?.e
        : document.querySelector(sel);
      document.querySelectorAll('[data-guide-lit]').forEach(x => { if (x !== el) x.removeAttribute('data-guide-lit'); });
      if (el) el.setAttribute('data-guide-lit', '');
      setR(el ? el.getBoundingClientRect() : null);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [sel]);
  return r;
}

const Guide: React.FC<{ s: GuideStep }> = ({ s }) => {
  const t = useWelcomeTheme();
  const dark = t.bg === '#161618';
  const r = useRect(s.anchor);
  const total = s.total ?? 7;
  const W = s.width ?? 320;
  const pad = 6;

  const [vw, vh] = [window.innerWidth, window.innerHeight];
  let left = (vw - W) / 2, top = vh / 2 - 90;
  if (r) {
    const place = s.place ?? 'below';
    if (place === 'below') { left = r.left + r.width / 2 - W / 2; top = r.bottom + 14; }
    if (place === 'above') { left = r.left + r.width / 2 - W / 2; top = r.top - 14 - 170; }
    if (place === 'right') { left = r.right + 14; top = r.top + r.height / 2 - 70; }
    if (place === 'left') { left = r.left - 14 - W; top = r.top + r.height / 2 - 70; }
  }
  left = Math.max(12, Math.min(vw - W - 12, left + (s.dx ?? 0)));
  top = Math.max(12, top + (s.dy ?? 0));

  const inline = !!s.inlineBefore;
  const dim = s.dim ?? !inline;
  const card: React.CSSProperties = {
    ...(inline ? { position: 'relative', width: '100%', margin: '0 0 10px' } : { position: 'fixed', left, top, width: W }),
    zIndex: 2147483001, boxSizing: 'border-box',
    padding: '16px 16px 14px', borderRadius: 18,
    background: dark ? 'rgba(22,22,24,0.94)' : 'rgba(255,255,255,0.96)',
    backdropFilter: 'blur(24px) saturate(160%)', WebkitBackdropFilter: 'blur(24px) saturate(160%)',
    boxShadow: dark
      ? 'inset 0 0 0 1px rgba(255,255,255,0.08), inset 0 1px 0 rgba(255,255,255,0.06), 0 24px 60px -20px rgba(0,0,0,0.75)'
      : 'inset 0 0 0 1px rgba(11,16,32,0.08), 0 24px 60px -24px rgba(40,30,80,0.35)',
    color: t.strong, fontFamily: WELCOME_FONT, WebkitFontSmoothing: 'antialiased',
    animation: 'guideIn 220ms cubic-bezier(0.23,1,0.32,1) both',
  };

  return (
    <>
      <style>{`@keyframes guideIn{from{opacity:0;transform:translateY(4px) scale(.98);filter:blur(3px)}to{opacity:1;transform:none;filter:none}}
        @keyframes guideHalo{50%{box-shadow:0 0 0 1.5px ${LAV}, 0 0 0 7px rgba(124,92,255,.10), 0 0 26px rgba(124,92,255,.40)}}
        @keyframes guideLit{50%{box-shadow:0 0 0 1.5px ${LAV}, 0 0 0 6px rgba(124,92,255,.12), 0 0 22px rgba(124,92,255,.38)}}
        ${inline ? `[data-guide-lit]{position:relative;z-index:2;box-shadow:0 0 0 1.5px ${LAV}, 0 0 0 4px rgba(124,92,255,.16), 0 0 16px rgba(124,92,255,.28)!important;animation:guideLit 2.6s ease-in-out infinite}` : ''}
        @media (prefers-reduced-motion: reduce){.guide-halo,[data-guide-lit]{animation:none!important}}`}</style>
      {r && !inline && (
        <div
          className="guide-halo"
          style={{
            position: 'fixed', left: r.left - pad, top: r.top - pad, width: r.width + pad * 2, height: r.height + pad * 2,
            borderRadius: 14, zIndex: 2147483000, pointerEvents: 'none',
            boxShadow: `0 0 0 1.5px ${LAV}, 0 0 0 4px rgba(124,92,255,.16), 0 0 18px rgba(124,92,255,.30), ${dim ? `, 0 0 0 9999px rgba(0,0,0,${dark ? 0.42 : 0.22})` : ''}`,
            animation: 'guideHalo 2.6s ease-in-out infinite',
          }}
        />
      )}
      {!r && !inline && <div style={{ position: 'fixed', inset: 0, zIndex: 2147483000, background: dark ? 'rgba(0,0,0,0.45)' : 'rgba(40,30,70,0.18)' }} />}
      {inline ? (
        <div role="region" aria-label={s.title} style={{
          position: 'relative', zIndex: 3, boxSizing: 'border-box', width: '100%', margin: '0 0 10px', padding: '12px 14px 12px 16px', borderRadius: 16,
          display: 'flex', alignItems: 'center', gap: 14,
          background: dark ? 'rgba(124,92,255,0.10)' : 'rgba(124,92,255,0.06)',
          boxShadow: `inset 0 0 0 1px ${dark ? 'rgba(185,166,255,0.18)' : 'rgba(124,92,255,0.16)'}`,
          color: t.strong, fontFamily: WELCOME_FONT, WebkitFontSmoothing: 'antialiased',
          animation: 'guideIn 220ms cubic-bezier(0.23,1,0.32,1) both',
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 600, color: dark ? '#B9A6FF' : '#6A4FE0' }}>
              <span>{s.step} of {total}</span><span style={{ opacity: 0.5 }}>·</span><span>{s.eyebrow}</span>
            </div>
            <div style={{ marginTop: 4, fontSize: 14.5, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.25 }}>{s.done ? (s.next ?? 'Done.') : s.title}</div>
            <div style={{ marginTop: 2, fontSize: 12.5, lineHeight: 1.4, color: t.body }}>{s.body}</div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 7, flex: '0 0 auto' }}>
            {s.keys?.map((k, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {s.keyLabels?.[i] && s.keys!.length > 1 && <span style={{ fontSize: 12, color: t.quiet }}>{s.keyLabels[i]}</span>}
                <Keycaps t={t} keys={k} pressed={s.done} />
              </div>
            ))}
            {s.waiting && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 500, color: s.done ? (dark ? '#8EE3AE' : '#1E8A4C') : (dark ? '#B9A6FF' : '#6A4FE0') }}>
                <i style={{ width: 6, height: 6, borderRadius: 3, background: s.done ? '#2FB866' : LAV }} />{s.done ? 'Done' : s.waiting}
              </span>
            )}
          </div>
        </div>
      ) : (
      <div style={card} role="dialog" aria-label={s.title}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.02em', color: dark ? '#B9A6FF' : '#6A4FE0' }}>{s.eyebrow}</span>
          <span style={{ display: 'inline-flex', gap: 4 }} aria-label={`Step ${s.step} of ${total}`}>
            {Array.from({ length: total }, (_, i) => (
              <i key={i} style={{ width: i + 1 === s.step ? 14 : 5, height: 5, borderRadius: 3, transition: 'width 250ms cubic-bezier(0.23,1,0.32,1)',
                background: i + 1 <= s.step ? LAV : (dark ? 'rgba(255,255,255,0.14)' : 'rgba(11,16,32,0.12)') }} />
            ))}
          </span>
        </div>
        <div style={{ marginTop: 8, fontSize: 16, fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.25 }}>{s.title}</div>
        <div style={{ marginTop: 5, fontSize: 13, lineHeight: 1.45, color: t.body }}>{s.body}</div>
        {s.list && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {s.list.map(([label, st, hint]) => (
              <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 10, height: 32, padding: '0 10px', borderRadius: 10,
                background: st === 'now' ? (dark ? 'rgba(124,92,255,0.14)' : 'rgba(124,92,255,0.08)') : 'transparent',
                fontSize: 13, fontWeight: st === 'now' ? 600 : 500, color: st === 'todo' ? t.quiet : t.strong }}>
                <span style={{ width: 16, height: 16, borderRadius: 8, flex: '0 0 16px', display: 'grid', placeItems: 'center',
                  background: st === 'done' ? LAV : 'transparent', border: st === 'done' ? 'none' : `1.5px solid ${st === 'now' ? LAV : (dark ? 'rgba(255,255,255,0.22)' : 'rgba(11,16,32,0.2)')}` }}>
                  {st === 'done' && <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5" /></svg>}
                </span>
                {label}
                {hint && <span style={{ marginLeft: 'auto', fontSize: 11.5, fontWeight: 500, color: st === 'now' ? (dark ? '#B9A6FF' : '#6A4FE0') : t.faint }}>{hint}</span>}
              </div>
            ))}
          </div>
        )}
        {s.keys && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {s.keys.map((k, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 12.5, color: t.quiet }}>{s.keyLabels?.[i] ?? ''}</span>
                <Keycaps t={t} keys={k} pressed={s.done} />
              </div>
            ))}
          </div>
        )}
        <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 30 }}>
          <span style={{ fontSize: 12, color: t.faint }}>Skip guide</span>
          {s.waiting && !s.done && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 500, color: dark ? '#B9A6FF' : '#6A4FE0' }}>
              <i style={{ width: 6, height: 6, borderRadius: 3, background: LAV, boxShadow: '0 0 0 4px rgba(124,92,255,.18)' }} />{s.waiting}
            </span>
          )}
          {(s.next || s.done) && (
            <LavenderButton t={t} height={32} labelSize={13} onClick={() => {}}>{s.next ?? 'Next'}</LavenderButton>
          )}
        </div>
      </div>
      )}
    </>
  );
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function find(sel: string): HTMLElement | null {
  if (!sel.startsWith('text:')) return document.querySelector(sel);
  return [...document.querySelectorAll<HTMLElement>('button,[role=button],a,[role=tab],div,span')]
    .filter(e => e.textContent?.trim().startsWith(sel.slice(5)) && !e.closest('#guide-proto'))
    .sort((x, y) => x.textContent!.length - y.textContent!.length)[0] ?? null;
}

export function show(s: GuideStep) {
  if (!host) { host = document.createElement('div'); host.id = 'guide-proto'; root = createRoot(host); }
  const before = s.inlineBefore ? find(s.inlineBefore) : null;
  if (before) { before.parentElement!.insertBefore(host, before); host.style.cssText = 'width:100%;'; }
  else if (host.parentElement !== document.body) { document.body.appendChild(host); host.style.cssText = ''; }
  root!.render(<Guide key={JSON.stringify(s)} s={s} />);
  return 'ok';
}

export function hide() {
  root?.unmount(); host?.remove(); root = null; host = null;
  return 'hidden';
}

// Keep a handle for CDP evals.
(window as unknown as { __guide?: unknown }).__guide = { show, hide };
export default Guide;
// silence unused import in some TS configs
void useEffect;
