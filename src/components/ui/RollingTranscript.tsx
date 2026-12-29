import React, { useEffect, useRef } from 'react';
import { useOverlayTextSize } from '../../lib/overlayTextSize';

interface ChannelStatus {
    status: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing';
    error?: string;
    provider?: string;
}

interface RollingTranscriptProps {
    text: string;
    isActive?: boolean;
    surfaceStyle?: React.CSSProperties;
    interviewerChannel?: ChannelStatus;
    microphoneChannel?: ChannelStatus;
}

const RollingTranscript: React.FC<RollingTranscriptProps> = ({
    text, isActive = true, surfaceStyle,
    interviewerChannel, microphoneChannel,
}) => {
    const containerRef = useRef<HTMLDivElement>(null);

    const intStatus = interviewerChannel?.status ?? 'connected';
    const micStatus = microphoneChannel?.status ?? 'connected';
    // Active/normal whenever at least one channel is connected and neither is failed or reconnecting.
    // A silent mic awaiting audio (e.g. listening through headphones/Bluetooth) must not block
    // system/interviewer transcript readiness.
    const isNormal = (intStatus === 'connected' || micStatus === 'connected')
        && intStatus !== 'failed'
        && micStatus !== 'failed'
        && intStatus !== 'reconnecting'
        && micStatus !== 'reconnecting';
    const showTranscriptText = intStatus !== 'failed' && micStatus !== 'failed';
    const preparingMessage = intStatus === 'preparing'
        ? interviewerChannel?.error
        : micStatus === 'preparing'
        ? microphoneChannel?.error
        : undefined;

    // The newest words stay in view, also when a text size picked mid-meeting
    // makes the line wider.
    const textSize = useOverlayTextSize();
    useEffect(() => {
        if (containerRef.current && showTranscriptText && text) {
            containerRef.current.scrollLeft = containerRef.current.scrollWidth;
        }
    }, [text, showTranscriptText, textSize]);

    return (
        <div className="relative w-full">
            <div
                className="relative w-full overflow-hidden"
                style={{
                    maskImage: 'linear-gradient(to bottom, black 60%, transparent 100%)',
                    WebkitMaskImage: 'linear-gradient(to bottom, black 60%, transparent 100%)',
                }}
            >
                <div className="w-[90%] mx-auto pt-2">
                    <div
                        ref={containerRef}
                        className="overflow-hidden whitespace-nowrap scroll-smooth overlay-transcript-surface transition-all duration-500 text-right"
                        style={{
                            ...surfaceStyle,
                            maskImage: 'linear-gradient(to right, transparent, black 10%, black 90%, transparent)',
                        }}
                    >
                        {showTranscriptText && (
                            <span className="inline-flex items-center text-ov-13 italic leading-7 text-[var(--overlay-text-muted)] transition-colors duration-300">
                                {text || preparingMessage || 'Listening…'}
                                {/* Held still: the line's fade leaves 2 to 5 % of this dot, so a
                                    pulse is never seen here, only paid for on every frame. */}
                                {isActive && isNormal && (
                                    <span className="inline-flex items-center ml-2">
                                        <span data-testid="speaking-light" className="w-[3px] h-[3px] bg-emerald-400/70 rounded-full" />
                                    </span>
                                )}
                            </span>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default RollingTranscript;
