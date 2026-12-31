import React, { useState, useRef, useEffect, useLayoutEffect, useId, useMemo } from 'react';
import { useT } from '../i18n';
import { useResolvedTheme } from '../hooks/useResolvedTheme';
import { ArrowLeft, Search, Mail, Link, ChevronDown, Play, ArrowUp, Copy, Check, MoreHorizontal, Settings, ArrowRight, RefreshCw, Info, Eye, EyeOff, History, Pencil, X, ChevronRight, ChevronLeft, FileText, Columns2, NotebookPen } from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { genMessageId } from '../utils/messageId';
import { mapLanguageForPrism, isBlockCode } from '../utils/prismLanguage';
import { registerPrismLanguages } from '../utils/registerPrismLanguages';
import MeetingChatOverlay from './MeetingChatOverlay';
import GlassSurface from '../ui-components/GlassSurface';
// .lg-bubble (the Usage tab's question bubble).
// Imported here rather than left to arrive through Launcher's LiquidGlassBadge import.
import '../ui-components/LiquidGlassButton.css';
import { LiquidGlassButton, useLensTracking } from '../ui-components/LiquidGlassButton';
import { isMac } from '../utils/platformUtils';
import EditableTextBlock from './EditableTextBlock';
import { NativelyWordmark } from './NativelyWordmark';
import ReactMarkdown from 'react-markdown';
import { keepParsed } from '../lib/keptMarkdown.mjs';
import remarkGfm from 'remark-gfm';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light';
import { vividDarkCodeTheme } from '../lib/codeTheme';
import { splitGistLine } from '../lib/displayMarkup';
import { splitIntoWordRuns } from '../lib/textRevealAnimation.mjs';
import { followUpRecipients, gmailComposeUrl, outlookComposeUrl } from '../lib/followUpRecipients.mjs';
import { reflowFlattenedList, leadingItem, techniqueLabel, techniqueFromApproach, extractComplexity, isNotApplicable, splitTrailingAnswer, plainTitle, breakGluedLines, fixBoldSpacing, latexParensToDollars, stripLeadingReasoning, stripStrayGistLines, plainEmailText, plainMeetingTitle } from '../lib/codingAnswer.mjs';
import { normalizeFinalizedMarkdownMath } from '../lib/streamingMarkdown';
import { DiagramAwareMarkdown } from './diagram/DiagramAwareMarkdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
// Transcript turns, and which source-quality notes the page does not show. Kept pure so they are tested on their own.
import { groupTranscriptTurns, isHiddenQualityNote } from '../lib/meetingNotesView.mjs';
import { CalendarLinkChip, type CalendarEventSnapshot } from './meeting/CalendarLinkChip';
// Your notes, earlier versions, Source and rating (2026-10-15).
import { ConfirmDialog } from './ui/ConfirmDialog';
import { GenieModal } from './ui/GenieModal';
import { useGenieAnimationEnabled } from '../lib/genieAnimationSetting';
import { ShareMenu } from './meeting/ShareMenu';
import { followUpChanges, settleFollowUpSave, type FollowUpText } from './meeting/outputsView';
import { NotesVersionTabs } from './meeting/NotesVersionTabs';
import { fallbackNoteSections } from './notes/notepadView';
import { NoteSource } from './meeting/NoteSource';
import { NotesRating } from './meeting/NotesRating';
import { NotesTemplatePicker } from './meeting/NotesTemplatePicker';
import { NotesCompare, type CompareReveal } from './meeting/NotesCompare';
import { readableNotesMarkdown } from './notes/notesEditorModel';
import { notesAsText } from '../lib/notesText.mjs';
import { comparePair, shouldPromptRating, templatePickerOptions } from './meeting/notesFeedback';
import { noteLineTime, notesContentKey, notesLabel, notesWereEdited, versionTabs, type VersionKey } from './meeting/notesView';
import { copyText } from '../lib/copyText';
import { resumeSpot } from '../../electron/services/meeting/meetingResume';
import { resumeSavedMeeting } from '../lib/startMeetingRequest';
import { joinSpeakers, mergeOffers, renameSpeaker, speakerChips, type SpeakerChip } from '../lib/speakerMerge';
import { MarkdownImage } from './MarkdownImage';
import { scrollFadeRef } from '../lib/scrollFade';

registerPrismLanguages();

/** The follow-up email's faded edges (index.css, .mn-fu-msg). */
const fadeFollowUpMessage = scrollFadeRef({ top: 24, bottom: 32, name: '--fu-fade' });

/*
 * Ask-bar glass — the four values that had to be re-derived for a pill.
 * Kept at module scope so a variant is a one-line edit rather than a hunt
 * through the footer JSX. See the call site for what each one is doing.
 */
/** Pill height in px. Also its radius x2 and the basis of the band width. */
const ASK_BAR_HEIGHT = 48;
/** Refracting band as a fraction of the short side: 48 x 0.25 / 2 = 6px. */
const ASK_BAR_EDGE = 0.25;
/** Blur of the lens rect inside the map. Held under the 6px band: a blur
 *  wider than its own inset flattens the gradient that IS the effect. */
const ASK_BAR_MAP_BLUR = 4;
/*
 * How hard the lens bends the backdrop: the band samples it |scale| / 2 px away.
 *
 * The two themes diverge here, and deliberately. Light is a near-white page
 * behind a near-white pane — there is very little contrast to bend, so a strong
 * scale buys nothing and only risks the chromatic edge; -24 is what Evin
 * approved and it stays. Dark transmits a dark page with bright text on it, and
 * at -24 the bend was too slight to read as a lens at all, so the refraction is
 * doubled and it is the lens, rather than the fill, that makes the material
 * legible as glass.
 *
 * Both stay achromatic (the channel offsets are 0): a prism fringe at 13px type
 * reads as a rendering fault, whatever the scale.
 */
const ASK_BAR_DISTORTION_LIGHT = -24;
const ASK_BAR_DISTORTION_DARK = -52;
/*
 * Tint — the flat fill painted OVER the refracted backdrop, so it decides both
 * how much of the notes comes through and where the pill sits in the stack.
 *
 * The two themes ended up in genuinely different places, from a side-by-side of
 * six treatments in the running app:
 *
 *   LIGHT is a raised opaque-ish surface. White at 0.6 over a near-white page
 *   is already the raised surface, the notes do not show through, and it was
 *   approved as-is. Nothing about the light branch has changed since.
 *
 *   DARK is a genuinely transparent pane. Evin picked the most transmitting of
 *   the six, so the notes DO show through here — that is the chosen look, not a
 *   defect, and it is why the earlier no-bleed floor (0.7, measured) is
 *   deliberately not met on this branch. What makes the query legible at 0.60
 *   is that the fill is lighter than the page (--bg-item-surface #27272A over
 *   --bg-elevated #151515) and the type sits on top of it, not behind it.
 *
 * Tinting toward pure black, which is what the component does without a `tint`,
 * is wrong on both: over this app's dark page it blends to #060606 and reads as
 * a hole punched in the notes rather than a control resting on them.
 */
const ASK_BAR_TINT_DARK = 'rgba(39, 39, 42, 0.60)';   /* --bg-item-surface */
const ASK_BAR_TINT_LIGHT = 'rgba(255, 255, 255, 0.6)';
/** Saturation of the transmitted backdrop. Dark leans warmer because there is
 *  so little light coming through that it needs help to read as glass. */
const ASK_BAR_SATURATION_DARK = 1.4;
const ASK_BAR_SATURATION_LIGHT = 1.2;

/*
 * The send orb — the website's send button (heynatively.com/chat): a round
 * button in the lavender Liquid Glass, deep lavender arrow. Owner request,
 * 2026-10-30: "this should be liquid glass like in the website". It was a
 * solid grey/white disc, on the reasoning that a second glass surface inside
 * the pill's would compete with it; the site draws exactly that and it reads.
 *
 * The material is .lg-lavender (ui-components), re-tinted for dark by
 * .lg-lav-tinted (index.css) as the follow-up email's send pill is; the
 * round box, rim stops and glyph are .mn-ask-send (index.css). Grey and
 * disabled while the box is empty; lavender once something is typed.
 *
 * 36px in the 48px bar with an even 6px inset, the site's proportion (its
 * button fills about three quarters of the bar's height); 30px read as a dot.
 */
const ASK_ORB_SIZE = 36;
const ASK_ORB_INSET = (ASK_BAR_HEIGHT - ASK_ORB_SIZE) / 2;

const formatTime = (ms: number) => {
    const date = new Date(ms);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).toLowerCase();
};

const formatDuration = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = ((ms % 60000) / 1000).toFixed(0);
    return `${minutes}:${Number(seconds) < 10 ? '0' : ''}${seconds}`;
};

const cleanMarkdown = (content: string) => {
    if (!content) return '';
    // Ensure code blocks are on new lines to fix rendering issues
    const withCodeBreaks = content.replace(/([^\n])```/g, '$1\n\n```');
    // Repair lists whose newlines were collapsed to spaces upstream.
    return reflowFlattenedList(withCodeBreaks);
};

// ── Coding template renderer ──────────────────────────────────────────────────

interface CodingSection {
    title: string;
    body: string;
}

type DetailKind = 'approach' | 'dry-run' | 'complexity' | 'followup';

// Ordered labels for the detail pill strip. Complexity is not here: it is the cost
// chip under the code. "Approach" only appears when the full
// reasoning is longer than the one-line thesis we already show above the code.
const DETAIL_PILLS: { kind: DetailKind; label: string }[] = [
    { kind: 'approach',   label: 'Approach'       },
    { kind: 'dry-run',    label: 'Dry run'        },
    { kind: 'followup',   label: 'Follow-up tips' },
];

// iOS drawer easing (Vaul/Ionic) for the panel height reveal; content crossfade
// uses a snappier out-curve.
const DRAWER_EASE = [0.32, 0.72, 0, 1] as [number, number, number, number];
const CROSSFADE_EASE = [0.23, 1, 0.32, 1] as [number, number, number, number];

// Mount cascade: blocks settle in with a short blur-bridged stagger.
const MOUNT_CONTAINER = {
    hidden: {},
    show: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } },
};
const MOUNT_CHILD = {
    hidden: { opacity: 0, y: 6, filter: 'blur(4px)' },
    show:   { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.32, ease: CROSSFADE_EASE } },
};
const MOUNT_CHILD_REDUCED = {
    hidden: { opacity: 0 },
    show:   { opacity: 1, transition: { duration: 0.2 } },
};

// This section is HISTORY — read-mostly, viewed repeatedly. Animation earns its
// place only the FIRST time a given Q&A is seen this session; on every later view
// it renders instantly. This module-scope set persists across tab unmount/remount
// within the session, which is exactly the lifetime we want.
const seenInteractionIds = new Set<string>();

// Render a complexity string with real superscripts: "O(N^2 2^N)" → O(N²2ᴺ) via
// <sup>, plus the middot separator styled down. The exponent after ^ is the run
// of alphanumerics that follows (e.g. 2, N, log).
const renderComplexity = (text: string): React.ReactNode => {
    const parts = text.split(/(\^[A-Za-z0-9]+|·)/g);
    return parts.map((part, i) => {
        if (part === '·') {
            return <span key={i} className="mx-1 text-white/25">·</span>;
        }
        if (part.startsWith('^')) {
            return <sup key={i} className="text-[0.7em] font-semibold">{part.slice(1)}</sup>;
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
    });
};

// Pull out the fenced code from the "Code" section, but ONLY take the single-hero
// fast-path (custom header + technique chip) when the body is EXACTLY one fenced
// block and nothing else. Anything richer (multiple blocks, or code interleaved
// with prose) returns null so the caller falls back to the full markdown renderer
// and nothing is dropped.
function extractCodeBlock(body: string): { lang: string; code: string } | null {
    const trimmed = body.trim();
    const matches = Array.from(trimmed.matchAll(/```([\w+#-]*)\n?([\s\S]*?)```/g));
    if (matches.length !== 1) return null;
    const m = matches[0];
    if (trimmed.replace(m[0], '').trim().length > 0) return null; // prose outside fence
    // A diagram is not a code hero: let the markdown renderer hand it to the diagram card.
    if (['mermaid', 'natively-chart', 'natively-diagram'].includes((m[1] || '').toLowerCase())) return null;
    return { lang: m[1] || '', code: m[2].replace(/\n$/, '') };
}

// Copy-to-clipboard control for the code hero. Ghosted until hover on desktop,
// icon crossfades copy → check on success and reverts after 2s.
const CopyButton: React.FC<{ text: string }> = ({ text }) => {
    const t = useT();
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
    const handle = () => {
        copyText(text).then(() => {
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 2000);
        }).catch(() => {});
    };
    return (
        <button
            type="button"
            onClick={handle}
            aria-label={copied ? t('Copied') : t('Copy code')}
            // opacity is in the list so the hover reveal fades rather than popping in.
            className="relative w-6 h-6 inline-flex items-center justify-center rounded-md text-white/40 hover:text-white/80 hover:bg-white/[0.06] transition-[color,background-color,transform,opacity] duration-150 ease-out active:scale-[0.92] opacity-100 md:opacity-0 md:group-hover:opacity-100 focus:outline-none focus-visible:opacity-100"
        >
            <AnimatePresence mode="wait" initial={false}>
                {copied ? (
                    <motion.span key="check" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={{ duration: 0.14 }} className="absolute inset-0 flex items-center justify-center">
                        <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2.5} />
                    </motion.span>
                ) : (
                    <motion.span key="copy" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={{ duration: 0.14 }} className="absolute inset-0 flex items-center justify-center">
                        <Copy className="w-3.5 h-3.5" strokeWidth={2} />
                    </motion.span>
                )}
            </AnimatePresence>
        </button>
    );
};

// Title of the synthetic section holding the answer-to-say-out-loud that follows the
// last template section (see splitTrailingAnswer).
const SPOKEN_TITLE = '\u0000spoken';

function classifySection(title: string): 'approach' | 'technique' | 'code' | 'spoken' | DetailKind | 'other' {
    if (title === SPOKEN_TITLE) return 'spoken';
    const t = title.toLowerCase().trim();
    if (/approach/.test(t))                            return 'approach';
    if (/technique|data.?structure|algorithm/.test(t)) return 'technique';
    if (/^code$/.test(t))                              return 'code';
    if (/dry.?run|trace/.test(t))                      return 'dry-run';
    if (/complex/.test(t))                             return 'complexity';
    if (/follow.?up|interviewer/.test(t))              return 'followup';
    return 'other';
}

/**
 * Split a coding answer into named sections. Returns null when the answer does
 * not contain recognisable coding template headings.
 */
function parseCodingTemplate(answer: string): CodingSection[] | null {
    const lines = answer.split('\n');
    const sections: CodingSection[] = [];
    let current: CodingSection | null = null;

    const H2_RE = /^##\s+(.+)$/;
    for (const line of lines) {
        const m = H2_RE.exec(line);
        if (m) {
            if (current) sections.push(current);
            current = { title: m[1].trim(), body: '' };
        } else if (current) {
            current.body += (current.body ? '\n' : '') + line;
        }
    }
    if (current) sections.push(current);

    // The last section may be followed by the spoken answer; lift it out so it is
    // not buried inside the Follow-up pill.
    const last = sections[sections.length - 1];
    if (last && classifySection(last.title) === 'followup') {
        const { body, tail } = splitTrailingAnswer(last.body);
        if (tail) { last.body = body; sections.push({ title: SPOKEN_TITLE, body: tail }); }
    }

    const KNOWN = new Set(['approach','technique','code','dry-run','complexity','followup']);
    const knownCount = sections.filter(s => KNOWN.has(classifySection(s.title))).length;
    if (knownCount < 2) return null;
    return sections;
}

// GFM table renderers, defined once and shared by every ReactMarkdown surface in
// this file. Tailwind's preflight zeroes cell padding, so columns need explicit
// gaps (right padding) and a hairline under the header. The min-w-0 wrapper is
// what makes a wide table scroll instead of stretching the column it sits in,
// and `code-scroll` keeps that scrollbar discreet — see the .code-scroll block
// in index.css for why the global scrollbar rule does not cover this case.
// `tableClass` is the only thing that varies between surfaces (font size).
const makeTableComponents = (tableClass: string) => ({
    table: ({ node, ...props }: any) => (
        <div className="code-scroll w-full min-w-0 overflow-x-auto mb-2 last:mb-0">
            <table className={`border-collapse ${tableClass}`} {...props} />
        </div>
    ),
    th: ({ node, ...props }: any) => <th className="text-left align-top font-semibold text-text-primary pr-5 last:pr-0 pb-1.5 border-b border-border-muted" {...props} />,
    td: ({ node, ...props }: any) => <td className="text-left align-top text-text-secondary tabular-nums pr-5 last:pr-0 py-1" {...props} />,
});

// Shared markdown renderer config — used by both CodingAnswerBlock and plain answers.
const mdComponents = {
    img: MarkdownImage,
    h1: ({ node, ...props }: any) => <p className="text-[15px] text-text-secondary font-semibold leading-relaxed mb-2" {...props} />,
    h2: ({ node, ...props }: any) => <p className="text-[15px] text-text-secondary font-semibold leading-relaxed mb-2" {...props} />,
    h3: ({ node, ...props }: any) => <p className="text-[14px] text-text-secondary font-semibold leading-relaxed mb-1.5" {...props} />,
    p: ({ node, ...props }: any) => <p className="text-[15px] text-text-secondary font-normal leading-relaxed mb-2 last:mb-0" {...props} />,
    ul: ({ node, ...props }: any) => <ul className="list-disc ml-4 mb-2 space-y-1.5" {...props} />,
    ol: ({ node, ...props }: any) => <ol className="list-decimal ml-4 mb-2 space-y-1.5" {...props} />,
    li: ({ node, ...props }: any) => <li className="text-[15px] text-text-secondary font-normal leading-relaxed" {...props} />,
    strong: ({ node, ...props }: any) => <strong className="font-semibold text-text-primary" {...props} />,
    ...makeTableComponents('text-[13.5px] leading-relaxed'),
    a: ({ node, ...props }: any) => <a target="_blank" rel="noopener noreferrer" className="text-accent-primary hover:text-accent-hover underline underline-offset-2 transition-colors duration-150" {...props} />,
    pre: ({ children }: any) => <div className="mb-3 last:mb-0">{children}</div>,
    code: ({ node, className, children, ...props }: any) => {
        const match = /language-([\w+#-]+)/.exec(className || '');
        const lang = match ? match[1] : '';
        const codeStr = String(children);
        const isBlock = isBlockCode(className, codeStr);
        return isBlock ? (
            <CodeHero lang={lang} code={codeStr.replace(/\n$/, '')} />
        ) : (
            <code className="bg-white/[0.07] px-1.5 py-0.5 rounded-md text-[13px] font-mono text-blue-300/80 border border-white/[0.06]" {...props}>
                {children}
            </code>
        );
    },
};

// The thesis line inside CodingAnswerBlock: the wrapping <p> already styles it, so
// the markdown paragraph collapses to a fragment; bold reads brighter than the
// surrounding text-primary body the way it does everywhere else.
// The user's notes have no other overrides; only remote images are refused.
const NOTES_MD_COMPONENTS = { img: MarkdownImage };
// The page renders often; its longest text is taken apart once.
const OVERVIEW_REMARK = [remarkGfm, keepParsed];

const THESIS_MD_COMPONENTS = {
    img: MarkdownImage,
    p: ({ children }: any) => <>{children}</>,
    strong: mdComponents.strong,
    code: mdComponents.code,
};

// Markdown for a Usage answer: the shared components plus KaTeX ($$…$$, $…$, and
// \(…\) converted to $…$), and "**Label:**" lines kept on their own lines.
// Same math pipeline as the overlay (NativelyInterface).
const KATEX_OPTIONS = { throwOnError: false, strict: false, errorColor: '#cc0000' };
const ANSWER_REMARK = [remarkGfm, remarkMath];
const ANSWER_REHYPE = [[rehypeKatex, KATEX_OPTIONS]] as any;
const answerMarkdown = (text: string) => normalizeFinalizedMarkdownMath(latexParensToDollars(breakGluedLines(fixBoldSpacing(cleanMarkdown(text)))));

// What the Usage tab shows and copies for a stored answer: no leaked <think> block,
// the trailing [[GIST]] split off (it becomes a chip elsewhere), and no [[GIST]] lines
// left in the middle of a multi-part answer.
const usageAnswerText = (raw?: string | null): string => raw ? stripStrayGistLines(splitGistLine(stripLeadingReasoning(raw)).body) : '';
// A saved answer's Mermaid blocks are drawn again from their stored source
// (nothing but the answer text is persisted), by the same card the live overlay
// uses. Each block is cut out before the clean-up above runs, so the diagram
// source is never rewritten by math or bold-spacing normalisation. A replay
// never starts a repair on its own.
const renderAnswerChunk = (chunk: string, key: string) => (
    <ReactMarkdown key={key} remarkPlugins={ANSWER_REMARK} rehypePlugins={ANSWER_REHYPE} components={mdComponents}>
        {answerMarkdown(chunk)}
    </ReactMarkdown>
);
const AnswerMarkdown: React.FC<{ children: string }> = ({ children }) => (
    <DiagramAwareMarkdown text={children} renderMarkdown={renderAnswerChunk} />
);

// Bespoke code hero: custom header (language label · technique chip · copy button),
// inner top-edge highlight instead of a drop shadow, line numbers only past 8 lines.
// FIXED WIDTH: the card is always w-full and never grows with content — a long
// unbreakable code line scrolls INSIDE the min-w-0 scroll container rather than
// stretching the card (a flex/grid child's default min-width:auto would otherwise
// let the <pre> push the whole answer column wider).
const CodeHero: React.FC<{ lang: string; code: string; technique?: string }> = ({ lang, code, technique }) => {
    const resolved = mapLanguageForPrism(lang, code);
    const lineCount = code.split('\n').length;
    // Right-edge fade only while there's more code to scroll to — hints "more →"
    // without a hard cut; absent when the block fits.
    const scrollRef = useRef<HTMLDivElement>(null);
    const [overflowRight, setOverflowRight] = useState(false);
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const update = () => setOverflowRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
        update();
        el.addEventListener('scroll', update, { passive: true });
        const ro = new ResizeObserver(update);
        ro.observe(el);
        return () => { el.removeEventListener('scroll', update); ro.disconnect(); };
    }, [code]);
    return (
        <div className="group relative w-full min-w-0 rounded-xl overflow-hidden border border-white/[0.08] ring-1 ring-inset ring-white/[0.05] bg-[#0a0a0d]/90 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)] transition-colors duration-200 hover:border-white/[0.12]">
            <div className="flex items-center gap-2 h-9 px-3 border-b border-white/[0.05] bg-white/[0.02]">
                <span className="text-[11px] uppercase tracking-[0.04em] font-medium text-text-tertiary font-mono select-none cursor-default">
                    {resolved || 'code'}
                </span>
                <div className="flex-1" />
                {technique && (
                    <span className="hidden sm:flex min-w-0 max-w-[340px] items-center text-[11px] font-medium text-white/45 select-none cursor-default" title={technique}>
                        <span className="truncate">{technique}</span>
                    </span>
                )}
                <CopyButton text={code} />
            </div>
            <div
                ref={scrollRef}
                className="code-scroll w-full min-w-0 overflow-x-auto"
                style={overflowRight ? { WebkitMaskImage: 'linear-gradient(to right, #000 calc(100% - 24px), transparent)', maskImage: 'linear-gradient(to right, #000 calc(100% - 24px), transparent)' } : undefined}
            >
                <SyntaxHighlighter
                    language={resolved}
                    style={vividDarkCodeTheme}
                    customStyle={{ margin: 0, borderRadius: 0, fontSize: '13px', lineHeight: '1.6', background: 'transparent', padding: '14px 16px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' }}
                    showLineNumbers={lineCount > 8}
                    lineNumberStyle={{ minWidth: '2.2em', paddingRight: '1.2em', color: 'rgba(255,255,255,0.2)', textAlign: 'right', fontSize: '11px', userSelect: 'none' }}
                >
                    {code}
                </SyntaxHighlighter>
            </div>
        </div>
    );
};

/**
 * Apple-quality coding answer renderer.
 * - Leads with a one-line thesis (first sentence of the approach), then the code.
 * - Technique rides as a chip inside the code header; complexity as an always-visible
 *   chip beneath it — the fact people came for is never behind a click.
 * - Deep reasoning (full approach / dry run / follow-up) collapses into one pill row
 *   with a sliding highlight and a single continuous-height panel (blur-bridged
 *   crossfade when switching, iOS drawer curve for open/close).
 */
const CodingAnswerBlock: React.FC<{ sections: CodingSection[]; firstView?: boolean }> = ({ sections, firstView = false }) => {
    const t = useT();
    const reduce = useReducedMotion();
    const [activeDetail, setActiveDetail] = useState<DetailKind | null>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const pillsRef = useRef<HTMLDivElement>(null);
    const [panelHeight, setPanelHeight] = useState(0);
    // framer-motion resolves layoutId GLOBALLY. The usage tab renders one
    // CodingAnswerBlock per Q&A, so a shared literal id would cross-animate the
    // active-pill highlight between separate answers. Scope it per instance.
    const pillLayoutId = useId();
    // Only play the mount cascade the first time this answer is seen this session.
    const animateMount = firstView && !reduce;

    const tagged = sections.map(s => ({ ...s, kind: classifySection(s.title) }));

    const approach  = tagged.find(s => s.kind === 'approach');
    const technique = tagged.find(s => s.kind === 'technique');
    const code      = tagged.find(s => s.kind === 'code');
    const spoken    = tagged.find(s => s.kind === 'spoken');
    // Sections that only say "N/A" are not shown.
    const others    = tagged.filter(s => s.kind === 'other' && !isNotApplicable(s.body));

    const thesis = approach ? leadingItem(approach.body.trim()) : '';
    // Only surface the full approach as a pill when it says more than the thesis.
    const approachIsRicher = approach ? approach.body.trim().length > thesis.length + 24 : false;

    const parsedCode = code ? extractCodeBlock(code.body) : null;
    // No Technique section (the usual Approach / Code / Complexity answer since
    // 2026-09-29): the chip comes from the technique the Approach names first.
    const techniqueChip = technique
        ? techniqueLabel(technique.body)
        : (approach ? techniqueFromApproach(approach.body) : '');

    const complexitySection = tagged.find(s => s.kind === 'complexity');
    const complexityChip = complexitySection ? extractComplexity(complexitySection.body) : null;

    // Build the ordered detail map. Approach (full) is optional. Complexity is never a
    // pill: it is the cost chip, or nothing when the section has no Big-O in it.
    const detailMap = new Map<DetailKind, CodingSection>();
    if (approach && approachIsRicher) detailMap.set('approach', approach);
    const dryRun = tagged.find(s => s.kind === 'dry-run');
    if (dryRun && !isNotApplicable(dryRun.body)) detailMap.set('dry-run', dryRun);
    const followup = tagged.find(s => s.kind === 'followup');
    if (followup && !isNotApplicable(followup.body)) detailMap.set('followup', followup);

    const availablePills = DETAIL_PILLS.filter(p => detailMap.has(p.kind));
    const activeSection  = activeDetail != null ? detailMap.get(activeDetail) : undefined;

    // Measure active content so the container height animates continuously (no
    // collapse-to-zero flicker) even when switching directly between pills.
    // Key on stable primitives — activeSection is a fresh object each render
    // (detailMap is rebuilt from sections.map), so depending on it would tear
    // down and rebuild the observer on every parent re-render.
    const activeBody = activeSection?.body;
    useEffect(() => {
        if (activeBody == null) { setPanelHeight(0); return; }
        const el = panelRef.current;
        if (!el) return;
        setPanelHeight(el.scrollHeight);
        const ro = new ResizeObserver(() => setPanelHeight(el.scrollHeight));
        ro.observe(el);
        return () => ro.disconnect();
    }, [activeDetail, activeBody]);

    const childVariant = reduce ? MOUNT_CHILD_REDUCED : MOUNT_CHILD;

    // Arrow-key navigation across the pill strip (macOS segmented-control feel).
    const onPillKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
        if (!keys.includes(e.key)) return;
        const btns = pillsRef.current ? Array.from(pillsRef.current.querySelectorAll<HTMLButtonElement>('[role="tab"]')) : [];
        if (!btns.length) return;
        e.preventDefault();
        const currentIdx = btns.findIndex(b => b === document.activeElement);
        let next = currentIdx < 0 ? 0 : currentIdx;
        if (e.key === 'ArrowLeft')  next = (currentIdx - 1 + btns.length) % btns.length;
        if (e.key === 'ArrowRight') next = (currentIdx + 1) % btns.length;
        if (e.key === 'Home')       next = 0;
        if (e.key === 'End')        next = btns.length - 1;
        btns[next]?.focus();
    };

    return (
        <motion.div
            className="flex flex-col gap-4 min-w-0 w-full"
            variants={MOUNT_CONTAINER}
            initial={animateMount ? 'hidden' : false}
            animate="show"
        >
            {/* Thesis — one-line claim, the answer at a glance */}
            {thesis && (
                <motion.p variants={childVariant} className="text-[15px] leading-[1.6] text-text-primary m-0 select-text">
                    {/* Inline markdown: the thesis can carry **bold** and `code`. */}
                    <ReactMarkdown remarkPlugins={[remarkGfm]} components={THESIS_MD_COMPONENTS}>{thesis}</ReactMarkdown>
                </motion.p>
            )}

            {/* Technique — normally the chip in the code card's header. With no code card
                to carry it, it gets its own line so it is never silently dropped. */}
            {technique && !parsedCode && !isNotApplicable(technique.body) && (
                <motion.div variants={childVariant} className="flex flex-col gap-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-white/20 select-none cursor-default">{t('Technique')}</p>
                    <AnswerMarkdown>{technique.body.trim()}</AnswerMarkdown>
                </motion.div>
            )}

            {/* Code — hero block with technique chip + copy button */}
            {parsedCode ? (
                <motion.div variants={childVariant} className="min-w-0 w-full">
                    <CodeHero lang={parsedCode.lang} code={parsedCode.code} technique={techniqueChip} />
                </motion.div>
            ) : code && !isNotApplicable(code.body) ? (
                <motion.div variants={childVariant} className="flex flex-col gap-3 min-w-0 w-full">
                    <AnswerMarkdown>{code.body.trim()}</AnswerMarkdown>
                </motion.div>
            ) : null}

            {/* Complexity — always-visible chip, never behind a click */}
            {complexityChip && (
                <motion.div variants={childVariant} className="flex items-center gap-1.5 -mt-1">
                    <span className="text-[10px] uppercase tracking-[0.1em] font-semibold text-white/25 select-none cursor-default">{t('cost')}</span>
                    <span className="text-[12px] tabular-nums text-text-secondary font-medium select-text font-mono">{renderComplexity(complexityChip)}</span>
                </motion.div>
            )}

            {/* Unrecognised sections — graceful fallthrough */}
            {others.map(s => (
                <motion.div key={s.title} variants={childVariant} className="flex flex-col gap-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-white/20 select-none cursor-default">{plainTitle(s.title)}</p>
                    <AnswerMarkdown>{s.body.trim()}</AnswerMarkdown>
                </motion.div>
            ))}

            {/* The answer to say out loud, when the model wrote it after the template. */}
            {spoken && (
                <motion.div variants={childVariant} className="min-w-0 w-full">
                    <AnswerMarkdown>{spoken.body}</AnswerMarkdown>
                </motion.div>
            )}

            {/* Detail pill strip + continuous-height panel */}
            {availablePills.length > 0 && (
                <motion.div variants={childVariant} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                        <div className="h-px flex-1 bg-white/[0.06]" />
                        {/* Segmented-control semantics: roving tabindex, arrow-key nav */}
                        <div
                            ref={pillsRef}
                            role="tablist"
                            aria-label={t("Answer detail")}
                            className="flex items-center gap-0.5"
                            onKeyDown={onPillKeyDown}
                        >
                            {availablePills.map((pill, i) => {
                                const isActive = activeDetail === pill.kind;
                                // Roving tabindex: the active pill (or the first, when none
                                // active) is the single tab stop; arrows move between the rest.
                                const isTabStop = isActive || (activeDetail == null && i === 0);
                                return (
                                    <button
                                        key={pill.kind}
                                        role="tab"
                                        aria-selected={isActive}
                                        aria-expanded={isActive}
                                        tabIndex={isTabStop ? 0 : -1}
                                        onClick={() => setActiveDetail(prev => prev === pill.kind ? null : pill.kind)}
                                        className={[
                                            'relative inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12.5px] font-medium select-none cursor-default',
                                            'transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.97]',
                                            'focus:outline-none',
                                            isActive ? 'text-text-primary' : 'text-white/35 hover:text-text-tertiary hover:bg-white/[0.04]',
                                        ].join(' ')}
                                    >
                                        {isActive && (
                                            <motion.span
                                                layoutId={`codingActivePill-${pillLayoutId}`}
                                                className="absolute inset-0 rounded-full bg-white/[0.08] ring-1 ring-inset ring-white/[0.06]"
                                                transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }}
                                            />
                                        )}
                                        <span className="relative z-10">{pill.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                        <div className="h-px flex-1 bg-white/[0.06]" />
                    </div>

                    {/* One container; height retargets continuously, content crossfades w/ blur.
                        Open 260ms / close 200ms — exits are quicker than entrances. */}
                    <motion.div
                        animate={{ height: activeSection ? panelHeight : 0 }}
                        transition={reduce
                            ? { duration: 0.12 }
                            : { duration: activeSection ? 0.26 : 0.2, ease: DRAWER_EASE }}
                        style={{ overflow: 'hidden' }}
                    >
                        <div ref={panelRef} className="pt-0.5">
                            <AnimatePresence initial={false} mode="popLayout">
                                {activeSection && (
                                    <motion.div
                                        key={activeDetail ?? 'none'}
                                        initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4, filter: 'blur(3px)' }}
                                        animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
                                        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(3px)' }}
                                        // Content settles just after the box starts opening so it
                                        // never flashes into a not-yet-open panel on switch.
                                        transition={{ duration: 0.18, ease: CROSSFADE_EASE, delay: reduce ? 0 : 0.04 }}
                                    >
                                        <div className="rounded-xl px-4 py-3.5 bg-white/[0.025] border border-white/[0.05] ring-1 ring-inset ring-white/[0.02]">
                                            <AnswerMarkdown>{activeSection.body.trim()}</AnswerMarkdown>
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    </motion.div>
                </motion.div>
            )}
        </motion.div>
    );
};

// The timestamp row under a question bubble and under an answer. One string so
// the two can never drift: h-6 (the row the removed Copy button set) + mt-2 gives
// both the same gap from the card above and the same space before the next one.
const USAGE_TIME_ROW = 'flex items-center h-6 mt-2 opacity-0 translate-y-1 [@media(hover:none)]:opacity-100 transition-all duration-[160ms] ease-out select-none';

// One Q&A pair in the usage/history tab. Owns its first-view entrance (question
// enters from the right, answer settles just after) and the answer's
// hover-revealed timestamp. Copying is the tab's own "Copy usage" — there is no
// per-answer copy. Entrance plays only the first time this interaction is seen
// this session — history is read-mostly, so re-viewing must be instant, never a
// re-cascade.
const UsageInteraction: React.FC<{
    interaction: { timestamp: number; question?: string; answer?: string; images?: string[] };
    id: string;
    staggerDelay: number;
    /** Open preview `index` of `interaction.images` full size. */
    onOpenImage?: (index: number) => void;
}> = ({ interaction, id, staggerDelay, onOpenImage }) => {
    const t = useT();
    const reduce = useReducedMotion();
    const firstView = !seenInteractionIds.has(id);
    useEffect(() => { seenInteractionIds.add(id); }, [id]);

    // Persisted answers can end with the live overlay's [[GIST]] line. History has
    // no use for it, so it is stripped before either renderer sees the answer —
    // no chip, and no stray marker line at the end of a coding answer's last section.
    const answerBody = usageAnswerText(interaction.answer);
    const codingSections = answerBody ? parseCodingTemplate(answerBody) : null;

    const enter = (offset: { x?: number; y?: number }, delay: number) => {
        // Repeat views are always instant. First view: full slide-in normally,
        // opacity-only under reduced-motion.
        if (!firstView) return { initial: false as const, animate: { opacity: 1 } };
        if (reduce) return { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.2 } };
        return { initial: { opacity: 0, ...offset }, animate: { opacity: 1, x: 0, y: 0 }, transition: { duration: 0.32, ease: CROSSFADE_EASE, delay } };
    };

    const images = interaction.images ?? [];

    return (
        <div className="space-y-4">
            {/* User question — contained bubble, enters from the right, selectable */}
            {(interaction.question || images.length > 0) && (
                <div className="group/q flex flex-col items-end">
                    {/* The screenshots this answer used, above the question the way a
                        message shows its attachments. Previews are made when the answer
                        is logged (electron usagePreviews.ts); the screenshots themselves
                        are deleted after the meeting. Click opens one full size. */}
                    {images.length > 0 && (
                        <motion.div {...enter({ x: 8 }, staggerDelay)} className="mb-1.5 flex flex-wrap justify-end gap-1.5 max-w-[80%]">
                            {images.map((src, k) => (
                                <button
                                    key={k}
                                    type="button"
                                    onClick={() => onOpenImage?.(k)}
                                    aria-label={images.length > 1 ? `${t('Screenshot')} ${k + 1} / ${images.length}` : t('Screenshot')}
                                    className="block overflow-hidden rounded-[14px] border border-border-subtle bg-bg-input cursor-zoom-in transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.98]"
                                >
                                    <img src={src} alt="" decoding="async" draggable={false} className="block h-[108px] w-auto max-w-[220px] object-cover" />
                                </button>
                            ))}
                        </motion.div>
                    )}
                    {interaction.question && (<>
                    {/* .lg-bubble.lg-bubble-lavender (ui-components): the website's question
                        card in "The whole call, distilled" — lavender Liquid Glass, deep lavender
                        semibold label, soft lavender glow. Its shape too: there 31px tall at 11px
                        text, 14px side padding, corners 14/4/14/14; scaled by 15/11 here that is
                        a 42px line, 19px padding, corners 19/5.5/19/19. Material and ink live in
                        the CSS; the shape stays here. */}
                    <motion.div {...enter({ x: 8 }, staggerDelay)} className="lg-bubble lg-bubble-lavender px-[19px] py-[9px] rounded-[19px] rounded-tr-[5.5px] max-w-[80%] text-[15px] font-semibold leading-relaxed select-text">
                        {interaction.question}
                    </motion.div>
                    {/* Same row as the answer's timestamp below (USAGE_TIME_ROW): equal
                        height, equal gap from the card above, same reveal rules. */}
                    <div className={`${USAGE_TIME_ROW} justify-end pr-1 [@media(hover:hover)]:group-hover/q:opacity-100 [@media(hover:hover)]:group-hover/q:translate-y-0 group-focus-within/q:opacity-100 group-focus-within/q:translate-y-0`}>
                        <span className="text-[11px] text-text-tertiary cursor-default">{formatTime(interaction.timestamp)}</span>
                    </div>
                    </>)}
                </div>
            )}

            {/* AI answer — open canvas (no bubble): the website's "natively" wordmark,
                then the body full width beneath it, then the hover-revealed timestamp.
                14px tall puts its x-height (7.8px) a touch over the 13px label it replaced. */}
            {interaction.answer && (
                <motion.div {...enter({ y: 8 }, staggerDelay + 0.08)} className="group/a">
                    <div className="mb-2 flex items-center select-none">
                        <NativelyWordmark height={14} className="block shrink-0 text-text-secondary" />
                    </div>
                    <div className="min-w-0">
                        <div className="text-text-secondary text-[15px] leading-relaxed max-w-none select-text">
                            {codingSections
                                ? <CodingAnswerBlock sections={codingSections} firstView={firstView} />
                                : <AnswerMarkdown>{answerBody}</AnswerMarkdown>}
                        </div>
                        {/* Timestamp — bottom-left, revealed on hover/focus-within. Same row
                            as the question's (USAGE_TIME_ROW). */}
                        <div className={`${USAGE_TIME_ROW} [@media(hover:hover)]:group-hover/a:opacity-100 [@media(hover:hover)]:group-hover/a:translate-y-0 group-focus-within/a:opacity-100 group-focus-within/a:translate-y-0`}>
                            <span className="text-[11px] text-text-tertiary cursor-default">{formatTime(interaction.timestamp)}</span>
                        </div>
                    </div>
                </motion.div>
            )}
        </div>
    );
};

/**
 * A Usage screenshot preview, full size: the window dims and the image scales up
 * from 96%; a click outside it, the close button or Esc puts it away. With more
 * than one, ← → (keys or buttons) step through them. role="dialog" also makes the
 * page's own Esc-to-go-back stand down while this is open.
 */
const UsageImageViewer: React.FC<{
    images: string[];
    index: number;
    onIndex: (index: number) => void;
    onClose: () => void;
}> = ({ images, index, onIndex, onClose }) => {
    const t = useT();
    const reduce = useReducedMotion();
    const closeRef = useRef<HTMLButtonElement>(null);
    const count = images.length;
    const step = (d: number) => onIndex((index + d + count) % count);
    useEffect(() => {
        closeRef.current?.focus({ preventScroll: true });
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
            else if (count > 1 && e.key === 'ArrowRight') { e.preventDefault(); step(1); }
            else if (count > 1 && e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [index, count]);
    const navBtn = 'absolute top-1/2 -translate-y-1/2 w-9 h-9 rounded-full inline-flex items-center justify-center bg-white/10 text-white/80 hover:bg-white/20 hover:text-white transition-colors';
    return (
        <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={t('Screenshot')}
            className="fixed inset-0 z-[320] flex items-center justify-center px-16 py-14 bg-black/75"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: CROSSFADE_EASE }}
            onClick={onClose}
        >
            <AnimatePresence initial={false} mode="popLayout">
                <motion.img
                    key={index}
                    src={images[index]}
                    alt=""
                    draggable={false}
                    onClick={(e) => e.stopPropagation()}
                    className="max-w-full max-h-full object-contain rounded-xl shadow-[0_20px_60px_rgba(0,0,0,0.5)]"
                    initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.22, ease: CROSSFADE_EASE }}
                />
            </AnimatePresence>
            <button
                ref={closeRef}
                type="button"
                aria-label={t('Close')}
                onClick={(e) => { e.stopPropagation(); onClose(); }}
                className="absolute top-4 right-4 w-8 h-8 rounded-full inline-flex items-center justify-center bg-white/10 text-white/80 hover:bg-white/20 hover:text-white transition-colors"
            >
                <X className="w-4 h-4" strokeWidth={2} />
            </button>
            {count > 1 && (
                <>
                    <button type="button" aria-label={t('Previous')} onClick={(e) => { e.stopPropagation(); step(-1); }} className={`${navBtn} left-4`}>
                        <ChevronLeft className="w-4 h-4" strokeWidth={2} />
                    </button>
                    <button type="button" aria-label={t('Next')} onClick={(e) => { e.stopPropagation(); step(1); }} className={`${navBtn} right-4`}>
                        <ChevronRight className="w-4 h-4" strokeWidth={2} />
                    </button>
                    <span className="absolute bottom-5 left-1/2 -translate-x-1/2 text-[12px] font-medium text-white/70 tabular-nums select-none">{index + 1} / {count}</span>
                </>
            )}
        </motion.div>
    );
};

// 'your_style': the user's own voice, from the writing samples of the mode the
// meeting ran under. Offered (and the default) only when that mode has samples.
type FollowUpTone = 'professional' | 'warm' | 'concise' | 'friendly' | 'your_style';

/**
 * The notes' actions, in the app's Liquid Glass (ui-components/design.md):
 * Regenerate and Show evidence as small clear-glass buttons — the material the
 * Modes Manager's "New Mode" uses, rim only, the page showing through — and,
 * when the meeting looks like another template, a third of the same at the end
 * of the row: "Regenerate notes as …". Show evidence stays clear glass when
 * on; its label and icon turn the Settings toggle's blue. No template name: the
 * suggestion says what would change, and nothing else here needs it.
 *
 * It replaced a row of flat buttons, a pull-down, and a bordered bar. The
 * suggestion was a solid toggle-blue glass button until 2026-09-29; it now
 * matches its neighbours.
 */
const NotesActions: React.FC<{
    isRegenerating: boolean;
    showEvidence: boolean;
    /** The template the meeting looks like, when it differs from the one used. */
    suggestion: { name: string; needsPro: boolean } | null;
    onRegenerate: () => void;
    onRegenerateAsSuggested: () => void;
    onToggleEvidence: () => void;
    /** More of the same small buttons after Show evidence: Regenerate as, Compare (2026-10-15). */
    children?: React.ReactNode;
}> = ({ isRegenerating, showEvidence, suggestion, onRegenerate, onRegenerateAsSuggested, onToggleEvidence, children }) => {
    const t = useT();
    const reduce = useReducedMotion();
    const isLight = useResolvedTheme() === 'light';
    // The blue here is the Settings on/off switch's, --toggle-on (#6688F5, both
    // themes), not the glass's default action blue. As text on a light page it is
    // darkened a little for contrast, the way Phone Mirror's toggle ink is.
    const toggleInk = isLight ? 'color-mix(in srgb, var(--toggle-on) 80%, #000)' : 'var(--toggle-on)';
    // The Regenerate icon finishes the turn it is on when regenerating ends, rather
    // than snapping back upright mid-rotation: the spin class is dropped at the next
    // iteration boundary (animate-spin is one 1s linear turn per iteration).
    const [spinning, setSpinning] = useState(isRegenerating);
    const regeneratingRef = useRef(isRegenerating);
    regeneratingRef.current = isRegenerating;
    useEffect(() => { if (isRegenerating) setSpinning(true); }, [isRegenerating]);
    const evidenceLabel = showEvidence ? t('Hide evidence') : t('Show evidence');
    return (
        // .mn-notes-actions: the disabled dim eases instead of snapping (index.css).
        <div className="mn-notes-actions w-full flex flex-wrap items-center gap-2 min-w-0">
            <LiquidGlassButton
                variant="clear"
                className="lg-sm"
                onClick={onRegenerate}
                disabled={isRegenerating}
                icon={
                    <RefreshCw
                        className={`w-3.5 h-3.5 ${spinning && !reduce ? 'animate-spin' : ''}`}
                        strokeWidth={2.2}
                        onAnimationIteration={() => { if (!regeneratingRef.current) setSpinning(false); }}
                    />
                }
            >
                {t('Regenerate')}
            </LiquidGlassButton>
            <LiquidGlassButton
                variant="clear"
                // mn-evidence: the toggle-blue ink fades in and out (index.css).
                className="lg-sm mn-evidence"
                // Inline, not a utility class: .lg-button's own `color: inherit` comes
                // later in the cascade and would win over text-accent-primary.
                style={showEvidence ? { color: toggleInk } : undefined}
                onClick={onToggleEvidence}
                aria-pressed={showEvidence}
                // Eye ⇄ crossed eye is the icon swap Copy → Check uses (.t-icon-swap), and the
                // label the text swap its label uses, with the width held on the longer label.
                icon={
                    <span className="t-icon-swap w-3.5 h-3.5" data-state={showEvidence ? 'b' : 'a'} aria-hidden="true">
                        <EyeOff className="t-icon w-3.5 h-3.5" data-icon="a" strokeWidth={2.2} />
                        <Eye className="t-icon w-3.5 h-3.5" data-icon="b" strokeWidth={2.2} />
                    </span>
                }
            >
                <SwapText value={showEvidence ? 'hide' : 'show'} sizers={[t('Show evidence'), t('Hide evidence')]}>
                    {evidenceLabel}
                </SwapText>
            </LiquidGlassButton>
            {children}
            {/* The suggestion settles in (fade, 2px blur, 250ms) when detection offers one
                and fades out quicker (150ms) once it has been taken. Not on the page's
                first paint: the notes' own reveal is already playing then. */}
            <AnimatePresence initial={false}>
                {suggestion && (
                    <motion.div
                        key="suggestion"
                        className="ml-auto max-w-full flex"
                        initial={reduce ? { opacity: 0 } : { opacity: 0, filter: 'blur(2px)' }}
                        animate={{ opacity: 1, filter: 'blur(0px)', transition: { duration: 0.25, ease: [0.22, 1, 0.36, 1] }, transitionEnd: { filter: 'none' } }}
                        exit={{ opacity: 0, transition: { duration: 0.15, ease: [0.22, 1, 0.36, 1] } }}
                    >
                        <LiquidGlassButton
                            variant="clear"
                            // Clear glass like its neighbours; on hover a soft ice-blue wash (.mn-suggest, index.css).
                            className="lg-sm mn-suggest max-w-full"
                            onClick={onRegenerateAsSuggested}
                            disabled={isRegenerating || suggestion.needsPro}
                        >
                            {suggestion.needsPro ? `${suggestion.name} ${t('notes need Natively Pro')}` : `${t('Regenerate notes as')} ${suggestion.name}`}
                        </LiquidGlassButton>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

// The mode's note-section template is the source of truth for the notes layout
// (Summary on top, then the mode's sections). The imposed Decisions/Action-items/
// Open-questions/Risks blocks are kept in the schema (they power the follow-up draft and
// cross-meeting recall) but are NOT rendered as the primary layout. Set true to surface them.
const SHOW_STRUCTURED_BLOCKS = false;

// The labelled "Next steps" block is switched off (2026-08-24 product decision): it
// restated the action items the notes already carry, so every set of notes and every
// follow-up mail ended with the same list twice. The generator-side switches live in
// electron/services/meeting/MeetingSummaryReducer.ts (INCLUDE_NEXT_STEPS),
// FollowUpDraftGenerator.ts and post-call/PostCallWorkflow.ts — flip all four together.
// This renderer-side one also hides the section on meetings that were ALREADY generated
// and saved with it, which the generator-side switches cannot reach.
const SHOW_NEXT_STEPS = false;

// Matches the next-steps note section across built-in templates and user-authored
// sections: "Next steps", "Owners and next steps", "Asks / next steps",
// "What happens next", "Recommended next step". Mirrors isNextStepsSectionTitle()
// in MeetingSummaryReducer.ts (duplicated, not imported — this is renderer code).
/** "Priya, Rob and 3 others": the call's people for the date line. */
const participantsSummary = (names: string[]): string => {
    if (names.length <= 3) return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`;
};

// A template section that is itself the Summary ("Summary", "TL;DR"; not "Study
// summary"). The General mode seeded on new installs has one, so drawing the tldr
// as its own Summary above it showed two (2026-10-31). Same test as notepadView.
const isSummarySectionTitle = (title?: string | null): boolean => /^\s*(?:summary|tl;?\s*dr)\s*:?\s*$/i.test(title || '');

const isNextStepsSectionTitle = (title?: string | null): boolean => {
    const t = (title || '').trim();
    if (!t) return false;
    return /next\s*steps?\b/i.test(t) || /^what\s+happens\s+next\b/i.test(t);
};

interface Evidence { speakerId?: string; speakerName?: string; speaker?: string; timestampMs?: number; timestamp?: number; quote?: string; segmentId?: string }
interface FollowUpDraftObj { type?: string; subject?: string; body: string; tone?: string; styled?: boolean }

interface Meeting {
    id: string;
    title: string;
    date: string;
    duration: string;
    summary: string;
    detailedSummary?: {
        overview?: string;
        actionItems: string[];
        keyPoints: string[];
        actionItemsTitle?: string;
        keyPointsTitle?: string;
        sections?: Array<{ title: string; bullets: string[] }>;
        sectionsV3?: Array<{ id: string; title: string; order?: number; bullets: Array<{ id?: string; text: string; confidence?: 'high' | 'medium' | 'low'; evidence?: Evidence[]; fromUserNotes?: boolean }> }>;
        tldr?: string[];
        whatChanged?: string[];
        decisions?: Array<{ id?: string; text: string; owner?: string; timestampMs?: number; confidence: 'high' | 'medium' | 'low'; evidence?: Evidence[] }>;
        actionItemsV3?: Array<{ id?: string; text: string; owner?: string; deadline?: string; sourceTimestampMs?: number; explicitness: 'explicit' | 'inferred'; confidence: 'high' | 'medium' | 'low'; status?: 'open' | 'done' | 'deferred'; evidence?: Evidence[] }>;
        openQuestions?: Array<{ id?: string; text: string; owner?: string; status: 'open' | 'answered' | 'deferred'; confidence?: 'high' | 'medium' | 'low'; evidence?: Evidence[] }>;
        risks?: Array<{ id?: string; text: string; severity: 'low' | 'medium' | 'high'; confidence?: 'high' | 'medium' | 'low'; evidence?: Evidence[] }>;
        timeline?: Array<{ id?: string; timestampMs?: number; title: string; description?: string; type: string; evidence?: Evidence[] }>;
        sourceQuality?: { transcriptCoverage: number; speakerQuality: 'good' | 'mixed' | 'poor'; actionItemConfidence: 'high' | 'medium' | 'low'; warnings: string[] };
        mode?: { selectedModeId?: string; selectedModeName?: string; selectedTemplateType?: string; detectedModeId?: string; detectedModeName?: string; detectedConfidence?: number; summaryModeUsed?: string };
        generation?: { strategy?: string; chunkCount?: number; durationMs?: number; warnings?: string[] };
        speakerLabels?: Record<string, string>;
        /** Who was in the call (the Meet page's participant list), first to join first. */
        callParticipants?: string[];
        /** speaker id → how sure the call's speaking record was of that name (0..1). */
        speakerConfidence?: Record<string, number>;
        /** Names proposed after the meeting for a voice left unnamed; the rename field starts from one. */
        speakerSuggestions?: Array<{ id: string; name: string; certainty?: string; applied?: boolean }>;
        /** After a Resume: voices that came back under a new number, and who from the first part they may be (lib/speakerMerge.ts). */
        speakerMerges?: Array<{ id: string; candidates: string[] }>;
        crossMeeting?: { stillOpen?: string[] };
        recipes?: Record<string, string>;
        /** Set when the user edited these notes by hand (Regenerate asks first). */
        userEditedAt?: number;
        // Phase 7 — PostCallWorkflow enhancements (schema v2). Backend writes
        // these via buildPostCallEnhancements(); UI renders them when present.
        schemaVersion?: number;
        actionItemsStructured?: Array<{
            id: string;
            text: string;
            owner?: string;
            deadline?: string;
            sourceTimestamp?: number;
        }>;
        // V3 follow-up is a structured object; legacy rows stored a plain string.
        followUpDraft?: FollowUpDraftObj | string;
        coachingInsights?: Array<{
            id: string;
            type: string;
            title: string;
            detail: string;
            severity: 'info' | 'opportunity' | 'warning';
            evidence?: string;
        }>;
    };
    transcript?: Array<{
        speaker: string;
        text: string;
        timestamp: number;
        /** Which of the other side's voices said it (speaker_2…), named in speakerLabels; from the call's speaking record. */
        speakerId?: string;
    }>;
    /** The calendar event this meeting was linked to, as kept at the time (attendees, title, times). */
    calendarEventId?: string | null;
    calendarEvent?: CalendarEventSnapshot;
    usage?: Array<{
        type: 'assist' | 'followup' | 'chat' | 'followup_questions';
        timestamp: number;
        question?: string;
        answer?: string;
        items?: string[];
        /** JPEG data-URL previews of the screenshots the answer used (electron usagePreviews.ts). */
        images?: string[];
    }>;
    summaryStatus?: MeetingSummaryStatus;
    /** What the user typed in the notes window during the meeting, exactly as typed. */
    userNotes?: string;
    /** What it was taken on (2026-11-02): decides where Resume lives (meetingResume.ts). None on older meetings. */
    surface?: 'overlay' | 'notepad';
}

// Mirrors SummaryStatus in electron/services/meeting/MeetingSummaryV3.ts. The
// renderer can't import from electron/, so this copy has to move with it; the
// allow-list below is validated against the same set in
// DatabaseManager.updateSummaryStatus.
type MeetingSummaryStatus =
    | 'queued'
    | 'chunking'
    | 'summarizing_chunks'
    | 'reducing'
    | 'validating'
    | 'completed'
    | 'failed';

// Gate the skeleton on the status ALLOW-LIST, never on "the summary is empty".
// Three separate states persist an empty detailedSummary and must not shimmer:
// a failed generation, the zero-eligible "Chat session" path (which is written
// straight to 'completed'), and pre-column rows whose status is undefined.
const SUMMARY_IN_PROGRESS: ReadonlySet<string> = new Set<MeetingSummaryStatus>([
    'queued',
    'chunking',
    'summarizing_chunks',
    'reducing',
    'validating',
]);

/** Matches the Texts-reveal snippet's fixed 200ms `.is-hiding` fade (index.css). */
const FOLLOW_UP_HIDE_MS = 200;

/** The Follow-up email dialog's layer: ShareMenu's dialogs' 400, above the chat overlay's 300. */
const FOLLOW_UP_DIALOG_LAYER = 400;

/** The text-swap snippet's --text-swap-dur (index.css, .mn-followup). */
const SWAP_MS = 150;

/**
 * A label that swaps in place (transitions.dev text states swap, as keyframes on
 * keyed spans — see .mn-swap in index.css): the old label exits up and blurs,
 * then the new one rises in. `value` keys the swap; `sizers` are every label the
 * slot can show, stacked invisibly so the button holds one width throughout.
 * The first paint never animates.
 */
const SwapText: React.FC<{ value: string; sizers: React.ReactNode[]; children: React.ReactNode }> = ({ value, sizers, children }) => {
    const nodeRef = useRef<React.ReactNode>(children);
    const valueRef = useRef(value);
    const [leaving, setLeaving] = useState<{ key: string; node: React.ReactNode } | null>(null);
    const [swapped, setSwapped] = useState(false);
    useLayoutEffect(() => {
        if (valueRef.current === value) return;
        // nodeRef still holds the previous commit's label (it is updated after paint).
        setLeaving({ key: valueRef.current, node: nodeRef.current });
        valueRef.current = value;
        setSwapped(true);
        const id = setTimeout(() => setLeaving(null), SWAP_MS * 2);
        return () => clearTimeout(id);
    }, [value]);
    useEffect(() => { nodeRef.current = children; });
    return (
        <span className="mn-swap">
            {sizers.map((node, i) => <span key={`z${i}`} aria-hidden="true" className="mn-swap-sizer">{node}</span>)}
            {leaving && <span key={`o${leaving.key}`} aria-hidden="true" className="mn-swap-out">{leaving.node}</span>}
            <span key={`i${value}`} className={swapped ? 'mn-swap-in' : undefined}>{children}</span>
        </span>
    );
};

/** The widest the speaker rename field grows before its text scrolls. */
const SPEAKER_INPUT_MAX_W = 200;

/** The speaker chip ⇄ rename-field morph (--mn-chip-morph-dur in index.css). */
const CHIP_MORPH_MS = 720;

/**
 * The speaker rename field. It is as wide as its text — or, while empty, as the
 * name it replaces, which it shows as the placeholder — so the pill grows and
 * shrinks as you type, easing between widths (.mn-chip-input--animate). It used
 * to be a fixed 112px, which made the pill about four times the chip it opened
 * from. The width is measured off a hidden copy of the text in the same type.
 * The ease is switched on only after the first paint, so the field does not
 * visibly shrink from the browser's default input width as it opens.
 */
const SpeakerNameInput: React.FC<{
    value: string;
    placeholder: string;
    onChange: (value: string) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}> = ({ value, placeholder, onChange, onKeyDown }) => {
    const mirrorRef = useRef<HTMLSpanElement>(null);
    const [width, setWidth] = useState<number | null>(null);
    const [animate, setAnimate] = useState(false);
    useLayoutEffect(() => {
        const el = mirrorRef.current;
        if (!el) return;
        // +2: room for the caret after the last character (and offsetWidth's
        // rounding). offsetWidth, not a rect: layout px, the unit `width` takes,
        // whatever zoom or transform an ancestor applies.
        setWidth(Math.min(SPEAKER_INPUT_MAX_W, el.offsetWidth + 2));
    }, [value, placeholder]);
    useEffect(() => {
        const id = requestAnimationFrame(() => setAnimate(true));
        return () => cancelAnimationFrame(id);
    }, []);
    return (
        <span className="relative inline-flex">
            <span ref={mirrorRef} aria-hidden="true" className="absolute left-0 top-0 invisible whitespace-pre pointer-events-none text-[11px] font-medium">
                {value || placeholder}
            </span>
            <input
                autoFocus
                value={value}
                onChange={e => onChange(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={placeholder}
                style={width != null ? { width } : undefined}
                // font-medium: the chip's own weight, so the name does not change as
                // the chip becomes the field. focus-visible:outline-none, not just
                // outline-none: index.css's app-wide `*:focus-visible` ring comes later
                // and ties on specificity, and a text input is :focus-visible even when
                // clicked — it drew an accent rectangle inside the pill, whose own
                // accent border already says "editing".
                className={`min-w-0 text-[11px] font-medium bg-transparent text-text-primary placeholder:text-text-tertiary outline-none focus-visible:outline-none${animate ? ' mn-chip-input--animate' : ''}`}
            />
        </span>
    );
};

/** The dropdown snippet's --dropdown-close-dur (index.css, .mn-followup). */
const TONE_MENU_CLOSE_MS = 150;

// Tone picker for the follow-up draft. Picking a tone rewrites the draft in it.
// Must be a named component (not an IIFE) so React can track its hooks stably.
// It leads the follow-up sheet's toolbar as quiet text with a ^, brightening
// on hover and while open, no fill behind it. Motion is transitions.dev's menu dropdown: the menu grows
// upward from the trigger's corner and closes quicker and quieter than it opens,
// with .is-closing held for the close duration.
const ToneDropdown: React.FC<{
    followUpTone: FollowUpTone;
    isRegeneratingFollowUp: boolean;
    onSelect: (tone: FollowUpTone) => void;
    /** The meeting's mode has writing samples (Modes Manager): "Your style" is
        offered, last, under a hairline. Only then: with none, it is not offered,
        even for a draft once written in it (the trigger then says "Tone"). */
    offerYourStyle: boolean;
}> = ({ followUpTone, isRegeneratingFollowUp, onSelect, offerYourStyle }) => {
    const t = useT();
    const isLight = useResolvedTheme() === 'light';
    // The menu grows upward, so the last row sits next to the trigger: the presets
    // run formal to casual, and "Your style" (the default) ends the list, set apart.
    const toneOptions: { value: FollowUpTone; label: string }[] = [
        { value: 'professional', label: t('Professional') },
        { value: 'concise',      label: t('Concise')      },
        { value: 'warm',         label: t('Warm')         },
        { value: 'friendly',     label: t('Friendly')     },
        ...(offerYourStyle ? [{ value: 'your_style' as const, label: t('Your style') }] : []),
    ];
    const [open, setOpen] = useState(false);
    const [closing, setClosing] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const trigger = () => rootRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? null;
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const menuId = useId();

    const openMenu = () => {
        clearTimeout(closeTimer.current);
        setClosing(false);
        setOpen(true);
    };
    // `refocus`: hand focus back to the trigger (Escape, a pick) rather than
    // letting it fall to <body> when the menu goes inert.
    const close = (refocus: boolean) => {
        setOpen(false);
        setClosing(true);
        clearTimeout(closeTimer.current);
        closeTimer.current = setTimeout(() => setClosing(false), TONE_MENU_CLOSE_MS);
        if (refocus) trigger()?.focus({ preventScroll: true });
    };
    useEffect(() => () => clearTimeout(closeTimer.current), []);
    // Opening moves focus onto the current tone, so the arrow keys work at once and
    // the trigger's focus ring does not sit around it while the menu is up.
    useEffect(() => {
        if (!open) return;
        const selected = toneOptions.findIndex(o => o.value === followUpTone);
        itemRefs.current[Math.max(0, selected)]?.focus({ preventScroll: true });
        const onDown = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) close(false);
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const onMenuKeyDown = (e: React.KeyboardEvent) => {
        const items = itemRefs.current.filter(Boolean) as HTMLButtonElement[];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const go = (i: number) => { e.preventDefault(); items[(i + items.length) % items.length]?.focus(); };
        if (e.key === 'ArrowDown') go(at + 1);
        else if (e.key === 'ArrowUp') go(at - 1);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(items.length - 1);
        else if (e.key === 'Escape') { e.preventDefault(); close(true); }
        else if (e.key === 'Tab') close(false);
    };

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                className={`mn-fu-tone h-8 flex items-center text-[13px] font-medium transition-[color,opacity,scale] duration-150 disabled:opacity-40 ${open ? 'text-text-primary' : 'text-text-secondary hover:text-text-primary'}`}
                disabled={isRegeneratingFollowUp}
                onClick={() => (open ? close(false) : openMenu())}
                onKeyDown={(e) => { if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !open) { e.preventDefault(); openMenu(); } }}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={menuId}
            >
                <span className="inline-flex items-center gap-1.5">
                    {/* Every tone stacked invisibly in one cell: the trigger is always as wide
                        as the longest label, so the footer never shifts on a pick. */}
                    <span className="grid text-left">
                        {toneOptions.map(o => (
                            <span key={o.value} aria-hidden="true" className="invisible col-start-1 row-start-1">{o.label}</span>
                        ))}
                        <span className="col-start-1 row-start-1">{toneOptions.find(o => o.value === followUpTone)?.label ?? t('Tone')}</span>
                    </span>
                    {/* One "^" (the menu opens upward), "v" while open; it lifts toward
                        the menu on hover, as the send's ^ does (index.css, .mn-fu-tone). */}
                    <ChevronDown
                        className="mn-fu-tone-mark w-3.5 h-3.5 opacity-60"
                        strokeWidth={2.5}
                        style={{ transform: `scaleY(${open ? 1 : -1})` }}
                        aria-hidden="true"
                    />
                </span>
            </button>
            {/* Above the trigger and exactly its width plus the rows' 10px inset each
                side (pulled back by -left-2.5): the tone names start over the label and
                the selected one's check ends under the ^. The trigger is as wide as the
                longest tone, so every name fits. */}
            <div
                id={menuId}
                role="menu"
                data-origin="bottom-left"
                inert={!open}
                onKeyDown={onMenuKeyDown}
                className={`t-dropdown${open ? ' is-open' : closing ? ' is-closing' : ''} absolute -left-2.5 bottom-full mb-1.5 w-[calc(100%+20px)] z-50 p-[3px] rounded-[10px] border ${isLight
                    ? 'bg-white border-black/[0.08] shadow-[0_6px_20px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.06)]'
                    : 'bg-[#2C2C2E] border-white/[0.08] shadow-[0_6px_20px_rgba(0,0,0,0.5),0_1px_2px_rgba(0,0,0,0.3)]'}`}
            >
                {toneOptions.map((opt, i) => {
                    const selected = followUpTone === opt.value;
                    return (
                        <React.Fragment key={opt.value}>
                        {opt.value === 'your_style' && (
                            <div role="separator" className={`mx-[7px] my-[3px] h-px ${isLight ? 'bg-black/[0.08]' : 'bg-white/[0.08]'}`} />
                        )}
                        <button
                            ref={(el) => { itemRefs.current[i] = el; }}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            tabIndex={-1}
                            onClick={() => { close(true); if (!selected) onSelect(opt.value); }}
                            className={`w-full h-7 flex items-center gap-1.5 px-[7px] rounded-[7px] text-left text-[13px] font-medium whitespace-nowrap focus-visible:outline-none transition-colors ${selected
                                ? 'text-text-primary'
                                : 'text-text-secondary hover:text-text-primary focus-visible:text-text-primary'} ${isLight
                                ? 'hover:bg-black/[0.05] focus-visible:bg-black/[0.05]'
                                : 'hover:bg-white/[0.06] focus-visible:bg-white/[0.06]'}`}
                        >
                            <span>{opt.label}</span>
                            {selected && <Check className="ml-auto w-3.5 h-3.5 shrink-0" strokeWidth={2.5} aria-hidden="true" />}
                        </button>
                        </React.Fragment>
                    );
                })}
            </div>
        </div>
    );
};

/** Google's G (as CalendarSettings' GoogleMark). */
const GoogleG: React.FC<{ size: number }> = ({ size }) => (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ flexShrink: 0 }}>
        <g transform="matrix(1, 0, 0, 1, 27.009001, -39.238998)">
            <path fill="#4285F4" d="M -3.264 51.509 C -3.264 50.719 -3.334 49.969 -3.454 49.239 L -14.754 49.239 L -14.754 53.749 L -8.284 53.749 C -8.574 55.229 -9.424 56.479 -10.684 57.329 L -10.684 60.329 L -6.824 60.329 C -4.564 58.239 -3.264 55.159 -3.264 51.509 Z" />
            <path fill="#34A853" d="M -14.754 63.239 C -11.514 63.239 -8.804 62.159 -6.824 60.329 L -10.684 57.329 C -11.764 58.049 -13.134 58.489 -14.754 58.489 C -17.884 58.489 -20.534 56.379 -21.484 53.529 L -25.464 53.529 L -25.464 56.619 C -23.494 60.539 -19.444 63.239 -14.754 63.239 Z" />
            <path fill="#FBBC05" d="M -21.484 53.529 C -21.734 52.809 -21.864 52.039 -21.864 51.239 C -21.864 50.439 -21.734 49.669 -21.484 48.949 L -21.484 45.859 L -25.464 45.859 C -26.284 47.479 -26.754 49.299 -26.754 51.239 C -26.754 53.179 -26.284 54.999 -25.464 56.619 L -21.484 53.529 Z" />
            <path fill="#EA4335" d="M -14.754 43.989 C -12.984 43.989 -11.404 44.599 -10.154 45.789 L -6.734 42.369 C -8.804 40.429 -11.514 39.239 -14.754 39.239 C -19.444 39.239 -23.494 41.939 -25.464 45.859 L -21.484 48.949 C -20.534 46.099 -17.884 43.989 -14.754 43.989 Z" />
        </g>
    </svg>
);

/** Apple Mail's mark (the blue tile, the white envelope), for the macOS Mail row
 *  until the system reports the default mail app's own icon. */
const AppleMailMark: React.FC = () => {
    const id = useId();
    return (
        <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" style={{ flexShrink: 0 }}>
            <defs>
                <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#4FB8FF" />
                    <stop offset="1" stopColor="#1670F5" />
                </linearGradient>
            </defs>
            <rect width="16" height="16" rx="3.6" fill={`url(#${CSS.escape(id)})`} />
            <rect x="3" y="4.6" width="10" height="6.8" rx="1.1" fill="#FFFFFF" />
            <path d="M3.5 5.2 8 8.5l4.5-3.3" fill="none" stroke="#1670F5" strokeOpacity="0.45" strokeWidth="0.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
};

/** Microsoft's four squares, for Outlook (as CalendarSettings' MicrosoftMark). */
const MicrosoftMark: React.FC<{ size: number }> = ({ size }) => (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ flexShrink: 0 }}>
        <path fill="#F25022" d="M2 2h9.5v9.5H2z" />
        <path fill="#7FBA00" d="M12.5 2H22v9.5h-9.5z" />
        <path fill="#00A4EF" d="M2 12.5h9.5V22H2z" />
        <path fill="#FFB900" d="M12.5 12.5H22V22h-9.5z" />
    </svg>
);

// The follow-up sheet's send: "Send with Gmail" and, joined to it, a ^ that
// opens the other ways to send it: Outlook (on the web), and the computer's own
// mail app by its real name and icon (mail-app-info; "Mail app" when the system
// has none to report). One lavender glass pill (.mn-fu-send, index.css); the menu is the tone menu's dropdown, grown upward from the right corner.
// The note the send leaves when Gmail is connected and the To line is empty.
const FU_NO_RECIPIENTS = 'Add who it goes to.';

const FollowUpSendButton: React.FC<{
    label: string;
    /** Every label the send can show (Gmail connected: ask, sending, sent), so the pill holds the widest. */
    labels: string[];
    /** A Gmail send just went: the G turns into a drawn check for a moment. */
    sent: boolean;
    /** The whole control: no draft to send yet. */
    disabled: boolean;
    /** Gmail alone: a send in flight, or no one to send it to. */
    gmailDisabled: boolean;
    gmailTitle?: string;
    mailApp: { name: string; icon?: string } | null;
    onGmail: () => void;
    onOutlook: () => void;
    onMailApp: () => void;
}> = ({ label, labels, sent, disabled, gmailDisabled, gmailTitle, mailApp, onGmail, onOutlook, onMailApp }) => {
    const t = useT();
    const isLight = useResolvedTheme() === 'light';
    const [open, setOpen] = useState(false);
    const [closing, setClosing] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const lens = useLensTracking<HTMLDivElement>();
    const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const menuId = useId();
    // The button itself is Gmail, so the menu holds the others: Outlook, and the
    // computer's mail app by the name and icon the system reports. Until it has
    // reported (or when it cannot), macOS shows Mail, its own default, and
    // Windows a plain "Mail app".
    const items: { key: string; label: string; icon: React.ReactNode; run: () => void }[] = [
        { key: 'outlook', label: 'Outlook', icon: <MicrosoftMark size={14} />, run: onOutlook },
        {
            key: 'mail-app',
            label: mailApp?.name || (isMac ? 'Mail' : t('Mail app')),
            icon: mailApp?.icon
                ? <img src={mailApp.icon} alt="" width={16} height={16} className="shrink-0" draggable={false} />
                : isMac ? <AppleMailMark /> : <Mail className="w-[15px] h-[15px] text-text-secondary" aria-hidden="true" />,
            run: onMailApp,
        },
    ];

    const close = (refocus: boolean) => {
        setOpen(false);
        setClosing(true);
        clearTimeout(closeTimer.current);
        closeTimer.current = setTimeout(() => setClosing(false), TONE_MENU_CLOSE_MS);
        if (refocus) rootRef.current?.querySelector<HTMLButtonElement>('.mn-fu-send-more')?.focus({ preventScroll: true });
    };
    const openMenu = () => {
        clearTimeout(closeTimer.current);
        setClosing(false);
        setOpen(true);
    };
    useEffect(() => () => clearTimeout(closeTimer.current), []);
    useEffect(() => { if (disabled && open) close(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [disabled]);
    // Opening moves focus onto the first app that can send, so the arrow keys work at once.
    useEffect(() => {
        if (!open) return;
        itemRefs.current.find((el) => el && !el.disabled)?.focus({ preventScroll: true });
        const onDown = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) close(false);
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const onMenuKeyDown = (e: React.KeyboardEvent) => {
        const els = itemRefs.current.filter((el): el is HTMLButtonElement => !!el && !el.disabled);
        const at = els.indexOf(document.activeElement as HTMLButtonElement);
        const go = (i: number) => { e.preventDefault(); els[(i + els.length) % els.length]?.focus(); };
        if (e.key === 'ArrowDown') go(at + 1);
        else if (e.key === 'ArrowUp') go(at - 1);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(els.length - 1);
        else if (e.key === 'Escape') { e.preventDefault(); close(true); }
        else if (e.key === 'Tab') close(false);
    };

    return (
        <div ref={rootRef} className="relative">
            {/* One pill in the Usage question's lavender glass (.lg-lavender, re-tinted
                for dark in .mn-fu-send as .lg-bubble-lavender is): two click areas in
                it, the send and the ^, with no line between them. A div wearing the
                glass classes, since a button cannot hold two buttons; the lens follows
                the pointer as on any LiquidGlassButton. */}
            <div
                ref={lens.ref}
                onPointerMove={lens.onPointerMove}
                className="lg-button lg-lavender lg-sm mn-fu-send"
                aria-disabled={disabled || undefined}
            >
                <span className="lg-lens" aria-hidden="true" />
                <span className="lg-content">
                    <button
                        type="button"
                        className="mn-fu-send-main"
                        onClick={onGmail}
                        onFocus={lens.onFocus}
                        disabled={disabled || gmailDisabled}
                        title={gmailTitle}
                    >
                        {/* G → check when a send goes (#09's icon swap, the check drawn by
                            #10's success check, sized down for the pill in index.css), and the
                            label changes in place (#04's text swap) at the widest label's width,
                            so the pill never jumps. */}
                        <span className="t-icon-swap w-[13px] h-[13px]" data-state={sent ? 'b' : 'a'} aria-hidden="true">
                            <span className="t-icon grid place-items-center" data-icon="a"><GoogleG size={13} /></span>
                            <span className="t-icon grid place-items-center" data-icon="b">
                                {sent && (
                                    <span className="t-success-check mn-fu-sent-check" data-state="in">
                                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                                            <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                                        </svg>
                                    </span>
                                )}
                            </span>
                        </span>
                        <SwapText value={label} sizers={labels}>{label}</SwapText>
                    </button>
                    <button
                        type="button"
                        className="mn-fu-send-more"
                        disabled={disabled}
                        onClick={() => (open ? close(false) : openMenu())}
                        onFocus={lens.onFocus}
                        onKeyDown={(e) => { if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !open) { e.preventDefault(); openMenu(); } }}
                        aria-label={t('Other ways to send')}
                        title={t('Other ways to send')}
                        aria-haspopup="menu"
                        aria-expanded={open}
                        aria-controls={menuId}
                    >
                        {/* "^" while closed (the menu opens upward), "v" while open, as the
                            tone's; its motion (flip, hover lift, press) is in index.css. */}
                        <ChevronDown
                            className="w-3.5 h-3.5"
                            strokeWidth={2.5}
                            style={{ transform: `scaleY(${open ? 1 : -1})` }}
                        />
                    </button>
                </span>
            </div>
            <div
                id={menuId}
                role="menu"
                aria-label={t('Other ways to send')}
                data-origin="bottom-right"
                inert={!open}
                onKeyDown={onMenuKeyDown}
                className={`t-dropdown${open ? ' is-open' : closing ? ' is-closing' : ''} absolute right-0 bottom-full mb-1.5 min-w-[168px] z-50 p-1 rounded-[12px] border ${isLight
                    ? 'bg-white border-black/[0.08] shadow-[0_8px_28px_rgba(0,0,0,0.14),0_1px_2px_rgba(0,0,0,0.06)]'
                    : 'bg-[#2C2C2E] border-white/[0.08] shadow-[0_8px_28px_rgba(0,0,0,0.55),0_1px_2px_rgba(0,0,0,0.3)]'}`}
            >
                {items.map((item, i) => (
                    <button
                        key={item.key}
                        ref={(el) => { itemRefs.current[i] = el; }}
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        onClick={() => { close(true); item.run(); }}
                        className={`w-full h-8 flex items-center gap-2.5 px-2.5 rounded-[8px] text-left text-[13px] font-medium whitespace-nowrap text-text-primary focus-visible:outline-none transition-colors disabled:opacity-40 ${isLight
                            ? 'hover:bg-black/[0.05] focus-visible:bg-black/[0.05]'
                            : 'hover:bg-white/[0.07] focus-visible:bg-white/[0.07]'} disabled:hover:bg-transparent`}
                    >
                        <span className="grid place-items-center w-4 h-4 shrink-0">{item.icon}</span>
                        <span className="truncate">{item.label}</span>
                    </button>
                ))}
            </div>
        </div>
    );
};

// One placeholder line. Height is the type's cap height, not its line box, and
// the radius is a full pill — it should read as a stroke of text waiting to be
// set, not as a wireframe block. The tone carries the note's own typographic
// hierarchy (see --mn-skel-* in index.css); the breath lives in `.mn-skel`.
const SkeletonLine: React.FC<{
    w: number | string;
    h?: number;
    tone?: 'strong' | 'base' | 'soft';
    className?: string;
}> = ({ w, h = 10, tone = 'base', className = '' }) => (
    <div
        aria-hidden="true"
        className={`mn-skel ${className}`}
        style={{ width: w, height: h, borderRadius: h / 2, background: `var(--mn-skel-${tone})` }}
    />
);

// Ragged line lengths — an even column of identical bars reads as a loading
// widget; prose has a short last line and sentences that don't end together.
const SKELETON_SECTIONS: ReadonlyArray<ReadonlyArray<string>> = [
    ['94%', '77%', '86%'],
    ['90%', '71%', '83%', '62%'],
    ['88%', '58%'],
];

// Document-order text cascade, paced by VISUAL LINE.
//
// It used to be paced per word, with headings costing a fixed block weight, and
// the whole thing normalised into a 620ms cap. Measured on a representative V3
// note (28 visual lines, 153 animated nodes) that produced a 4ms median step
// against a 160ms fade — a 2.5% stagger, which the eye cannot resolve. Every
// word of a bullet therefore arrived together and the note read as it was
// reported: block by block. The cap had silently crushed the cascade it was
// meant to bound.
//
// The unit is now the visual line, measured after layout (see the cadence
// effect), because that is the unit a reader's eye actually moves in. Words
// sharing a line share one delay; the sweep travels DOWN the note rather than
// along it, which is what iOS/macOS text materialisation reads like.
//
// STEP is the natural line-to-line beat. FLOOR is the reason the old pacing
// failed: normalising into a cap with no lower bound lets the step collapse to
// nothing on a long note. Below ~20ms consecutive lines are indistinguishable,
// so the cap yields to the floor and a very long note simply runs a little past
// it — most of that note is off-screen anyway on the fixed 732px panel.
//
// The step also sets the BAND — how many lines are mid-fade at any instant, which
// is FADE / STEP. That ratio, not the step alone, is what decides whether the
// reveal reads as a continuous sweep or as lines popping one after another:
//
//   step 40 / fade 220  →  ~5 lines   a hard edge stepping down the note
//   step 28 / fade 220  →  ~8 lines   a soft gradient
//   step 36 / fade 320  →  ~9 lines   slower, and softer still  ← current
//
// So slowing the reveal down is done by lengthening BOTH together. Raising the
// step alone would make it slower and MORE stepped, which is the opposite of
// seamless. A 22-line note now settles at ~1.4s (was ~1.1s).
const REVEAL_LINE_STEP_MS = 36;
const REVEAL_LINE_STEP_MIN_MS = 20;
const REVEAL_CASCADE_CAP_MS = 1400;

// The longer leg of the per-line animation. MUST stay in step with
// `mn-line-blur` in src/index.css: the teardown timer is derived from it,
// and a timer that fires early snaps the un-revealed tail to full opacity.
const REVEAL_LINE_FADE_MS = 320;

// Lines are ~20px apart at the tightest text size on this panel (measured on the
// follow-up <pre>), so 5px separates real lines while still absorbing the couple
// of pixels a differently-sized inline (<code>, <strong>) can sit off by. It is
// deliberately NOT large enough to need to absorb a bullet dot's `mt-2` offset —
// dots are excluded from measurement and inherit their bullet's first line.
const REVEAL_LINE_TOLERANCE_PX = 5;

// The cascade cannot start at t=0. This component mounts INSIDE Launcher's
// list → notes transition, whose content layer fades in over 340ms after a 150ms
// delay — so a cascade starting immediately runs, and finishes, behind a panel
// the reader cannot see yet. Measured: the first word animated at panel opacity
// 0.00, and every word of a 30-word note had already settled by the time the
// panel reached full opacity at 533ms. The reveal was real and completely
// invisible.
//
// 300ms is the panel's own delay plus roughly half its fade: the first words land
// as the surface becomes legible and the bulk of the wave plays against a fully
// opaque panel, without ever leaving a visible-but-empty note on screen. It also
// suits the other trigger — the placeholder's 260ms defocus finishes just as the
// words begin.
const REVEAL_START_DELAY_MS = 300;

/** Delay for a unit sitting on visual line `lineIndex`. */
const revealDelayMs = (lineIndex: number, stepMs: number) =>
    Math.round(REVEAL_START_DELAY_MS + lineIndex * stepMs);

/** Line-to-line beat for a note of `lineCount` visual lines. The cap bounds the
 *  envelope on ordinary notes; the floor stops it collapsing on long ones. */
const revealStepFor = (lineCount: number) => Math.round(Math.min(
    REVEAL_LINE_STEP_MS,
    Math.max(REVEAL_LINE_STEP_MIN_MS, REVEAL_CASCADE_CAP_MS / Math.max(1, lineCount - 1)),
));

/** What the cadence effect measures: which visual line each animated unit landed
 *  on, plus the beat that spacing implies. `null` until the first layout pass. */
type RevealCadence = { lineOf: number[]; step: number; lineCount: number };

const HANDOFF_EASE = [0.23, 1, 0.32, 1] as [number, number, number, number];

// The pipeline's real stages, in order. The note is never 0% done (work started
// the moment the meeting ended) and never 100% (it isn't saved yet), so the rail
// is scaled across n+1 slots and can only ever move forward.
const SUMMARY_STAGES: ReadonlyArray<MeetingSummaryStatus> = [
    'queued', 'chunking', 'summarizing_chunks', 'reducing', 'validating',
];

/**
 * The Summary tab while the note is still being written. Deliberately shaped
 * like the finished note rather than like a spinner: same overview block, same
 * "Summary" heading, same bullet rhythm, same follow-up card, same line boxes.
 *
 * One intentional divergence from the Company Intel skeleton it's modelled on:
 * that panel prints its section headers as real text because its sections are
 * fixed. A meeting's come from the mode template in `sectionsV3` and are unknown
 * until generation finishes, so every header below "Summary" is a bar rather
 * than a guessed title.
 */
const MeetingNotesSkeleton: React.FC<{
    status: MeetingSummaryStatus | undefined;
    still: boolean;
    t: (text: string) => string;
}> = ({ status, still, t }) => {
    const statusLabel =
        status === 'chunking' ? t('Reading the transcript')
        : status === 'summarizing_chunks' ? t('Summarizing')
        : status === 'reducing' ? t('Pulling it together')
        : status === 'validating' ? t('Checking it against the transcript')
        : t('Writing your notes');

    const stage = SUMMARY_STAGES.indexOf(status as MeetingSummaryStatus);
    const progress = ((stage < 0 ? 0 : stage) + 1) / (SUMMARY_STAGES.length + 1);

    // Sections lift in on a short ease-out stagger, the same beat the real
    // note's cards use. Reduced motion keeps the fade and drops the travel.
    const enter = (i: number) => (still
        ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 0.2 } }
        : {
            initial: { opacity: 0, y: 8 },
            animate: { opacity: 1, y: 0 },
            transition: { duration: 0.28, ease: [0.23, 1, 0.32, 1] as [number, number, number, number], delay: 0.05 * i },
        });

    // h-[23px] is the real bullet's line box (text-sm x leading-relaxed), so the
    // list keeps its exact height when the sentences arrive — the rows swap in
    // place instead of the page growing under the reader.
    const bullet = (dot: { className?: string; style?: React.CSSProperties }, w: string, key: React.Key) => (
        <li key={key} className="flex items-start gap-3">
            <div className={`mn-skel shrink-0 mt-2 w-1.5 h-1.5 rounded-full ${dot.className ?? ''}`} style={dot.style} />
            <div className="h-[23px] flex items-center min-w-0 flex-1">
                <SkeletonLine w={w} />
            </div>
        </li>
    );

    return (
        // No aria-busy here: it tells assistive tech to hold announcements until
        // it flips to false, and this whole region unmounts the moment the notes
        // land — it would never flip, so the progress label would never be read.
        <div role="status" aria-live="polite" data-generating="true">
            <span className="sr-only">{statusLabel}</span>

            {/* Overview prose + its rule. The real note opens with this block, so
                leaving it out floats everything below it ~240px up the page and
                drops it again the moment the notes land. */}
            <motion.div {...enter(0)} className="pb-5 border-b border-border-subtle" aria-hidden="true">
                {['97%', '99%', '93%', '46%'].map((w, i) => (
                    <div key={i} className="h-[23px] flex items-center">
                        <SkeletonLine w={w} />
                    </div>
                ))}
            </motion.div>

            {/* Sits where the real note's toolbar sits, so nothing jumps when the
                toolbar replaces it. The rail is the honest part: the pipeline
                reports five real stages, so show which one you're on instead of
                a dot that pulses and says nothing. */}
            <motion.div {...enter(1)} className="mt-6 mb-6 flex items-center gap-2.5" aria-hidden="true">
                <div className="h-[3px] w-11 rounded-full overflow-hidden shrink-0" style={{ background: 'var(--mn-skel-base)' }}>
                    <motion.div
                        className="h-full w-full rounded-full bg-accent-primary"
                        style={{ transformOrigin: 'left center' }}
                        initial={{ scaleX: still ? progress : 0 }}
                        animate={{ scaleX: progress }}
                        // Apple's move/reposition spring: critically damped,
                        // response 0.4. No bounce — nothing was flicked, and a
                        // progress rail that overshoots is lying twice.
                        transition={still ? { duration: 0 } : { type: 'spring', bounce: 0, duration: 0.4 }}
                    />
                </div>
                <AnimatePresence initial={false} mode="wait">
                    <motion.span
                        key={statusLabel}
                        initial={still ? { opacity: 0 } : { opacity: 0, y: 3 }}
                        animate={still ? { opacity: 1 } : { opacity: 1, y: 0 }}
                        exit={still ? { opacity: 0 } : { opacity: 0, y: -3 }}
                        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                        className="text-[11px] font-medium text-text-tertiary"
                    >
                        {statusLabel}
                    </motion.span>
                </AnimatePresence>
            </motion.div>

            {/* "Summary" is the one heading the note always has, so it's real text. */}
            <motion.section {...enter(2)} className="mb-8">
                <h2 className="text-lg font-semibold text-text-primary mb-4">{t('Summary')}</h2>
                <ul className="space-y-3">
                    {SKELETON_SECTIONS[0].map((w, i) => bullet({ className: 'bg-blue-400/70' }, w, i))}
                </ul>
            </motion.section>

            {SKELETON_SECTIONS.slice(1).map((widths, si) => (
                <motion.section key={si} {...enter(3 + si)} className="mb-8">
                    {/* h-7 matches the text-lg heading's line box, so the real title
                        lands without shifting the bullets under it. */}
                    <div className="h-7 flex items-center mb-4">
                        <SkeletonLine w={si === 0 ? 168 : 132} h={13} tone="strong" />
                    </div>
                    <ul className="space-y-3">
                        {widths.map((w, i) => bullet({ style: { background: 'var(--text-secondary)', opacity: 0.5 } }, w, i))}
                    </ul>
                </motion.section>
            ))}

            {/* Follow-up draft — header bar plus the one-line Generate hint. The draft
                itself is written on demand, so the notes never arrive with its card. */}
            <motion.section {...enter(5)} className="mb-8">
                <div className="h-7 flex items-center mb-3">
                    <SkeletonLine w={118} h={13} tone="strong" />
                </div>
                {/* h-5 is the hint's own line box (text-[12.5px] x leading-relaxed). */}
                <div className="h-5 flex items-center">
                    <SkeletonLine w={236} h={9} tone="soft" />
                </div>
            </motion.section>
        </div>
    );
};

/** The tabs, in the order they sit in the tab row — the swap travels by it. */
const NOTES_TABS = ['summary', 'yours', 'transcript', 'usage'] as const;
type NotesTab = typeof NOTES_TABS[number];

/** How long a transcript line stays marked after an evidence jump lands on it,
 *  before its highlight fades (--mn-hl-out in index.css). Counted from when the
 *  scroll settles: timing it from the click, as before, spent most of it on the
 *  scroll itself. */
const JUMP_HIGHLIGHT_HOLD_MS = 1500;

/** The Summary cards' stagger (--duration-stagger). */
const CARD_STAGGER_MS = 40;

interface MeetingDetailsProps {
    meeting: Meeting;
    onBack: () => void;
    onOpenSettings: () => void;
    /** Open on the Transcript tab, scrolled to the line nearest this timestamp. */
    initialMomentMs?: number;
    /**
     * The "ask about this meeting" chat opened or closed. The host raises this
     * page above its header while it is open, so the chat's dim covers the whole
     * window the way the dim behind Settings and the toasters does.
     */
    onChatOpenChange?: (open: boolean) => void;
    // The Home list reads titles from the DB; tell it to re-read after a rename.
    onTitleSaved?: () => void;
}

const MeetingDetails: React.FC<MeetingDetailsProps> = ({ meeting: initialMeeting, initialMomentMs, onChatOpenChange, onBack, onTitleSaved }) => {
    const t = useT();
    const isLight = useResolvedTheme() === 'light';
    // We need local state for the meeting object to reflect optimistic updates
    const [baseMeeting, setMeeting] = useState<Meeting>(initialMeeting);
    // Earlier versions of the notes (kept by Regenerate), one tab each, and the
    // one shown. Showing a version swaps only the notes; everything else on the
    // page (title, transcript, speaker names) stays the meeting's own.
    const [notesVersions, setNotesVersions] = useState<Array<{ id: number; label: string; createdAt: number; detailedSummary: any }>>([]);
    const [versionKey, setVersionKey] = useState<VersionKey>('current');
    const shownVersion = versionKey === 'current' ? null : (notesVersions.find(v => v.id === versionKey) ?? null);
    const meeting = useMemo<Meeting>(() => (shownVersion
        ? { ...baseMeeting, detailedSummary: { ...shownVersion.detailedSummary, speakerLabels: baseMeeting.detailedSummary?.speakerLabels } }
        : baseMeeting), [baseMeeting, shownVersion]);
    // Changes when what the notes SAY changes (Regenerate keeps the meeting and
    // version, not the words), so the rating reloads for new notes, but not for
    // a follow-up draft or a speaker rename.
    const ratedNotesKey = useMemo(() => notesContentKey(meeting.detailedSummary), [meeting.detailedSummary]);
    // Thumbs sampling: asked above the current notes while they are new, for
    // about one meeting in ten, the same meetings every time (notesFeedback.ts).
    const promptRating = useMemo(
        () => versionKey === 'current' && shouldPromptRating(baseMeeting.id, baseMeeting.detailedSummary, Date.now()),
        [versionKey, baseMeeting.id, baseMeeting.detailedSummary],
    );
    const [activeTab, setActiveTab] = useState<NotesTab>('summary');
    // How the tab panel arrives after the reader switches tabs (see switchTab):
    // from the side of travel, or a plain fade. null until the first switch, so
    // neither the first paint nor a jump that opens straight onto a tab
    // (initialMomentMs) animates underneath Launcher's own page transition.
    const [tabSwap, setTabSwap] = useState<{ dir: -1 | 1; fadeOnly: boolean } | null>(null);
    // Whether the Summary cards rise in with the note's reveal. True for the
    // first render of the notes in this open; a tab switch turns it off, so a
    // return to Summary never replays it — unless the notes are still being
    // written, in which case they mount fresh when they land and should.
    const [cardsEntrance, setCardsEntrance] = useState(true);
    const mainRef = useRef<HTMLElement | null>(null);
    const transcriptListRef = useRef<HTMLDivElement | null>(null);
    const [query, setQuery] = useState('');
    const [isChatOpen, setIsChatOpen] = useState(false);
    // Usage tab: the screenshot preview being viewed full size (UsageImageViewer).
    const [imageViewer, setImageViewer] = useState<{ images: string[]; index: number } | null>(null);
    // The connected calendar account's first name: what the transcript calls the
    // user when the meeting has no saved `me` label (resolveSpeakerName). Null = "Me".
    // Same cleanup as the main process's calendarSpeakerLabels (never an address).
    const [calendarUserName, setCalendarUserName] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        window.electronAPI?.getCalendarStatus?.()
            .then((s) => {
                // First name only, like the main process's labels (firstNameOf):
                // "Evin", not the account's "Evin John Ignatious".
                const name = (s?.connected ? s.name ?? '' : '').replace(/\s+/g, ' ').trim();
                if (live) setCalendarUserName(name && !name.includes('@') ? name.split(' ')[0].slice(0, 80) : null);
            })
            .catch(() => { if (live) setCalendarUserName(null); });
        return () => { live = false; };
    }, []);
    // Tell the host, and take it back on the way out: the page unmounts with
    // the chat still open when the user goes back to the list.
    // The screenshot viewer rides the same lift: its dim covers the whole window,
    // header included, exactly like the chat's.
    useEffect(() => {
        onChatOpenChange?.(isChatOpen || imageViewer != null);
    }, [isChatOpen, imageViewer, onChatOpenChange]);
    useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange]);
    const [submittedQuery, setSubmittedQuery] = useState('');
    // Rises with every question sent. The same words sent again (after an error, say) changed
    // nothing in submittedQuery, so the chat never saw the second try (2026-12-24).
    const [submittedSeq, setSubmittedSeq] = useState(0);

    // Esc goes back to the meeting list (no visible hint). It yields to anything
    // else Esc should close first: the meeting chat, a field being edited, an open
    // dialog, and — checked after this tick, since Settings and the search pill
    // register their listeners later — any handler that already claimed the key.
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented || isChatOpen) return;
            // A synthetic Escape dispatched on window has no element target.
            const el = e.target instanceof Element ? e.target : null;
            if (el?.closest('input, textarea, select, [contenteditable="true"]')) return;
            if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
            timer = setTimeout(() => { if (!e.defaultPrevented) onBack(); }, 0);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => { window.removeEventListener('keydown', onKeyDown); clearTimeout(timer); };
    }, [isChatOpen, onBack]);

    // Stable client-side keys for the action-item and key-point lists. The
    // persisted shape is string[], so React keyed the rows by index, but the
    // onEnter handler splices a new empty row in mid-list — shifting indices
    // and causing React to reuse the wrong EditableTextBlock instance for the
    // shifted rows (focus, draft text, and selection jump to the wrong row).
    // Same bug class as issue #253; keep the ids array in lockstep with the
    // items array via state updates rather than a ref so React re-renders
    // see the post-splice ordering atomically.
    const [actionItemKeys, setActionItemKeys] = useState<string[]>(() =>
        (initialMeeting.detailedSummary?.actionItems ?? []).map(() => genMessageId()),
    );
    const [keyPointKeys, setKeyPointKeys] = useState<string[]>(() =>
        (initialMeeting.detailedSummary?.keyPoints ?? []).map(() => genMessageId()),
    );

    const isV3Summary = meeting.detailedSummary?.schemaVersion === 3;
    // The user typed notes in the meeting: "Your notes" shows them as typed.
    const hasUserNotes = !!meeting.userNotes?.trim();
    const v3Actions = meeting.detailedSummary?.actionItemsV3 || [];
    const v3Decisions = meeting.detailedSummary?.decisions || [];
    const v3Questions = meeting.detailedSummary?.openQuestions || [];
    const v3Risks = meeting.detailedSummary?.risks || [];
    const v3Tldr = meeting.detailedSummary?.tldr || [];
    const templateHasSummary = (meeting.detailedSummary?.sectionsV3 || []).some((s) => s.bullets?.length > 0 && isSummarySectionTitle(s.title));
    // The notes' sections: the template's, or with no template (no mode active, none picked in
    // the notepad) Decisions and Action items from the call's own lists (fallbackNoteSections).
    const templateSections = meeting.detailedSummary?.sectionsV3 || [];
    const noteSections: typeof templateSections = templateSections.length > 0
        ? templateSections
        : fallbackNoteSections(meeting.detailedSummary as any) as unknown as typeof templateSections;
    const v3WhatChanged = meeting.detailedSummary?.whatChanged || [];
    const v3Mode = meeting.detailedSummary?.mode;
    const v3SummaryStatus = meeting.summaryStatus;

    // Post-meeting generation state. `isSummaryGenerating` drives the skeleton;
    // `hasRenderableNotes` keeps the failure card off a meeting whose V3 pass
    // failed but whose V2 fallback still produced something worth showing.
    const isSummaryGenerating = SUMMARY_IN_PROGRESS.has(v3SummaryStatus ?? '');
    const hasRenderableNotes = Boolean(
        isV3Summary
        || meeting.detailedSummary?.overview?.trim()
        || (meeting.detailedSummary?.actionItems?.length ?? 0) > 0
        || (meeting.detailedSummary?.keyPoints?.length ?? 0) > 0,
    );
    const showSummaryFailure = v3SummaryStatus === 'failed' && !hasRenderableNotes;


    // Normalize follow-up draft (object in V3, legacy string).
    const rawFollowUp = meeting.detailedSummary?.followUpDraft;
    // An email: plain text on screen, in Copy and in the Gmail link, so model markdown (**Problem:**) is stripped once, here.
    const followUpBody = plainEmailText(typeof rawFollowUp === 'string' ? rawFollowUp : (rawFollowUp?.body || ''));
    const followUpSubject = typeof rawFollowUp === 'string' ? undefined : rawFollowUp?.subject;
    const followUpDraftTone = (typeof rawFollowUp === 'string' ? undefined : rawFollowUp?.tone) as FollowUpTone | undefined;
    const hasFollowUpDraft = followUpBody.trim().length > 0;
    // Written in the user's own voice: the samples of the mode this meeting ran
    // under (Modes Manager, "Follow-ups in your style"). No switch: a mode with
    // samples uses them, so there is nothing here to turn off.
    const followUpStyled = typeof rawFollowUp === 'object' && rawFollowUp?.styled === true;

    // Regenerate / evidence-jump / speaker-rename UI state.
    const [isRegenerating, setIsRegenerating] = useState(false);
    const [isRegeneratingFollowUp, setIsRegeneratingFollowUp] = useState(false);
    // Selected follow-up tone, shown in the selector. Seeded from the saved draft's tone.
    const [followUpTone, setFollowUpTone] = useState<FollowUpTone>(followUpDraftTone || 'professional');
    // Whether the mode this meeting ran under (General when none is recorded) has
    // writing samples (Modes Manager): then "Your style" is in the tone list, and
    // the first draft is written in it. Main resolves the mode, as the draft does.
    const followUpStyleModeId: string | undefined = (meeting.detailedSummary as any)?.mode?.selectedModeId;
    const [modeHasStyle, setModeHasStyle] = useState(false);
    // The last Generate / Regenerate of the draft came back without one.
    const [followUpFailed, setFollowUpFailed] = useState(false);
    // The first draft's entrance. 'armed' when the first draft is asked for: once
    // it lands, the "Writing…" line fades out (FOLLOW_UP_HIDE_MS), then 'reveal'
    // brings Subject and the message in (.mn-fu-land). A draft already
    // saved when the notes open never arms, so it never animates.
    const [followUpEntrance, setFollowUpEntrance] = useState<'none' | 'armed' | 'reveal'>('none');
    // Bumped when a Regenerate / tone change rewrites an existing draft, so the new
    // text settles in (the sheet's message is keyed by it) instead of snapping.
    const [followUpBodyKey, setFollowUpBodyKey] = useState(0);
    useEffect(() => {
        if (followUpEntrance !== 'armed' || !hasFollowUpDraft) return;
        const id = setTimeout(() => setFollowUpEntrance('reveal'), FOLLOW_UP_HIDE_MS);
        return () => clearTimeout(id);
    }, [followUpEntrance, hasFollowUpDraft]);
    const [showEvidence, setShowEvidence] = useState(false);
    const [pendingScrollTs, setPendingScrollTs] = useState<number | null>(null);
    // "Search past meetings" opens a meeting AT the line that matched: land on the
    // Transcript tab and reuse the evidence jump (scroll + highlight the nearest
    // line). Keyed on the meeting too, so a second hit in another meeting re-jumps.
    useEffect(() => {
        if (typeof initialMomentMs !== 'number') return;
        // Not a swap: this lands during Launcher's page transition.
        setTabSwap(null);
        setActiveTab('transcript');
        setPendingScrollTs(initialMomentMs);
    }, [initialMeeting.id, initialMomentMs]);
    const [editingSpeaker, setEditingSpeaker] = useState<string | null>(null);
    const [speakerDraft, setSpeakerDraft] = useState('');
    // A chip ⇄ rename-field swap morphs one pill in place: whichever arrives
    // starts at the width the other had on screen (@starting-style,
    // .mn-chip-morph-in / -out) and eases to its own. Cleared once the morph is
    // done, so a later remount (a tab switch back) does not replay it.
    const [chipMorph, setChipMorph] = useState<{ id: string; from: number } | null>(null);
    useEffect(() => {
        if (!chipMorph) return;
        const t = setTimeout(() => setChipMorph(null), CHIP_MORPH_MS + 150);
        return () => clearTimeout(t);
    }, [chipMorph]);
    // Armed for exactly one materialisation: on mount when the notes are already
    // there, and again the moment generation finishes. Dropped when the cascade
    // ends, after which React renders plain strings — so no span survives into
    // selection, copy, or a later re-render.
    const [revealing, setRevealing] = useState(false);
    // Measured in a layout pass, not derivable at render time — which line each
    // animated unit landed on once the text had actually wrapped. `null` means
    // "not measured yet": the first pass renders the units held invisible and
    // this effect supplies the delays before the browser ever paints them.
    const [cadence, setCadence] = useState<RevealCadence | null>(null);
    const notesRef = useRef<HTMLDivElement | null>(null);
    const prefersReducedMotion = useReducedMotion();

    useEffect(() => {
        if (isSummaryGenerating || !hasRenderableNotes) { setRevealing(false); setCadence(null); return; }
        setRevealing(true);
        setCadence(null);
    }, [isSummaryGenerating, hasRenderableNotes]);

    // The placeholder defocuses out on this Framer exit, on a layer that unmounts
    // straight after — so it can leave no filter behind — while the note itself
    // materialises word by word underneath (see revealWords / index.css). The
    // words carry the focus work: an additional 6px blur on the whole layer would
    // nest under each word's own 2px blur and compound both.
    //
    // AnimatePresence runs in popLayout mode so the outgoing layer leaves flow on
    // the same frame the exit starts — animating `position` by hand left one frame
    // with BOTH layers in flow, and that momentary reflow was enough to send the
    // tab row's shared-layout indicator flying across the header.
    const handoffExit = prefersReducedMotion
        ? { opacity: 0, transition: { duration: 0.16 } }
        : { opacity: 0, filter: 'blur(6px)', transition: { duration: 0.26, ease: HANDOFF_EASE } };
    const revealOn = revealing && !prefersReducedMotion;

    // ── Cadence measurement ────────────────────────────────────────────────
    // Runs BEFORE paint, so the two passes are invisible: pass 1 renders every
    // animated unit carrying `data-rw` and held at opacity 0 (`.mn-line-hold`),
    // this reads where each one actually landed, and the setState re-render
    // supplies the delays. React owns the spans throughout — nothing is written
    // into the DOM behind its back, so an unrelated re-render mid-cascade cannot
    // strip the delays off again.
    //
    // Measurement is scoped to the NOTES FLOW, and the title is placed ahead of it
    // by construction rather than by geometry. That is not a shortcut — measuring
    // across the two boxes is unsound, in both available coordinate systems:
    //
    //   • Viewport rects: the title lives in a `position: sticky` header. The notes
    //     also land under a reader already watching the placeholder — the other
    //     trigger REVEAL_START_DELAY_MS was tuned for — and by then <main> may be
    //     scrolled. A stuck title does not scroll away, so its rect top lands BELOW
    //     content that precedes it in document order, the monotonic grouping never
    //     advances, and the whole prefix collapses onto one line. Measured at
    //     scrollTop 260: title + both overview lines all arrived together.
    //   • offsetTop: no better. Chrome reports a sticky element's STUCK offset, so
    //     the title measured 352 against the overview's 232 — same collapse, and
    //     the chain walk needed to compare depths buys nothing.
    //
    // Within the notes flow nothing is sticky, so a plain rect delta is exact, and
    // it is a DIFFERENCE — immune to the translate/scale Launcher's page transition
    // may still be applying while this runs. The title is always the line above
    // that flow, which needs no measuring at all.
    useLayoutEffect(() => {
        if (!revealOn) { setCadence(null); return; }
        if (cadence) return;
        const root = notesRef.current;
        if (!root) return;
        const units = root.querySelectorAll<HTMLElement>('[data-rw]');
        if (!units.length) { setCadence({ lineOf: [], step: REVEAL_LINE_STEP_MS, lineCount: 1 }); return; }

        const originTop = root.getBoundingClientRect().top;
        const lineOf: number[] = [];
        // Line 0 is the title, which sits above this flow and is not measured, so
        // the first measured line is line 1.
        let lineIndex = 0;
        let lineTop = -Infinity;
        // Document order is also visual order here, so a top that has moved further
        // down than the tolerance starts a new line and nothing needs sorting.
        for (const unit of units) {
            const top = unit.getBoundingClientRect().top - originTop;
            if (top > lineTop + REVEAL_LINE_TOLERANCE_PX) { lineIndex += 1; lineTop = top; }
            lineOf[Number(unit.dataset.rw)] = lineIndex;
        }
        const lineCount = lineIndex + 1;
        setCadence({ lineOf, step: revealStepFor(lineCount), lineCount });
    }, [revealOn, cadence]);

    // Teardown, derived from the cadence that was actually assigned rather than
    // from a cap — the floor lets a long note run past CAP, and a timer that
    // fires early would drop `revealing`, re-render plain strings, and snap the
    // un-revealed tail to full opacity mid-sweep.
    useEffect(() => {
        if (!revealing || !cadence) return;
        const settles = revealDelayMs(Math.max(0, cadence.lineCount - 1), cadence.step) + REVEAL_LINE_FADE_MS;
        const id = setTimeout(() => setRevealing(false), settles + 80);
        return () => clearTimeout(id);
    }, [revealing, cadence]);

    // The cascade allocator. A plain `let` in the render body: recomputed from
    // scratch on every render, so it needs no ref and is StrictMode-safe. The JSX
    // below is built in document order, so the counter walks the note the way a
    // reader does, and the index it hands out is the key the measured `lineOf`
    // table is read back with.
    let revealSlot = 0;

    /** Props for one animated unit at reveal index `idx`: invisible while the
     *  cadence is being measured, then animating on its measured line. */
    const revealAt = (idx: number): { className: string; style?: React.CSSProperties; 'data-rw'?: number } => {
        if (!cadence) return { className: 'mn-line-hold', 'data-rw': idx };
        return {
            className: 'mn-line-cascade',
            style: { animationDelay: `${revealDelayMs(cadence.lineOf[idx] ?? 0, cadence.step)}ms` },
            'data-rw': idx,
        };
    };

    /** Body text, materialising line by line. The two passes render DIFFERENT
     *  shapes, on purpose:
     *
     *  Pass 1 gives every word its own span, because that is the only way to see
     *  where the text wrapped — the measurement reads one box per word.
     *
     *  Pass 2 emits ONE span per visual line. Once the grouping is known the
     *  per-word spans have no job left, and collapsing them is what makes the
     *  cascade cheap: a representative note goes from 188 animated nodes and 376
     *  running animations to 29 and 58. Measured: the cascade's own frame cost at
     *  the start of the sweep roughly halves. It also looks better — the blur now
     *  covers a whole line as one surface instead of leaving a per-word island at
     *  every space.
     *
     *  Line breaks are preserved because the concatenated text is byte-identical
     *  and inline elements do not affect line breaking; the whitespace a break
     *  falls on is kept with the line before it. */
    const revealWords = (text: string): React.ReactNode => {
        if (!revealOn) return text;
        const runs = splitIntoWordRuns(text);
        if (!cadence) {
            return runs.map((run, i) => (run.isWord
                ? <span key={i} {...revealAt(revealSlot++)}>{run.text}</span>
                : <React.Fragment key={i}>{run.text}</React.Fragment>));
        }
        const out: React.ReactNode[] = [];
        let buf = '';
        let line: number | null = null;
        const flush = () => {
            if (!buf) return;
            out.push(
                <span
                    key={out.length}
                    className="mn-line-cascade"
                    style={{ animationDelay: `${revealDelayMs(line ?? 0, cadence.step)}ms` }}
                >{buf}</span>,
            );
            buf = '';
        };
        for (const run of runs) {
            if (run.isWord) {
                const at = cadence.lineOf[revealSlot++] ?? 0;
                if (line !== null && at !== line) flush();
                line = at;
            }
            buf += run.text;
        }
        flush();
        return out;
    };

    /** The title. It leads the cascade on line 0 by construction: it lives in the
     *  sticky header, a box that cannot be soundly measured against the notes flow
     *  (see the cadence effect), and it is unconditionally the line above it. Takes
     *  no reveal index, because it is never measured. */
    const revealLead = (): { cls: string; style?: React.CSSProperties } => {
        if (!revealOn) return { cls: '' };
        if (!cadence) return { cls: ' mn-line-hold' };
        return { cls: ' mn-line-cascade', style: { animationDelay: `${revealDelayMs(0, cadence.step)}ms` } };
    };

    /** A unit that is measured as a whole — a heading whose words must not be
     *  split. Occupies one line of the cascade. */
    const revealBlock = (): { cls: string; style?: React.CSSProperties; 'data-rw'?: number } => {
        if (!revealOn) return { cls: '' };
        const { className, style, ...rest } = revealAt(revealSlot++);
        return { cls: ` ${className}`, style, ...rest };
    };

    /** A unit that must NOT be measured, because its own box does not sit on the
     *  line it belongs to — the bullet dots carry `mt-2`, which would otherwise
     *  either split a line or force the grouping tolerance wide enough to merge
     *  two real ones. `idx` is the reveal index of the first word of the bullet
     *  text the dot introduces, so the dot lands exactly with it. */
    const revealWith = (idx: number): { cls: string; style?: React.CSSProperties } => {
        if (!revealOn) return { cls: '' };
        if (!cadence) return { cls: ' mn-line-hold' };
        return {
            cls: ' mn-line-cascade',
            style: { animationDelay: `${revealDelayMs(cadence.lineOf[idx] ?? 0, cadence.step)}ms` },
        };
    };

    /** An opacity-only floor under a subtree whose text is wrapped word by word.
     *  It is MEASURED like any other unit — its own box top is the top of its first
     *  line of text, so it clusters onto that line and can only ever hide text that
     *  would otherwise have popped in at t=0.
     *
     *  It deliberately does NOT read `lineOf[revealSlot]`. ReactMarkdown renders in
     *  a child pass, so the word spans inside this container are allocated their
     *  indices long AFTER this function runs — the slot counter here points at an
     *  unrelated later unit, which would hold the overview hidden past its own
     *  words' delays. Measuring the container sidesteps the ordering entirely. */
    const revealGuard = (): { cls: string; style?: React.CSSProperties; 'data-rw'?: number } => {
        if (!revealOn) return { cls: '' };
        const { className, style, ...rest } = revealAt(revealSlot++);
        return { cls: className === 'mn-line-hold' ? ' mn-line-hold' : ' mn-line-guard', style, ...rest };
    };

    /** ReactMarkdown renders the overview, so its text never passed through
     *  `revealWords` and the whole paragraph — the largest slab of prose in the
     *  note — arrived as one block. This maps the string children of every
     *  text-bearing element through the cascade. Elements are visited in render
     *  order, which is document order, so the slot counter stays coherent. */
    const revealMarkdownChildren = (children: React.ReactNode): React.ReactNode => {
        if (!revealOn) return children;
        return React.Children.map(children, (child) =>
            (typeof child === 'string' ? revealWords(child) : child));
    };

    // Keep the view live while the note is still being written. The meeting row
    // changes underneath us — the status advances queued → … → completed and the
    // notes land in one write — but this component seeds from a prop and never
    // re-reads it, and Launcher's `meetings-updated` handler refreshes only the
    // list, not the open meeting. Without this the placeholder would never resolve.
    //
    // Both signals are needed. `meetings-updated` now fires on completion AND on
    // hard failure, which makes both swaps immediate — but the stage advances
    // (queued → chunking → reducing → …) are written straight to SQLite and never
    // broadcast, so on the listener alone the progress rail would sit frozen for
    // the whole generation. The poll reads those, and backstops any notification
    // that never arrives. Both are torn down the moment generation ends.
    useEffect(() => {
        if (!isSummaryGenerating) return;
        let cancelled = false;
        const refresh = async () => {
            try {
                const fresh = await window.electronAPI?.getMeetingDetails?.(meeting.id) as Meeting | undefined;
                if (cancelled || !fresh) return;
                // Re-seed the row-key arrays alongside the notes: they were built
                // from the empty placeholder, so the legacy lists would otherwise
                // render with undefined keys the first time real items arrive.
                if (!SUMMARY_IN_PROGRESS.has(fresh.summaryStatus ?? '')) {
                    setActionItemKeys((fresh.detailedSummary?.actionItems ?? []).map(() => genMessageId()));
                    setKeyPointKeys((fresh.detailedSummary?.keyPoints ?? []).map(() => genMessageId()));
                }
                setMeeting(fresh);
            } catch { /* swallow — the next tick retries */ }
        };
        // Back off rather than stop. Each read here also ends an abandoned
        // generation: get-meeting-details settles a row left "being written" with
        // no pass writing it (#778, MeetingPersistence.settleAbandonedNotes), and a
        // running pass always ends, because each of its calls is time-boxed. A slow
        // one (a long meeting, or the provider fallback chain) can run past ten
        // minutes, so the poll widens to 30s instead of retiring: a view that had
        // stopped listening would keep the placeholder up after the notes landed.
        // Widening costs nothing (a local sqlite read).
        const startedMs = Date.now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const schedule = () => {
            const delay = Date.now() - startedMs < 600_000 ? 2_000 : 30_000;
            timer = setTimeout(async () => {
                await refresh();
                if (!cancelled) schedule();
            }, delay);
        };
        schedule();
        const off = window.electronAPI?.onMeetingsUpdated?.(() => { void refresh(); });
        return () => { cancelled = true; if (timer) clearTimeout(timer); off?.(); };
    }, [isSummaryGenerating, meeting.id]);

    const loadNotesVersions = async () => {
        try {
            const list = await window.electronAPI?.getMeetingNotesVersions?.(meeting.id);
            setNotesVersions(Array.isArray(list) ? list : []);
        } catch { /* no versions shown */ }
    };
    useEffect(() => {
        setVersionKey('current');
        void loadNotesVersions();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [meeting.id]);

    const reloadMeeting = async () => {
        try {
            const fresh = await window.electronAPI?.getMeetingDetails?.(meeting.id);
            if (fresh) {
                setMeeting(fresh as Meeting);
                // Keep the tone selector in sync with the regenerated draft.
                const fu = (fresh as Meeting).detailedSummary?.followUpDraft;
                const tone = typeof fu === 'string' ? undefined : fu?.tone;
                if (tone === 'professional' || tone === 'warm' || tone === 'concise' || tone === 'friendly' || tone === 'your_style') setFollowUpTone(tone);
            }
        } catch { /* swallow */ }
    };

    // Back to the notepad, and Resume (2026-11-02, services/meeting/meetingResume.ts).
    // Both wait while another meeting runs: it owns the notepad and the microphone.
    const [meetingRunning, setMeetingRunning] = useState(false);
    useEffect(() => {
        const api = window.electronAPI;
        let cancelled = false;
        api?.getMeetingActive?.().then((active) => { if (!cancelled) setMeetingRunning(!!active); }).catch(() => { /* assume none */ });
        const off = api?.onMeetingStateChanged?.((d) => setMeetingRunning(!!d?.isActive));
        return () => { cancelled = true; off?.(); };
    }, []);
    // A resumed meeting is saved again under this id at its Stop: pick up the new
    // notes being written (the generation poll above takes it from there) and the
    // earlier notes kept as a version.
    useEffect(() => {
        if (isSummaryGenerating) return;
        const off = window.electronAPI?.onMeetingsUpdated?.(async () => {
            try {
                const fresh = await window.electronAPI?.getMeetingDetails?.(meeting.id) as Meeting | undefined;
                if (fresh && SUMMARY_IN_PROGRESS.has(fresh.summaryStatus ?? '')) {
                    setMeeting(fresh);
                    void loadNotesVersions();
                }
            } catch { /* the page keeps what it shows */ }
        });
        return () => { off?.(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isSummaryGenerating, meeting.id]);
    const [resumeBusy, setResumeBusy] = useState(false);
    const [resumeNotice, setResumeNotice] = useState<string | null>(null);
    useEffect(() => {
        if (!resumeNotice) return;
        const timer = setTimeout(() => setResumeNotice(null), 4_000);
        return () => clearTimeout(timer);
    }, [resumeNotice]);
    const resumeProblem = (code?: string): string => (
        code === 'meeting-running' ? t('Stop the meeting that is running first.')
            : code === 'not-found' ? t('This meeting could not be found.')
                    : code === 'mic-permission-denied' ? t('Natively needs microphone access to record.')
                        : t('Could not resume this meeting.')
    );
    // Overlay meetings resume here; a notepad meeting resumes in the notepad (and
    // older meetings, which never stored it, count as overlay meetings).
    const resumeOnPage = resumeSpot(baseMeeting.surface) === 'page';
    // Notes still being written do not hold Resume back: the resumed Stop writes
    // them over the whole meeting (meetingResume.resumeBlockReason).
    const resumeDisabled = meetingRunning || resumeBusy;
    const resumeHint = meetingRunning ? t('Stop the meeting that is running first')
        : t('Keep recording into this meeting');
    const resumeMeeting = async () => {
        if (resumeDisabled) return;
        setResumeBusy(true);
        try {
            const result = await resumeSavedMeeting(meeting.id);
            if (!result.success) setResumeNotice(resumeProblem(result.code));
        } catch {
            setResumeNotice(resumeProblem());
        } finally {
            setResumeBusy(false);
        }
    };
    const openInNotepad = async () => {
        if (meetingRunning) return;
        try {
            const result = await window.electronAPI?.notesWindowOpenSavedMeeting?.(meeting.id);
            if (result && !result.success) setResumeNotice(result.code === 'meeting-running' ? t('Stop the meeting that is running first.') : t('Could not open the notepad.'));
        } catch {
            setResumeNotice(t('Could not open the notepad.'));
        }
    };

    // Set when regenerating AS the auto-detected mode was refused because that mode
    // needs Pro (the same gate as switching to it) — the suggestion then says so
    // instead of spinning and silently doing nothing.
    const [detectedNeedsPro, setDetectedNeedsPro] = useState(false);

    // Regenerate as (2026-10-15): every template the user has, from the Modes
    // Manager. A template main refused for want of Pro (the same gate as the
    // suggestion above, notesTemplateGate.ts) is marked, and the page says so
    // with the way to the plans.
    const [templateModes, setTemplateModes] = useState<Array<{ id: string; name: string; templateType: string }>>([]);
    useEffect(() => {
        let live = true;
        window.electronAPI?.modesGetAll?.()
            .then((list) => { if (live && Array.isArray(list)) setTemplateModes(list.map((m) => ({ id: m.id, name: m.name, templateType: m.templateType }))); })
            .catch(() => { /* no picker */ });
        return () => { live = false; };
    }, []);
    const [templatesNeedingPro, setTemplatesNeedingPro] = useState<ReadonlySet<string>>(() => new Set());
    const [gatedTemplateName, setGatedTemplateName] = useState<string | null>(null);
    // A refusal is only remembered until the plan changes: buying Pro, entering
    // a key, or a trial starting or ending forgets it (main checks again anyway).
    useEffect(() => {
        const forget = () => {
            setTemplatesNeedingPro(new Set());
            setGatedTemplateName(null);
            setDetectedNeedsPro(false);
        };
        const offs = [
            window.electronAPI?.onLicenseStatusChanged?.(forget),
            window.electronAPI?.onTrialStarted?.(forget),
            window.electronAPI?.onTrialEnded?.(forget),
        ];
        return () => { for (const off of offs) { try { off?.(); } catch { /* gone */ } } };
    }, []);

    // Compare (2026-10-15): two versions side by side as A and B, blind until
    // the pick (main: services/meeting/notesCompare.ts).
    const [compare, setCompare] = useState<{ id: string; a: any; b: any } | null>(null);
    const [compareReveal, setCompareReveal] = useState<CompareReveal | null>(null);
    const [compareBusy, setCompareBusy] = useState(false);
    useEffect(() => { setCompare(null); setCompareReveal(null); }, [baseMeeting.id]);
    const openCompare = async () => {
        const pair = comparePair(versionKey, notesVersions);
        if (!pair || compareBusy || !window.electronAPI?.compareMeetingNotesStart) return;
        setCompareBusy(true);
        try {
            const started = await window.electronAPI.compareMeetingNotesStart({ meetingId: baseMeeting.id, versions: pair });
            if (started) { setCompareReveal(null); setCompare(started); }
        } catch { /* nothing to compare */ } finally { setCompareBusy(false); }
    };
    const pickCompare = async (choice: 'A' | 'B' | 'same', reason: string) => {
        if (!compare || compareBusy || !window.electronAPI?.compareMeetingNotesPick) return;
        setCompareBusy(true);
        try {
            const res = await window.electronAPI.compareMeetingNotesPick({ id: compare.id, choice, ...(reason.trim() ? { reason: reason.trim() } : {}) });
            if (res) {
                setCompareReveal(res);
                // The losing version is gone (an earlier winner became the notes):
                // show the current notes and the tabs that are left.
                if (res.removed != null) {
                    setVersionKey('current');
                    await Promise.all([reloadMeeting(), loadNotesVersions()]);
                }
            }
        } catch { /* the pick stays open */ } finally { setCompareBusy(false); }
    };

    // Regenerating over notes the user edited asks first (the edits go; the
    // current version stays in its tab). Holds the request until answered.
    const [pendingRegenerate, setPendingRegenerate] = useState<{ target?: string | { templateType?: string; modeId?: string } } | null>(null);

    const handleRegenerate = async (target?: string | { templateType?: string; modeId?: string }, confirmed = false) => {
        if (isRegenerating || !window.electronAPI?.regenerateMeetingSummary) return;
        if (!confirmed && notesWereEdited(baseMeeting.detailedSummary)) {
            setPendingRegenerate({ target });
            return;
        }
        const opts = typeof target === 'string' ? { templateType: target } : target;
        setIsRegenerating(true);
        try {
            const res = await window.electronAPI.regenerateMeetingSummary(
                meeting.id,
                opts && (opts.templateType || opts.modeId) ? opts : undefined,
            );
            if (res?.success) {
                await reloadMeeting();
                await loadNotesVersions();
                setVersionKey('current');
                setGatedTemplateName(null);
                // It went through this time (Pro or a trial since): no longer marked.
                const okId = opts?.modeId;
                if (okId) setTemplatesNeedingPro((prev) => { if (!prev.has(okId)) return prev; const next = new Set(prev); next.delete(okId); return next; });
            } else if (res?.error === 'pro_required') {
                // From the picker: that template is marked and the page says why.
                // Otherwise the suggestion's own refusal, as before.
                const picked = opts?.modeId && opts.modeId !== v3Mode?.detectedModeId
                    ? templateModes.find((m) => m.id === opts.modeId) : undefined;
                if (picked) {
                    setTemplatesNeedingPro((prev) => new Set(prev).add(picked.id));
                    setGatedTemplateName(picked.name);
                } else setDetectedNeedsPro(true);
            }
        } catch { /* swallow */ } finally { setIsRegenerating(false); }
    };

    // ── Editing the follow-up ──
    // The sheet's Subject and message are fields. An edit is saved with the
    // meeting on blur and when the sheet closes; Reset drops it. Both send
    // buttons use the text on screen, edited or not, and tell main it was used:
    // an edited body then becomes a writing sample for "Follow-ups in your
    // style" (one per meeting, outputs/followUpEdit.ts). An edit stays pending
    // (on screen, and in the sends) until main has saved it; a failed save
    // keeps it and says so, with a retry (meeting/outputsView.ts).
    const [fuText, setFuText] = useState<FollowUpText | null>(null);
    const [fuSaveError, setFuSaveError] = useState<string | null>(null);
    // What the sheet shows and the sends use: the pending edit, else what is saved.
    const fuShownSubject = fuText?.subject ?? followUpSubject ?? '';
    const fuShownBody = fuText?.body ?? followUpBody;
    const followUpText = () => ({ subject: fuShownSubject, body: fuShownBody });
    const saveFollowUp = async (used: boolean) => {
        const pending = fuText;
        const api = window.electronAPI?.meetingOutputs;
        if (!api) return;
        const changes = followUpChanges(pending, { subject: followUpSubject, body: followUpBody });
        const changed = changes.subject !== undefined || changes.body !== undefined;
        if (!changed) {
            // Nothing to save (or only an emptied body, which is not saved): show what is saved.
            if (pending) setFuText(null);
            setFuSaveError(null);
            if (!used) return;
        }
        let res: Awaited<ReturnType<typeof api.saveFollowUpEdit>> | null = null;
        try {
            res = await api.saveFollowUpEdit({ meetingId: meeting.id, ...changes, used });
        } catch { res = null; }
        if (res?.ok && res.draft) {
            const saved = res.draft;
            setMeeting(prev => ({ ...prev, detailedSummary: { ...prev.detailedSummary!, followUpDraft: saved } }));
        }
        if (!changed || !pending) return;
        setFuText((cur) => settleFollowUpSave(cur, pending, res).pending);
        setFuSaveError(settleFollowUpSave(null, pending, res).error);
    };
    const editFollowUp = (patch: { subject?: string; body?: string }) =>
        setFuText((cur) => ({ subject: cur?.subject ?? followUpSubject ?? '', body: cur?.body ?? followUpBody, ...patch }));

    // Whether the follow-up sends through Gmail (connected in Settings › Connectors), and how far a send got.
    const [gmailSend, setGmailSend] = useState<{ connected: boolean; state: 'idle' | 'confirm' | 'sending' | 'sent'; message?: string }>({ connected: false, state: 'idle' });
    useEffect(() => {
        let live = true;
        // Locked (no Pro or trial: connectors are Pro) sends through Gmail's compose window instead, as when not connected.
        void window.electronAPI?.connectors?.getGmailStatus?.().then((g) => { if (live && g) setGmailSend((cur) => ({ ...cur, connected: !!g.connected && !g.locked })); }).catch(() => {});
        return () => { live = false; };
    }, [meeting.id]);

    // The follow-up's recipients: everyone on the meeting's calendar invite.
    const followUpTo = followUpRecipients(meeting?.calendarEvent?.attendees);
    // The sheet's To line: the invite's people to start with, then whatever is
    // typed there. Sends go to the addresses in it (comma or space separated).
    const [fuToDraft, setFuToDraft] = useState<string | null>(null);
    const fuToRowRef = useRef<HTMLSpanElement>(null);
    const fuToInputRef = useRef<HTMLInputElement>(null);
    useEffect(() => { setFuToDraft(null); }, [meeting.id]);
    const fuToShown = fuToDraft ?? followUpTo.map((r) => r.email).join(', ');
    const fuToList = () => fuToShown.split(/[,;\s]+/).filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a));
    // The email travels in the link, and Windows opens no link over 2,081 characters:
    // about 280 words, or 50 in Hindi or Chinese. A longer one opened nothing and said
    // nothing (until 2026-12-25). It is copied, and the window opens without it.
    const openFilledIn = async (body: string, open: (body: string) => Promise<boolean>) => {
        setGmailSend((g) => ({ ...g, message: undefined }));
        if (await open(body)) return;
        const copied = await copyText(body).then(() => true, () => false);
        const opened = await open('');
        setGmailSend((g) => ({
            ...g,
            message: !copied ? 'Could not copy. Select the text and copy it instead.'
                : opened ? 'The email is too long to fill in, so it was copied. Paste it into the message.'
                    : 'No mail app opened. The email is on your clipboard instead.',
        }));
    };
    // Gmail's compose window, addressed and filled in, in the calendar's own
    // Google account (followUpRecipients.mjs says why Gmail over mailto).
    const emailFollowUp = async () => {
        // Gmail connected (Settings › Connectors): send from the user's own Gmail.
        // Two presses, so a stray click never emails a client: the first asks,
        // the second sends what is on screen.
        if (gmailSend.connected) {
            if (gmailSend.state === 'sending') return;
            // No one to send it to: say so where it is fixed (#12's shake on the To
            // line, the cursor put in it) rather than greying the button out.
            if (fuToList().length === 0) {
                setGmailSend((g) => ({ ...g, state: 'idle', message: FU_NO_RECIPIENTS }));
                const row = fuToRowRef.current;
                if (row) { row.classList.remove('t-notice-shake'); void row.offsetWidth; row.classList.add('t-notice-shake'); }
                fuToInputRef.current?.focus();
                return;
            }
            if (gmailSend.state !== 'confirm') {
                setGmailSend((g) => ({ ...g, state: 'confirm', message: undefined }));
                window.setTimeout(() => setGmailSend((g) => (g.state === 'confirm' ? { ...g, state: 'idle' } : g)), 5000);
                return;
            }
            const { subject, body } = followUpText();
            setGmailSend((g) => ({ ...g, state: 'sending' }));
            void saveFollowUp(true);
            const res = await window.electronAPI?.connectors?.sendGmailFollowUp({ meetingId: meeting.id, to: fuToList(), subject, body }).catch(() => undefined);
            setGmailSend((g) => (res?.ok
                ? { ...g, state: 'sent', message: undefined }
                : { ...g, state: 'idle', message: res?.message || 'The email was not sent. Try again.' }));
            // "Sent" and its check stay a moment, then the button is the send again.
            if (res?.ok) window.setTimeout(() => setGmailSend((g) => (g.state === 'sent' ? { ...g, state: 'idle' } : g)), 2400);
            return;
        }
        // Read before the await: the text on screen when the button was pressed.
        const { subject, body } = followUpText();
        void saveFollowUp(true);
        const status = await window.electronAPI?.getCalendarStatus?.().catch(() => null);
        const to = fuToList();
        const account = status?.connected ? status.email : undefined;
        await openFilledIn(body, async (text) => !!(await window.electronAPI?.openExternal?.(gmailComposeUrl({ to, subject, body: text, account })))?.ok);
    };
    // "Send with default client": the system's mail app (Mail, Outlook…), filled in.
    const mailFollowUp = async () => {
        const { subject, body } = followUpText();
        void saveFollowUp(true);
        const to = fuToList().join(',');
        await openFilledIn(body, async (text) => !!(await window.electronAPI?.openMailto?.({ to, subject, body: text }).catch(() => undefined))?.success);
    };
    // Outlook on the web's compose window, filled in (the send menu).
    const outlookFollowUp = async () => {
        const { subject, body } = followUpText();
        void saveFollowUp(true);
        const to = fuToList();
        await openFilledIn(body, async (text) => !!(await window.electronAPI?.openExternal?.(outlookComposeUrl({ to, subject, body: text })))?.ok);
    };

    const handleRegenerateFollowUp = async (tone?: FollowUpTone) => {
        if (isRegeneratingFollowUp || !window.electronAPI?.regenerateMeetingFollowUp) return;
        setIsRegeneratingFollowUp(true);
        setFollowUpFailed(false);
        // Only a FIRST draft gets the entrance; a Regenerate rewrites the card in place.
        const rewriting = hasFollowUpDraft;
        if (!rewriting && !prefersReducedMotion) setFollowUpEntrance('armed');
        try {
            const res = await window.electronAPI.regenerateMeetingFollowUp(meeting.id, tone);
            if (res?.success) {
                await reloadMeeting();
                if (rewriting) setFollowUpBodyKey(k => k + 1);
            }
            else { setFollowUpFailed(true); setFollowUpEntrance('none'); }
        } catch { setFollowUpFailed(true); setFollowUpEntrance('none'); } finally { setIsRegeneratingFollowUp(false); }
    };

    // The header's Follow-up email button. One press is the email: with no draft
    // yet it opens the dialog and starts writing one (in "Your style" or the mode's
    // tone, as Generate did), and the dialog shows it being written.
    const [followUpOpen, setFollowUpOpen] = useState(false);
    // Another meeting: no "Your style" until its own mode answers, never the last one's.
    useEffect(() => { setModeHasStyle(false); }, [meeting.id]);
    // Asked each time the sheet opens (the only place the picker is), so samples
    // added or removed in the Modes Manager since then show (or drop) "Your style".
    useEffect(() => {
        if (!followUpOpen) return;
        let live = true;
        const api = (window.electronAPI as any)?.meetingOutputs;
        if (!api?.getWritingStyleForMeeting) { setModeHasStyle(false); return; }
        api.getWritingStyleForMeeting(meeting.id)
            .then((st: { sampleCount?: number } | null) => { if (live) setModeHasStyle(!!st && (st.sampleCount || 0) > 0); })
            .catch(() => { if (live) setModeHasStyle(false); });
        return () => { live = false; };
    }, [meeting.id, followUpStyleModeId, followUpOpen]);
    // Settings › Advanced › Genie animation: the sheet opens with the genie, or its own scale-up.
    const genieOn = useGenieAnimationEnabled();
    // The computer's own mail app by name and icon, for the send menu; read once,
    // the first time the sheet opens.
    const [mailApp, setMailApp] = useState<{ name: string; icon?: string } | null>(null);
    const mailAppAsked = useRef(false);
    useEffect(() => {
        if (!followUpOpen || mailAppAsked.current) return;
        mailAppAsked.current = true;
        void window.electronAPI?.getMailAppInfo?.().then((info) => { if (info?.name) setMailApp(info); }).catch(() => {});
    }, [followUpOpen]);
    const openFollowUp = () => {
        setFollowUpOpen(true);
        if (!hasFollowUpDraft && !isRegeneratingFollowUp) void handleRegenerateFollowUp();
    };
    // Regenerate: the email written again from the notes, in the tone on the picker
    // (without it a rewrite fell back to the default and lost a picked tone). It
    // drops unsaved edits and puts the invite's people back on the To line.
    const resetFollowUp = () => {
        if (isRegeneratingFollowUp) return;
        setFuText(null);
        setFuSaveError(null);
        setFuToDraft(null);
        void handleRegenerateFollowUp(followUpTone);
    };

    // A rename covers every id the person was saved under (one chip, lib/speakerMerge.ts).
    const handleSaveSpeakerLabel = async (chip: SpeakerChip, name: string) => {
        await saveSpeakerLabels(renameSpeaker(meeting.detailedSummary?.speakerLabels, chip, name));
    };
    const saveSpeakerLabels = async (next: Record<string, string>) => {
        setMeeting(prev => ({ ...prev, detailedSummary: { ...(prev.detailedSummary as any), speakerLabels: next } }));
        setEditingSpeaker(null);
        try {
            const res = await window.electronAPI?.updateMeetingSpeakerLabels?.(meeting.id, next);
            // With "Speaker labels" on, the backend has rewritten the saved notes
            // and action items with the new name — reload so they show it now.
            if (res?.notesUpdated) await reloadMeeting();
        } catch { /* swallow */ }
    };

    // Resolve a transcript segment's display name using saved speaker labels.
    // The mic is always the user: without a saved `me` label (a rename, or the
    // name a newer meeting saved with), it shows the connected calendar
    // account's name, and "Me" when no calendar is connected.
    const resolveSpeakerName = (rawSpeaker: string): string => {
        const labels = meeting.detailedSummary?.speakerLabels || {};
        const lower = (rawSpeaker || '').toLowerCase();
        const id = /^(user|me)$/.test(lower) ? 'me' : (/^(interviewer|them|other|system|assistant)$/.test(lower) ? 'speaker_1' : lower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'unknown');
        if (labels[id]) return labels[id];
        if (id === 'me') return calendarUserName || 'Me';
        if (id === 'speaker_1') return 'Speaker 1';
        const voice = /^speaker_(\d+)$/.exec(id);
        if (voice) return `Speaker ${voice[1]}`;
        return rawSpeaker || 'Speaker';
    };

    const evidenceTimestamp = (evidence?: Evidence[]): number | undefined => {
        const first = evidence?.[0];
        if (!first) return undefined;
        return typeof first.timestampMs === 'number' ? first.timestampMs : (typeof first.timestamp === 'number' ? first.timestamp : undefined);
    };

    // Transcript timestamps are absolute epoch ms (Date.now()); the earliest segment is the
    // meeting start. Use it to render evidence times as a relative m:ss offset into the meeting.
    const meetingStartMs = React.useMemo(() => {
        const ts = (meeting.transcript || []).map(t => t.timestamp).filter(t => typeof t === 'number' && t > 0);
        return ts.length ? Math.min(...ts) : 0;
    }, [meeting.transcript]);

    // Render a (possibly absolute-epoch) timestamp as a relative m:ss into the meeting.
    const formatEvidenceTime = (ts?: number): string => {
        if (typeof ts !== 'number') return '';
        // Epoch-ms values are huge; subtract meeting start. Already-relative small values pass through.
        const rel = ts > 1e11 && meetingStartMs > 0 ? ts - meetingStartMs : ts;
        return formatDuration(Math.max(0, rel));
    };

    const evidenceLabel = (evidence?: Evidence[]) => {
        const first = evidence?.[0];
        if (!first) return '';
        const time = formatEvidenceTime(evidenceTimestamp(evidence));
        const rawWho = first.speakerName || first.speaker || '';
        // Evidence saved before the user was named says "Me": show it the way the transcript does.
        const who = /^(me|user)$/i.test(rawWho.trim()) ? resolveSpeakerName('me') : rawWho;
        const quote = first.quote ? `“${first.quote}”` : '';
        return [time, who, quote].filter(Boolean).join(' · ');
    };

    // A tab switch the reader asked for. The new tab eases in from the side of
    // travel — a tab to the right comes in from the right — and the Summary
    // cards stand down until the notes next arrive for real.
    const switchTab = (next: NotesTab) => {
        if (next === activeTab) return;
        const dir = NOTES_TABS.indexOf(next) > NOTES_TABS.indexOf(activeTab) ? 1 : -1;
        const fadeOnly = next === 'usage'
            && (meeting.usage ?? []).some((u, i) => !seenInteractionIds.has(`${u.timestamp}-${i}`));
        const swap = () => {
            setTabSwap({ dir, fadeOnly });
            setCardsEntrance(isSummaryGenerating);
            setActiveTab(next);
        };
        // Leaving Transcript mid-jump drops the jump: its effect's cleanup only
        // cancels the hold, so a still-pending line would skip the next tab's
        // scroll-to-top and be scrolled to and re-marked on the way back.
        const main = mainRef.current;
        if (next !== 'transcript' && pendingScrollTs != null && main) {
            setPendingScrollTs(null);
            // And stop its glide first. A smooth scroll outlives the tab swap and
            // the scroll-to-top: the new tab read 0 for a frame, then the glide
            // carried it to its bottom (measured: Usage at 78px, its max). Any
            // instant scroll stops it, but only if that stop reaches the
            // compositor BEFORE the content changes — issued in the same frame as
            // the swap it is lost. So stop now and swap on the next frame (0px).
            main.scrollBy({ top: 0, behavior: 'instant' });
            requestAnimationFrame(swap);
            return;
        }
        swap();
    };

    // Each tab opens at its top: a scrolled Summary used to open Transcript part
    // way down. A layout effect, so it lands before the new tab paints. Skipped
    // for an evidence jump, which scrolls to its line instead. (A jump still
    // gliding when the reader leaves is stopped in switchTab, not here.)
    useLayoutEffect(() => {
        if (pendingScrollTs == null && mainRef.current) mainRef.current.scrollTop = 0;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab]);

    // Evidence jump: bring the matched line to the middle of the view, then hold
    // its highlight for JUMP_HIGHLIGHT_HOLD_MS once the scroll has settled. An
    // effect rather than the callback ref it used to be — a new ref function on
    // every render re-ran scrollIntoView and queued another timer each time.
    //
    // "Settled" is read off the scroll position, frame by frame, not off
    // `scrollend`: that event can be stale — queued by a scroll that ended just
    // before the click — and one arriving before the smooth scroll had begun cut
    // the hold short (measured: the highlight left ~150ms after landing). A
    // position still for 4 frames and 100ms has landed; that also covers a line
    // already in the middle, which never scrolls at all.
    useEffect(() => {
        if (pendingScrollTs == null || activeTab !== 'transcript') return;
        const main = mainRef.current;
        const row = transcriptListRef.current?.querySelector<HTMLElement>('[data-jump-target]');
        if (!main || !row) return;
        let hold: ReturnType<typeof setTimeout> | undefined;
        let raf = 0;
        const startedAt = performance.now();
        let lastTop = main.scrollTop;
        let stillSince = startedAt;
        let stillFrames = 0;
        const watch = (now: number) => {
            const top = main.scrollTop;
            if (top !== lastTop) { lastTop = top; stillSince = now; stillFrames = 0; }
            else stillFrames += 1;
            if ((stillFrames >= 4 && now - stillSince >= 100) || now - startedAt > 3000) {
                hold = setTimeout(() => setPendingScrollTs(null), JUMP_HIGHLIGHT_HOLD_MS);
                return;
            }
            raf = requestAnimationFrame(watch);
        };
        row.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' });
        raf = requestAnimationFrame(watch);
        return () => { cancelAnimationFrame(raf); clearTimeout(hold); };
    }, [pendingScrollTs, activeTab, prefersReducedMotion]);

    // Jump to the transcript tab and scroll to the segment nearest an evidence timestamp.
    const jumpToEvidence = (evidence?: Evidence[]) => {
        const ts = evidenceTimestamp(evidence);
        if (typeof ts !== 'number') return;
        switchTab('transcript');
        setPendingScrollTs(ts);
    };

    const handleSubmitQuestion = () => {
        if (query.trim()) {
            setSubmittedQuery(query);
            setSubmittedSeq(seq => seq + 1);
            if (!isChatOpen) {
                setIsChatOpen(true);
            }
            setQuery('');
        }
    };

    const handleInputKeyDown = (e: React.KeyboardEvent) => {
        // An IME (Japanese, Chinese, Korean) confirms its text with Return: that Return is its own (2026-12-24).
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' && query.trim()) {
            e.preventDefault();
            handleSubmitQuestion();
        }
    };

    // Share › Copy: the tab you are on, as text. True once it is on the clipboard
    // (the Share button then reads "Copied" for a moment).
    const handleCopy = async (): Promise<boolean> => {
        let textToCopy = '';

        if (activeTab === 'summary' && meeting.detailedSummary) {
            if (meeting.detailedSummary.schemaVersion === 3) {
                textToCopy = `
Meeting: ${plainMeetingTitle(meeting.title)}
Date: ${new Date(meeting.date).toLocaleDateString()}

TLDR:
${meeting.detailedSummary.tldr?.map(item => `- ${item}`).join('\n') || 'None'}

WHAT CHANGED:
${meeting.detailedSummary.whatChanged?.map(item => `- ${item}`).join('\n') || 'None'}

DECISIONS:
${meeting.detailedSummary.decisions?.map(item => `- ${item.text}`).join('\n') || 'None'}

ACTION ITEMS:
${meeting.detailedSummary.actionItemsV3?.map(item => `- ${item.owner ? `${item.owner}: ` : ''}${item.text}${item.deadline ? ` by ${item.deadline}` : ''}${item.explicitness === 'inferred' ? ' (inferred)' : ''}`).join('\n') || 'None'}

OPEN QUESTIONS:
${meeting.detailedSummary.openQuestions?.map(item => `- ${item.text}`).join('\n') || 'None'}

RISKS / BLOCKERS:
${meeting.detailedSummary.risks?.map(item => `- [${item.severity}] ${item.text}`).join('\n') || 'None'}

OVERVIEW:
${meeting.detailedSummary.overview || ''}
${followUpBody.trim() ? `\nFOLLOW-UP DRAFT:\n${followUpSubject ? `Subject: ${followUpSubject}\n` : ''}${followUpBody}` : ''}
                `.trim();
            } else {
                textToCopy = `
Meeting: ${plainMeetingTitle(meeting.title)}
Date: ${new Date(meeting.date).toLocaleDateString()}

OVERVIEW:
${meeting.detailedSummary.overview || ''}

ACTION ITEMS:
${meeting.detailedSummary.actionItems?.map(item => `- ${item}`).join('\n') || 'None'}

KEY POINTS:
${meeting.detailedSummary.keyPoints?.map(item => `- ${item}`).join('\n') || 'None'}
                `.trim();
            }
        } else if (activeTab === 'yours') {
            textToCopy = notesAsText(meeting.userNotes || '');
        } else if (activeTab === 'transcript' && meeting.transcript) {
            textToCopy = meeting.transcript.map(t => `[${formatTime(t.timestamp)}] ${resolveSpeakerName(t.speakerId || t.speaker)}: ${t.text}`).join('\n');
        } else if (activeTab === 'usage' && meeting.usage) {
            // Without the overlay's [[GIST]] line, as the tab shows it.
            textToCopy = meeting.usage.map(u => `Q: ${u.question || ''}\nA: ${usageAnswerText(u.answer)}`).join('\n\n');
        }

        if (!textToCopy) return false;

        try {
            await copyText(textToCopy);
            return true;
        } catch (err) {
            console.error('Failed to copy content:', err);
            return false;
        }
    };

    // UPDATE HANDLERS
    const handleTitleSave = async (newTitle: string) => {
        setMeeting(prev => ({ ...prev, title: newTitle }));
        if (window.electronAPI?.updateMeetingTitle) {
            await window.electronAPI.updateMeetingTitle(meeting.id, newTitle);
            onTitleSaved?.();
        }
    };

    const handleOverviewSave = async (newOverview: string) => {
        setMeeting(prev => ({
            ...prev,
            detailedSummary: {
                ...prev.detailedSummary!,
                overview: newOverview
            }
        }));
        if (window.electronAPI?.updateMeetingSummary) {
            await window.electronAPI.updateMeetingSummary(meeting.id, { overview: newOverview });
        }
    };

    const handleActionItemSave = async (index: number, newVal: string) => {
        const newItems = [...(meeting.detailedSummary?.actionItems || [])];
        if (!newVal.trim()) {
            // Optional: Remove empty items? For now just keep empty or update
        }
        newItems[index] = newVal;

        setMeeting(prev => ({
            ...prev,
            detailedSummary: {
                ...prev.detailedSummary!,
                actionItems: newItems
            }
        }));

        if (window.electronAPI?.updateMeetingSummary) {
            await window.electronAPI.updateMeetingSummary(meeting.id, { actionItems: newItems });
        }
    };

    const handleKeyPointSave = async (index: number, newVal: string) => {
        const newItems = [...(meeting.detailedSummary?.keyPoints || [])];
        newItems[index] = newVal;

        setMeeting(prev => ({
            ...prev,
            detailedSummary: {
                ...prev.detailedSummary!,
                keyPoints: newItems
            }
        }));

        if (window.electronAPI?.updateMeetingSummary) {
            await window.electronAPI.updateMeetingSummary(meeting.id, { keyPoints: newItems });
        }
    };


    // The Summary cards' entrance: rides the note's reveal (REVEAL_START_DELAY_MS)
    // on a short stagger, only while `cardsEntrance` holds (see its declaration).
    let cardSlot = 0;
    const cardIn = (): { className: string; style?: React.CSSProperties } => {
        if (!cardsEntrance || prefersReducedMotion) return { className: '' };
        return { className: ' mn-card-in', style: { animationDelay: `${REVEAL_START_DELAY_MS + CARD_STAGGER_MS * cardSlot++}ms` } };
    };

    // Dark theme sits on the elevated grey (#151515) rather than the near-black
    // --bg-secondary, matching the Launcher hero section. Light theme is unchanged.
    // mn-root carries the page's motion variables (index.css).
    return (
        <div className={`mn-root relative h-full w-full flex flex-col ${isLight ? 'bg-bg-secondary' : 'bg-bg-elevated'} text-text-secondary font-sans overflow-hidden`}>
            {/* Back sits on the root, outside the scroll box, so nothing that moves <main>'s
                contents can carry it: a sticky header still travels with the content while a
                macOS trackpad rubber-bands the scroller at either end (the launcher window runs
                with scrollBounce). Left-anchored, so it lands on the same pixels it had inside
                the header whatever the scrollbar width. z-30 clears the header's z-20; the chat
                overlay's z-[300] still covers it. */}
            <button
                type="button"
                onClick={onBack}
                aria-label={t("Back")}
                title={t("Back")}
                className="absolute left-3 top-3 z-30 p-1.5 rounded-md text-text-tertiary hover:text-text-primary transition-colors focus-visible:outline-none"
            >
                <ArrowLeft size={19} />
            </button>
            {/* Main Content. overscroll-y-contain: a scroll that runs past the top or bottom
                stops here instead of chaining into the window-level bounce, which would move
                the whole launcher, pinned header included. */}
            <main ref={mainRef} className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar">
                {/* Pinned header — date, title and the tab row stay put; only tab content scrolls.
                    Kept inside <main> (rather than hoisted above it) so it shares the scroll box's
                    content width: a two-container split would offset this column from the one below
                    by the scrollbar width on platforms with classic (non-overlay) scrollbars. */}
                {/* The header's paint fades out over its last 24px (inside the empty pb-8 strip
                    below the tabs), so notes scrolling under it dissolve instead of being cut at
                    a hard edge. A background gradient rather than a mask: a mask would also clip
                    the Share / calendar popovers that open out of this box. At rest the strip has
                    no content behind it, so the page looks unchanged until you scroll. */}
                <div
                    className="sticky top-0 z-20"
                    style={{ backgroundImage: `linear-gradient(to bottom, var(${isLight ? '--bg-secondary' : '--bg-elevated'}) calc(100% - 24px), transparent)` }}
                >
                    {/* No entrance of its own (nor on the body below): Launcher's page
                        transition brings the whole page in, and a second fade + 10px lift
                        under it multiplied the two opacities, so the page arrived dimmer
                        and later than that transition — and the note's reveal timed
                        against it — were tuned for. */}
                    <div className="max-w-4xl mx-auto px-8 pt-8 pb-8">
                    {/* Meta Info & Actions Row */}
                    <div className="flex items-start justify-between mb-6">
                        <div className="w-full min-w-0 pr-4">
                            {/* Date formatting could be improved to use meeting.date if it's an ISO string */}
                            <div className="text-xs text-text-tertiary font-medium mb-1">
                                {new Date(meeting.date).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
                                {/* Who was in the call, from the Meet page (meetingDetection/callRoster). */}
                                {meeting.detailedSummary?.callParticipants && meeting.detailedSummary.callParticipants.length > 0 && (
                                    <span title={meeting.detailedSummary.callParticipants.join(', ')}>
                                        {' · '}{t('With')} {participantsSummary(meeting.detailedSummary.callParticipants)}
                                    </span>
                                )}
                            </div>

                            {/* Editable Title — a bar while the note is being written. The
                                placeholder row's title is the literal "Processing...", and
                                regeneration overwrites the title on completion anyway, so an
                                editable field here would only invite an edit that gets thrown
                                away. h-11 is the field's own height (36px line box + py-1),
                                so the real title lands without moving the tabs. */}
                            {/* The title rides the same handoff as the body (see
                                handoffExit/handoffEnter) rather than snapping from bar to
                                text. Only the OUTGOING layer is taken out of flow, so the
                                title still sizes this box for itself. The title is one line
                                (2026-10-18): a generated one is at most 50 characters, and a
                                longer calendar or typed one ends in an ellipsis. */}
                            <div className="relative">
                                <AnimatePresence initial={false} mode="popLayout">
                                    {isSummaryGenerating ? (
                                        <motion.div
                                            key="title-generating"
                                            className="h-11 flex items-center"
                                            aria-hidden="true"
                                            exit={handoffExit}
                                        >
                                            <SkeletonLine w={260} h={22} tone="strong" />
                                        </motion.div>
                                    ) : (
                                        // The whole name on hover: a calendar or typed title can be
                                        // longer than the line and ends in an ellipsis.
                                        <motion.div key="title" title={plainMeetingTitle(meeting.title)} {...(() => { const r = revealLead(); return { className: r.cls.trim() || undefined, style: r.style }; })()}>
                                            <EditableTextBlock
                                                initialValue={plainMeetingTitle(meeting.title)}
                                                onSave={handleTitleSave}
                                                tagName="h1"
                                                className="text-3xl font-bold text-text-primary tracking-tight -ml-2 px-2 py-1 rounded-md transition-colors truncate"
                                                multiline={false}
                                            />
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        </div>

                        {/* Follow-up email — a meeting-level action, so it sits by the title
                            rather than at the foot of the notes. It opens the draft in a dialog
                            (FollowUpDialog below) and writes one first if there is none yet. */}
                        <div className="shrink-0 flex items-center gap-2">
                            {/* Back to the notepad (2026-11-02): the notepad opens on this
                                meeting. Icon only, so the header stays one quiet action wide. */}
                            <LiquidGlassButton
                                variant="clear"
                                className="lg-sm mn-generate mn-icon-btn"
                                onClick={() => { void openInNotepad(); }}
                                disabled={meetingRunning}
                                aria-label={t('Open in notepad')}
                                title={meetingRunning ? t('Stop the meeting that is running first') : t('Open in notepad')}
                            >
                                <NotebookPen className="w-3.5 h-3.5" strokeWidth={2.2} aria-hidden />
                            </LiquidGlassButton>
                            {meeting.detailedSummary && (
                                <LiquidGlassButton
                                    variant="clear"
                                    className="lg-sm mn-generate"
                                    onClick={openFollowUp}
                                    disabled={isSummaryGenerating}
                                    aria-haspopup="dialog"
                                    icon={<Mail className="w-3.5 h-3.5" strokeWidth={2.2} />}
                                >
                                    {t('Follow-up email')}
                                </LiquidGlassButton>
                            )}
                        </div>
                    </div>

                    {/* Tabs */}
                    {/* Designing Tabs to match reference 1:1 (Dark Pill Container) */}
                    {/* Spacing below the tab row lives on the sticky wrapper's pb-8, not a margin
                        here — a trailing child margin collapses out of the sticky box and would
                        leave a 32px strip the header background doesn't paint. */}
                    <div className="flex items-center justify-between">
                        {/* Dark well deepened from #121214 to #0D0D0F: against the old near-black
                            surface it read as a raised container, but on the elevated grey it was
                            within ~3 levels of the page and the control lost its shape. */}
                        <div data-guide="meeting-tabs" className={`p-1 rounded-xl inline-flex items-center gap-0.5 ${isLight ? 'bg-[#E5E5EA] border border-black/[0.04]' : 'bg-[#0D0D0F] border border-white/[0.08]'}`}>
                            {NOTES_TABS.filter(tab => tab !== 'yours' || hasUserNotes).map((tab) => (
                                <button
                                    key={tab}
                                    onClick={() => switchTab(tab)}
                                    className={`
                                        relative px-3 py-1 text-[13px] font-medium rounded-lg transition-all duration-200 z-10
                                        ${activeTab === tab ? (isLight ? 'text-black' : 'text-[#E9E9E9]') : `${isLight ? 'text-text-secondary' : 'text-text-tertiary'} hover:text-text-primary`}
                                    `}
                                >
                                    {activeTab === tab && (
                                        <motion.div
                                            layoutId="activeTabBackground"
                                            className={`absolute inset-0 rounded-lg -z-10 shadow-sm ${isLight ? 'bg-white' : 'bg-[#3A3A3C]'}`}
                                            initial={false}
                                            transition={{ type: "spring", stiffness: 400, damping: 30 }}
                                        />
                                    )}
                                    {tab === 'summary' ? t('Summary') : tab === 'yours' ? t('Your notes') : tab === 'transcript' ? t('Transcript') : t('Usage')}
                                </button>
                            ))}
                        </div>

                        {/* Copy Button - Inline with Tabs (Always visible) */}
                        {/* handleCopy's summary branch reads detailedSummary, which is a
                            truthy-but-empty placeholder during generation — copying would
                            silently yield a header and nothing else.
                            Copy → Check is the icon swap; the label is a text swap whose width
                            holds on "Copied" (it used to shrink, jumping the icon ~60px under
                            the pointer) and which swaps in place when the tab changes. opacity
                            joins the transition so the disabled dim fades out as notes land. */}
                        {(() => {
                            return (
                                <div className="flex items-center gap-5 min-w-0">
                                    {/* Which calendar event this was: linked, or offered when a calendar
                                        is connected. A meeting-level action, so it sits with Share rather
                                        than on the date line. See meeting/CalendarLinkChip. */}
                                    <CalendarLinkChip meetingId={meeting.id} meetingTitle={meeting.title} event={meeting.calendarEvent} isLight={isLight} onChanged={reloadMeeting} />
                                    {/* Copy (the tab you are on), export and send: PDF, a shareable file,
                                        a link, Slack, Notion, CRM (meeting/ShareMenu). */}
                                    <ShareMenu
                                        meetingId={meeting.id}
                                        disabled={isSummaryGenerating}
                                        hasTranscript={(meeting.transcript?.length ?? 0) > 0}
                                        onCopy={handleCopy}
                                    />
                                </div>
                            );
                        })()}
                    </div>
                    </div>
                </div>

                <div className="max-w-4xl mx-auto px-8 pb-32">{/* pb-32 for floating footer clearance */}
                    {/* Tab Content — keyed by tab, so a switch remounts it and the swap
                        (.mn-tab-in, index.css) plays on the incoming tab only. */}
                    <div
                        key={activeTab}
                        className={`space-y-8${tabSwap ? (tabSwap.fadeOnly ? ' mn-tab-in--fade' : ' mn-tab-in') : ''}`}
                        style={tabSwap && !tabSwap.fadeOnly
                            ? { '--mn-tab-from': `calc(var(--mn-tab-distance) * ${tabSwap.dir})` } as React.CSSProperties
                            : undefined}
                    >
                        {/* Using standard divs for content, framer motion for layout */}
                        {activeTab === 'summary' && (
                        <div className="relative">
                        <AnimatePresence initial={false} mode="popLayout">
                        {isSummaryGenerating ? (
                            <motion.div
                                key="generating"
                                exit={handoffExit}
                            >
                                <MeetingNotesSkeleton
                                    status={v3SummaryStatus}
                                    still={Boolean(prefersReducedMotion)}
                                    t={t}
                                />
                            </motion.div>
                        ) : showSummaryFailure ? (
                            /* Generation failed with nothing to fall back on. The transcript
                               is already saved, and regenerateSavedMeeting only needs that —
                               so the retry is real, not a dead-end message. */
                            <motion.div
                                key="failed"
                                initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                                animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
                                transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
                                className={`px-4 py-5 rounded-[10px] border ${isLight ? 'border-black/[0.08] bg-black/[0.015]' : 'border-white/10 bg-white/[0.02]'}`}
                            >
                                <p className="text-sm font-semibold text-text-primary mb-1">{t("Notes couldn't be generated")}</p>
                                <p className="text-[12.5px] text-text-secondary leading-relaxed mb-4">
                                    {t('The full transcript is saved — you can generate the notes again.')}
                                </p>
                                <motion.button
                                    type="button"
                                    onClick={() => handleRegenerate()}
                                    disabled={isRegenerating}
                                    whileTap={prefersReducedMotion || isRegenerating ? undefined : { scale: 0.97 }}
                                    transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                                    className={`h-8 inline-flex items-center gap-1.5 text-[12px] font-medium px-3 rounded-md text-text-primary disabled:opacity-50 transition-[color,background-color,opacity] ${isLight ? 'bg-black/[0.05] hover:bg-black/[0.09]' : 'bg-white/[0.06] hover:bg-white/[0.1]'}`}
                                >
                                    <RefreshCw
                                        className={`w-3.5 h-3.5 shrink-0 ${isRegenerating && !prefersReducedMotion ? 'animate-spin' : ''}`}
                                        strokeWidth={2}
                                    />
                                    <SwapText value={isRegenerating ? 'busy' : 'idle'} sizers={[t('Try again'), t('Generating…')]}>
                                        {isRegenerating ? t('Generating…') : t('Try again')}
                                    </SwapText>
                                </motion.button>
                            </motion.div>
                        ) : compare ? (
                            /* Compare: the two versions blind, in place of the notes (their
                               version tabs and template names would give the answer away). */
                            <motion.div
                                key="compare"
                                initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                                animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
                                transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
                            >
                                <NotesCompare
                                    a={compare.a}
                                    b={compare.b}
                                    reveal={compareReveal}
                                    busy={compareBusy}
                                    isLight={isLight}
                                    onPick={(choice, reason) => { void pickCompare(choice, reason); }}
                                    onClose={() => { setCompare(null); setCompareReveal(null); }}
                                    t={t}
                                />
                            </motion.div>
                        ) : (
                            <motion.div
                                key="notes"
                                ref={notesRef}
                                className={revealing && prefersReducedMotion ? 'mn-reveal-reduced' : undefined}
                            >
                                {/* One tab per version of the notes: earlier ones Regenerate kept, then
                                    the current notes. Only when there is more than one. */}
                                {(() => {
                                    const tabs = versionTabs(baseMeeting.detailedSummary, notesVersions);
                                    if (tabs.length === 0) return null;
                                    return (
                                        <div className="mb-5">
                                            <NotesVersionTabs tabs={tabs} active={versionKey} isLight={isLight} onSelect={setVersionKey} />
                                        </div>
                                    );
                                })()}
                                {/* Overview — the largest slab of prose in the note, and the one that made
                                    the old cascade read as "block by block": it renders through ReactMarkdown,
                                    so its text never passed through revealWords and the whole paragraph
                                    arrived on a single delay. The overrides below route every element's string
                                    children through the cascade, so it now sweeps line by line like the rest.

                                    The container keeps an OPACITY-ONLY guard on the first of those lines. It is
                                    not decoration: react-markdown can emit text this component does not override
                                    (a table cell, a code span), and anything unwrapped would otherwise sit at
                                    full opacity from the very first frame while the prose around it swept in —
                                    which reads worse than the block reveal being replaced. Opacity only, because
                                    a blur here would nest under each word's own blur and compound both. */}
                                {meeting.detailedSummary?.overview && (() => { const g = revealGuard(); return (
                                <div className={`pb-5 prose prose-sm max-w-none${g.cls}`} style={g.style} data-rw={g['data-rw']}>
                                    <ReactMarkdown
                                        remarkPlugins={OVERVIEW_REMARK}
                                        components={{
                                            img: MarkdownImage,
                                            h1: ({ node, children, ...props }) => <h1 className="text-xl font-bold text-text-primary mt-4 mb-2" {...props}>{revealMarkdownChildren(children)}</h1>,
                                            h2: ({ node, children, ...props }) => <h2 className="text-lg font-semibold text-text-primary mt-4 mb-2" {...props}>{revealMarkdownChildren(children)}</h2>,
                                            h3: ({ node, children, ...props }) => <h3 className="text-base font-semibold text-text-primary mt-3 mb-1" {...props}>{revealMarkdownChildren(children)}</h3>,
                                            p: ({ node, children, ...props }) => <p className="text-sm text-text-secondary leading-relaxed mb-2" {...props}>{revealMarkdownChildren(children)}</p>,
                                            ul: ({ node, ...props }) => <ul className="list-disc ml-4 mb-2 space-y-1" {...props} />,
                                            ol: ({ node, ...props }) => <ol className="list-decimal ml-4 mb-2 space-y-1" {...props} />,
                                            li: ({ node, children, ...props }) => <li className="text-sm text-text-secondary" {...props}>{revealMarkdownChildren(children)}</li>,
                                            em: ({ node, children, ...props }) => <em {...props}>{revealMarkdownChildren(children)}</em>,
                                            strong: ({ node, children, ...props }) => <strong className="font-semibold text-text-primary" {...props}>{revealMarkdownChildren(children)}</strong>,
                                            a: ({ node, children, ...props }) => <a className="text-accent-primary hover:underline" {...props} target="_blank" rel="noopener noreferrer">{revealMarkdownChildren(children)}</a>,
                                            ...makeTableComponents('text-sm leading-relaxed'),
                                        }}
                                    >
                                        {meeting.detailedSummary?.overview || ''}
                                    </ReactMarkdown>
                                </div>
                                ); })()}

                                {/* V3 — product-grade structured notes: fast skim, decisions, actions, open questions, risks, quality.
                                    The four callout cards below form one coherent family: same radius, padding, icon
                                    treatment and type scale. They rise in with the note's reveal on a short stagger
                                    (cardIn / .mn-card-in), and only then — never on a return to this tab. */}

                                {/* 1. Source quality — severity-aware. Benign cleanup notes (segments removed/cleaned)
                                    read as quiet info; genuine concerns (speaker labels, coverage, "verify") stay amber. */}
                                {/* 1. Source quality warning */}
                                {isV3Summary && (() => {
                                    const sqWarnings = meeting.detailedSummary?.sourceQuality?.warnings ?? [];
                                    const realIssues = sqWarnings.filter(w => !isHiddenQualityNote(w));
                                    if (realIssues.length === 0) return null;
                                    const c = cardIn();
                                    return (
                                        <div
                                            className={`mb-4 flex items-start gap-2.5 px-4 py-3 rounded-lg bg-white/[0.08]${c.className}`}
                                            style={c.style}
                                        >
                                            <Info className="w-3.5 h-3.5 text-text-tertiary shrink-0 mt-[1px]" strokeWidth={2} />
                                            <div className="space-y-0.5">
                                                {realIssues.map((w, i) => (
                                                    <p key={i} className="text-[12.5px] text-text-secondary leading-snug">{w}</p>
                                                ))}
                                            </div>
                                        </div>
                                    );
                                })()}

                                {/* 2. Toolbar */}
                                {isV3Summary && (() => { const c = cardIn(); return (
                                    <div
                                        className={`mb-6 flex flex-wrap items-center gap-2${c.className}`}
                                        style={c.style}
                                    >
                                        {/* The notes' actions (NotesActions): regenerate, show the evidence, and
                                            write them again as the template the meeting looks like.
                                            The suggestion regenerates in the DETECTED mode, by id when the
                                            detector matched one (it always does for the built-ins); passing
                                            `undefined` in that case once rebuilt the notes in the ORIGINAL template. */}
                                        {(() => {
                                            const suggested = v3Mode?.detectedModeName && v3Mode?.detectedConfidence != null && v3Mode.detectedConfidence >= 0.5
                                                && v3Mode.detectedModeName !== v3Mode.selectedModeName;
                                            return (
                                                <NotesActions
                                                    isRegenerating={isRegenerating}
                                                    showEvidence={showEvidence}
                                                    suggestion={suggested ? { name: v3Mode!.detectedModeName!, needsPro: detectedNeedsPro } : null}
                                                    onRegenerate={() => handleRegenerate()}
                                                    onRegenerateAsSuggested={() => handleRegenerate(v3Mode?.detectedModeId
                                                        ? { modeId: v3Mode.detectedModeId }
                                                        : { templateType: (v3Mode?.detectedModeName || '').toLowerCase() })}
                                                    onToggleEvidence={() => setShowEvidence(v => !v)}
                                                >
                                                    {/* Regenerate as any template; it names the one that wrote the notes shown. */}
                                                    <NotesTemplatePicker
                                                        options={templatePickerOptions(templateModes, v3Mode)}
                                                        currentName={notesLabel(meeting.detailedSummary)}
                                                        disabled={isRegenerating}
                                                        needsPro={templatesNeedingPro}
                                                        isLight={isLight}
                                                        onPick={(opt) => { setGatedTemplateName(null); void handleRegenerate({ modeId: opt.id }); }}
                                                        t={t}
                                                    />
                                                    {/* Compare two versions blind: only with an earlier version kept. */}
                                                    {notesVersions.length > 0 && (
                                                        <LiquidGlassButton
                                                            variant="clear"
                                                            className="lg-sm"
                                                            onClick={() => { void openCompare(); }}
                                                            disabled={isRegenerating || compareBusy}
                                                            icon={<Columns2 className="w-3.5 h-3.5" strokeWidth={2.2} />}
                                                        >
                                                            {t('Compare')}
                                                        </LiquidGlassButton>
                                                    )}
                                                </NotesActions>
                                            );
                                        })()}
                                        {gatedTemplateName && (
                                            <p className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-text-secondary">
                                                <span>{`${gatedTemplateName} ${t('notes need Natively Pro')}`}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => { void window.electronAPI?.openSettingsTab?.('plans'); }}
                                                    className="text-[12.5px] font-medium text-text-primary hover:underline"
                                                >
                                                    {t('See plans')}
                                                </button>
                                            </p>
                                        )}
                                        {v3SummaryStatus && v3SummaryStatus !== 'completed' && (
                                            <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-400">
                                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                                                {v3SummaryStatus.replace(/_/g, ' ')}
                                            </span>
                                        )}
                                    </div>
                                ); })()}

                                {/* 3. Mode auto-detect suggestion: now the blue glass button at the end of the actions row above. */}

                                {/* New notes ask for a rating up here for about one meeting in ten
                                    (notesFeedback.ts, by the meeting's id); otherwise the quiet
                                    row stays at the end of the notes. */}
                                {isV3Summary && promptRating && (
                                    <NotesRating
                                        meetingId={meeting.id}
                                        versionId={null}
                                        contentKey={ratedNotesKey}
                                        isLight={isLight}
                                        prompted
                                        t={t}
                                    />
                                )}

                                {/* 4. Cross-meeting recall — still-open carryover from prior meetings (Phase 13). */}
                                {isV3Summary && meeting.detailedSummary?.crossMeeting?.stillOpen && meeting.detailedSummary.crossMeeting.stillOpen.length > 0 && (() => { const c = cardIn(); return (
                                    <section
                                        className={`mb-6 px-4 py-3.5 rounded-lg bg-white/[0.08]${c.className}`}
                                        style={c.style}
                                    >
                                        <div className="flex items-center gap-2 mb-2.5">
                                            <History className="w-3.5 h-3.5 text-text-tertiary shrink-0" strokeWidth={2} />
                                            <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-text-tertiary">{t('From earlier meetings')}</p>
                                        </div>
                                        <ul className="space-y-2">
                                            {meeting.detailedSummary.crossMeeting.stillOpen.map((line, i) => (
                                                <li key={i} className="flex items-start gap-2.5 text-[12.5px] text-text-secondary leading-snug">
                                                    <span className="mt-[7px] w-[3px] h-[3px] rounded-full bg-text-tertiary shrink-0" />
                                                    <span>{line}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                ); })()}

                                {/* Summary on top — outcome-first, grounded. Then the mode's template sections below. */}
                                {isV3Summary && v3Tldr.length > 0 && !templateHasSummary && (() => { const h = revealBlock(); return (
                                    <section className="mb-8">
                                        <h2 className={`text-lg font-semibold text-text-primary mb-4${h.cls}`} style={h.style} data-rw={h['data-rw']}>{t('Summary')}</h2>
                                        <ul className="space-y-3">
                                            {v3Tldr.map((item, i) => {
                                                // The dot rides the first word of its own bullet (see revealWith):
                                                // its `mt-2` box would otherwise measure as a line of its own.
                                                const dot = revealWith(revealSlot);
                                                return (
                                                <li key={i} className="flex items-start gap-3 group">
                                                    <div
                                                        className={`mt-2 w-1.5 h-1.5 rounded-full bg-blue-400/70 shrink-0${dot.cls}`}
                                                        style={dot.style}
                                                    />
                                                    <p className="text-sm text-text-secondary leading-relaxed">{revealWords(item)}</p>
                                                </li>
                                                );
                                            })}
                                        </ul>
                                    </section>
                                ); })()}

                                {/* The mode's note-section TEMPLATE — the primary notes layout (e.g. Questions and
                                    responses, Discovery, Action items). Rendered right under Summary, in template order.
                                    Empty sections are dropped server-side. With no template, Decisions and Action items. */}
                                {isV3Summary && noteSections.length > 0 && (
                                    <>
                                        {noteSections
                                            .filter(section => SHOW_NEXT_STEPS || !isNextStepsSectionTitle(section.title))
                                            .map((section) => {
                                            const h = revealBlock();
                                            return (
                                            <section key={section.id} className="mb-8">
                                                <h2 className={`text-lg font-semibold text-text-primary mb-4${h.cls}`} style={h.style} data-rw={h['data-rw']}>{section.title}</h2>
                                                <ul className="space-y-3">
                                                    {section.bullets.map((bullet, i) => {
                                                        const dot = revealWith(revealSlot);
                                                        return (
                                                        <li key={bullet.id || i} className="group/note flex items-start gap-3">
                                                            {/* The colour rides a style object, not `bg-text-secondary/60`:
                                                                `text-secondary` is a bare var() reference, so Tailwind cannot
                                                                recompute its alpha and that utility compiled to NOTHING —
                                                                every bullet in the mode's note sections rendered with an
                                                                invisible dot. Same token, alpha applied where it works. */}
                                                            <div
                                                                className={`mt-2 w-1.5 h-1.5 rounded-full shrink-0${dot.cls}`}
                                                                // The alpha rides IN the colour rather than on `opacity`: the
                                                                // reveal animates opacity 0 → 1 with fill-mode `both`, so an
                                                                // `opacity: 0.6` here would be overridden to 1 for as long as the
                                                                // animation is applied and then snap back when the class drops.
                                                                style={{ background: 'color-mix(in srgb, var(--text-secondary) 60%, transparent)', ...dot.style }}
                                                            />
                                                            <div className="min-w-0 flex-1">
                                                                {/* A line built on the user's own notes reads in the primary
                                                                    text colour; one written from the transcript keeps the
                                                                    secondary grey every line had before. */}
                                                                <p className={`text-sm leading-relaxed ${bullet.fromUserNotes ? 'text-text-primary' : 'text-text-secondary'}`}>{revealWords(bullet.text)}</p>
                                                                {/* Always mounted, grown open by Show evidence (.mn-ev), so the
                                                                    note opens up rather than every bullet jumping a line in one
                                                                    frame; inert while closed keeps it out of the tab order. The
                                                                    old mt-1 is padding inside the clip, and the focus ring is
                                                                    drawn inside the button where the clip cannot cut it. */}
                                                                {evidenceLabel(bullet.evidence) && (
                                                                    <div className="mn-ev" data-open={showEvidence} inert={!showEvidence}>
                                                                        <div className="mn-ev-inner">
                                                                            <div className="pt-1">
                                                                                <button type="button" onClick={() => jumpToEvidence(bullet.evidence)} className="text-[11px] text-accent-primary hover:text-accent-hover transition-colors text-left focus-visible:[outline-offset:-2px]">↳ {evidenceLabel(bullet.evidence)}</button>
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                            {/* Source: the transcript around this line's moment. */}
                                                            {(() => {
                                                                const at = noteLineTime(bullet);
                                                                if (at === undefined) return null;
                                                                return (
                                                                    <NoteSource
                                                                        time={at}
                                                                        quote={bullet.evidence?.find(e => e.quote)?.quote}
                                                                        transcript={meeting.transcript || []}
                                                                        speakerName={resolveSpeakerName}
                                                                        formatTime={formatEvidenceTime}
                                                                        isLight={isLight}
                                                                        t={t}
                                                                    />
                                                                );
                                                            })()}
                                                        </li>
                                                        );
                                                    })}
                                                </ul>
                                            </section>
                                            ); })}
                                    </>
                                )}

                                {/* Thumbs up / down on the notes shown, kept on this machine. */}
                                {isV3Summary && !promptRating && (
                                    <NotesRating
                                        meetingId={meeting.id}
                                        versionId={versionKey === 'current' ? null : versionKey}
                                        contentKey={ratedNotesKey}
                                        isLight={isLight}
                                        t={t}
                                    />
                                )}

                                {/* SHOW_STRUCTURED_BLOCKS: the mode's note-section TEMPLATE is the source of truth, so the
                                    imposed What-changed/Decisions/Actions/Questions/Risks blocks are NOT rendered as the
                                    primary layout (they remain in the schema, powering the follow-up draft + cross-meeting
                                    recall). Flip to true to surface them again. */}
                                {SHOW_STRUCTURED_BLOCKS && isV3Summary && v3WhatChanged.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{t('What changed')}</h2>
                                        <ul className="space-y-3">
                                            {v3WhatChanged.map((item, i) => (
                                                <li key={i} className="flex items-start gap-3 group">
                                                    <div className="mt-2 w-1.5 h-1.5 rounded-full bg-indigo-500/80 shrink-0" />
                                                    <p className="text-sm text-text-secondary leading-relaxed">{item}</p>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {SHOW_STRUCTURED_BLOCKS && isV3Summary && v3Decisions.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{t('Decisions')}</h2>
                                        <ul className="space-y-3">
                                            {v3Decisions.map((item, i) => (
                                                <li key={item.id || i} className="p-3 rounded-[10px] border border-white/10 bg-white/[0.02]">
                                                    <div className="flex items-start gap-3">
                                                        <div className="mt-2 w-1.5 h-1.5 rounded-full bg-blue-500/80 shrink-0" />
                                                        <div className="min-w-0 flex-1">
                                                            <p className="text-sm text-text-secondary leading-relaxed">{item.text}</p>
                                                            <p className="text-[11px] text-text-tertiary mt-1">
                                                                {item.owner && <span>{item.owner} · </span>}
                                                                <span>{item.confidence} {t('confidence')}</span>
                                                            </p>
                                                            {showEvidence && evidenceLabel(item.evidence) && (
                                                                <button type="button" onClick={() => jumpToEvidence(item.evidence)} className="text-[11px] text-accent-primary hover:text-accent-hover mt-1 text-left">↳ {evidenceLabel(item.evidence)}</button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {SHOW_STRUCTURED_BLOCKS && isV3Summary && v3Actions.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{t('Action Items')}</h2>
                                        <ul className="space-y-3">
                                            {v3Actions.map((item, i) => (
                                                <li key={item.id || i} className="p-3 rounded-[10px] border border-emerald-400/20 bg-emerald-500/[0.03]">
                                                    <div className="flex items-start gap-3">
                                                        <div className="mt-2 w-1.5 h-1.5 rounded-full bg-emerald-500/80 shrink-0" />
                                                        <div className="min-w-0 flex-1">
                                                            <p className="text-sm text-text-secondary leading-relaxed">{item.text}</p>
                                                            <p className="text-[11px] text-text-tertiary mt-1 flex flex-wrap gap-x-1">
                                                                {item.owner && <span className="font-medium">{item.owner}</span>}
                                                                {item.deadline && <span>{t('by')} {item.deadline}</span>}
                                                                <span className={`px-1.5 py-0.5 rounded border ${item.explicitness === 'explicit' ? 'border-emerald-400/30 text-emerald-400' : 'border-amber-400/30 text-amber-400'}`}>{item.explicitness}</span>
                                                                <span>{item.confidence} {t('confidence')}</span>
                                                            </p>
                                                            {showEvidence && evidenceLabel(item.evidence) && (
                                                                <button type="button" onClick={() => jumpToEvidence(item.evidence)} className="text-[11px] text-accent-primary hover:text-accent-hover mt-1 text-left">↳ {evidenceLabel(item.evidence)}</button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {SHOW_STRUCTURED_BLOCKS && isV3Summary && v3Questions.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{t('Open Questions')}</h2>
                                        <ul className="space-y-3">
                                            {v3Questions.map((item, i) => (
                                                <li key={item.id || i} className="flex items-start gap-3 group">
                                                    <div className="mt-2 w-1.5 h-1.5 rounded-full bg-yellow-500/80 shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-sm text-text-secondary leading-relaxed">{item.text}</p>
                                                        <p className="text-[11px] text-text-tertiary mt-0.5">{item.status}{item.owner ? ` · ${item.owner}` : ''}{evidenceLabel(item.evidence) ? ` · ${evidenceLabel(item.evidence)}` : ''}</p>
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {SHOW_STRUCTURED_BLOCKS && isV3Summary && v3Risks.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{t('Risks / Blockers')}</h2>
                                        <ul className="space-y-3">
                                            {v3Risks.map((item, i) => (
                                                <li key={item.id || i} className="p-3 rounded-[10px] border border-red-400/20 bg-red-500/[0.03]">
                                                    <p className="text-sm text-text-secondary leading-relaxed">{item.text}</p>
                                                    <p className="text-[11px] text-text-tertiary mt-1">{item.severity} {t('severity')}{evidenceLabel(item.evidence) ? ` · ${evidenceLabel(item.evidence)}` : ''}</p>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {/* Action Items - Only show if there are items */}
                                {!isV3Summary && meeting.detailedSummary?.actionItems && meeting.detailedSummary.actionItems.length > 0 && (
                                    <section className="mb-8">
                                        <div className="flex items-center justify-between mb-4">
                                            <EditableTextBlock
                                                initialValue={meeting.detailedSummary?.actionItemsTitle || t('Action Items')}
                                                onSave={(val) => {
                                                    setMeeting(prev => ({
                                                        ...prev,
                                                        detailedSummary: { ...prev.detailedSummary!, actionItemsTitle: val }
                                                    }));
                                                    window.electronAPI?.updateMeetingSummary(meeting.id, { actionItemsTitle: val });
                                                }}
                                                tagName="h2"
                                                className="text-lg font-semibold text-text-primary -ml-2 px-2 py-1 rounded-sm transition-colors"
                                                multiline={false}
                                            />
                                        </div>
                                        <ul className="space-y-3">
                                            {meeting.detailedSummary.actionItems.map((item, i) => (
                                                <li key={actionItemKeys[i] ?? i} className="flex items-start gap-3 group">
                                                    <div className="mt-2 w-1.5 h-1.5 rounded-full bg-text-secondary group-hover:bg-accent-primary transition-colors shrink-0" />
                                                    <div className="flex-1">
                                                        <EditableTextBlock
                                                            initialValue={item}
                                                            onSave={(val) => handleActionItemSave(i, val)}
                                                            tagName="p"
                                                            className="text-sm text-text-secondary leading-relaxed -ml-2 px-2 rounded-sm transition-colors"
                                                            placeholder={t("Type an action item...")}
                                                            onEnter={() => {
                                                                const newItems = [...(meeting.detailedSummary?.actionItems || [])];
                                                                newItems.splice(i + 1, 0, "");
                                                                setActionItemKeys(prev => {
                                                                    const next = [...prev];
                                                                    next.splice(i + 1, 0, genMessageId());
                                                                    return next;
                                                                });
                                                                setMeeting(prev => ({
                                                                    ...prev,
                                                                    detailedSummary: { ...prev.detailedSummary!, actionItems: newItems }
                                                                }));
                                                            }}
                                                        />
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {/* Key Points - Only show if there are items */}
                                {!isV3Summary && meeting.detailedSummary?.keyPoints && meeting.detailedSummary.keyPoints.length > 0 && (
                                    <section>
                                        <div className="flex items-center justify-between mb-4">
                                            <EditableTextBlock
                                                initialValue={meeting.detailedSummary?.keyPointsTitle || t('Key Points')}
                                                onSave={(val) => {
                                                    setMeeting(prev => ({
                                                        ...prev,
                                                        detailedSummary: { ...prev.detailedSummary!, keyPointsTitle: val }
                                                    }));
                                                    window.electronAPI?.updateMeetingSummary(meeting.id, { keyPointsTitle: val });
                                                }}
                                                tagName="h2"
                                                className="text-lg font-semibold text-text-primary -ml-2 px-2 py-1 rounded-sm transition-colors"
                                                multiline={false}
                                            />
                                        </div>
                                        <ul className="space-y-3">
                                            {meeting.detailedSummary.keyPoints.map((item, i) => (
                                                <li key={keyPointKeys[i] ?? i} className="flex items-start gap-3 group">
                                                    <div className="mt-2 w-1.5 h-1.5 rounded-full bg-text-secondary group-hover:bg-purple-500 transition-colors shrink-0" />
                                                    <div className="flex-1">
                                                        <EditableTextBlock
                                                            initialValue={item}
                                                            onSave={(val) => handleKeyPointSave(i, val)}
                                                            tagName="p"
                                                            className="text-sm text-text-secondary leading-relaxed -ml-2 px-2 rounded-sm transition-colors"
                                                            placeholder={t("Type a key point...")}
                                                            onEnter={() => {
                                                                const newItems = [...(meeting.detailedSummary?.keyPoints || [])];
                                                                newItems.splice(i + 1, 0, "");
                                                                setKeyPointKeys(prev => {
                                                                    const next = [...prev];
                                                                    next.splice(i + 1, 0, genMessageId());
                                                                    return next;
                                                                });
                                                                setMeeting(prev => ({
                                                                    ...prev,
                                                                    detailedSummary: { ...prev.detailedSummary!, keyPoints: newItems }
                                                                }));
                                                            }}
                                                        />
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {/* Phase 7 — Structured action items (with owner / deadline).
                                    Rendered ONLY when PostCallWorkflow has produced them
                                    (schemaVersion === 2). Falls through silently otherwise so
                                    pre-Phase-7 meetings still look the same. */}
                                {SHOW_NEXT_STEPS && !isV3Summary && meeting.detailedSummary?.actionItemsStructured && meeting.detailedSummary.actionItemsStructured.length > 0 && (
                                    <section className="mb-8">
                                        <h2 className="text-lg font-semibold text-text-primary mb-4">{t('Next Steps')}</h2>
                                        <ul className="space-y-2">
                                            {meeting.detailedSummary.actionItemsStructured.map(item => (
                                                <li key={item.id} className="flex items-start gap-3 group">
                                                    <div className="mt-2 w-1.5 h-1.5 rounded-full bg-emerald-500/70 group-hover:bg-emerald-400 shrink-0" />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-sm text-text-secondary leading-relaxed">{item.text}</p>
                                                        {(item.owner || item.deadline) && (
                                                            <p className="text-[11px] text-text-tertiary mt-0.5">
                                                                {item.owner && <span className="font-medium">{item.owner}</span>}
                                                                {item.owner && item.deadline && <span> · </span>}
                                                                {item.deadline && <span>{t('by')} {item.deadline}</span>}
                                                            </p>
                                                        )}
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </section>
                                )}

                                {/* The "Coaching" section was removed on 2026-08-26 (product decision);
                                    generation is switched off at INCLUDE_COACHING_INSIGHTS in
                                    electron/services/post-call/PostCallWorkflow.ts. The
                                    `coachingInsights` type above is kept so already-saved notes
                                    still parse; restore this <section> from git history if the
                                    flag is ever flipped back on. */}

                                {/* Mode-specific sections (when active mode has a notes template) */}
                                {!isV3Summary && meeting.detailedSummary?.sections && meeting.detailedSummary.sections.length > 0 && (
                                    <div className="space-y-8">
                                        {meeting.detailedSummary.sections.map((section, si) => (
                                            section.bullets.length > 0 && (
                                                <section key={`${section.title}-${si}`}>
                                                    <div className="flex items-center justify-between mb-4">
                                                        <h2 className="text-lg font-semibold text-text-primary">{section.title}</h2>
                                                    </div>
                                                    <ul className="space-y-3">
                                                        {section.bullets.map((bullet, bi) => (
                                                            <li key={bi} className="flex items-start gap-3 group">
                                                                <div className="mt-2 w-1.5 h-1.5 rounded-full bg-text-secondary shrink-0" />
                                                                <p className="text-sm text-text-secondary leading-relaxed">{bullet}</p>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </section>
                                            )
                                        ))}
                                    </div>
                                )}
                            </motion.div>
                        )}
                        </AnimatePresence>
                        </div>
                        )}

                        {/* Your notes: exactly what the user typed in the notes window during
                            the meeting, read-only. Copy (in the tab row) copies it as typed. */}
                        {activeTab === 'yours' && (
                            <section>
                                {hasUserNotes ? (
                                    // The notepad writes markdown (2026-10-20): headings, lists, checkboxes, bold.
                                    <div className="notes-editor notes-editor-read text-text-primary break-words select-text cursor-text">
                                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={NOTES_MD_COMPONENTS}>{readableNotesMarkdown(meeting.userNotes || '')}</ReactMarkdown>
                                    </div>
                                ) : (
                                    <p className="text-text-tertiary">{t('No notes were typed in this meeting.')}</p>
                                )}
                            </section>
                        )}

                        {activeTab === 'transcript' && (
                            // No fade of its own: the tab swap (.mn-tab-in) brings it in.
                            <section>
                                {/* Speaker rename row: distinct speakers + inline rename (Phase 9). */}
                                {(() => {
                                    const speakers = Array.from(new Set((meeting.transcript || [])
                                        .filter(e => !['system', 'ai', 'assistant', 'model'].includes((e.speaker || '').toLowerCase()))
                                        .map(e => e.speaker)));
                                    if (speakers.length === 0) return null;
                                    const speakerIdOf = (sp: string) => (sp || '').toLowerCase().replace(/^(user|me)$/, 'me').replace(/^(interviewer|them|other|system|assistant)$/, 'speaker_1').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'unknown';
                                    const rawOf = new Map<string, string>();
                                    for (const sp of speakers) { const sid = speakerIdOf(sp); if (!rawOf.has(sid)) rawOf.set(sid, sp); }
                                    const labelsNow = meeting.detailedSummary?.speakerLabels;
                                    // Ids saved under the same name are one person (a voice joined after a Resume).
                                    const chips = speakerChips([...rawOf.keys()], labelsNow);
                                    const chipOf = (sid: string): SpeakerChip => chips.find(c => c.ids.includes(sid)) ?? { id: sid, ids: [sid] };
                                    const nameOf = (sid: string) => resolveSpeakerName(rawOf.get(sid) ?? sid);
                                    const join = (chip: SpeakerChip, target: string) => {
                                        setEditingSpeaker(null);
                                        void saveSpeakerLabels(joinSpeakers(labelsNow, chip, chipOf(target), nameOf(target)));
                                    };
                                    // Leaving the field (Save, Cancel, Enter, Esc) hands its on-screen
                                    // width to the chip that replaces it, so the pill eases back down
                                    // rather than snapping. offsetWidth, not a rect: layout width,
                                    // unaffected by the press scale a button may be holding.
                                    const endSpeakerEdit = (id: string, save: boolean, from: Element) => {
                                        const field = from.closest<HTMLElement>('[data-speaker-editor]');
                                        if (field) setChipMorph({ id, from: field.offsetWidth });
                                        if (save) handleSaveSpeakerLabel(chipOf(id), speakerDraft);
                                        else setEditingSpeaker(null);
                                    };
                                    return (
                                        <div className="mb-5 flex flex-wrap items-center gap-2">
                                            <span className="text-[11px] font-medium text-text-tertiary uppercase tracking-wide mr-0.5">{t('Speakers')}</span>
                                            {/* Chip ⇄ rename field is ONE pill morphing: the arriving element
                                                starts at the leaving one's width and look (.mn-chip-morph-in /
                                                -out, index.css) and eases to its own, and the chips after it are
                                                pushed along by that width in normal flow. It used to swap in a
                                                single frame to a pill about four times the chip's width. */}
                                            {chips.map((chip) => {
                                                const id = chip.id;
                                                const display = nameOf(id);
                                                // After a Resume: who from the first part this voice may be.
                                                const offers = mergeOffers(chip, meeting.detailedSummary?.speakerMerges, labelsNow);
                                                const morphFrom = chipMorph?.id === id ? chipMorph.from : null;
                                                const morphStyle = morphFrom != null ? { '--mn-chip-from-w': `${morphFrom}px` } as React.CSSProperties : undefined;
                                                if (editingSpeaker === id) {
                                                    return (
                                                        <span
                                                            key={`${id}:edit`}
                                                            data-speaker-editor=""
                                                            style={morphStyle}
                                                            // pl-2.5 and the field's font-medium match the chip, so the
                                                            // name stays exactly where it was as the chip becomes the field.
                                                            // A soft accent tint and no border (Evin picked it from four
                                                            // mocks over the near-black fill + accent ring it had); the
                                                            // transparent border keeps the chip's exact box.
                                                            className={`inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded-full bg-accent-subtle border border-transparent${morphFrom != null ? ' mn-chip-morph-in' : ''}`}
                                                        >
                                                            <SpeakerNameInput
                                                                value={speakerDraft}
                                                                placeholder={display}
                                                                onChange={setSpeakerDraft}
                                                                onKeyDown={e => {
                                                                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                                                    if (e.key === 'Enter') endSpeakerEdit(id, true, e.currentTarget);
                                                                    if (e.key === 'Escape') endSpeakerEdit(id, false, e.currentTarget);
                                                                }}
                                                            />
                                                            <span className="mn-chip-editor-actions inline-flex items-center gap-1">
                                                                <motion.button
                                                                    type="button"
                                                                    onMouseDown={e => e.preventDefault()}
                                                                    onClick={e => endSpeakerEdit(id, true, e.currentTarget)}
                                                                    whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                                                                    className="inline-flex items-center justify-center w-5 h-5 rounded-full text-accent-primary hover:bg-accent-muted transition-colors"
                                                                    title={t("Save")}
                                                                >
                                                                    <Check className="w-3 h-3" strokeWidth={2.5} />
                                                                </motion.button>
                                                                <motion.button
                                                                    type="button"
                                                                    onMouseDown={e => e.preventDefault()}
                                                                    onClick={e => endSpeakerEdit(id, false, e.currentTarget)}
                                                                    whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
                                                                    className="inline-flex items-center justify-center w-5 h-5 rounded-full text-text-tertiary hover:text-text-primary hover:bg-white/[0.08] transition-colors"
                                                                    title={t("Cancel")}
                                                                >
                                                                    <X className="w-3 h-3" strokeWidth={2.5} />
                                                                </motion.button>
                                                            </span>
                                                            {offers.length > 0 && (
                                                                <span className="inline-flex items-center gap-1 pl-1 border-l border-border-subtle">
                                                                    {offers.map(c => (
                                                                        <button
                                                                            key={c}
                                                                            type="button"
                                                                            onMouseDown={e => e.preventDefault()}
                                                                            onClick={() => join(chip, c)}
                                                                            className="inline-flex items-center h-5 px-2 rounded-full text-[11px] text-text-secondary hover:text-text-primary hover:bg-white/[0.08] transition-colors"
                                                                            title={`${t('Same person as')} ${nameOf(c)}`}
                                                                        >
                                                                            {nameOf(c)}
                                                                        </button>
                                                                    ))}
                                                                </span>
                                                            )}
                                                        </span>
                                                    );
                                                }
                                                return (
                                                    <React.Fragment key={id}>
                                                    <motion.button
                                                        type="button"
                                                        onClick={e => {
                                                            setChipMorph({ id, from: e.currentTarget.offsetWidth });
                                                            setEditingSpeaker(id);
                                                            // A voice still unnamed starts from the name proposed after the meeting, if any.
                                                            const saved = meeting.detailedSummary?.speakerLabels?.[id];
                                                            const proposed = saved ? undefined : meeting.detailedSummary?.speakerSuggestions?.find(sg => sg.id === id && !sg.applied)?.name;
                                                            setSpeakerDraft(proposed || display);
                                                        }}
                                                        whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                                                        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                                                        style={morphStyle}
                                                        className={`mn-chip inline-flex items-center h-7 px-2.5 rounded-full bg-white/[0.04] hover:bg-white/[0.08] text-text-secondary hover:text-text-primary border border-border-subtle transition-colors${morphFrom != null ? ' mn-chip-morph-out' : ''}`}
                                                        title={t("Rename speaker")}
                                                    >
                                                        <span className="text-[11px] font-medium">{display}</span>
                                                        {/* No room at rest; the chip grows to fit it on hover (.mn-chip-pencil). */}
                                                        <span className="mn-chip-pencil" aria-hidden="true">
                                                            <Pencil className="w-2.5 h-2.5 text-text-tertiary" strokeWidth={2} />
                                                        </span>
                                                    </motion.button>
                                                    {offers.length > 0 && (
                                                        // One person from the first part: one click joins them. Several: the
                                                        // rename field opens with each of them to pick from.
                                                        <button
                                                            type="button"
                                                            onClick={e => {
                                                                if (offers.length === 1) { join(chip, offers[0]); return; }
                                                                const chipEl = e.currentTarget.previousElementSibling as HTMLElement | null;
                                                                if (chipEl) setChipMorph({ id, from: chipEl.offsetWidth });
                                                                setEditingSpeaker(id);
                                                                setSpeakerDraft(display);
                                                            }}
                                                            className="-ml-1 inline-flex items-center h-7 px-2 rounded-full text-[11px] text-text-tertiary hover:text-text-primary hover:bg-white/[0.06] transition-colors"
                                                            title={t('The same person as someone before the Resume')}
                                                        >
                                                            {offers.length === 1 ? `${t('Same as')} ${nameOf(offers[0])}?` : t('Same as…?')}
                                                        </button>
                                                    )}
                                                    </React.Fragment>
                                                );
                                            })}
                                        </div>
                                    );
                                })()}
                                <div ref={transcriptListRef} className="space-y-6">
                                    {(() => {
                                        const filteredTranscript = (meeting.transcript?.filter(entry => {
                                            const isHidden = ['system', 'ai', 'assistant', 'model'].includes(entry.speaker?.toLowerCase());
                                            return !isHidden;
                                        }) || [])
                                            // A line the call attributed to one of the other side's voices
                                            // shows (and renames) as that person, and turns break between people.
                                            .map(entry => entry.speakerId ? { ...entry, speaker: entry.speakerId } : entry);

                                        if (filteredTranscript.length === 0) {
                                            return <p className="text-text-tertiary">{t('No transcript available.')}</p>;
                                        }

                                        // Find the segment index closest to a pending evidence timestamp.
                                        const scrollIndex = pendingScrollTs == null ? -1 : filteredTranscript.reduce((best, e, idx) => {
                                            const d = Math.abs((e.timestamp || 0) - pendingScrollTs);
                                            return d < best.d ? { d, idx } : best;
                                        }, { d: Infinity, idx: -1 }).idx;

                                        // One row per TURN, not per saved line: speech-to-text saves a line
                                        // every few seconds, so a sentence arrived as several rows, each
                                        // repeating the name and time (groupTranscriptTurns). Copy full
                                        // transcript still copies every line with its own time.
                                        const turns = groupTranscriptTurns(filteredTranscript);
                                        // The matched line's turn is marked by .mn-ts-row's layer (index.css),
                                        // and scrolled to by the evidence-jump effect, which finds it by
                                        // data-jump-target.
                                        const jumpTurn = scrollIndex < 0 ? -1 : turns.findIndex(turn => scrollIndex >= turn.first && scrollIndex <= turn.last);
                                        return turns.map((turn, k) => (
                                            <div
                                                key={turn.first}
                                                className="group mn-ts-row"
                                                data-highlight={k === jumpTurn ? 'true' : undefined}
                                                data-jump-target={k === jumpTurn ? '' : undefined}
                                            >
                                                <div className="flex items-center gap-2 mb-1">
                                                    <span className="text-xs font-semibold text-text-secondary">
                                                        {resolveSpeakerName(turn.speaker)}
                                                    </span>
                                                    <span className="text-xs text-text-tertiary font-mono">{turn.timestamp ? formatTime(turn.timestamp) : '0:00'}</span>
                                                </div>
                                                <p className="text-text-secondary text-[15px] leading-relaxed transition-colors select-text cursor-text">{turn.text}</p>
                                            </div>
                                        ));
                                    })()}
                                </div>
                            </section>
                        )}

                        {activeTab === 'usage' && (
                            <section className="space-y-8 pb-10">
                                {(() => {
                                    const items = meeting.usage ?? [];
                                    // Stagger only the newest few items on first view — a long
                                    // history should never cascade top-to-bottom.
                                    const STAGGER_TAIL = 4;
                                    const firstStaggered = Math.max(0, items.length - STAGGER_TAIL);
                                    return items.map((interaction, i) => {
                                        const id = `${interaction.timestamp}-${i}`;
                                        const staggerDelay = i >= firstStaggered ? (i - firstStaggered) * 0.06 : 0;
                                        return (
                                            <UsageInteraction
                                                key={id}
                                                id={id}
                                                interaction={interaction}
                                                staggerDelay={staggerDelay}
                                                onOpenImage={(index) => setImageViewer({ images: interaction.images ?? [], index })}
                                            />
                                        );
                                    });
                                })()}
                                {!meeting.usage?.length && <p className="text-text-tertiary">{t('No usage history.')}</p>}
                            </section>
                        )}
                    </div>
                </div>
            </main>

            {/* Usage tab: a screenshot preview, full size. */}
            <AnimatePresence>
                {imageViewer && imageViewer.images.length > 0 && (
                    <UsageImageViewer
                        key="usage-image-viewer"
                        images={imageViewer.images}
                        index={Math.min(imageViewer.index, imageViewer.images.length - 1)}
                        onIndex={(index) => setImageViewer(v => (v ? { ...v, index } : v))}
                        onClose={() => setImageViewer(null)}
                    />
                )}
            </AnimatePresence>

            {/* Floating Footer (Ask Bar). While the chat is open this bar is the chat's
                input — follow-ups go through it (MeetingChatOverlay has none of its own and
                leaves pb-32 for it) — so it must sit ABOVE the overlay. The overlay became
                `fixed inset-0 z-[300]` in a8c1ac82 (the sheet-style dimming); at the old
                z-50 the bar vanished under it the moment a chat opened. z-[310] clears it.
                Same stacking context: neither is portaled. */}
            <div className={`absolute bottom-0 left-0 right-0 p-6 flex justify-center items-center gap-2.5 pointer-events-none ${isChatOpen ? 'z-[310]' : 'z-20'}`}>
                {resumeNotice && (
                    <p role="status" className="absolute left-0 right-0 bottom-[84px] text-center text-[12px] leading-4 text-text-secondary pointer-events-none">{resumeNotice}</p>
                )}
                {/* Resume (2026-11-02), Granola's: recording again into this meeting.
                    Overlay meetings only; a notepad meeting resumes in the notepad.
                    The same glass as the Ask bar, three still bars like the
                    notepad's listening pill. Steps aside while the chat is open:
                    the bar is the chat's input then. */}
                {resumeOnPage && !isChatOpen && (
                    <GlassSurface
                        width="auto"
                        height={ASK_BAR_HEIGHT}
                        borderRadius={ASK_BAR_HEIGHT / 2}
                        borderWidth={ASK_BAR_EDGE}
                        blur={ASK_BAR_MAP_BLUR}
                        brightness={60}
                        opacity={0.9}
                        distortionScale={isLight ? ASK_BAR_DISTORTION_LIGHT : ASK_BAR_DISTORTION_DARK}
                        redOffset={0}
                        greenOffset={0}
                        blueOffset={0}
                        yChannel="B"
                        displace={0.5}
                        tint={isLight ? ASK_BAR_TINT_LIGHT : ASK_BAR_TINT_DARK}
                        saturation={isLight ? ASK_BAR_SATURATION_LIGHT : ASK_BAR_SATURATION_DARK}
                        className="shrink-0 pointer-events-auto"
                        contentClassName="glass-surface__content--bare"
                    >
                        <button
                            type="button"
                            onClick={() => { void resumeMeeting(); }}
                            disabled={resumeDisabled}
                            aria-busy={resumeBusy || undefined}
                            title={resumeHint}
                            className="mn-resume h-full pl-4 pr-[18px] flex items-center gap-[9px] rounded-full text-sm font-medium text-text-primary disabled:opacity-50 disabled:cursor-default"
                        >
                            <span className="mn-resume-bars" aria-hidden><span /><span /><span /></span>
                            {t('Resume')}
                        </button>
                    </GlassSurface>
                )}
                {/* Refractive glass, not a blurred pane. The pill floats over the
                    scrolling notes, so the material is only readable as glass if
                    what passes behind it BENDS — a plain backdrop-blur reads as
                    frosted plastic, which is what this was.

                    The tuning is deliberately below the component's defaults,
                    which are shaped for a ~200x80 card:
                      • ASK_BAR_EDGE (borderWidth) sets the refracting band to
                        min(w,h) x edge/2 = 6px on this 48px pill. At the default
                        0.07 the band is 1.7px, narrower than its own blur, and
                        the edge gradient washes out to nothing.
                      • The channel offsets are ZERO — see ASK_BAR_DISTORTION.
                      • yChannel is 'B', not the component's upstream 'G'. G is
                        flat in the map, so it pushes the backdrop DOWN by a
                        constant instead of bending it, and a constant push on
                        body text is a visible second copy of it.
                      • distortionScale is pulled in hard — the band samples the
                        backdrop ~12px away rather than ~90px, so notes bend past
                        the rim instead of smearing across it.
                    See GlassSurface.tsx for what each one drives. */}
                <GlassSurface
                    width="100%"
                    height={ASK_BAR_HEIGHT}
                    borderRadius={ASK_BAR_HEIGHT / 2}
                    borderWidth={ASK_BAR_EDGE}
                    blur={ASK_BAR_MAP_BLUR}
                    brightness={60}
                    opacity={0.9}
                    distortionScale={isLight ? ASK_BAR_DISTORTION_LIGHT : ASK_BAR_DISTORTION_DARK}
                    redOffset={0}
                    greenOffset={0}
                    blueOffset={0}
                    yChannel="B"
                    displace={0.5}
                    tint={isLight ? ASK_BAR_TINT_LIGHT : ASK_BAR_TINT_DARK}
                    saturation={isLight ? ASK_BAR_SATURATION_LIGHT : ASK_BAR_SATURATION_DARK}
                    className="w-full max-w-[440px] pointer-events-auto"
                    contentClassName="glass-surface__content--bare"
                >
                    <input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={handleInputKeyDown}
                        placeholder={t("Ask about this meeting...")}
                        className="w-full h-full pl-5 pr-14 bg-transparent border-0 text-sm text-text-primary placeholder-text-tertiary/70 focus:outline-none"
                    />
                    {/* Positioned by its inset rather than with a translate, so
                        the transform channel stays free for the press. */}
                    {/* The span holds the position (.lg-button sets its own
                        position: relative for the rim and lens layers). */}
                    <span className="absolute flex" style={{ top: ASK_ORB_INSET, right: ASK_ORB_INSET }}>
                        <LiquidGlassButton
                            variant="lavender"
                            onClick={handleSubmitQuestion}
                            disabled={!query.trim()}
                            aria-label={t('Ask about this meeting...')}
                            className="lg-sm lg-lav-tinted mn-ask-send"
                            style={{ '--lg-pill-h': `${ASK_ORB_SIZE}px` } as React.CSSProperties}
                        >
                            <ArrowUp size={18} strokeWidth={2.5} className="rotate-45" />
                        </LiquidGlassButton>
                    </span>
                </GlassSurface>
            </div>

            {/* Chat Overlay */}
            <MeetingChatOverlay
                isOpen={isChatOpen}
                onClose={() => {
                    setIsChatOpen(false);
                    setQuery('');
                    setSubmittedQuery('');
                }}
                meetingContext={{
                    id: meeting.id,  // Required for RAG queries
                    title: meeting.title,
                    summary: meeting.detailedSummary?.overview,
                    keyPoints: meeting.detailedSummary?.keyPoints,
                    actionItems: meeting.detailedSummary?.actionItems,
                    transcript: meeting.transcript
                }}
                initialQuery={submittedQuery}
                querySeq={submittedSeq}
                onNewQuery={(newQuery) => {
                    setSubmittedQuery(newQuery);
                }}
            />

            {/* Follow-up email, opened from the header button: a compose sheet in the
                notes page's language, on the toasters' card size (SupportToaster,
                UpdateModal, BrowserExtensionToaster: 600 wide, 440 tall, radius 20,
                40px side insets). A sheet of paper lifted off the page (white on the
                grey page, a step lighter in dark), so it never reads as more page; a
                plain title and a round close; To and Subject
                as an envelope between edge-to-edge hairlines; the message, which
                scrolls inside the fixed height; then one toolbar: the tone and two icon tools on the left,
                and the send on the right, Gmail with a ^ for the other mail apps. A Radix portal inside the window (as ConfirmDialog and
                ShareMenu's dialogs), so it stays under the window's content protection;
                .mn-followup carries the motion variables, since the portal sits outside
                .mn-root, and .mn-fu-sheet is the sheet's own motion (index.css). Edits
                save on blur and when the sheet closes. Escape first closes the tone
                menu, then the sheet. */}
            {meeting.detailedSummary && (() => {
                const rule = isLight ? 'border-black/[0.07]' : 'border-white/[0.07]';
                // The toolbar's icon tools (and the close): no fill behind them, the glyph
                // brightens, and Regenerate's arrows turn on hover (.mn-fu-tool, index.css).
                const tool = `mn-fu-tool grid place-items-center w-8 h-8 rounded-lg text-text-tertiary hover:text-text-primary transition-[color,opacity,scale] duration-150 disabled:opacity-40 disabled:hover:text-text-tertiary`;
                const writingFirst = !hasFollowUpDraft || followUpEntrance === 'armed';
                const toCount = fuToList().length;
                const noRecipients = gmailSend.message === FU_NO_RECIPIENTS;
                const gmailLabel = !gmailSend.connected ? 'Send with Gmail'
                    : gmailSend.state === 'confirm' ? `Send to ${toCount === 1 ? '1 person' : `${toCount} people`}?`
                    : gmailSend.state === 'sending' ? 'Sending…'
                    : gmailSend.state === 'sent' ? 'Sent' : 'Send with Gmail';
                const note = gmailSend.message ? <span role="alert">{t(gmailSend.message)}</span>
                    : fuSaveError ? (
                        <>
                            <span role="alert">{t(fuSaveError)}</span>{' '}
                            <button type="button" className="font-medium text-text-secondary hover:text-text-primary transition-colors" onClick={() => { void saveFollowUp(false); }}>
                                {t('Try again')}
                            </button>
                        </>
                    ) : followUpStyled && hasFollowUpDraft && !writingFirst ? t('Written in your style') : null;
                const sheetBody = (
                    <>
                        {/* Title and close, in the row (an animating
                            row painted over a floated close button and swallowed its clicks). */}
                        {/* Up near the top: the X's glyph sits 24px from the top and 24px from
                            the right edge, square in the corner (the 28px button holds a 15px
                            glyph 6.5px in from its edges, so the button sits 17.5px in each
                            way), and the title shares its centre line on the content's 40px
                            inset; 8px below them to the To line. */}
                        <div className="mn-fu-row shrink-0 flex items-center justify-between gap-4 pt-[17.5px] pb-2 pl-10 pr-[17.5px]" style={{ '--i': 0 } as React.CSSProperties}>
                            <DialogPrimitive.Title className="min-w-0 text-[15px] leading-7 font-semibold tracking-[-0.01em] text-text-primary">{t('Follow-up email')}</DialogPrimitive.Title>
                            <DialogPrimitive.Close aria-label={t('Close')} className={`${tool} rounded-full w-7 h-7 text-text-tertiary`}>
                                <X size={15} strokeWidth={2.2} />
                            </DialogPrimitive.Close>
                        </div>

                        <label className={`mn-fu-row flex items-center gap-3 h-11 shrink-0 px-10 border-t ${rule}`} style={{ '--i': 1 } as React.CSSProperties}>
                            {/* The shake runs on this inner line, not the row: the row's
                                entrance owns its `animation` and would replay. */}
                            <span
                                ref={fuToRowRef}
                                onAnimationEnd={(e) => e.currentTarget.classList.remove('t-notice-shake')}
                                className="flex min-w-0 flex-1 items-center gap-3"
                            >
                                <span className={`w-[52px] shrink-0 text-[13px] transition-colors duration-150 ${noRecipients ? 'text-red-500' : 'text-text-tertiary'}`}>{t('To')}</span>
                                <input
                                    ref={fuToInputRef}
                                    type="text"
                                    value={fuToShown}
                                    onChange={(e) => {
                                        setFuToDraft(e.target.value);
                                        if (noRecipients) setGmailSend((g) => (g.message === FU_NO_RECIPIENTS ? { ...g, message: undefined } : g));
                                    }}
                                    placeholder="name@example.com"
                                    aria-invalid={noRecipients || undefined}
                                    spellCheck={false}
                                    autoComplete="off"
                                    className="min-w-0 flex-1 bg-transparent p-0 border-0 outline-none text-[13px] text-text-primary placeholder:text-text-tertiary/70"
                                />
                            </span>
                        </label>
                        <label className={`mn-fu-row flex items-center gap-3 h-11 shrink-0 px-10 border-y ${rule}`} style={{ '--i': 2 } as React.CSSProperties}>
                            <span className="w-[52px] shrink-0 text-[13px] text-text-tertiary">{t('Subject')}</span>
                            <input
                                type="text"
                                value={writingFirst ? '' : fuShownSubject}
                                disabled={writingFirst}
                                readOnly={isRegeneratingFollowUp}
                                onChange={(e) => editFollowUp({ subject: e.target.value })}
                                onBlur={() => { if (fuText) void saveFollowUp(false); }}
                                spellCheck
                                className={`min-w-0 flex-1 bg-transparent p-0 border-0 outline-none text-[13px] font-semibold text-text-primary transition-opacity ${isRegeneratingFollowUp && hasFollowUpDraft ? 'opacity-50' : ''}${followUpEntrance === 'reveal' ? ' mn-fu-land' : ''}`}
                            />
                        </label>

                        {/* The message, sized to its text (field-sizing) and at least the
                            space left, so a click anywhere in it writes; a long one scrolls
                            inside the card's fixed height. While a first draft is written
                            the space says so (the shimmer), then fades; the message rises in.
                            A rewrite dims what is there, then the new text settles in. */}
                        {/* The row (its entrance) around the scroller (its fade). */}
                        <div className="mn-fu-row relative min-h-0 flex-auto flex flex-col" style={{ '--i': 3 } as React.CSSProperties}>
                        <div ref={fadeFollowUpMessage} className="mn-fu-msg custom-scrollbar min-h-0 flex-1 overflow-y-auto">
                            {writingFirst ? (
                                <div className={`px-10 pt-4 text-[14px] leading-[1.7] text-text-tertiary${hasFollowUpDraft ? ' mn-fu-writing-out' : ''}`}>
                                    {followUpFailed ? (
                                        <p>
                                            {t("Couldn't write the email.")}{' '}
                                            <button type="button" className="font-medium text-text-secondary hover:text-text-primary transition-colors" onClick={() => { void handleRegenerateFollowUp(); }}>
                                                {t('Try again')}
                                            </button>
                                        </p>
                                    ) : isRegeneratingFollowUp || hasFollowUpDraft ? (
                                        <p className="t-shimmer" data-text={t('Writing the email from these notes…')}>{t('Writing the email from these notes…')}</p>
                                    ) : (
                                        <p>
                                            <button type="button" className="font-medium text-text-secondary hover:text-text-primary transition-colors" onClick={() => { void handleRegenerateFollowUp(); }}>
                                                {t('Write a follow-up email from these notes')}
                                            </button>
                                        </p>
                                    )}
                                </div>
                            ) : (
                                <textarea
                                    key={followUpBodyKey}
                                    value={fuShownBody}
                                    readOnly={isRegeneratingFollowUp}
                                    onChange={(e) => editFollowUp({ body: e.target.value })}
                                    onBlur={() => { if (fuText) void saveFollowUp(false); }}
                                    aria-label={t('Follow-up email')}
                                    spellCheck
                                    className={`block w-full min-h-full [field-sizing:content] resize-none overflow-hidden bg-transparent px-10 pt-4 pb-4 border-0 outline-none font-sans text-[14px] leading-[1.7] text-text-primary transition-opacity${isRegeneratingFollowUp ? ' opacity-50' : ''}${followUpBodyKey > 0 ? ' mn-fu-body-in' : followUpEntrance === 'reveal' ? ' mn-fu-land' : ''}`}
                                    style={followUpBodyKey > 0 ? undefined : { '--i': 1 } as React.CSSProperties}
                                />
                            )}
                        </div>
                        </div>
                        {/* Keyed on what it says, so each new note rises in (.mn-fu-note). */}
                        {note && <p key={gmailSend.message || fuSaveError || 'style'} className="mn-fu-note shrink-0 px-10 pb-3 text-[12px] text-text-tertiary">{note}</p>}

                        {/* One toolbar: tone and Regenerate on the left; the system's
                            Gmail as the one filled button, its ^ for every other way to send. */}
                        <div className="mn-fu-row shrink-0 flex items-center pl-10 pr-6 py-3" style={{ '--i': 4 } as React.CSSProperties}>
                            {hasFollowUpDraft && !writingFirst && (
                                <>
                                    <ToneDropdown
                                        followUpTone={followUpTone}
                                        isRegeneratingFollowUp={isRegeneratingFollowUp}
                                        onSelect={(tone) => { setFollowUpTone(tone); setFuText(null); handleRegenerateFollowUp(tone); }}
                                        offerYourStyle={modeHasStyle}
                                    />
                                    {/* 20px from the tone's chevrons to the glyph, which sits 8.5px
                                        inside its 32px button. */}
                                    <button
                                        type="button"
                                        className={`ml-[11.5px] ${tool}`}
                                        onClick={resetFollowUp}
                                        disabled={isRegeneratingFollowUp}
                                        aria-busy={isRegeneratingFollowUp}
                                        aria-label={t('Regenerate')}
                                        title={t('Regenerate')}
                                    >
                                        <RefreshCw className={`mn-fu-turn w-[15px] h-[15px] ${isRegeneratingFollowUp && !prefersReducedMotion ? 'animate-spin' : ''}`} aria-hidden="true" />
                                    </button>
                                </>
                            )}
                            <div className="ml-auto">
                                <FollowUpSendButton
                                    label={t(gmailLabel)}
                                    labels={gmailSend.connected
                                        ? ['Send with Gmail', `Send to ${toCount === 1 ? '1 person' : `${toCount} people`}?`, 'Sending…', 'Sent'].map((l) => t(l))
                                        : [t(gmailLabel)]}
                                    sent={gmailSend.state === 'sent'}
                                    disabled={writingFirst}
                                    gmailDisabled={gmailSend.state === 'sending'}
                                    mailApp={mailApp}
                                    onGmail={() => { void emailFollowUp(); }}
                                    onOutlook={() => { void outlookFollowUp(); }}
                                    onMailApp={() => { void mailFollowUp(); }}
                                />
                            </div>
                        </div>
                    </>
                );
                // The sheet's surface, on the Radix panel or, with the genie, on its card
                // (`shadow` is the stand-in's while the card is cut into bands).
                const surface = isLight ? 'bg-white border-black/[0.06]' : 'bg-[#1C1C1E] border-white/[0.08]';
                const shadow = isLight ? '0 24px 70px rgba(0,0,0,0.16), 0 2px 8px rgba(0,0,0,0.05)' : '0 24px 70px rgba(0,0,0,0.6), 0 2px 8px rgba(0,0,0,0.35)';
                const keepMenuEscape = (e: KeyboardEvent) => { if ((e.target as HTMLElement | null)?.closest?.('[role="menu"]')) e.preventDefault(); };
                return (
                <DialogPrimitive.Root
                    open={followUpOpen}
                    onOpenChange={(open) => {
                        if (!open && fuText) void saveFollowUp(false);
                        // A landed first draft has played its entrance; reopening shows it at rest.
                        if (!open && followUpEntrance === 'reveal') setFollowUpEntrance('none');
                        setFollowUpOpen(open);
                    }}
                >
                    {genieOn ? (
                        // Genie on (Settings › Advanced, the default): the sheet pours out of
                        // the window's bottom edge and back into it, as every other card in
                        // the app (GenieModal). Radix still owns the dialog: focus trap,
                        // Escape, outside click, title. Its Content is force-mounted so it
                        // stays on the card while the genie drains it away; GenieModal
                        // unmounts it once the close has played. No pictures kept: the
                        // sheet shows a different meeting's email each time.
                        <DialogPrimitive.Portal forceMount>
                            <GenieModal
                                open={followUpOpen}
                                label="Follow-up email"
                                answersClick
                                keepPictures={false}
                                zIndex={FOLLOW_UP_DIALOG_LAYER}
                                backdropClassName={isLight ? 'bg-black/[0.16]' : 'bg-black/55'}
                                wrapClassName="w-[600px] max-w-[92vw] h-[min(440px,86vh)]"
                                cardClassName={`border ${surface} ${isLight
                                    ? 'shadow-[0_24px_70px_rgba(0,0,0,0.16),0_2px_8px_rgba(0,0,0,0.05)]'
                                    : 'shadow-[0_24px_70px_rgba(0,0,0,0.6),0_2px_8px_rgba(0,0,0,0.35)]'}`}
                                shadow={shadow}
                                radius={20}
                            >
                                <DialogPrimitive.Content
                                    forceMount
                                    aria-describedby={undefined}
                                    onEscapeKeyDown={keepMenuEscape}
                                    className="mn-followup mn-fu-sheet mn-fu-genie h-full flex flex-col outline-none"
                                >
                                    {sheetBody}
                                </DialogPrimitive.Content>
                            </GenieModal>
                        </DialogPrimitive.Portal>
                    ) : (
                    // Genie off: the sheet's own scale-up and staggered rows (.mn-fu-sheet).
                    <DialogPrimitive.Portal>
                        <DialogPrimitive.Overlay className={`mn-fu-dim fixed inset-0 ${isLight ? 'bg-black/[0.16]' : 'bg-black/55'}`} style={{ zIndex: FOLLOW_UP_DIALOG_LAYER }} />
                        <DialogPrimitive.Content
                            aria-describedby={undefined}
                            onEscapeKeyDown={keepMenuEscape}
                            className={`mn-followup mn-fu-sheet fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] max-w-[92vw] h-[min(440px,86vh)] flex flex-col rounded-[20px] border outline-none ${surface} ${isLight
                                ? 'shadow-[0_24px_70px_rgba(0,0,0,0.16),0_2px_8px_rgba(0,0,0,0.05)]'
                                : 'shadow-[0_24px_70px_rgba(0,0,0,0.6),0_2px_8px_rgba(0,0,0,0.35)]'}`}
                            style={{ zIndex: FOLLOW_UP_DIALOG_LAYER }}
                        >
                            {sheetBody}
                        </DialogPrimitive.Content>
                    </DialogPrimitive.Portal>
                    )}
                </DialogPrimitive.Root>
                );
            })()}

            {/* Regenerating over hand-edited notes: the in-app confirm, never window.confirm. */}
            <ConfirmDialog
                open={pendingRegenerate !== null}
                onOpenChange={(open) => { if (!open) setPendingRegenerate(null); }}
                title={t('Regenerate these notes?')}
                description={t('Regenerating replaces the edits you made to these notes. Your current version stays in its tab.')}
                confirmLabel={t('Regenerate')}
                destructive={false}
                onConfirm={() => {
                    const pending = pendingRegenerate;
                    setPendingRegenerate(null);
                    if (pending) void handleRegenerate(pending.target, true);
                }}
            />
        </div>
    );
};

export default MeetingDetails;
