import type { CSSProperties } from 'react';
import { useSyncExternalStore } from 'react';

/**
 * Settings › Overlay › "Text size" (issue #673): how large the words in the
 * meeting overlay are. The number is the answer text's size in px; 14 is what
 * the overlay always drew. The transcript, code, your question and the question
 * box keep their proportion to it. Buttons, the model picker and banners do not
 * change: the button row decides the overlay's resting width
 * (collapsedWidthForRow), so scaling it would change how the overlay sizes
 * itself.
 *
 * It reaches the page as one CSS variable, --ov-text (1 at 14 px), set on the
 * overlay's root and on the Settings demo's. The `text-ov-*` sizes in
 * tailwind.config.js and a few CSS rules multiply by it and read it as 1 where
 * nothing sets it (meeting notes, the launcher).
 *
 * Stored and passed between windows the way "Keep overlay size" is
 * (overlaySizeSetting.ts): localStorage, the `storage` event, and an IPC hop
 * through main, because the `storage` event does not reliably cross
 * BrowserWindows. The IPC value is taken as sent, not re-read.
 */
export const OVERLAY_TEXT_SIZE_KEY = 'natively_overlay_text_size';
export const OVERLAY_TEXT_SIZES = [12, 14, 16, 18, 20] as const;
export type OverlayTextSize = (typeof OVERLAY_TEXT_SIZES)[number];
export const DEFAULT_OVERLAY_TEXT_SIZE: OverlayTextSize = 14;

/** One of the offered sizes, or the default for anything else. */
export function normalizeOverlayTextSize(value: unknown): OverlayTextSize {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    return OVERLAY_TEXT_SIZES.find((size) => size === n) ?? DEFAULT_OVERLAY_TEXT_SIZE;
}

/** 1 at the default size. */
export function overlayTextScale(size: OverlayTextSize): number {
    return size / DEFAULT_OVERLAY_TEXT_SIZE;
}

/** The variable the overlay's text sizes read. */
export function overlayTextSizeStyle(size: OverlayTextSize): CSSProperties {
    return { ['--ov-text' as string]: String(overlayTextScale(size)) } as CSSProperties;
}

function read(): OverlayTextSize {
    try {
        return normalizeOverlayTextSize(localStorage.getItem(OVERLAY_TEXT_SIZE_KEY));
    } catch {
        return DEFAULT_OVERLAY_TEXT_SIZE;
    }
}

let current = read();
const listeners = new Set<() => void>();

function adopt(size: OverlayTextSize): void {
    if (size === current) return;
    current = size;
    for (const fn of listeners) fn();
}

if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e: StorageEvent) => {
        if (e.key === OVERLAY_TEXT_SIZE_KEY || e.key === null) adopt(read());
    });
    try {
        (window as any).electronAPI?.onOverlayTextSizeChanged?.((size: unknown) => {
            if (typeof size === 'number') adopt(normalizeOverlayTextSize(size));
        });
    } catch {
        /* no preload (a harness): the storage event still works */
    }
}

export function getOverlayTextSize(): OverlayTextSize {
    return current;
}

export function setOverlayTextSize(size: OverlayTextSize): void {
    const next = normalizeOverlayTextSize(size);
    try {
        localStorage.setItem(OVERLAY_TEXT_SIZE_KEY, String(next));
    } catch {
        /* storage unavailable: this window still follows the pick */
    }
    adopt(next);
    try {
        (window as any).electronAPI?.setOverlayTextSize?.(next);
    } catch {
        /* no preload: the other windows follow through the storage event */
    }
}

export function subscribeOverlayTextSize(onChange: () => void): () => void {
    listeners.add(onChange);
    return () => { listeners.delete(onChange); };
}

export function useOverlayTextSize(): OverlayTextSize {
    return useSyncExternalStore(subscribeOverlayTextSize, getOverlayTextSize, () => DEFAULT_OVERLAY_TEXT_SIZE);
}
