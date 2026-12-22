/**
 * The Modes panel in a build without the private premium/ submodule (a clone
 * of the public repository). The Modes Manager itself lives in premium/, so
 * this shows the same paywall layout as the official app's Modes gate, but a
 * license or plan cannot unlock it here: it points to the official build on
 * heynatively.com instead of the plans page.
 *
 * Styles and grid sizing are the Profile Intelligence gate's (same product
 * language, one source of truth).
 */
import React from 'react';
import { X, ArrowRight, MessagesSquare, TrendingUp, Users, Video, GraduationCap, Code2 } from 'lucide-react';
import { useResolvedTheme } from '../../hooks/useResolvedTheme';
import { LiquidGlassButton } from '../../ui-components/LiquidGlassButton';
import {
    PI_GATE_CSS,
    PI_GATE_ROW_PX,
    PI_GATE_GAP_PX,
    PI_GATE_GRID_HEIGHT_PX,
} from '../ProfileIntelligenceSettings';
import { openOfficialBuild } from '../../lib/officialBuild';

const MODES_GATE_FEATURES: Array<{
    key: string;
    label: string;
    desc?: string;
    hex: string;
    Icon: typeof Users;
    col: string;
    row: string;
    type: 'hero' | 'wide' | 'small';
}> = [
    { key: 'interview', label: 'Interview', desc: 'Live teleprompter during calls.', hex: '#a78bfa', Icon: MessagesSquare, col: '1 / 3', row: '1 / 3', type: 'hero' },
    { key: 'sales', label: 'Sales Copilot', desc: 'Live objection handling.', hex: '#34d399', Icon: TrendingUp, col: '3 / 5', row: '1 / 2', type: 'wide' },
    { key: 'recruit', label: 'Recruit', hex: '#fbbf24', Icon: Users, col: '3 / 4', row: '2 / 3', type: 'small' },
    { key: 'meet', label: 'Meet', hex: '#fb7185', Icon: Video, col: '4 / 5', row: '2 / 3', type: 'small' },
    { key: 'lecture', label: 'Lecture', desc: 'Deep topic synthesis.', hex: '#38bdf8', Icon: GraduationCap, col: '1 / 3', row: '3 / 4', type: 'wide' },
    { key: 'technical', label: 'Technical', desc: 'DSA and architecture.', hex: '#22d3ee', Icon: Code2, col: '3 / 5', row: '3 / 4', type: 'wide' },
];

export function ModesCoreGate({ onClose }: { onClose?: () => void }) {
    const theme = useResolvedTheme();

    return (
        <div className="pi-pro-gate" data-theme={theme} data-modes-core-gate="true" style={{
            position: 'relative',
            display: 'flex', flexDirection: 'column', height: '100%',
            background: 'var(--pig-bg)', overflow: 'hidden',
            fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif',
            WebkitFontSmoothing: 'antialiased',
        } as React.CSSProperties}>
            <style>{PI_GATE_CSS}</style>

            <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
                padding: '16px 20px', flexShrink: 0,
            }}>
                {onClose && (
                    <button className="pig-close-btn" onClick={onClose} aria-label="Close">
                        <X size={14} strokeWidth={2.5} />
                    </button>
                )}
            </div>

            <div style={{
                flex: 1, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center',
                padding: '0 32px',
            }}>
                <div style={{ textAlign: 'center', marginBottom: 36, maxWidth: 400 }}>
                    <h1 className="pig-hero" style={{
                        margin: '0 0 10px', fontSize: 34, fontWeight: 700,
                        letterSpacing: '-0.04em', lineHeight: 1.1,
                        color: 'var(--pig-hero)',
                    }}>
                        Every conversation.<br/>A different expert.
                    </h1>
                    <p className="pig-sub" style={{
                        margin: 0, fontSize: 15, lineHeight: 1.4, fontWeight: 400,
                        color: 'var(--pig-sub)', letterSpacing: '-0.01em',
                    }}>
                        Dedicated AI modes tuned for the exact room you're in. Designed for professionals.
                    </p>
                </div>

                <div className="pig-grid" style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    gridTemplateRows: `${PI_GATE_ROW_PX.row1}px ${PI_GATE_ROW_PX.row2}px ${PI_GATE_ROW_PX.row3}px`,
                    gap: PI_GATE_GAP_PX,
                    width: '100%',
                    maxWidth: 520,
                    height: PI_GATE_GRID_HEIGHT_PX,
                    marginBottom: 24,
                }}>
                    {MODES_GATE_FEATURES.map(f => {
                        const isHero = f.type === 'hero';
                        const isSmall = f.type === 'small';
                        return (
                            <div key={f.key} className="pig-bento-shell" style={{ gridColumn: f.col, gridRow: f.row }}>
                                <div className="pig-bento-core">
                                    <div className="pig-glow" style={{
                                        background: f.hex,
                                        ...(isHero ? { top: -20, left: -20 } : isSmall ? { bottom: -20, right: -20 } : { top: -30, left: '42%' }),
                                    }} />
                                    {isHero ? (
                                        <div className="pig-bento-content" style={{
                                            padding: 16,
                                            display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
                                            gap: 14,
                                            height: '100%',
                                        }}>
                                            <div style={{
                                                width: 44, height: 44, borderRadius: 12, flexShrink: 0,
                                                background: `color-mix(in srgb, ${f.hex} 15%, var(--pig-core-bg1))`,
                                                border: `1px solid color-mix(in srgb, ${f.hex} 30%, transparent)`,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                color: 'var(--pig-hero)',
                                            }}>
                                                <f.Icon size={20} strokeWidth={1.5} />
                                            </div>
                                            <div>
                                                <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 600, color: 'var(--pig-hero)', letterSpacing: '-0.02em', lineHeight: 1.2 }}>
                                                    {f.label}
                                                </h3>
                                                {f.desc && (
                                                    <p style={{ margin: 0, fontSize: 12, color: 'var(--pig-sub)', lineHeight: 1.4 }}>
                                                        {f.desc}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="pig-bento-content" style={{
                                            padding: isSmall ? 0 : '13px 16px',
                                            display: 'flex',
                                            flexDirection: isSmall ? 'column' : 'row',
                                            alignItems: 'center',
                                            justifyContent: isSmall ? 'center' : 'flex-start',
                                            gap: isSmall ? 6 : 12,
                                            height: '100%',
                                        }}>
                                            <div style={{
                                                width: isSmall ? 'auto' : 28,
                                                height: isSmall ? 'auto' : 28,
                                                borderRadius: isSmall ? 0 : 10, flexShrink: 0,
                                                background: isSmall ? 'transparent' : `color-mix(in srgb, ${f.hex} 15%, var(--pig-core-bg1))`,
                                                border: isSmall ? 'none' : `1px solid color-mix(in srgb, ${f.hex} 30%, transparent)`,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                color: isSmall ? f.hex : 'var(--pig-hero)',
                                            }}>
                                                <f.Icon size={isSmall ? 18 : 16} color={isSmall ? f.hex : 'currentColor'} strokeWidth={1.5} />
                                            </div>
                                            <div style={{
                                                display: 'flex', flexDirection: 'column',
                                                alignItems: isSmall ? 'center' : 'flex-start',
                                                minWidth: isSmall ? undefined : 0,
                                            }}>
                                                <h3 style={{ margin: 0, fontSize: isSmall ? 11 : 14, lineHeight: 1.2, fontWeight: 600, color: 'var(--pig-hero)', letterSpacing: '-0.02em', marginBottom: isSmall ? 0 : 2 }}>
                                                    {f.label}
                                                </h3>
                                                {f.desc && (
                                                    <p style={{
                                                        margin: 0, fontSize: 11, color: 'var(--pig-sub)', lineHeight: 1.25,
                                                        display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                                                    } as React.CSSProperties}>
                                                        {f.desc}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* No "I have a license" here: a license cannot unlock code that is not in this build. */}
            <div className="pig-foot" style={{
                padding: '24px 32px',
                display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center',
                flexShrink: 0,
            }}>
                <div />
                <div style={{ textAlign: 'center', fontSize: 11, color: 'var(--pig-sub-low)', letterSpacing: '-0.01em', lineHeight: 1.4 }}>
                    Modes are not included in this build.<br/>
                    <span style={{ color: '#fbbf24' }}>To unlock them, download the official build at heynatively.com.</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <LiquidGlassButton
                        variant={theme === 'dark' ? 'sky' : 'neutral'}
                        className="lg-sm pig-unlock-lg"
                        onClick={() => openOfficialBuild('modes_core_build')}
                    >
                        Download Natively
                        <ArrowRight className="pig-unlock-arrow" size={15} strokeWidth={2.25} aria-hidden="true" />
                    </LiquidGlassButton>
                </div>
            </div>
        </div>
    );
}
