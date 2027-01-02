import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import {
    Github, Twitter, Linkedin, Instagram, Send, Star, Bug, Mail, Heart,
    LayoutGrid, Search, FileText, PlayCircle,
    HardDrive, Sliders, Lock, ArrowRight, Check, HandCoins,
    Zap, MessageSquareQuote, Feather, AudioLines,
} from 'lucide-react';
import { ProfileIntelligenceIcon } from './ProfileIntelligenceIcon';
import { AutoAnswerIcon } from './AutoAnswerIcon';
import evinProfile from '../assets/evin.png';
// Each platform's own app icon: the Liquid Glass render macOS shows in the Dock
// (assets/icons/mac/dock-icon.png) and the Windows icon (assets/icons/png), at
// 192px for an 80px header.
import appIconMac from '../assets/about/app-icon-mac.webp';
import appIconWin from '../assets/about/app-icon-win.webp';
import { isMac, isWindows } from '../utils/platformUtils';
import { getPlatformFacts } from '../lib/helpContent.mjs';
import { APP_FEATURE_VERSION } from '../utils/appVersion';
import { LiquidGlassButton } from '../ui-components/LiquidGlassButton';
import { LiquidGlassBadge } from '../ui-components/LiquidGlassBadge';
import { SETTINGS_BTN, SettingsRow, SettingsSectionHeading } from './settings/SettingsRow';
// The learn-more hover (.t-learn), shared with Plans' "Open" / "Email" actions.
import './settings/HowItWorksRefund.css';
import ReviewModal from './ReviewModal';

// Built from the AI Providers panel's `.aip-*` system (the same one Retrieval
// adopts), so About reads as part of Settings rather than its own UI: aip-card
// surfaces, rows split by --aip-divider hairlines, and colour only where
// something carries a state.

// ABOUT_CSS is About's own layer OVER that system — three additions, no
// overrides, so AI Providers / Retrieval / Embedding (which all share AIP_CSS)
// cannot be reached from here. Kept in its own literal and concatenated at the
// single trailing <style>, because AIP_CSS is exported and shared.
//
// Container queries rather than Tailwind's `md:` / `lg:`: Settings is a
// `w-full max-w-4xl` modal with a `w-64` (256px) sidebar and `p-8` on the
// panel, so this column CAPS at ~576px and shrinks with the window — measured
// at 574px on a maximised window. A viewport breakpoint knows none of that:
// `md:` and `lg:` both fire off the window, which is how the pipeline grid
// came to render three ~190px columns inside 574px. `@container` measures the
// column itself, so it also handles the narrow-window case the viewport
// version got backwards. Written raw because tailwind.config.js has
// `plugins: []` — no container-queries plugin.
//
// (No backticks in this CSS: ABOUT_CSS is a template literal, as AIP_CSS is.)
type AboutIcon = React.ComponentType<{ size?: number; className?: string; strokeWidth?: number }>;

/**
 * A row of About. Glyphs are neutral, as in every other Settings pane; `go` is
 * where the thing lives, so the row can take you there.
 */
type AboutGo = { tab: string; label: string } | 'modes' | 'profile' | 'search' | { meeting: string; label: string };

// The meeting every install is seeded with (DatabaseManager.seedDemoMeeting).
const DEMO_MEETING_ID = 'demo-meeting';
interface AboutItem { title: string; body: string; badge?: string; Icon: AboutIcon; go?: AboutGo }

// Every claim below was checked against the code on 2026-09-30. What's New
// names where a feature lives in its line ("In Retrieval") rather than with a
// button (the owner's call); a row that does carry a button keeps its line
// under ~55 characters so it stays on one line beside it.
// 3.0, the owner's picks (2026-11-01) from the commits since v2.9.2:
// Notepad (#649, 55933295: recipes, live transcript, Ask that reads the
// whole meeting), your own overlay buttons (bd462875, Settings › Overlay
// "Your buttons", written from plain sentences), Connectors (Settings ›
// Connectors: Gmail, Slack, Notion, CRMs, Zapier, webhooks), share notes as
// a link (#657, the meeting's Share menu), and follow-up emails in your
// style (meeting header compose sheet; style per mode in Modes Manager).
// Undetectable is deliberately not claimed here: the owner won't promise it.
// Nothing here needs the Companion extension.
// 3.2 (2026-11-15), from the commits since v3.1.0: Auto Answer's on-device
// decider (589f1c5a, rows in Settings › Intelligence since 4d4ba426), Answer
// length (98b827c0, one global row in Settings › Overlay), every overlay
// answer streamed to the paired phone (43f099d7), faster screenshot answers
// (3eef9657: first word 9.7 s -> 4.1 s measured 2026-11-06) together with the
// screenshot question (#726, Settings › Overlay "Screenshot question"), and BYOK Soniox
// stt-rt-v6 / ElevenLabs Scribe v3 plus Nepali (a5b063f9, #736; the speech
// provider and its key live in Settings › Audio).
// 3.2.1 (2026-11-19), patch rows for the same "What's New in v3.2" heading: the
// diagnostic report (#759, shown in Natively API settings only when a connection
// finding appears, sent only when the person chooses), and one Natively key that
// moves AI, speech and search to Natively API (PR #767, pack-switch-to-natively).
// Answer length, the speech-model row and "Packs keep working" moved out to keep five.
// 3.3 (2026-12-01), the owner's picks from the commits since v3.2.1: Auto
// Answer decider student v5 (87bbc0550), GitHub repos as interview sources
// (#781, Profile Intelligence › Project Intel since be70e3d14), hide while the
// screen is mirrored in Undetectable (#630, macOS CGDisplayIsInMirrorSet,
// Windows Duplicate), show/hide from the phone mirror page (#667), and the
// HackerRank/LeetCode run result in the page capture (#646).
// 3.3.1 (2026-12-07), a patch row for the same "What's New in v3.3" heading:
// Project Intel on a Pro licence (79b00015b) and Profile Intelligence on every
// own-key provider (5e432e4a2) lead, replacing "Show and hide from your phone"
// to keep five.
// 3.3.2 (2026-12-17), a patch row for the same heading: Auto Answer decides
// first (062eeef3f) replaces "Better Auto Answer model", the model
// it builds on, to keep five.
// 3.3.3 (2026-12-24), five new rows: 3.3.2 was never published, so everyone
// updating from 3.3.1 sees its changes here for the first time. The owner asked
// for the new Auto Answer model first (decider student v6, f19fcb1b2, with
// decide-first 062eeef3f in the same row). Then earlier answers that stay
// (636bc88ee), Text size (af7d4f539, #673), own providers before Natively AI
// (63df2dc4b) and the active window shortcut (3609e0b7f, #849). The 3.3.0 and
// 3.3.1 rows moved out. The holiday sale is not a row: it ends on 10 January
// and this list does not.
// 3.3.4 (2026-12-28), patch rows for the same heading: the installed size (722 MB
// instead of 1,949 on a Mac, 869 instead of 2,887 on Windows) and the first start
// and popups without a standstill (measured on an M4). "Your own AI first" and
// "Active window screenshot" moved out to keep five.
// 3.3.5 (2026-12-29), patch rows for the same heading: memory in a meeting (1,004 to
// 881 MB on one Mac) and, with an own key, the connection that stays open (5519f87cb)
// and the prompt that is reused (12269c80e, 401f8a6de). "Earlier answers stay" and
// "Text size" moved out to keep five.
// 4.0 (2027-01-01), five new rows: 3.3.4 was public for two days, on Macs only, and
// 3.3.5 never was, so nearly everyone comes from 3.3.3. The owner asked for names
// that sell the feature: speed first, then the answers, then Auto Answer. Faster:
// start 3,660 to 3,041 ms on Windows, the connection to Natively AI (0979955c9) and
// to an own provider (2c817a948) kept between questions, files read in a thread
// (9a52f55b7), sound devices off the main thread (51257a45e). True to you: b23a8f5ef,
// dd27d6062, d085d560c, fae7ce796. Auto Answer: the MODEL is still 3.3.3's v6, so the
// row does not say "new model"; what changed is what it catches (premium 838b0cf:
// short requests 7 to 30 of 34, 15 languages 18 to 39 of 45). Featherlight: 1,949 to
// 722 MB on a Mac, 2,973 to 839 on Windows, 737 to 428 MB of memory at rest there.
// TinyASR (2027-01-02, the owner's pick, #882) replaces "Live text that bounces back" to
// keep five. Optimized for Natively: the two patches in native-module/vendor/tinyasr/NATIVELY.md,
// and one copy for both channels. First in the list since the same day, also the owner's pick.
const WHATS_NEW: AboutItem[] = [
    { title: 'TinyASR is here, optimized for Natively', body: 'Small speech models for 45 languages that run on your own computer. In Audio.', Icon: AudioLines },
    { title: 'Natively got a lot faster', body: 'It starts and answers sooner, and long files or a slow headset no longer freeze it.', Icon: Zap },
    { title: 'Answers that stay true to you', body: 'They follow what you said aloud, and no longer make up experience for you.', Icon: MessageSquareQuote },
    { title: 'A sharper Auto Answer', body: 'It catches short questions it used to miss, and hears them in many more languages.', Icon: AutoAnswerIcon },
    { title: 'Featherlight', body: 'Less than half the size on your disk, and it gives memory back when unused.', Icon: Feather },
];

// Compressed 2026-09-25 at the owner's request. Not numbered: they are not a
// pipeline ("Modes" is not step three of anything).
const HOW_IT_WORKS: AboutItem[] = [
    { title: 'Modes', body: 'Templates like Sales or Interview, plus your own.', Icon: LayoutGrid, go: 'modes' },
    { title: 'Profile Intelligence', body: 'Resume, job description and company intel.', Icon: ProfileIntelligenceIcon, go: 'profile' },
    { title: 'Searches files and meetings', body: 'Indexed locally, on-device or cloud.', Icon: Search, go: 'search' },
    { title: 'Notes after every meeting', body: 'Structured notes and open questions.', Icon: FileText, go: { meeting: DEMO_MEETING_ID, label: 'Demo meeting' } },
];

// The last "How it works" row points at Setup & Help. It promises a recording
// only where Setup & Help shows one (helpContent.mjs `clips.answer`: macOS);
// elsewhere Setup & Help opens on the answer-flow figure and its guides.
const SEE_IT_RECORDING: AboutItem = { title: 'See it in action', body: 'A recording of Natively answering a question.', Icon: PlayCircle, go: { tab: 'help', label: 'Setup & Help' } };
const SEE_IT_GUIDES: AboutItem = { title: 'Setup and guides', body: 'Every part of Natively, step by step.', Icon: PlayCircle, go: { tab: 'help', label: 'Setup & Help' } };

function helpShowsRecording(): boolean {
    const platform = isMac ? 'darwin' : isWindows ? 'win32' : null;
    return platform ? getPlatformFacts(platform).clips.answer : false;
}

const PRIVACY: AboutItem[] = [
    { title: 'Stored on your device', body: 'Local database. Audio is never saved.', Icon: HardDrive },
    { title: 'You decide what is sent', body: 'Audio to speech, text to AI. Local sends nothing.', Icon: Sliders },
    { title: 'Keys are encrypted', body: "In your OS secure storage.", Icon: Lock },
];

const REPO_URL = 'https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant';
const DONATE_URL = 'https://buymeacoffee.com/evinjohnn';
// The website's affiliate page (natively-website src/pages/programs/Affiliate.tsx).
// Its join button goes to the affiliate portal (natively.affonso.io).
const AFFILIATE_URL = 'https://heynatively.com/affiliate';

const CREATOR_LINKS = [
    { label: 'GitHub', url: REPO_URL, Icon: Github },
    { label: 'X', url: 'https://x.com/evinjohnn', Icon: Twitter },
    { label: 'LinkedIn', url: 'https://www.linkedin.com/in/evinjohn', Icon: Linkedin },
    { label: 'Instagram', url: 'https://www.instagram.com/evinjohnn/', Icon: Instagram },
];

// About is built from `./settings/SettingsRow` — the module General, Audio,
// Companion, Intelligence and Provider Performance are built from, whose own header
// says it exists "so a pane that adopts the Settings look takes the same
// measurements rather than a copy of them". About previously used the `aip-*`
// sheet from AI Providers, which is that panel's own dialect at its own scale
// (15px/600 headings, 26px tiles, 11px body) — correct for a dense credential
// panel, wrong for a reading pane sitting next to General in the same nav, and
// the reason About read as a different product.
//
// Every measurement below is therefore imported rather than restated:
//   panel heading   18px/700 + 12px sub   SettingsSectionHeading
//   row             [40px tile][14px/700 title (+badge)][12px description][control]
//   icon glyph      20px, as General, Keybinds, Audio and Intelligence pass it
//   group gap       space-y-6
// Nothing here re-declares a colour, a radius or a size that the module owns.

// Community's action rows carry NO tile. SettingsRow always paints one, and
// here it would show the SAME glyph twice on one line — a Star tile beside a
// "Star" button, a Bug beside "Report" — because the Liquid Glass button
// already leads with that icon and the button is the part that stays. So this
// is SettingsRow's row minus the tile: identical padding (px-4 py-3), identical
// type (14px/700 title over 12px description), identical control rail.
const CommunityActionRow: React.FC<{
    title: string;
    body: string;
    control: React.ReactNode;
}> = ({ title, body, control }) => (
    <div className="border-x border-transparent">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
                <h4 className="settings-title text-text-primary">{title}</h4>
                <div className="text-xs text-text-secondary mt-0.5">{body}</div>
            </div>
            <div className="shrink-0 flex items-center gap-2">{control}</div>
        </div>
    </div>
);

// General's row container, verbatim. The 1px TRANSPARENT border is load-bearing:
// SettingsRow carries the matching `border-x border-transparent`, and together
// they set the tiles 1px in from the section heading. General also carries
// `divide-y divide-border-subtle/20`, which is dead — Tailwind 3 cannot
// recompute alpha on a bare var() colour, so it emits no CSS and General's rows
// have no dividers at all. Verified against dist/assets/*.css (0 occurrences),
// and deliberately not reproduced: rows here separate by rhythm, as General's do.
const ROW_GROUP = 'rounded-xl border bg-transparent border-transparent';

interface AboutSectionProps {
    /** Switches the Settings tab — the rows' buttons use it to take you to a feature. */
    onNavigate?: (tab: string) => void;
    /** Hands Settings over to the Modes manager / Profile Intelligence. */
    onOpenModes?: () => void;
    onOpenProfile?: () => void;
    /** Closes Settings and opens the Launcher's search bar / a meeting. */
    onOpenSearch?: () => void;
    onOpenMeeting?: (id: string) => void;
}

/**
 * A button in a row's control rail that takes you somewhere: "Modes →" —
 * Setup & Help's GoButton, at one of two widths so neighbours match: the short
 * labels (Modes, Profile, Search; widest measured 87px) and the long ones
 * (Demo meeting, Setup & Help; widest 131px). min-width, not width, so a
 * longer translation still grows.
 */
const GoButton: React.FC<{ label: string; onClick: () => void; wide?: boolean }> = ({ label, onClick, wide }) => (
    // t-learn: the arrow leans 2px toward where the button goes on hover
    // (transitions.dev "learn more hover", HowItWorksRefund.css).
    <button type="button" onClick={onClick} className={`t-learn ${SETTINGS_BTN} ${wide ? 'min-w-[132px]' : 'min-w-[88px]'}`}>
        {label}
        <span className="t-learn-chevron" aria-hidden="true"><ArrowRight size={13} /></span>
    </button>
);

export const AboutSection: React.FC<AboutSectionProps> = ({ onNavigate, onOpenModes, onOpenProfile, onOpenSearch, onOpenMeeting }) => {
    const t = useT();
    const donationClickTimeRef = useRef<number | null>(null);
    const appVersion = import.meta.env.VITE_APP_VERSION || 'unknown';
    const buildCommit = import.meta.env.VITE_BUILD_COMMIT || 'unknown';

    useEffect(() => {
        const handleFocus = async () => {
            if (donationClickTimeRef.current) {
                const elapsed = Date.now() - donationClickTimeRef.current;
                if (elapsed > 20000) { // 20 seconds
                    console.log("User returned after >20s. Marking as donated.");
                    await window.electronAPI?.setDonationComplete();
                    donationClickTimeRef.current = null; // Reset
                } else {
                    console.log("User returned too quickly (<20s). Not confirming donation.");
                    donationClickTimeRef.current = null;
                }
            }
        };

        window.addEventListener('focus', handleFocus);
        return () => window.removeEventListener('focus', handleFocus);
    }, []);

    // Reviews. The card is the one the app's own review prompt opens, and it
    // goes through the same two calls (review:submit, review:update-testimonial),
    // so a review sent from here is the same row with the same consent step.
    // What differs is who started it: the prompt waits for three sessions or
    // thirty minutes and can be told "Never ask", and this row is always here.
    //
    // One review per install, as the prompt has it ("already reviewed: never"):
    // the server adds a row per submission and the website's rating averages
    // every row, so a second one from the same person would count twice.
    const [reviewOpen, setReviewOpen] = useState(false);
    const [hasReviewed, setHasReviewed] = useState(false);
    const reviewButtonRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        let live = true;
        // Answers after a network round trip (up to 8s offline), so the row
        // starts on "Write a review" and only then settles on "Sent".
        window.electronAPI?.reviewGetPromptState?.()
            .then((res) => {
                if (live && res?.ok && (res.local?.has_reviewed || res.backend?.state?.has_reviewed)) setHasReviewed(true);
            })
            .catch(() => { /* the row stays on "Write a review" */ });
        return () => { live = false; };
    }, []);

    const submitReview = useCallback(async (payload: { rating: number; review_text: string | null; contactEmail?: string }) => {
        const res = await window.electronAPI?.reviewSubmit?.(payload);
        if (res?.ok) setHasReviewed(true);
        return res || { ok: false, error: 'no_api' };
    }, []);

    const updateTestimonial = useCallback(async (reviewId: string, payload: {
        name: string | null; role: string | null; company: string | null;
        can_use_publicly: boolean; display_name_publicly: boolean;
    }) => {
        const res = await window.electronAPI?.reviewUpdateTestimonial?.({ review_id: reviewId, ...payload });
        return res || { ok: false, error: 'no_api' };
    }, []);

    const closeReview = useCallback(() => {
        setReviewOpen(false);
        // Back to the button that opened it, when the row still has one.
        reviewButtonRef.current?.focus();
    }, []);

    const openLink = (url: string) => {
        // Returning >20s after opening the donation page marks it complete (above).
        if (url === DONATE_URL) {
            donationClickTimeRef.current = Date.now();
        }

        // Main opens web pages only (open-external): an address goes to the mail app.
        if (url.startsWith('mailto:')) {
            void window.electronAPI?.openMailto?.({ to: url.slice('mailto:'.length), subject: '', body: '' });
        } else if (window.electronAPI?.openExternal) {
            window.electronAPI.openExternal(url);
        } else {
            window.open(url, '_blank');
        }
    };

    const iconLinks = (links: typeof CREATOR_LINKS) => (
        <div className="flex items-center gap-4 shrink-0">
            {links.map(({ label, url, Icon }) => (
                <button
                    key={url}
                    onClick={() => openLink(url)}
                    className="group text-text-tertiary hover:text-text-primary transition-colors"
                    title={label}
                    aria-label={label}
                >
                    {/* The Community buttons' glyph pop, so the creator's links
                        answer the pointer the same way: spring in, plain out. */}
                    <Icon
                        size={18}
                        className="[transition:transform_150ms_cubic-bezier(0.23,1,0.32,1)] group-hover:[transition:transform_280ms_cubic-bezier(0.34,1.56,0.64,1)] group-hover:scale-[1.12] motion-reduce:group-hover:scale-100"
                    />
                </button>
            ))}
        </div>
    );

    // Liquid Glass at UI scale. `clear` is the variant made for a flat panel in
    // both themes: the card shows through and only the rim is added. Its label
    // is `color: inherit` (and outranks a utility on the button itself), so the
    // colour has to come from a parent.
    // Hover: the glyph takes its own hue and fills in with a small spring pop.
    // The overshoot curve drives the scale ONLY; on colour it overshoots the hue
    // and visibly settles to a dimmer one, so colour and fill ease out plainly.
    // Leaving is a fast ease-out so it never lags the pointer. The fill is
    // fill-opacity on currentColor because `fill: none` cannot interpolate.
    // Line-art glyphs (bug, mail) only wash in, since a solid fill erases their
    // inner strokes. Reduced motion keeps the colour and drops the pop.
    const actionButton = (label: string, url: string, Icon: typeof Star, hue: string, solid = true) => (
        <span className="shrink-0 text-text-primary">
            <LiquidGlassButton
                variant="clear"
                className="lg-sm group [&_.lg-content]:text-text-primary"
                icon={
                    <Icon
                        size={14}
                        strokeWidth={1.75}
                        className={`fill-current [fill-opacity:0] [transition:transform_150ms_cubic-bezier(0.23,1,0.32,1),color_150ms_cubic-bezier(0.23,1,0.32,1),fill-opacity_150ms_cubic-bezier(0.23,1,0.32,1)] group-hover:[transition:transform_280ms_cubic-bezier(0.34,1.56,0.64,1),color_200ms_cubic-bezier(0.23,1,0.32,1),fill-opacity_200ms_cubic-bezier(0.23,1,0.32,1)] group-hover:scale-[1.12] motion-reduce:group-hover:scale-100 ${hue} ${solid ? 'group-hover:[fill-opacity:1]' : 'group-hover:[fill-opacity:0.28]'}`}
                    />
                }
                onClick={() => openLink(url)}
            >
                {label}
            </LiquidGlassButton>
        </span>
    );

    // Ordered by the WIDTH of each row's Liquid Glass button, ascending. The
    // buttons are right-aligned, so rising width steps their left edges
    // leftward down the list — a deliberate staircase instead of the ragged
    // column six arbitrary labels produce. Measured in the running app, not
    // guessed from label length (the icon and padding dominate at this size):
    //   Star 76 · Join 76 · Follow 89 · Report 91 · Affiliate (not measured) · Contact Me 118 · Support Project 143
    // It doubles as an escalating-commitment ladder — one free click, then
    // follow, then report, then write, then pay — so the order reads as
    // intentional rather than as a sort. Re-measure if a label changes.
    const actions = [
        { title: t('Star on GitHub'), body: t('Love Natively? Support us by starring the repo.'), action: actionButton(t('Star'), REPO_URL, Star, 'group-hover:text-[#E3B341]') },
        { title: t('Telegram'), body: t('Early betas, direct help from the community, and usage tips.'), action: actionButton(t('Join'), 'https://t.me/nativelyaichat', Send, 'group-hover:text-sky-500') },
        { title: t('LinkedIn'), body: t('Follow the climb to the top of AI note-taking assistants.'), action: actionButton(t('Follow'), 'https://www.linkedin.com/company/nativley-ai', Linkedin, 'group-hover:text-sky-600') },
        { title: t('Report an Issue'), body: t('Found a bug? Let us know so we can fix it.'), action: actionButton(t('Report'), `${REPO_URL}/issues`, Bug, 'group-hover:text-red-500', false) },
        { title: t('Affiliate Program'), body: t('Recommend Natively and earn a commission on every sale.'), action: actionButton(t('Affiliate'), AFFILIATE_URL, HandCoins, 'group-hover:text-emerald-500', false) },
        { title: t('Get in Touch'), body: t('Open for professional collaborations and job offers.'), action: actionButton(t('Contact Me'), 'mailto:evin@heynatively.com', Mail, 'group-hover:text-accent-primary', false) },
        { title: t('Support Development'), body: t('Natively is independent source-available software.'), action: actionButton(t('Support Project'), DONATE_URL, Heart, 'group-hover:text-pink-500') },
    ];

    // A row's glyph (neutral, the tile's own colour), and the button that takes
    // you to the feature.
    // A destination the host didn't wire (no onNavigate in a harness, say)
    // leaves the row without a button rather than with a dead one.
    const rowIcon = ({ Icon }: AboutItem) => <Icon size={20} />;
    const rowGo = ({ go }: AboutItem): React.ReactNode => {
        if (!go) return undefined;
        if (go === 'modes') return onOpenModes && <GoButton label={t('Modes')} onClick={onOpenModes} />;
        if (go === 'profile') return onOpenProfile && <GoButton label={t('Profile')} onClick={onOpenProfile} />;
        if (go === 'search') return onOpenSearch && <GoButton label={t('Search')} onClick={onOpenSearch} />;
        if ('meeting' in go) return onOpenMeeting && <GoButton wide label={t(go.label)} onClick={() => onOpenMeeting(go.meeting)} />;
        return onNavigate && <GoButton wide label={t(go.label)} onClick={() => onNavigate(go.tab)} />;
    };
    const shortCommit = buildCommit !== 'unknown' ? buildCommit.slice(0, 7) : null;
    const versionLine = `${t('Version')} ${appVersion}${shortCommit ? ` (${shortCommit})` : ''}`;

    return (
        // General's own shell: space-y-6, and the stagger attribute is the ONLY
        // entrance. General pairs it with "animated fadeIn", which is dead —
        // neither `.animated` nor `.fadeIn` exists in any stylesheet (0 hits in
        // dist/assets/*.css), so copying it would have copied nothing.
        <div className="space-y-6 pb-10" data-settings-stagger>
            {/* The header, as About This Mac draws one: the app's icon, its name,
                and the version. The one element off the row grid — it is the
                page's title, not a section. The build moved up here from the
                footnote under Community, where it sat a screen away from the
                question "which version am I on?". */}
            <header className="flex flex-col items-center text-center pt-1">
                <img
                    src={isMac ? appIconMac : appIconWin}
                    alt=""
                    // The macOS render carries the Dock's own margin and shadow; the
                    // Windows icon is full-bleed, so it is drawn smaller to match.
                    className={isMac ? 'w-[88px] h-[88px]' : 'w-[76px] h-[76px] my-1.5'}
                    draggable={false}
                />
                <h2 className="mt-2 text-[22px] leading-7 font-bold tracking-[-0.02em] text-text-primary">Natively</h2>
                <div className="mt-0.5 text-xs text-text-secondary tabular-nums select-text">{versionLine}</div>
            </header>

            <section>
                <SettingsSectionHeading
                    title={`${t("What's New in")} v${APP_FEATURE_VERSION}`}
                    subtitle={t('The changes you can see in this release.')}
                />
                <div className={ROW_GROUP}>
                    {WHATS_NEW.map((item) => (
                        <SettingsRow
                            key={item.title}
                            icon={rowIcon(item)}
                            title={t(item.title)}
                            /* The app's own tag. `neutral` is its documented default
                               because "a tag qualifies the thing beside it rather than
                               competing with it", and it is the only variant that clears
                               the AA floor at 9.5px type. */
                            badge={item.badge ? <LiquidGlassBadge variant="neutral">{t(item.badge)}</LiquidGlassBadge> : undefined}
                            description={t(item.body)}
                            control={rowGo(item)}
                        />
                    ))}
                </div>
            </section>

            <section>
                <SettingsSectionHeading
                    title={t('How Natively Works')}
                    subtitle={t('From the conversation to the answer.')}
                />
                <div className={ROW_GROUP}>
                    {[...HOW_IT_WORKS, helpShowsRecording() ? SEE_IT_RECORDING : SEE_IT_GUIDES].map((item) => (
                        <SettingsRow key={item.title} icon={rowIcon(item)} title={t(item.title)} description={t(item.body)} control={rowGo(item)} />
                    ))}
                </div>
            </section>

            <section>
                <SettingsSectionHeading
                    title={t('Privacy & Data')}
                    subtitle={t('What stays local, and what you send.')}
                />
                <div className={ROW_GROUP}>
                    {PRIVACY.map((item) => (
                        <SettingsRow key={item.title} icon={rowIcon(item)} title={t(item.title)} description={t(item.body)} />
                    ))}
                </div>
            </section>

            {/* Where a review is written. Its own section, above the closing one:
                the rows below it all leave the app (GitHub, Telegram, mail), and
                this one does not. */}
            <section>
                <SettingsSectionHeading
                    title={t('Reviews')}
                    subtitle={t('Tell us how Natively is working for you.')}
                />
                <div className={ROW_GROUP}>
                    <SettingsRow
                        icon={<Star size={20} />}
                        title={t('Rate Natively')}
                        description={hasReviewed
                            ? t('This install has already sent a review. Thank you.')
                            : t('A star rating and a few words, if you like.')}
                        descriptionKey={hasReviewed ? 'sent' : 'open'}
                        control={hasReviewed ? (
                            <span className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
                                <Check size={14} aria-hidden="true" />
                                {t('Sent')}
                            </span>
                        ) : (
                            <button
                                ref={reviewButtonRef}
                                type="button"
                                onClick={() => setReviewOpen(true)}
                                className={SETTINGS_BTN}
                            >
                                {t('Write a review')}
                            </button>
                        )}
                    />
                </div>
            </section>

            {/* Community and the panel's own title are ONE closing section, at the
                owner's request. They were two, which meant two headings and three row
                groups for what is really a single block: who made it, how to reach
                the project, and which build you are on — the last being exactly what
                you need in hand when you click "Report an Issue" two rows above.

                One row group, so the creator, the four actions and the build line
                stack without seams. The actions deliberately carry no tile (see
                CommunityActionRow), so the group is intentionally not uniformly
                indented — that is the duplicate-icon fix, not an oversight. */}
            <section>
                <SettingsSectionHeading
                    title={t('About Natively')}
                    subtitle={t('Designed to be invisible, intelligent, and trusted.')}
                />
                <div className={ROW_GROUP}>
                    <SettingsRow
                        /* The avatar FILLS the tile rather than sitting inside it:
                           rounded-[7px] is the tile's 8px radius less its 1px border,
                           so the photo meets the hairline exactly. */
                        icon={<img src={evinProfile} alt="" className="w-full h-full object-cover rounded-[7px]" draggable={false} />}
                        title="Evin John"
                        badge={<LiquidGlassBadge variant="neutral">{t('Creator')}</LiquidGlassBadge>}
                        description="I build software that stays out of the way."
                        control={iconLinks(CREATOR_LINKS)}
                    />
                    {actions.map(({ title, body, action }) => (
                        <CommunityActionRow key={title} title={title} body={body} control={action} />
                    ))}
                </div>
            </section>

            {/* On <body>, not in this column: Settings' card clips its content
                and is cut into bands while its genie runs, and the review card
                is a window-level card with its own colours (--rv-*), which is
                how it is drawn everywhere else it appears. */}
            {typeof document !== 'undefined' && createPortal(
                <ReviewModal
                    isOpen={reviewOpen}
                    onClose={closeReview}
                    prompted={false}
                    submitReview={submitReview}
                    updateTestimonial={updateTestimonial}
                />,
                document.body,
            )}
        </div>
    );
};

