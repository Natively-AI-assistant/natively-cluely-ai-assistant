import React, { useEffect, useRef } from 'react';
import { useOverlayTextSize } from '../../lib/overlayTextSize';

interface ChannelStatus {
    status: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing';
    error?: string;
    provider?: string;
}

interface RollingTranscriptProps {
    text: string;
    surfaceStyle?: React.CSSProperties;
    interviewerChannel?: ChannelStatus;
    microphoneChannel?: ChannelStatus;
}

const RollingTranscript: React.FC<RollingTranscriptProps> = ({
    text, surfaceStyle,
    interviewerChannel, microphoneChannel,
}) => {
    const containerRef = useRef<HTMLDivElement>(null);

    const intStatus = interviewerChannel?.status ?? 'connected';
    const micStatus = microphoneChannel?.status ?? 'connected';
    // Only a failed channel takes the words away: a silent mic awaiting audio (e.g. listening
    // through headphones/Bluetooth) must not.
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
                            // 11px at its end: the newest word is not in the faintest part of the line's fade.
                            <span className="inline-flex items-center pr-[11px] text-ov-13 italic leading-7 text-[var(--overlay-text-muted)] transition-colors duration-300">
                                {text || preparingMessage || 'Listening…'}
                            </span>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default RollingTranscript;
