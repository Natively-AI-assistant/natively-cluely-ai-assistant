import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowRight, Bell, Rocket } from 'lucide-react';
import mainui from "../UI_comp/mainui.png";
import { XmasScene } from './xmas/XmasScene';
import sidruneLogo from '../assets/sponsors/sidrune-logo-white.svg';
import {
    AFFILIATE_PROGRAM_URL,
    CREATORS_PROGRAM_URL,
    FLUXION_REFERRAL_URL,
    SPONSORSHIP_EMAIL,
    SPONSORSHIP_GMAIL_COMPOSE_URL,
} from '../lib/partnerLinks';

// --- Types ---

interface FeatureSlide {
    id: string;
    headline: string;
    /** Drawn in place of the headline text; the headline becomes its alt text. */
    logo?: string;
    subtitle: string;
    type?: 'feature' | 'support' | 'premium' | 'sponsor' | 'advertise' | 'program';
    actionLabel?: string;
    url?: string;
    eyebrow?: string;
    bullets?: string[];
    footer?: string;
}

// --- Data ---

const FEATURES: FeatureSlide[] = [
    {
        // Fluxion AI renamed itself Sidrune AI (Oct 2026). The sign-up link is
        // unchanged on purpose: the sponsor asked to keep it and its parameters.
        id: 'sponsor_sidrune',
        headline: 'Sidrune AI',
        logo: sidruneLogo,
        subtitle: 'One API for GPT, Claude, and other leading AI models',
        bullets: ['Get $3 in API credit through Natively'],
        type: 'sponsor',
        actionLabel: 'Claim $3 credit',
        url: FLUXION_REFERRAL_URL,
    },
    {
        id: 'tailored_answers',
        headline: 'Upcoming features',
        subtitle: 'Answers, tailored to you',
        bullets: ['Repo aware explanations', 'Exam-ready note taking'],
        footer: 'Designed to work silently during live interviews.',
        type: 'premium',
    },
    // The two programs on heynatively.com. Copy stays inside what those pages
    // promise: the affiliate page shows no rate, so neither does this card.
    {
        id: 'program_creators',
        headline: 'Post about Natively',
        subtitle: 'Get a month of Ultra, free',
        bullets: [
            'A public post in your own words',
            'Yours once it reaches 5,000 views',
        ],
        type: 'program',
        actionLabel: 'See how it works',
        url: CREATORS_PROGRAM_URL,
    },
    {
        id: 'program_affiliate',
        headline: 'Earn with Natively',
        subtitle: 'Share what you use, earn when they buy',
        bullets: [
            'A commission on every sale you refer',
            'Each click counts for 30 days',
        ],
        type: 'program',
        actionLabel: 'Join the affiliate program',
        url: AFFILIATE_PROGRAM_URL,
    },

    {
        id: 'support_natively',
        headline: 'Support development',
        subtitle: 'Built openly and sustained by users',
        bullets: [
            'Development driven by real users',
            'Faster iteration on features that matter',

        ],
        type: 'support',
        actionLabel: 'Contribute to development',
        url: 'https://buymeacoffee.com/evinjohnn'
    },
    {
        id: 'advertise_natively',
        headline: 'Advertise with Natively',
        subtitle: 'Sponsorship and ad slots are open',
        bullets: [SPONSORSHIP_EMAIL],
        type: 'advertise',
        actionLabel: 'Get in touch',
        url: SPONSORSHIP_GMAIL_COMPOSE_URL,
    },
];

/**
 * Paging arrow: a long-armed, obtuse (100°) chevron. Lucide's chevrons are a
 * tight right angle, which read as a UI glyph rather than a quiet direction
 * cue at the card's edge. 16-unit arms at ±50° from the horizontal.
 */
const ARROW_PATH = { left: 'M13.3 1.7 L3 14 L13.3 26.3', right: 'M2.7 1.7 L13 14 L2.7 26.3' } as const;

/**
 * The GLYPH is the glass — there is no plate behind it. A stroke cannot carry a
 * backdrop-filter, so the chevron is drawn into a mask and the filter runs on the
 * element the mask cuts: what is left is a chevron-shaped window onto a blurred,
 * saturated copy of the artwork, with a faint white body over it for the material
 * and a dark rim under it so the shape survives a pale background.
 *
 * ARROW_STROKE is the one number to move. The band has to be wide enough to hold
 * a blur — below about 2 the refraction has nowhere to show and it collapses back
 * into a plain white line.
 */
const ARROW_STROKE = 2.25;

const arrowMask = (side: 'left' | 'right') =>
    `url("data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 28"><path d="${ARROW_PATH[side]}" fill="none" stroke="#fff" stroke-width="${ARROW_STROKE}" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    )}")`;

const PagingArrow: React.FC<{ side: 'left' | 'right' }> = ({ side }) => {
    const mask = arrowMask(side);
    return (
        <span
            aria-hidden="true"
            className="block h-7 w-4 opacity-90 transition-opacity duration-200 group-hover/arrow:opacity-100"
            style={{
                maskImage: mask,
                WebkitMaskImage: mask,
                maskSize: '100% 100%',
                WebkitMaskSize: '100% 100%',
                maskRepeat: 'no-repeat',
                WebkitMaskRepeat: 'no-repeat',
                backdropFilter: 'blur(4px) saturate(180%) brightness(1.35)',
                WebkitBackdropFilter: 'blur(4px) saturate(180%) brightness(1.35)',
                background: 'linear-gradient(150deg, rgba(255,255,255,0.55), rgba(255,255,255,0.14))',
                boxShadow: '0 1px 2px rgba(0,0,0,0.45)',
            }}
        />
    );
};

/**
 * Proximity reveal. The arrows used to appear together the moment the card was
 * hovered, which put two controls on screen for a cursor that was only passing
 * over the copy. Instead each one wakes on its own, and only once the pointer is
 * within PROXIMITY_RADIUS of ITS centre — roughly 2cm on a typical display.
 *
 * Measured against the card box rather than with a hover zone, because a zone
 * large enough to feel like a radius would sit over the headline and the CTA and
 * swallow their clicks.
 */
const PROXIMITY_RADIUS = 72;
/** left-2.5 (10px) + half of w-7 (14px): the centre of either arrow, from its own edge. */
const ARROW_INSET = 24;

// --- Component ---

/** The gold light behind a premium slide. */
const PREMIUM_GLOW = (
    <div
        className="w-[200px] h-[200px] rounded-full blur-[60px]"
        style={{
            background: 'radial-gradient(circle, rgba(255, 215, 0, 0.15) 0%, rgba(255, 215, 0, 0) 70%)',
        }}
    />
);

export const FeatureSpotlight: React.FC<{
    /** The launcher's Christmas theme: the card's artwork becomes the fir clearing. */
    festive?: boolean;
}> = ({ festive = false }) => {
    const [currentIndex, setCurrentIndex] = useState(0);
    const [isPaused, setIsPaused] = useState(false);
    // Which arrow the pointer is currently near, if either.
    const [nearArrow, setNearArrow] = useState<'prev' | 'next' | null>(null);
    const cardRef = useRef<HTMLDivElement>(null);

    // Interest state: map of feature ID -> boolean
    const [interestState, setInterestState] = useState<Record<string, boolean>>(() => {
        try {
            const saved = localStorage.getItem('natively_feature_interest');
            return saved ? JSON.parse(saved) : {};
        } catch (e) {
            return {};
        }
    });

    const currentFeature = FEATURES[currentIndex];
    const isInterested = interestState[currentFeature.id] || false;
    const isSupport = currentFeature.type === 'support';
    const isPremium = currentFeature.type === 'premium';
    const isSponsor = currentFeature.type === 'sponsor';
    const isAdvertise = currentFeature.type === 'advertise';
    const isProgram = currentFeature.type === 'program';
    // Slides whose button leaves the app (a link or an email) rather than toggling interest.
    const isCallout = isSupport || isSponsor || isAdvertise || isProgram;

    // --- Auto-Advance Logic ---

    useEffect(() => {
        if (isPaused) return;

        // Support and sponsor slides hold longer (10s), others 6-8s
        const holdsLonger = isSupport || isSponsor;
        const baseDuration = holdsLonger ? 10000 : 6000;
        const randomFactor = holdsLonger ? 0 : Math.random() * 2000;
        const intervalDuration = baseDuration + randomFactor;

        const timer = setTimeout(() => {
            setCurrentIndex((prev) => (prev + 1) % FEATURES.length);
        }, intervalDuration);

        return () => clearTimeout(timer);
    }, [currentIndex, isPaused, isSupport, isSponsor]);


    // --- Interaction Handlers ---

    // Manual paging. Changing currentIndex also restarts the auto-advance timer.
    const goTo = (delta: number) => (e: React.MouseEvent) => {
        e.stopPropagation();
        setCurrentIndex((prev) => (prev + delta + FEATURES.length) % FEATURES.length);
    };

    // Nearest arrow wins, so the two never light up at once. The radii do not
    // overlap on this card anyway (593px wide against a 72px reach), but a
    // narrower one should still reveal one arrow at a time.
    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const box = cardRef.current?.getBoundingClientRect();
        if (!box) return;

        const x = e.clientX - box.left;
        const y = e.clientY - box.top;
        const cy = box.height / 2;
        const toPrev = Math.hypot(x - ARROW_INSET, y - cy);
        const toNext = Math.hypot(x - (box.width - ARROW_INSET), y - cy);

        const next = Math.min(toPrev, toNext) > PROXIMITY_RADIUS
            ? null
            : (toPrev <= toNext ? 'prev' : 'next');

        setNearArrow((prev) => (prev === next ? prev : next));
    };

    const handleActionClick = (e: React.MouseEvent) => {
        e.stopPropagation(); // Prevent parent clicks

        if (currentFeature.url) {
            if (window.electronAPI && window.electronAPI.openExternal) {
                window.electronAPI.openExternal(currentFeature.url);
            } else {
                window.open(currentFeature.url, '_blank');
            }
            return;
        }

        const newState = { ...interestState, [currentFeature.id]: !isInterested };
        setInterestState(newState);
        localStorage.setItem('natively_feature_interest', JSON.stringify(newState));

        // Interaction triggers "Anonymous one-time ping"
        if (!isInterested) {
            console.log(`[FeatureSpotlight] User registered interest in: ${currentFeature.id}`);
        } else {
            console.log(`[FeatureSpotlight] User removed interest in: ${currentFeature.id}`);
        }
    };

    return (
        <div
            ref={cardRef}
            className="relative h-full w-full overflow-hidden rounded-xl flex flex-col group select-none bg-gradient-to-br from-[#1C1C1E] to-[#151516]"
            onMouseEnter={() => setIsPaused(true)}
            onMouseLeave={() => { setIsPaused(false); setNearArrow(null); }}
            onPointerMove={handlePointerMove}
            style={{ isolation: 'isolate' }}
        >
            {/* 1. Background (Ambient) */}
            <div className="absolute inset-0 z-0 pointer-events-none">
                {festive ? <XmasScene /> : (
                    <>
                        <img
                            src={mainui}
                            alt=""
                            className="w-full h-full object-cover scale-100 transition-transform duration-[700ms] ease-out group-hover:scale-110 opacity-85"
                        />
                        <div className="absolute inset-0 bg-black/20" />
                    </>
                )}
            </div>

            {/* Side arrows: revealed when the pointer comes within reach of that one
                arrow (or on keyboard focus), nudging in from their own edge */}
            {([
                { delta: -1, label: 'Previous card', glyph: 'left', side: 'left-2.5', rest: '-translate-x-1', which: 'prev' },
                { delta: 1, label: 'Next card', glyph: 'right', side: 'right-2.5', rest: 'translate-x-1', which: 'next' },
            ] as const).map(({ delta, label, glyph, side, rest, which }) => (
                <button
                    key={label}
                    type="button"
                    aria-label={label}
                    onClick={goTo(delta)}
                    className={`
                        absolute top-1/2 ${side} z-30 -translate-y-1/2
                        ${nearArrow === which ? 'opacity-100 translate-x-0 pointer-events-auto' : `opacity-0 ${rest} pointer-events-none`}
                        near-pointer-only group/arrow flex h-10 w-7 items-center justify-center
                        focus-visible:opacity-100 focus-visible:translate-x-0 focus-visible:pointer-events-auto
                        active:scale-[0.92]
                        transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]
                    `}
                >
                    <PagingArrow side={glyph} />
                </button>
            ))}

            {/* 2. Content Area (Centered) */}
            <div className="relative z-10 w-full h-full text-center">

                {/* Ambient Glow for Premium Slide */}
                <AnimatePresence>
                    {isPremium && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            // One step out of 255 below full: once solid it would be drawn by another
                            // program, 146 ms the first time, at the end of this fade.
                            animate={{ opacity: 0.996 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.8 }}
                            className="absolute inset-0 z-[-1] flex items-center justify-center pointer-events-none"
                        >
                            {PREMIUM_GLOW}
                        </motion.div>
                    )}
                </AnimatePresence>
                {/* On the first slide it is there, too faint to see: the first blur on a
                    computer takes the graphics process 130 ms to make ready, and that
                    stood in the middle of the first change of slides. */}
                {currentIndex === 0 && !isPremium && (
                    <div aria-hidden className="absolute inset-0 z-[-1] flex items-center justify-center pointer-events-none" style={{ opacity: 0.001, willChange: 'opacity' }}>
                        {PREMIUM_GLOW}
                    </div>
                )}

                <AnimatePresence initial={false}>
                    <motion.div
                        key={currentFeature.id}
                        initial={{ opacity: 0, transform: 'scale(0.95)' }}
                        animate={{ opacity: 1, transform: 'scale(1)' }}
                        exit={{ opacity: 0, transform: 'scale(1.05)' }}
                        transition={{
                            duration: 0.5,
                            ease: [0.16, 1, 0.3, 1] // Apple ease
                        }}
                        className="absolute inset-0 z-10 flex flex-col items-center justify-center w-full h-full px-7"
                    >
                        {/* Eyebrow / Label */}
                        {currentFeature.eyebrow && (
                            <div className="mb-2 text-[11px] font-semibold tracking-[0.15em] text-yellow-500/80 uppercase">
                                {currentFeature.eyebrow}
                            </div>
                        )}

                        {/* Content Stack: Dimensions Matched to Standard Slide */}
                        <div className="relative h-full w-full flex flex-col items-center justify-center">

                            {/* Main Content Group */}
                            <div
                                className={`flex flex-col items-center justify-center transition-all duration-300 -translate-y-2.5`}
                            >

                                {/* Title */}
                                <h2
                                    className={`drop-shadow-sm tracking-tight mb-0 transition-all duration-300 group-hover:brightness-105 ${isCallout ? 'translate-y-1.5' : ''}`}
                                    style={{
                                        fontFamily: 'var(--font-system)',
                                        fontSize: (isPremium || isCallout) ? '30px' : '26px',
                                        fontWeight: 500,
                                        lineHeight: 1.1,
                                        color: (isPremium || isCallout) ? '#E6C46A' : '#ffffff',
                                        textShadow: (isPremium || isCallout) ? '0px 1px 1px rgba(0, 0, 0, 0.1)' : 'none',
                                    }}
                                >
                                    {currentFeature.logo ? (
                                        <img
                                            src={currentFeature.logo}
                                            alt={currentFeature.headline}
                                            draggable={false}
                                            className="block h-[30px] w-auto mb-2"
                                        />
                                    ) : currentFeature.headline}
                                </h2>

                                {/* Subtitle */}
                                <p
                                    className={`antialiased mb-2 ${isCallout ? 'translate-y-1.5' : ''}`} // Standardized mb-2 for equal spacing
                                    style={{
                                        fontFamily: 'var(--font-system)',
                                        fontSize: (isPremium || isCallout) ? '16px' : '15px',
                                        fontWeight: 400,
                                        lineHeight: 1.4,
                                        color: '#F5F7FA',
                                        opacity: 0.9,
                                        maxWidth: isCallout ? '420px' : '360px'
                                    }}
                                >
                                    {currentFeature.subtitle}
                                </p>

                                {currentFeature.bullets && (
                                    <div className={`flex flex-col w-full max-w-[340px] gap-1 items-center translate-y-2.5`}>
                                        {currentFeature.bullets.map((bullet, idx) => (
                                            <div key={idx} className={`flex items-center justify-center group/item transition-transform duration-200 px-2`}>
                                                <span
                                                    className={`${isCallout ? 'text-[12px] leading-relaxed font-medium opacity-100' : 'text-[12.5px] leading-snug font-medium'}`}
                                                    style={{ letterSpacing: isCallout ? '0.01em' : '-0.01em', color: '#E6C46A' }}
                                                >
                                                    {bullet}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* Footer: In-flow for equal spacing */}
                                {currentFeature.footer && (
                                    <div className="w-full text-center pointer-events-none mt-2 translate-y-5">
                                        <p
                                            className={`${festive ? 'opacity-80' : 'opacity-65'} font-medium tracking-wide`}
                                            style={{
                                                fontSize: (isPremium || isSupport) ? '13px' : '15px',
                                                color: '#F5F7FA'
                                            }}
                                        >
                                            {currentFeature.footer}
                                        </p>
                                    </div>
                                )}


                                {/* Primary Action Button - Moved inside structure for equal spacing */}
                                {!isPremium && (
                                    <motion.button
                                        onClick={handleActionClick}
                                        whileHover="hover"
                                        className={`
                                            group relative
                                            flex items-center justify-center gap-3
                                            rounded-full
                                            transition-[filter,transform] duration-200 ease-out
                                            hover:brightness-105
                                            active:scale-[0.97]
                                            overflow-hidden
                                            ${isCallout
                                                ? 'mt-2 translate-y-5 px-6 py-2 text-[13px] font-medium text-[#1C1C1E]'
                                                : `px-10 py-2.5 text-[13px] font-medium text-[#F5F7FA]`
                                            }
                                        `}
                                        style={isCallout ? {
                                            background: 'linear-gradient(180deg, #F1D88B 0%, #E6C87A 100%)',
                                            boxShadow: `
                                                0 6px 20px rgba(230, 200, 122, 0.35),
                                                inset 0 1px 0 rgba(255,255,255,0.35)
                                            `
                                        } : {
                                            minWidth: '220px',
                                            backgroundColor: isInterested ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.08)',
                                            backdropFilter: 'blur(14px)',
                                            WebkitBackdropFilter: 'blur(14px)',
                                        }}
                                    >
                                        {/* Gradient Border (Standard Connect Button Only) */}
                                        {!isCallout && (
                                            <div
                                                className="absolute inset-0 rounded-full pointer-events-none transition-opacity duration-300 group-hover:opacity-80"
                                                style={{
                                                    padding: '1px',
                                                    background: 'linear-gradient(to right, #FFFFFF, #A1A1AA)',
                                                    WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
                                                    WebkitMaskComposite: 'xor',
                                                    maskComposite: 'exclude',
                                                    opacity: 0.6,
                                                }}
                                            />
                                        )}

                                        {/* Inner Highlight for Standard Button */}
                                        {!isCallout && (
                                            <div
                                                className="absolute inset-0 rounded-full pointer-events-none"
                                                style={{
                                                    boxShadow: 'inset 0 1px 0 0 rgba(255, 255, 255, 0.08)',
                                                }}
                                            />
                                        )}

                                        <AnimatePresence mode="wait" initial={false}>
                                            <motion.span
                                                key={isInterested ? 'interested' : 'cta'}
                                                initial={{ opacity: 0, y: isInterested ? 5 : -5 }}
                                                animate={{ opacity: 1, y: 0 }}
                                                exit={{ opacity: 0, y: isInterested ? -5 : 5 }}
                                                className="flex items-center gap-2.5 relative z-10"
                                            >
                                                <span>
                                                    {isInterested && !isCallout
                                                        ? 'Interested'
                                                        : isSupport ? (
                                                            <span className="flex items-center gap-2">
                                                                <Rocket size={14} className="text-[#1C1C1E]" strokeWidth={2.5} />
                                                                Fund development
                                                            </span>
                                                        ) : (currentFeature.actionLabel || 'Mark interest')
                                                    }
                                                </span>

                                                {/* Icon: arrow for outbound links, bell for features */}
                                                <motion.div
                                                    variants={{
                                                        hover: isInterested ? {
                                                            rotate: [0, -10, 10, -10, 10, 0],
                                                            transition: { duration: 0.5, repeat: Infinity, repeatDelay: 2 }
                                                        } : (isCallout ? {
                                                            x: [0, 4, 0],
                                                            transition: { duration: 1.5, repeat: Infinity, ease: "easeInOut" }
                                                        } : {})
                                                    }}
                                                >
                                                    {isCallout ? (
                                                        <ArrowRight
                                                            size={14}
                                                            className="text-[#1C1C1E] transition-colors duration-300"
                                                            strokeWidth={2}
                                                        />
                                                    ) : (
                                                        <Bell
                                                            size={14}
                                                            className={`${isInterested ? 'text-accent-primary' : 'opacity-80'}`}
                                                            fill={isInterested ? "currentColor" : "none"}
                                                        />
                                                    )}
                                                </motion.div>
                                            </motion.span>
                                        </AnimatePresence>
                                    </motion.button>
                                )}
                            </div>
                        </div>


                    </motion.div>
                </AnimatePresence>

            </div>
        </div >
    );
};
