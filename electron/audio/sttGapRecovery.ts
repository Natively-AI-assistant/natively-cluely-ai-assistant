/**
 * Transcript gap recovery (2026-10-15).
 *
 * A streaming transcriber that drops or stalls leaves a hole in the meeting
 * transcript. Each provider keeps ~10 s of audio while its socket is down
 * (500 chunks of 20 ms) and flushes it on reconnect; anything older, and any
 * audio sent into a socket that died without saying so, was lost. This module
 * closes those holes, provider-agnostic, above capture:
 *
 *   1. A rolling ring buffer of the raw PCM per source (mic and system apart),
 *      capped at 120 s each. Audio is copied in on the capture path; nothing
 *      on that path waits.
 *   2. An outage opens when the provider reports a retryable error, or when
 *      the stall watchdog sees speech going in and nothing coming out for a
 *      while (it then asks main to reconnect that channel, and a provider that
 *      cannot be asked again is sent those seconds once more). It closes on the
 *      first transcript after it: the connection is back. Or some seconds after
 *      the connection said so: who asked a question during the outage waits for
 *      the answer, and says nothing more until it comes.
 *   3. Some seconds later (so the provider's own buffered flush has landed),
 *      the outage's audio is cut into speech clips and each clip goes to a
 *      recovery transcriber: a fresh instance of the same provider fed faster
 *      than real time, else another transcriber the user configured, else a
 *      local model. A user on local-only transcription never has audio sent
 *      to a cloud provider (planRecoveryTranscribers). Clips nobody could take,
 *      because the network went again, are tried again later.
 *   4. The sentence on screen when a connection is lost gets no final line any
 *      more. What was heard of it becomes one at once (onCutOff), for every
 *      provider, also one that cannot be asked again (Natively).
 *   5. A recovered line whose words the live transcript already has is
 *      dropped, one that starts or ends with such words is cut there
 *      (withoutRepeats); the rest go back to main with their ORIGINAL time and
 *      the marker 'recovered', and are inserted in time order.
 *
 * Recovery runs one clip at a time, one outage at a time, after the live
 * path, so it never delays a live answer.
 *
 * Platform: capture on macOS (CoreAudio tap / ScreenCaptureKit) and Windows
 * (WASAPI) both end in the same native DSP (native-module/src/lib.rs), which
 * emits 16-bit little-endian mono PCM, normally at 16 kHz and at the native
 * rate when the resampler is unavailable. Every frame here carries its own
 * rate and a clip never spans two rates, so nothing assumes 16 kHz.
 */

import type { SttReopen } from './sttReopen';
import { isMostlyWithoutSpaces, isWrittenWithoutSpaces, spokenSentences, spokenWords } from '../utils/spokenWords';

export type SttSource = 'mic' | 'system';

export interface PcmFrame {
    pcm: Buffer;
    sampleRate: number;
    /** Wall time the frame's first sample was captured (arrival minus duration). */
    startMs: number;
    durMs: number;
    /** RMS of the int16 samples. */
    rms: number;
    /**
     * The other side is heard at that moment, and out of the loudspeakers this provider does
     * not take it (holdsEchoBack): their voice, or a sound no text has come of lately.
     */
    echo?: 'voice' | 'sound';
}

export interface SpeechClip {
    pcm: Buffer;
    sampleRate: number;
    startMs: number;
    endMs: number;
    speechMs: number;
}

export interface RecoveredSegment {
    source: SttSource;
    text: string;
    /** Original capture time of the clip's first audio. */
    timestamp: number;
    endTimestamp: number;
    marker: 'recovered';
    transcriberId: string;
    reason: OutageReason;
    /** The clip as it was heard, with the words `text` left out because the lines around it have them. */
    heard: string;
    /** Most of the clip was in the live transcript already, and how it ends too: nothing new for Auto Answer. */
    mostlyKnown: boolean;
}

/** A sentence whose connection was lost, as far as it was heard. */
export interface CutOffLine {
    text: string;
    /** When its last words were heard. */
    atMs: number;
    /** Heard a while ago: it belongs at its own time, not after what was said since. */
    late: boolean;
}

export type OutageReason = 'error' | 'stall';

export interface Outage {
    id: number;
    source: SttSource;
    reason: OutageReason;
    startMs: number;
    recoveredAtMs: number | null;
    /** Audio of this outage the ring had to drop (older than its cap). */
    droppedMs: number;
    /** How many lines the transcript had when it ended, and the time of the last of them. */
    linesBefore: number;
    afterMs: number;
    /** So far its audio was heard again already, while it still lasted. */
    heardToMs: number;
    /** It was asked for, and nothing came back from a service that may not work. */
    noAnswer?: boolean;
}

export const GAP_DEFAULTS = {
    /** Ring buffer per source. */
    capMs: 120_000,
    /** An error opens the outage this far back: audio already sent into a dying socket is lost too. */
    errorPrerollMs: 3_000,
    /** Stall: no transcript this long… */
    stallMs: 15_000,
    /** …while at least this much speech-level audio went in. */
    stallSpeechMs: 4_000,
    /**
     * Repeated stalls with no transcript between them back off to this. With the time until the
     * outage is closed (settleMs, or noErrorMs) it must fit into capMs: at 120 s, 8 s of every
     * two minutes were gone from the ring before anybody asked for them (2026-12-25).
     */
    maxStallBackoffMs: 85_000,
    /** Frame RMS that counts as speech in a noisy room (the native VAD's start level, VAD_START_RMS). */
    speechRms: 185,
    /**
     * And in a quiet one: from here on the capture passes sound on (silence_suppression.rs). A quiet
     * voice is no louder than this, and nothing of it was sent again after a drop (2026-12-25).
     */
    quietSpeechRms: 60,
    /** Twice the room's own level is speech, between the two above. A louder room is known after a few seconds. */
    roomRiseMs: 3_000,
    /** What was heard again without a word in it is known as noise this long after the last text; each time it comes back twice as long, up to eight times. */
    noiseKeepMs: 180_000,
    /** Wait after recovery before transcribing, so the provider's own flush lands first. */
    settleMs: 8_000,
    /** Live finals kept for de-duplication. */
    liveFinalsKeepMs: 600_000,
    /** What was said this long before a live text arrived may not be in it yet. */
    textDelayMs: 1_500,
    /** After the final line of a sentence only this much. */
    finalDelayMs: 300,
    /** After an error the sentence on screen waits this long for its final line. */
    cutOffWaitMs: 3_000,
    /** Live text with so much audio after it was taken back by the provider, not cut off. */
    cutOffMaxAgeMs: 30_000,
    /** A cut-off sentence older than this goes to its own time in the transcript. */
    cutOffLateMs: 5_000,
    /** Shorter live text is as often a noise the provider took for a word. */
    cutOffMinWords: 3,
    /** At most this much of an unanswered connection's audio is sent again. */
    resendMs: 30_000,
    /** Of a pause in it this much counts, and stays when Natively's buffer is full: enough to end a sentence. */
    keptPauseMs: 700,
    /** After so many reconnects without a word it is noise, also when nothing else shows that the service works. */
    unheardStalls: 3,
    /** A connection that has just opened, with the audio that waited for it, has this long to answer. */
    openGraceMs: 5_000,
    /** The other side's voice is in the room this long after its last sound (natively-api, lib/echoGate.js). */
    echoTailMs: 600,
    /**
     * A new connection of our relay takes everything for 2.5 s before it holds the other side's voice
     * back (natively-api, lib/vadGate.js); its clock runs once a second.
     */
    freshMs: 3_500,
    /** Until then their voice is silence for it, this long after its last sound: a word's gap, not the user's first word. */
    freshTailMs: 300,
    /** A sound no text came of for this long is not their voice: typing, or a noise on the line. */
    voiceTextMs: 6_000,
    /** Theirs shorter than this ("mm-hm") cuts no hole into what is sent again. */
    shortEchoMs: 1_200,
    /** Speech is loud for this share of the time, typing is not. */
    speechShare: 0.35,
    /**
     * The microphone hears them when it is loud for this share of every so many ms they certainly
     * speak. On a headset that is nothing at all; out of quiet loudspeakers at times only 14 %.
     */
    heardShare: 0.08,
    heardMinMs: 2_000,
    /**
     * A provider that does not say when it is open is taken as open when no error came for this long.
     * More than the 20 s gRPC gives a connect: until then a stream may hold all the audio and answer yet.
     */
    noErrorMs: 30_000,
    /** Clips no transcriber could take are tried again after this long, twice that, and four times. */
    retryMs: 20_000,
    retries: 3,
    /** Live text this long before a clip is heard again, or since: the service works. */
    worksMs: 10_000,
    /** A clip with this much speech and not a word of text is heard once more. */
    emptyClipMs: 2_000,
} as const;

export type GapOptions = { -readonly [K in keyof typeof GAP_DEFAULTS]: number };

// ── PCM helpers ──────────────────────────────────────────────────────────

/** RMS of int16 LE samples, sampling every `stride`-th sample (cheap on the capture path). */
export function pcmRms(chunk: Buffer, stride: number = 4): number {
    const samples = chunk.length >> 1;
    if (samples === 0) return 0;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < samples; i += stride) {
        const s = chunk.readInt16LE(i << 1);
        sum += s * s;
        n++;
    }
    return Math.sqrt(sum / n);
}

/** Duration of int16 mono PCM at `sampleRate`. */
export function pcmDurationMs(bytes: number, sampleRate: number): number {
    return sampleRate > 0 ? ((bytes >> 1) / sampleRate) * 1000 : 0;
}

/**
 * From which loudness on a channel carries speech: what stands out of the room, 60 in a quiet
 * one and 185 in a noisy one. A fan at 120 is no speech, a quiet voice at 100 is.
 */
export class SpeechLevel {
    /** Of late, without the zeros the capture sends in a pause. */
    private quietest = Infinity;

    constructor(private readonly opts: Pick<GapOptions, 'speechRms' | 'quietSpeechRms' | 'roomRiseMs'> = GAP_DEFAULTS) {}

    hear(rms: number, ms: number): void {
        if (rms > 0) this.quietest = Math.min(rms, this.quietest * (1 + ms / this.opts.roomRiseMs));
    }

    get rms(): number { return Math.max(this.opts.quietSpeechRms, Math.min(this.opts.speechRms, 2 * this.quietest)); }
}

// ── Ring buffer ──────────────────────────────────────────────────────────

/** Audio of one source, newest last, at most `capMs` of it. */
export class PcmRingBuffer {
    private frames: PcmFrame[] = [];
    private head = 0;
    private totalMs = 0;

    constructor(readonly capMs: number) {}

    /** Adds a frame; returns the frames evicted to stay under the cap, oldest first. */
    push(frame: PcmFrame): PcmFrame[] {
        this.frames.push(frame);
        this.totalMs += frame.durMs;
        const evicted: PcmFrame[] = [];
        while (this.totalMs > this.capMs && this.head < this.frames.length - 1) {
            const old = this.frames[this.head++];
            this.totalMs -= old.durMs;
            evicted.push(old);
        }
        // Compact now and then rather than shifting on every push.
        if (this.head > 1024 && this.head * 2 > this.frames.length) {
            this.frames = this.frames.slice(this.head);
            this.head = 0;
        }
        return evicted;
    }

    /** Frames whose audio overlaps [fromMs, toMs], in order. */
    range(fromMs: number, toMs: number): PcmFrame[] {
        const out: PcmFrame[] = [];
        for (let i = this.head; i < this.frames.length; i++) {
            const f = this.frames[i];
            if (f.startMs + f.durMs <= fromMs) continue;
            if (f.startMs > toMs) break;
            out.push(f);
        }
        return out;
    }

    durationMs(): number { return this.totalMs; }
    size(): number { return this.frames.length - this.head; }
    oldestStartMs(): number | null { return this.size() ? this.frames[this.head].startMs : null; }

    clear(): void {
        this.frames = [];
        this.head = 0;
        this.totalMs = 0;
    }
}

// ── Speech clips ─────────────────────────────────────────────────────────

export interface ClipOptions {
    speechRms: number;
    /** A clip with less speech than this is noise, not worth a request. */
    minSpeechMs: number;
    /** Silence that ends a clip. */
    breakSilenceMs: number;
    /** No clip longer than this (Whisper-style models take 30 s windows). */
    maxClipMs: number;
    /** Quiet audio kept before and after the speech. */
    padMs: number;
    /** A gap between frames bigger than this ends a clip (capture restarted). */
    maxFrameGapMs: number;
}

export const CLIP_DEFAULTS: ClipOptions = {
    speechRms: GAP_DEFAULTS.speechRms,
    minSpeechMs: 400,
    breakSilenceMs: 800,
    maxClipMs: 25_000,
    padMs: 300,
    maxFrameGapMs: 500,
};

/** Where a clip that got too long is cut: in its last 5 s, after the quietest 100 ms, or a word is cut in two. */
function quietestCut(frames: readonly PcmFrame[]): number {
    const endMs = frames[frames.length - 1].startMs;
    let cut = frames.length;
    let least = Infinity;
    for (let to = frames.length; to > 1 && frames[to - 1].startMs > endMs - 5_000; to--) {
        let ms = 0, sum = 0;
        for (let i = to - 1; i >= 0 && ms < 100; i--) { ms += frames[i].durMs; sum += frames[i].rms * frames[i].durMs; }
        if (sum / ms < least) { least = sum / ms; cut = to; }
    }
    return cut;
}

/** Cuts frames into speech clips: one rate per clip, silence and noise left out. */
export function splitIntoSpeechClips(frames: readonly PcmFrame[], opts: Partial<ClipOptions> = {}): SpeechClip[] {
    const o = { ...CLIP_DEFAULTS, ...opts };
    const clips: SpeechClip[] = [];
    let cur: { frames: PcmFrame[]; speechMs: number; silenceRunMs: number; lastEnd: number } | null = null;
    let pre: PcmFrame[] = [];

    const close = () => {
        if (!cur) return;
        // Trim trailing silence beyond the pad.
        let trailing = cur.silenceRunMs;
        while (trailing > o.padMs && cur.frames.length > 1) {
            const last = cur.frames[cur.frames.length - 1];
            if (trailing - last.durMs < o.padMs) break;
            cur.frames.pop();
            trailing -= last.durMs;
        }
        if (cur.speechMs >= o.minSpeechMs) {
            const first = cur.frames[0];
            const last = cur.frames[cur.frames.length - 1];
            clips.push({
                pcm: Buffer.concat(cur.frames.map((f) => f.pcm)),
                sampleRate: first.sampleRate,
                startMs: first.startMs,
                endMs: last.startMs + last.durMs,
                speechMs: cur.speechMs,
            });
        }
        cur = null;
        pre = [];
    };

    for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const speech = f.rms >= o.speechRms;
        if (cur) {
            const first = cur.frames[0];
            if (f.sampleRate !== first.sampleRate || f.startMs - cur.lastEnd > o.maxFrameGapMs) close();
        }
        if (pre.length) {
            const lastPre = pre[pre.length - 1];
            if (f.sampleRate !== lastPre.sampleRate || f.startMs - (lastPre.startMs + lastPre.durMs) > o.maxFrameGapMs) pre = [];
        }
        if (!cur) {
            if (!speech) {
                pre.push(f);
                let preMs = pre.reduce((a, p) => a + p.durMs, 0);
                while (pre.length > 1 && preMs - pre[0].durMs >= o.padMs) preMs -= pre.shift()!.durMs;
                continue;
            }
            cur = { frames: [...pre], speechMs: 0, silenceRunMs: 0, lastEnd: f.startMs };
            pre = [];
        }
        cur.frames.push(f);
        cur.lastEnd = f.startMs + f.durMs;
        if (speech) {
            cur.speechMs += f.durMs;
            cur.silenceRunMs = 0;
        } else {
            cur.silenceRunMs += f.durMs;
        }
        const clipMs = cur.lastEnd - cur.frames[0].startMs;
        if (cur.silenceRunMs >= o.breakSilenceMs) close();
        else if (clipMs >= o.maxClipMs) {
            const next = cur.frames.splice(quietestCut(cur.frames));
            cur.speechMs -= next.reduce((ms, n) => ms + (n.rms >= o.speechRms ? n.durMs : 0), 0);
            cur.silenceRunMs = 0;
            close();
            i -= next.length;
        }
    }
    close();
    return clips;
}

// ── De-duplication against the live transcript ───────────────────────────

function words(text: string): string[] {
    const lower = text.toLowerCase().normalize('NFC');
    // Cut at its signs, a line in Japanese or Chinese was one word: known only when all of it was heard the same.
    if (isWrittenWithoutSpaces(lower)) return spokenWords(lower);
    return lower.replace(/[^\p{L}\p{N}']+/gu, ' ').trim().split(' ').filter(Boolean);
}

/**
 * True when the live transcript already holds this text: the provider's own
 * buffered flush on reconnect, or audio that never really went missing.
 * Word pairs, not single words, so common words cannot make a new sentence
 * look covered.
 */
export function isCoveredByLive(text: string, liveTexts: readonly string[], threshold: number = 0.5): boolean {
    const w = words(text);
    if (w.length === 0) return true;
    const live = liveTexts.map(words);
    if (w.length === 1) return live.some((lw) => lw.includes(w[0]));
    const liveBigrams = new Set<string>();
    for (const lw of live) for (let i = 0; i + 1 < lw.length; i++) liveBigrams.add(`${lw[i]} ${lw[i + 1]}`);
    let hit = 0;
    for (let i = 0; i + 1 < w.length; i++) if (liveBigrams.has(`${w[i]} ${w[i + 1]}`)) hit++;
    return hit / (w.length - 1) >= threshold;
}

/** Shorter microphone lines are never called echo (micEchoGuard.ts). */
export const MIC_ECHO_MIN_WORDS = 3;
/** In a script without spaces, where the word splitter makes three or four of a short "yes, I see". */
export const MIC_ECHO_MIN_WORDS_UNSPACED = 5;
/** Share of a microphone line's word pairs the interviewer must have said. */
export const MIC_ECHO_PAIR_SHARE = 0.7;
/** The end of a question in Japanese, Chinese and Thai, polite endings behind it or not. */
const ASKS_AT_THE_END = /(?:か|かな|の|吗|嗎|嘛|吧|呢|么|麼|ไหม|มั้ย|หรือ|เปล่า|ล่ะ)(?:ね|ครับ|คะ|ค่ะ|นะ)*[\s。.!！]*$|[?？]\s*$/;

/** Whether a microphone line is the other side's voice out of the user's loudspeakers: it repeats what they said. */
export function repeatsTheOtherSide(text: string, heard: readonly string[]): boolean {
    const unspaced = isMostlyWithoutSpaces(text);
    if (heard.length === 0 || spokenWords(text).length < (unspaced ? MIC_ECHO_MIN_WORDS_UNSPACED : MIC_ECHO_MIN_WORDS)) return false;
    if (!isCoveredByLive(text, heard, MIC_ECHO_PAIR_SHARE)) return false;
    if (!unspaced || ASKS_AT_THE_END.test(text)) return true;
    // There an answer can repeat the question word for word without its end: "火曜日でいいですか"
    // (is Tuesday okay?), "火曜日でいいです". That is the user.
    const asked = heard.flatMap(spokenSentences).filter((line) => ASKS_AT_THE_END.test(line));
    return !isCoveredByLive(text, asked, MIC_ECHO_PAIR_SHARE);
}

let segmenter: Intl.Segmenter | null = null;

/** The words of a text and where they stand in it, in any script (Chinese and Thai have no spaces). */
function wordsAt(text: string): Array<{ word: string; start: number; end: number }> {
    segmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' });
    const out: Array<{ word: string; start: number; end: number }> = [];
    for (const s of segmenter.segment(text)) {
        if (s.isWordLike) out.push({ word: s.segment.toLowerCase().normalize('NFC'), start: s.index, end: s.index + s.segment.length });
    }
    return out;
}

/**
 * How many words at the start of `next` repeat the end of `prev`: 0, or at least 2.
 * A word heard differently the second time costs three heard alike.
 */
function repeatedWords(prev: readonly string[], next: readonly string[]): number {
    const a = prev.slice(-90);
    const b = next.slice(0, 90);
    // Edit distance between the first j words of b and any stretch that ends where a ends.
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (const word of a) {
        const below = [0];
        for (let j = 1; j <= b.length; j++) below[j] = Math.min(row[j - 1] + (word === b[j - 1] ? 0 : 1), row[j] + 1, below[j - 1] + 1);
        row = below;
    }
    let best = 0;
    let score = 1;
    for (let j = 1; j <= b.length; j++) if (j - 3 * row[j] > score) { score = j - 3 * row[j]; best = j; }
    return best;
}

/**
 * A recovered line without the words the lines around it already have: its audio starts a
 * little before the hole and ends a little after it. '' when nothing else is left.
 */
export function withoutRepeats(text: string, before: string, after: string): string {
    const said = wordsAt(text);
    const list = said.map((s) => s.word);
    const head = repeatedWords(wordsAt(before).map((s) => s.word), list);
    const tail = repeatedWords(wordsAt(after).map((s) => s.word).reverse(), [...list].reverse());
    if (!head && !tail) return text;
    if (head + tail >= said.length) return '';
    return text.slice(head ? said[head].start : 0, tail ? said[said.length - 1 - tail].end : text.length).trim();
}

/**
 * Stricter than isCoveredByLive, for the failover hand-back (sttFailover.ts):
 * the line repeats what was already said only when EVERY one of its words was
 * said, as well as most of its word pairs. "What is your experience with
 * Kafka?" after "…with Redis?" shares 4 of 5 pairs but not "kafka": a new
 * question, not the primary's flushed copy of the stand-in's line (F-ACC-09).
 */
export function repeatsLiveText(text: string, liveTexts: readonly string[]): boolean {
    const w = words(text);
    if (w.length === 0) return true;
    const said = new Set<string>();
    for (const t of liveTexts) for (const lw of words(t)) said.add(lw);
    if (!w.every((x) => said.has(x))) return false;
    return isCoveredByLive(text, liveTexts);
}

/**
 * A recovered line older than this (its audio's end) is history, not a
 * question waiting for an answer. Recovery starts settleMs (8 s) after the
 * outage closes and takes a few seconds per clip.
 */
export const RECOVERED_ANSWER_MAX_AGE_MS = 60_000;

/**
 * Whether a recovered line goes to Auto Answer (F-ACC-09 D5): the other
 * side's words only (Auto Answer acts on the interviewer channel), with text,
 * and recent enough to still be the open question. Auto Answer's own judge
 * decides whether it is a question at all.
 */
export function recoveredLineMayBeAnswered(seg: RecoveredSegment, nowMs: number): boolean {
    if (seg.source !== 'system') return false;
    if (!(seg.text ?? '').trim()) return false;
    return nowMs - seg.endTimestamp <= RECOVERED_ANSWER_MAX_AGE_MS;
}

/** Inserts by timestamp, after any entry with the same time, so the list stays in time order. */
export function insertSortedByTimestamp<T extends { timestamp: number }>(list: T[], item: T): number {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].timestamp <= item.timestamp) lo = mid + 1;
        else hi = mid;
    }
    list.splice(lo, 0, item);
    return lo;
}

// ── Stall watchdog ───────────────────────────────────────────────────────

export interface StallInput {
    nowMs: number;
    /** Last transcript, or the start of listening, or the last stall: whichever is latest. */
    quietSinceMs: number;
    /** Speech-level audio that went in since quietSinceMs. */
    speechMsSinceQuiet: number;
    stallMs: number;
    stallSpeechMs: number;
}

/**
 * Speech is going in, nothing is coming out: the connection is stalled. Also
 * true during an error outage that is not getting better: a provider whose own
 * reconnect gave up stays dead until something restarts it.
 */
export function shouldDeclareStall(s: StallInput): boolean {
    if (s.nowMs - s.quietSinceMs < s.stallMs) return false;
    return s.speechMsSinceQuiet >= s.stallSpeechMs;
}

/** Wait before the next stall after `consecutive` stalls with no transcript between them. */
export function stallBackoffMs(consecutive: number, stallMs: number, maxMs: number): number {
    return Math.min(maxMs, stallMs * Math.pow(2, Math.max(0, consecutive)));
}

// ── Per-source tracker ───────────────────────────────────────────────────

/** The frames of every stretch of `kind` that lasts `minMs` or longer. */
function longStretches(frames: PcmFrame[], minMs: number, kind: (f: PcmFrame) => boolean): Set<PcmFrame> {
    const out = new Set<PcmFrame>();
    let run: PcmFrame[] = [];
    const end = () => { if (run.reduce((ms, f) => ms + f.durMs, 0) >= minMs) for (const f of run) out.add(f); run = []; };
    for (const f of frames) { if (kind(f)) run.push(f); else end(); }
    end();
    return out;
}

interface LiveFinal { text: string; atMs: number; no: number }
/** A line put back by a recovery, and when it was said. */
interface RecoveredLine { text: string; fromMs: number; toMs: number }

/** One source's audio, live finals and current outage. */
export class SttGapTracker {
    readonly ring: PcmRingBuffer;
    outage: Outage | null = null;
    private lastOutage: Outage | null = null;
    /** The sentence on screen: live text since the last final line. Its final comes over the same connection, or never. */
    live: { text: string; atMs: number; heardMs: number } | null = null;
    /** So long the capture has been sending. It stands still while the computer sleeps. */
    heardMs = 0;
    private audioAtMs = Infinity;
    private liveFinals: LiveFinal[] = [];
    private recoveredLines: RecoveredLine[] = [];
    private lines = 0;
    private lastLineMs = 0;
    /** From here on nothing of what was said came back as text. */
    private unansweredFromMs = 0;
    /** A connection has opened since the last error, and has the audio that waited for it. */
    reopened = false;
    /** When the last error came. */
    lastErrorMs = 0;
    private lastStallMs = 0;
    /** When the connection that is open now opened. */
    openedAtMs = 0;
    /** The last stall's audio was heard a second time, and there was no word in it. */
    heardNothing = false;
    /** Only taken for that: nothing showed that the service worked. */
    guessed = false;
    /** This side plays on another device since then: what a microphone heard before says nothing about it. */
    playsHereSinceMs = -Infinity;
    private quietSinceMs: number | null = null;
    private speechMsSinceQuiet = 0;
    private consecutiveStalls = 0;
    private dropWarned = false;
    private loudAtMs = -Infinity;
    /** The last frame that was not silence, however quiet. */
    private soundAtMs = -Infinity;
    private textAtMs = -Infinity;
    /** The first sound since the last text. */
    private loudFromMs: number | null = null;
    /** When text came, as far back as the audio is kept. */
    private textTimes: number[] = [];
    private lastWasFinal = false;
    level: SpeechLevel;
    /** A fan, typing, music: so loud was what was heard a second time and had no word in it. */
    private noise = { rms: 0, untilMs: 0, times: 0 };

    constructor(
        readonly source: SttSource,
        private readonly opts: GapOptions,
        private readonly nextId: () => number,
        private readonly log: GapLogger,
    ) {
        this.ring = new PcmRingBuffer(opts.capMs);
        this.level = new SpeechLevel(opts);
    }

    /**
     * Capture path. Returns true when the watchdog declares a stall. `echo`: see PcmFrame; `headset`:
     * the microphone does not hear the other side, what it hears then is the user all the same.
     */
    onAudio(chunk: Buffer, sampleRate: number, nowMs: number, watchdog: boolean, echo?: PcmFrame['echo'], headset = false): boolean {
        if (!chunk || chunk.length < 2 || !(sampleRate > 0)) return false;
        const durMs = pcmDurationMs(chunk.length, sampleRate);
        const frame: PcmFrame = { pcm: Buffer.from(chunk), sampleRate, startMs: nowMs - durMs, durMs, rms: pcmRms(chunk), ...(echo ? { echo } : {}) };
        this.heardMs += Math.max(0, Math.min(1_000, nowMs - this.audioAtMs));
        this.audioAtMs = nowMs;
        const evicted = this.ring.push(frame);
        if (this.outage && evicted.length) {
            const lost = evicted.filter((f) => f.startMs + f.durMs > this.outage!.startMs);
            if (lost.length) {
                this.outage.droppedMs += lost.reduce((a, f) => a + f.durMs, 0);
                if (!this.dropWarned) {
                    this.dropWarned = true;
                    this.log('warn', `[SttGap] ${this.source}: outage longer than ${Math.round(this.opts.capMs / 1000)} s, its oldest audio is dropped and cannot be recovered`);
                }
            }
        }
        if (this.quietSinceMs === null) this.quietSinceMs = frame.startMs;
        this.level.hear(frame.rms, durMs);
        if (frame.rms >= this.opts.quietSpeechRms) this.soundAtMs = nowMs;
        if (frame.rms >= this.speechFrom(nowMs)) {
            this.loudAtMs = nowMs;
            this.loudFromMs ??= nowMs;
            // No text comes of it, and that is as it should be: not a sign of a dead connection.
            if (echo !== 'voice' || headset) this.speechMsSinceQuiet += durMs;
        }
        // Stopped right after it had opened, a connection took what it was about to answer with it.
        if (!watchdog || (this.reopened && nowMs - this.openedAtMs < this.opts.openGraceMs)) return false;

        const stallMs = stallBackoffMs(this.consecutiveStalls, this.opts.stallMs, this.opts.maxStallBackoffMs);
        if (!shouldDeclareStall({
            nowMs,
            quietSinceMs: this.quietSinceMs,
            speechMsSinceQuiet: this.speechMsSinceQuiet,
            stallMs,
            stallSpeechMs: this.opts.stallSpeechMs,
        })) return false;

        this.beginStall(nowMs);
        return true;
    }

    /** From this loudness on a sound is speech that should come as text. */
    private speechFrom(nowMs: number): number {
        return Math.max(this.level.rms, nowMs < this.noise.untilMs ? this.noise.rms : 0);
    }

    /** How loud the loudest `share` of the sound in it is. */
    private loudness(frames: PcmFrame[], share: number): number {
        const loud = frames.map((f) => f.rms).filter((rms) => rms >= this.level.rms).sort((a, b) => b - a);
        return loud[Math.floor(loud.length * share)] ?? 0;
    }

    /**
     * This outage's audio had no word in it. The noise it was does not make a new connection every
     * 15 to 85 s from now on: 14 in 20 minutes with a fan or a keyboard next to the microphone (2026-12-25).
     */
    noWordsIn(outage: Outage, nowMs: number): void {
        // The other side's voice out of the loudspeakers aside: that gives no text either.
        const rms = 1.1 * this.loudness(this.ring.range(outage.startMs, outage.recoveredAtMs ?? nowMs).filter((f) => !f.echo), 0.1);
        if (!rms) return;
        // A voice no louder than that has been written down since: it would not be missed when the connection dies.
        const voice = this.loudness(this.ring.range(this.textAtMs - 5_000, this.textAtMs), 0.04);
        if (voice && voice < 1.3 * rms) return;
        // Music on hold, with nothing to show that the service worked: the other side's voice after it was taken for
        // more of it, for ten minutes (2026-12-26). A fan next to the microphone may keep the longer time.
        const doublings = this.guessed && this.source === 'system' ? 0 : Math.min(3, this.noise.times);
        const keepMs = this.opts.noiseKeepMs * 2 ** doublings;
        this.noise = { rms: Math.max(rms, nowMs < this.noise.untilMs ? this.noise.rms : 0), untilMs: nowMs + keepMs, times: this.noise.times + 1 };
    }

    /** There was a voice in it after all. */
    forgetNoise(): void {
        this.noise = { rms: 0, untilMs: 0, times: 0 };
        this.heardNothing = this.guessed = false;
    }

    /** Somebody was speaking here when it began, or has since. */
    spokeAround(outage: Outage): boolean { return this.hadTextSince(outage.startMs); }

    private beginStall(nowMs: number): void {
        // A stall during an open outage keeps that outage (its start is the hole's start).
        if (!this.outage) this.openOutage('stall', this.unansweredFrom(nowMs), this.unansweredFrom(nowMs));
        this.lastStallMs = nowMs;
        this.consecutiveStalls++;
        this.quietSinceMs = nowMs;
        this.speechMsSinceQuiet = 0;
    }

    /** What was said since here may not have come as text. */
    private unansweredFrom(nowMs: number): number {
        // After a final line nothing older is missing: its last words came a second time (2026-12-25).
        return (this.quietSinceMs ?? nowMs) - (this.lastWasFinal ? this.opts.finalDelayMs : this.opts.textDelayMs);
    }

    /**
     * This connection is being replaced. True when it leaves speech unanswered: as after a stall,
     * the next one gets it, also when that speech had just been given to this one.
     */
    leavesUnanswered(nowMs: number): boolean {
        if (this.outage) {
            const taken = this.reopened;
            this.reopened = false;
            return taken;
        }
        if (this.speechMsSinceQuiet < this.opts.textDelayMs) return false;
        this.beginStall(nowMs);
        return true;
    }

    /**
     * What is heard here right now: a voice when text has been coming of it, or is not due
     * yet. Every sound counted as one: while the interviewer typed or their line was noisy, a
     * dead microphone connection was not noticed, and the user's answer was lost (2026-12-25).
     */
    heardAt(nowMs: number, tailMs: number = this.opts.echoTailMs): PcmFrame['echo'] {
        if (nowMs - this.loudAtMs >= tailMs) return undefined;
        return nowMs - Math.max(this.textAtMs, this.loudFromMs ?? -Infinity) < this.opts.voiceTextMs ? 'voice' : 'sound';
    }

    hadTextSince(ms: number): boolean { return this.textAtMs >= ms; }

    /** Within a sentence, or right behind it. */
    /** Text that comes now is of something said long ago, and waited for the connection. */
    isLateText(nowMs: number): boolean {
        return this.soundAtMs > 0 && nowMs - this.soundAtMs > RECOVERED_ANSWER_MAX_AGE_MS && (!!this.outage || this.openedAtMs > this.soundAtMs);
    }

    isSpeaking(nowMs: number): boolean { return nowMs - this.loudAtMs < CLIP_DEFAULTS.breakSilenceMs; }

    /** Text came of what was heard here at `atMs`. */
    private gaveText(atMs: number): boolean {
        let lo = 0; let hi = this.textTimes.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (this.textTimes[mid] < atMs) lo = mid + 1; else hi = mid; }
        return lo < this.textTimes.length && this.textTimes[lo] - atMs < this.opts.voiceTextMs;
    }

    /**
     * Whether the microphone hears this side: loudspeakers, not a headset. It is loud then
     * whenever somebody certainly speaks here. Null: too little was said to tell.
     * By the clock, for in a pause the capture sends 20 ms of every 100. And stretch by stretch: the
     * user's answer over an "okay" is loud on a headset too, but the question before it was not (2026-12-25).
     */
    isHeardBy(mic: SttGapTracker, nowMs: number): boolean | null {
        const level = mic.speechFrom(nowMs);
        const frames = mic.ring.range(this.playsHereSinceMs, nowMs);
        let ms = 0; let loud = 0; let least: number | null = null;
        for (const [i, f] of frames.entries()) {
            if (!f.echo || !this.gaveText(f.startMs)) continue;
            const lasts = Math.min(200, Math.max(f.durMs, (frames[i + 1]?.startMs ?? 0) - f.startMs));
            ms += lasts;
            if (f.rms >= level) loud += lasts;
            if (ms < this.opts.heardMinMs) continue;
            least = Math.min(least ?? 1, loud / ms);
            ms = 0; loud = 0;
        }
        return least === null ? null : least >= this.opts.heardShare;
    }

    private wasOut(atMs: number): boolean {
        const o = this.outage ?? this.lastOutage;
        return !!o && atMs >= o.startMs && atMs <= (o.recoveredAtMs ?? Infinity);
    }

    /** Loud for most of the time since the last text, as speech is and typing is not: no outage yet, but soon. */
    private seemsUnanswered(nowMs: number): boolean {
        const ms = nowMs - (this.quietSinceMs ?? nowMs);
        return ms >= this.opts.voiceTextMs && this.speechMsSinceQuiet >= ms * this.opts.speechShare;
    }

    /** Which of the microphone's audio is this side's voice. */
    echoIn(mic: SttGapTracker, nowMs: number): (f: PcmFrame) => boolean {
        const heard = this.isHeardBy(mic, nowMs);
        if (heard === false) return () => false;
        // While this side's own connection is out, no text can tell a voice from a noise.
        if (heard) return (f) => f.echo === 'voice' || (!!f.echo && (this.wasOut(f.startMs) || (f.startMs >= (this.quietSinceMs ?? nowMs) && this.seemsUnanswered(nowMs))));
        return (f) => f.echo === 'voice' && (nowMs - f.startMs < this.opts.voiceTextMs || this.gaveText(f.startMs));
    }

    /** Stalls since the last text. */
    get stallsInARow(): number { return this.consecutiveStalls; }

    /**
     * A retryable provider error. The outage starts a little before it, or before the last
     * text when that is longer ago: a connect that gets no answer is reported only after
     * its 10 s limit, and what was said until then was lost (2026-12-25).
     */
    onProviderError(nowMs: number): void {
        this.lastErrorMs = nowMs;
        this.reopened = false;
        // Noise until now, but a question may be asked while it is gone: 87 s late in the transcript (2026-12-25).
        this.heardNothing = false;
        if (this.outage) return;
        const unansweredFrom = this.unansweredFrom(nowMs);
        this.openOutage('error', Math.min(nowMs - this.opts.errorPrerollMs, unansweredFrom), unansweredFrom);
    }

    /**
     * A line the live transcript has, `stampMs` its time there: it ends the sentence on screen,
     * and a recovered line with the same words is dropped.
     */
    noteFinal(text: string, nowMs: number, stampMs: number = nowMs): void {
        this.live = null;
        if (!text.trim()) return;
        this.liveFinals.push({ text, atMs: nowMs, no: ++this.lines });
        this.lastLineMs = stampMs;
        const cutoff = nowMs - this.opts.liveFinalsKeepMs;
        if (this.liveFinals.length > 2000 || this.liveFinals[0].atMs < cutoff) {
            // The last ones always: after an hour asleep the words before it came a second time (2026-12-25).
            this.liveFinals = this.liveFinals.filter((f, i, all) => f.atMs >= cutoff || i >= all.length - 10).slice(-2000);
        }
    }

    /** Any transcript proves the connection works. Returns the outage it closed, if any. */
    onTranscript(text: string, isFinal: boolean, nowMs: number): Outage | null {
        this.consecutiveStalls = 0;
        if (text.trim()) {
            this.textAtMs = nowMs;
            this.loudFromMs = null;
            while (this.textTimes.length && this.textTimes[0] < nowMs - this.opts.capMs) this.textTimes.shift();
            if (!this.textTimes.length || nowMs - this.textTimes[this.textTimes.length - 1] >= 200) this.textTimes.push(nowMs);
            // Words, and nothing louder than the noise was heard: it was a voice. (The first come after 0.3 s of it.)
            this.noise.times = 0;
            if (nowMs < this.noise.untilMs) this.noise.untilMs = this.loudness(this.ring.range(nowMs - 5_000, nowMs), 0.04) < 1.3 * this.noise.rms ? 0 : nowMs + this.opts.noiseKeepMs;
        }
        this.lastWasFinal = isFinal;
        const closed = this.closeOutage(nowMs);
        if (isFinal) this.noteFinal(text, nowMs);
        else if (text.trim()) this.live = { text, atMs: nowMs, heardMs: this.heardMs };
        return closed;
    }

    /** Ends the outage, if there is one: what is said from now on is a new matter. */
    closeOutage(nowMs: number): Outage | null {
        this.quietSinceMs = nowMs;
        this.speechMsSinceQuiet = 0;
        const closed = this.outage;
        if (!closed) return null;
        closed.recoveredAtMs = nowMs;
        this.markLines(closed);
        this.outage = null;
        this.lastOutage = closed;
        this.dropWarned = false;
        return closed;
    }

    /** What the transcript has until now is what stands before the outage. */
    markLines(outage: Outage): void {
        outage.linesBefore = this.lines;
        outage.afterMs = this.lastLineMs;
    }

    /**
     * The audio of the outage up to `atMs` was heard again. That ends it, unless the connection was lost
     * another time since, or something was said that no text has come of: it goes on from there.
     */
    settle(outage: Outage, atMs: number, nowMs: number): void {
        outage.heardToMs = atMs;
        if (this.outage !== outage) return;
        this.unansweredFromMs = Math.max(this.unansweredFromMs, atMs);
        if (this.lastErrorMs > atMs || this.lastStallMs > atMs) return;
        const level = this.speechFrom(nowMs);
        const saidMs = this.ring.range(atMs, nowMs).reduce((ms, f) => ms + (f.rms >= level && f.echo !== 'voice' ? f.durMs : 0), 0);
        if (saidMs < CLIP_DEFAULTS.minSpeechMs) this.closeOutage(nowMs);
    }

    /** Something was said here since the last text, and by now it should have come. */
    get isUnanswered(): boolean { return !!this.outage || this.speechMsSinceQuiet >= this.opts.stallSpeechMs; }

    noteRecovered(text: string, fromMs: number, toMs: number): void {
        this.recoveredLines.push({ text, fromMs, toMs });
        if (this.recoveredLines.length > 500) this.recoveredLines.shift();
    }

    /**
     * What was said since the last text before the outage, in pieces of about 100 ms: sent to a dead
     * connection, or waiting for one, and a restart empties what waits. Nothing once a connection
     * that opened since has had it: the same audio is not sent (and paid for) again and again.
     * And not the other side's voice: a new connection of our relay takes everything for a moment,
     * and up to 30 s of what the interviewer said became the user's words (2026-12-25).
     */
    unansweredAudio(nowMs: number, other?: SttGapTracker): Buffer[] {
        if (!this.outage || this.reopened) return [];
        const all = this.ring.range(this.unansweredFromMs, nowMs);
        // The last 30 s of it. By the clock, half of that was pauses, and a quarter of the words of a
        // longer outage was gone (2026-12-25).
        let from = all.length;
        const level = this.level.rms;
        for (let ms = 0, quiet = 0; from > 0; from--) {
            const f = all[from - 1];
            quiet = f.rms < level ? quiet + f.durMs : 0;
            if (quiet <= this.opts.keptPauseMs) ms += f.durMs;
            if (ms > this.opts.resendMs) break;
        }
        const frames = all.slice(from);
        const rate = frames.at(-1)?.sampleRate;
        const out: Buffer[] = [];
        let piece: PcmFrame[] = [];
        const close = () => { if (piece.length) out.push(Buffer.concat(piece.map((f) => f.pcm))); piece = []; };
        const theirs = other ? longStretches(frames, this.opts.shortEchoMs, other.echoIn(this, nowMs)) : new Set<PcmFrame>();
        for (const f of frames) {
            if (f.sampleRate !== rate || theirs.has(f)) continue;
            piece.push(f);
            if (piece.reduce((ms, p) => ms + p.durMs, 0) >= 100) close();
        }
        close();
        return out;
    }

    /** What the transcript says right before the outage and right after it (with the sentence on screen). */
    linesAround(outage: Outage): { before: string; after: string } {
        // As many as a clip can repeat: a slow service's five short ones were fewer (2026-12-25).
        const before = this.liveFinals.filter((f) => f.no <= outage.linesBefore).slice(-10).map((f) => f.text);
        // An outage that goes on where the last one was closed, or where it was heard before.
        const startMs = Math.max(outage.startMs, outage.heardToMs);
        for (const r of this.recoveredLines) if (r.fromMs < startMs && r.toMs > startMs - 1_000) before.push(r.text);
        const after = this.liveFinals.filter((f) => f.no > outage.linesBefore).slice(0, 40).map((f) => f.text);
        if (this.live) after.push(this.live.text);
        // And one that went on from here, when this one's audio is heard only at a later try.
        const endMs = outage.recoveredAtMs ?? Infinity;
        for (const r of this.recoveredLines) if (r.toMs > endMs && r.fromMs < endMs + 1_000) after.push(r.text);
        return { before: before.join(' '), after: after.join(' ') };
    }

    liveFinalsBetween(fromMs: number, toMs: number): string[] {
        return this.liveFinals.filter((f) => f.atMs >= fromMs && f.atMs <= toMs).map((f) => f.text);
    }

    /** Every line of this source from around a clip: a live one has the time of its arrival, up to a long sentence later. */
    saidAround(clip: { startMs: number; endMs: number }): string[] {
        return [
            ...this.liveFinalsBetween(clip.startMs - 8_000, clip.endMs + 40_000),
            ...this.recoveredLines.filter((r) => r.fromMs < clip.endMs + 8_000 && r.toMs > clip.startMs - 8_000).map((r) => r.text),
        ];
    }

    reset(): void {
        this.ring.clear();
        this.outage = null;
        this.lastOutage = null;
        this.live = null;
        this.liveFinals = [];
        this.recoveredLines = [];
        this.reopened = false;
        this.openedAtMs = 0;
        this.heardNothing = this.guessed = false;
        this.lastErrorMs = 0;
        this.lastStallMs = 0;
        this.lines = 0;
        this.lastLineMs = 0;
        this.quietSinceMs = null;
        this.speechMsSinceQuiet = 0;
        this.consecutiveStalls = 0;
        this.dropWarned = false;
        this.loudAtMs = -Infinity;
        this.soundAtMs = -Infinity;
        this.textAtMs = -Infinity;
        this.loudFromMs = null;
        this.textTimes = [];
        this.lastWasFinal = false;
        this.level = new SpeechLevel(this.opts);
        this.noise = { rms: 0, untilMs: 0, times: 0 };
    }

    private openOutage(reason: OutageReason, startMs: number, unansweredFromMs: number): void {
        const oldest = this.ring.oldestStartMs();
        this.unansweredFromMs = unansweredFromMs;
        this.reopened = false;
        this.outage = {
            id: this.nextId(),
            source: this.source,
            reason,
            startMs: oldest !== null ? Math.max(startMs, oldest) : startMs,
            recoveredAtMs: null,
            droppedMs: 0,
            linesBefore: 0,
            afterMs: 0,
            heardToMs: 0,
        };
        this.log('warn', `[SttGap] ${this.source}: transcript outage (${reason}); keeping its audio for recovery`);
    }
}

// ── Recovery transcribers and the privacy plan ───────────────────────────

export type RecoveryTranscriberKind = 'same-provider' | 'cloud' | 'local';

export interface RecoveryTranscriber {
    id: string;
    kind: RecoveryTranscriberKind;
    /**
     * Text of the clip ('' for no speech). Throws when the transcriber failed. While `patient` says so,
     * a clip nothing has come of is waited for longer: the service may only be slow.
     */
    transcribe(clip: SpeechClip, patient?: () => boolean): Promise<string>;
    /** Called once the outage's clips are done. */
    dispose?(): void;
}

export interface RecoveryPlanInput {
    /** The provider id in Settings. */
    primaryProvider: string;
    /** The provider actually running (several branches fall back to Google). */
    effectiveProvider: string;
    /** The user keeps transcription on this machine. */
    localOnly: boolean;
    /** Cloud providers with a saved transcription key. */
    configuredCloud: readonly string[];
    /** A local model is on disk, ready to load. */
    localModelAvailable: boolean;
}

export interface RecoveryPlanEntry { id: string; kind: RecoveryTranscriberKind }

/** Providers that run on this machine. */
export const LOCAL_STT_PROVIDERS: ReadonlySet<string> = new Set(['local-whisper', 'apple-speech']);

/**
 * Providers a second, separate instance can be opened for, fed the missed
 * audio faster than real time. Not Natively: its server keys a session by
 * key and channel, so a second one for the same channel would collide with
 * the live one (concurrent_session_blocked).
 */
export const REPLAY_CAPABLE_PROVIDERS: ReadonlySet<string> = new Set([
    'deepgram', 'soniox', 'qwen', 'elevenlabs', 'openai', 'nvidia_nim', 'google', 'groq', 'azure', 'ibmwatson',
]);

/**
 * Live providers whose class says when its connection is open. Google's and NVIDIA's
 * cannot (gRPC): the first answer is their only sign.
 */
export const SAYS_WHEN_OPEN: ReadonlySet<string> = new Set(['deepgram', 'soniox', 'qwen', 'elevenlabs', 'openai', 'natively']);

/** Order tried for another configured provider (fast batch first). */
const CLOUD_FALLBACK_ORDER = ['groq', 'openai', 'deepgram', 'soniox', 'qwen', 'elevenlabs'];

/**
 * Which transcribers may hear the missed audio, in order. Privacy first: a
 * user on a local provider, or in local-only mode, gets local transcribers
 * only — never a cloud one, whatever keys are saved.
 */
export function planRecoveryTranscribers(i: RecoveryPlanInput): RecoveryPlanEntry[] {
    const localOnly = i.localOnly || LOCAL_STT_PROVIDERS.has(i.primaryProvider) || LOCAL_STT_PROVIDERS.has(i.effectiveProvider);
    const plan: RecoveryPlanEntry[] = [];
    if (!localOnly) {
        if (REPLAY_CAPABLE_PROVIDERS.has(i.effectiveProvider)) plan.push({ id: i.effectiveProvider, kind: 'same-provider' });
        for (const id of CLOUD_FALLBACK_ORDER) {
            if (id === i.effectiveProvider) continue;
            if (i.configuredCloud.includes(id)) plan.push({ id, kind: 'cloud' });
        }
    }
    if (i.localModelAvailable) plan.push({ id: 'local-whisper', kind: 'local' });
    return plan;
}

/** The surface every provider class shares (STTProvider in main.ts). */
export interface ReplayableStt {
    on(event: 'transcript', fn: (s: { text: string; isFinal: boolean }) => void): unknown;
    on(event: 'error', fn: (e: Error) => void): unknown;
    on(event: 'connected', fn: () => void): unknown;
    removeAllListeners?(event?: string): unknown;
    setSampleRate(rate: number): void;
    setAudioChannelCount?(count: number): void;
    start(): void;
    write(chunk: Buffer): void;
    notifySpeechEnded?(): void;
    finalize?(): unknown;
    stop(): void;
}

export interface ReplayOptions {
    /** Times real time the audio is fed at. */
    speed: number;
    sliceMs: number;
    /** Silence appended so the provider's endpointing fires. */
    tailSilenceMs: number;
    /** Done after this long with no new transcript once the audio is in. */
    idleMs: number;
    /** The same for the first one, when the caller is patient. */
    firstTextMs: number;
    /** Hard limit beyond the feeding time. */
    timeoutPadMs: number;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    /** One instance for all of an outage's clips (a local model loads once), closed by dispose(). */
    reuseInstance: boolean;
    /** It emits 'connected': one that never did heard nothing, and its silence is not "no words". */
    saysWhenOpen: boolean;
}

export const REPLAY_DEFAULTS: ReplayOptions = {
    speed: 2,
    sliceMs: 100,
    tailSilenceMs: 1_200,
    idleMs: 3_000,
    firstTextMs: 15_000,
    timeoutPadMs: 20_000,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    reuseInstance: false,
    saysWhenOpen: false,
};

/**
 * A transcriber that opens a fresh, private instance of a provider for each
 * clip, feeds it the clip faster than real time, collects its finals, and
 * closes it. The instance is never wired to the live transcript.
 */
export function createReplayTranscriber(
    id: string,
    kind: RecoveryTranscriberKind,
    create: () => ReplayableStt | null,
    opts: Partial<ReplayOptions> = {},
): RecoveryTranscriber {
    const o = { ...REPLAY_DEFAULTS, ...opts };
    // The instance in use and where its events go for the clip being fed.
    let held: ReplayableStt | null = null;
    let heldRate = 0;
    let sink: { finals: string[]; lastEventAt: number; lastError: Error | null; open: boolean; heard: boolean } | null = null;
    const close = (stt: ReplayableStt) => {
        try { stt.stop(); } catch { /* closing a private instance never matters */ }
        try { stt.removeAllListeners?.('transcript'); } catch { /* ignore */ }
    };
    const open = (rate: number): ReplayableStt => {
        if (held) return held;
        const stt = create();
        if (!stt) throw new Error(`${id}: not available`);
        stt.on('transcript', (s) => {
            if (!sink) return;
            sink.lastEventAt = o.now();
            if (s?.text?.trim?.()) sink.heard = true;
            if (s?.isFinal && typeof s.text === 'string' && s.text.trim()) sink.finals.push(s.text.trim());
        });
        stt.on('error', (e) => { if (sink) sink.lastError = e instanceof Error ? e : new Error(String(e)); });
        stt.on('connected', () => { if (sink) { sink.open = true; sink.lastEventAt = o.now(); } });
        stt.setSampleRate(rate);
        stt.setAudioChannelCount?.(1);
        if (o.reuseInstance) { held = stt; heldRate = rate; }
        stt.start();
        return stt;
    };
    return {
        id,
        kind,
        async transcribe(clip: SpeechClip, patient?: () => boolean): Promise<string> {
            // A reused instance keeps its rate; a clip at another rate gets a fresh one.
            if (held && heldRate !== clip.sampleRate) { close(held); held = null; }
            const mine = { finals: [] as string[], lastEventAt: o.now(), lastError: null as Error | null, open: !o.saysWhenOpen, heard: false };
            sink = mine;
            const stt = open(clip.sampleRate);
            try {
                const sliceBytes = Math.max(2, Math.round((clip.sampleRate * o.sliceMs) / 1000) * 2);
                const feedStart = o.now();
                for (let off = 0; off < clip.pcm.length; off += sliceBytes) {
                    stt.write(clip.pcm.subarray(off, Math.min(clip.pcm.length, off + sliceBytes)));
                    await o.sleep(o.sliceMs / o.speed);
                }
                const tail = Buffer.alloc(Math.round((clip.sampleRate * o.tailSilenceMs) / 1000) * 2);
                for (let off = 0; off < tail.length; off += sliceBytes) {
                    stt.write(tail.subarray(off, Math.min(tail.length, off + sliceBytes)));
                    await o.sleep(o.sliceMs / o.speed);
                }
                try { stt.notifySpeechEnded?.(); } catch { /* optional */ }
                try { stt.finalize?.(); } catch { /* optional */ }
                mine.lastEventAt = Math.max(mine.lastEventAt, o.now());
                const deadline = feedStart + (clip.endMs - clip.startMs) / o.speed + o.timeoutPadMs;
                const idleMs = () => (!mine.heard && patient?.() ? Math.max(o.idleMs, o.firstTextMs) : o.idleMs);
                const waiting = () => (mine.open ? o.now() - mine.lastEventAt < idleMs() : !mine.lastError);
                while (waiting() && o.now() < deadline) {
                    await o.sleep(Math.min(250, o.idleMs));
                }
            } finally {
                sink = null;
                if (!o.reuseInstance) close(stt);
            }
            if (!mine.finals.length && !mine.open) mine.lastError ??= new Error(`${id}: no connection`);
            if (!mine.finals.length && mine.lastError) {
                // A failed reused instance is not trusted with the next clip.
                if (held === stt) { close(stt); held = null; }
                throw mine.lastError;
            }
            return mine.finals.join(' ');
        },
        dispose(): void {
            if (held) { close(held); held = null; }
        },
    };
}

// ── Coordinator ──────────────────────────────────────────────────────────

export type GapLogger = (level: 'info' | 'warn', message: string) => void;

/** So much of what was heard already is heard again, for the word at the cut. */
const OVERLAP_MS = 600;

interface RecoveryJob {
    outage: Outage;
    /** The outage still lasts, for all we know: its audio up to here is asked for ahead of its end. */
    upToMs?: number;
    clips?: SpeechClip[];
    /** What it is about, as it was when it was queued; cut into clips when its turn comes. */
    sound?: { frames: PcmFrame[]; speechRms: number };
    tries: number;
    /** How often a microphone job let the other side's go first. */
    waited?: number;
}

export interface SttGapRecoveryDeps {
    /** Transcribers allowed right now for this source, in order (privacy decided by the caller's plan). */
    transcribers: (source: SttSource) => RecoveryTranscriber[];
    onRecovered: (segment: RecoveredSegment) => void;
    /** The sentence on screen gets no final line any more: its connection is gone. */
    onCutOff?: (source: SttSource, line: CutOffLine) => void;
    /**
     * Reconnect a stalled channel (main: stop() then start() on its STT). `unanswered`: the audio the
     * dead connection swallowed, for a provider that cannot be asked for it afterwards.
     */
    restartStt: (source: SttSource, unanswered: () => Buffer[]) => void;
    /** Whether the stall watchdog runs for this source (streaming providers only). */
    watchdogEnabled: (source: SttSource) => boolean;
    /** False for a provider that does not say when its connection is open (SAYS_WHEN_OPEN). */
    saysWhenOpen?: (source: SttSource) => boolean;
    /** The microphone's provider leaves out what it hears while the other side speaks: their voice out of the loudspeakers. */
    holdsEchoBack?: () => boolean;
    /** False while the microphone's client keeps the sound for a connection that is not open yet, whatever closed the last one. */
    micLineOpen?: () => boolean;
    now?: () => number;
    schedule?: (fn: () => void, ms: number) => unknown;
    cancel?: (handle: unknown) => void;
    log?: GapLogger;
    clipOptions?: Partial<ClipOptions>;
}

/** Both sources' trackers, the recovery queue and its single worker. */
export class SttGapRecoveryCoordinator {
    private readonly opts: GapOptions;
    private readonly trackers: Record<SttSource, SttGapTracker>;
    private readonly now: () => number;
    private readonly schedule: (fn: () => void, ms: number) => unknown;
    private readonly cancel: (handle: unknown) => void;
    private readonly log: GapLogger;
    private active = false;
    private generation = 0;
    private outageSeq = 0;
    private queue: RecoveryJob[] = [];
    /** Outages of the other side that ended and are not recovered yet. */
    private otherSideDue = 0;
    private timers = new Set<unknown>();
    private worker: Promise<void> | null = null;
    /** The channel being reconnected right now. */
    private restarting: SttSource | null = null;

    constructor(private readonly deps: SttGapRecoveryDeps, opts: Partial<GapOptions> = {}) {
        this.opts = { ...GAP_DEFAULTS, ...opts };
        this.now = deps.now ?? (() => Date.now());
        this.schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
        this.cancel = deps.cancel ?? ((h) => clearTimeout(h as NodeJS.Timeout));
        this.log = deps.log ?? ((level, msg) => (level === 'warn' ? console.warn(msg) : console.log(msg)));
        const nextId = () => ++this.outageSeq;
        this.trackers = {
            mic: new SttGapTracker('mic', this.opts, nextId, this.log),
            system: new SttGapTracker('system', this.opts, nextId, this.log),
        };
    }

    startMeeting(): void {
        this.reset();
        this.active = true;
    }

    endMeeting(): void {
        const open = (['mic', 'system'] as SttSource[]).filter((s) => this.trackers[s].outage);
        if (open.length) this.log('warn', `[SttGap] meeting ended during an outage (${open.join(', ')}); that audio is not recovered`);
        this.reset();
        this.active = false;
    }

    isActive(): boolean { return this.active; }

    /**
     * `muted`: the chunk is the silence written for a mute in the meeting app or a pause. A microphone that
     * is off hears no loudspeakers either; taken for a headset, the other side's words were sent again as
     * the user's (2026-12-26).
     */
    onAudio(source: SttSource, chunk: Buffer, sampleRate: number, muted = false): void {
        if (!this.active) return;
        let stalled = false;
        try {
            const now = this.now();
            const echo = source === 'mic' && !muted && this.deps.holdsEchoBack?.() ? this.trackers.system.heardAt(now) : undefined;
            stalled = this.trackers[source].onAudio(chunk, sampleRate, now, this.deps.watchdogEnabled(source), echo, echo === 'voice' && this.onHeadset(now));
        } catch { return; }
        if (!stalled) return;
        this.log('warn', `[SttGap] ${source}: speech going in, no transcript coming out; reconnecting`);
        this.restart(source);
    }

    /**
     * What the microphone's connection gets of `chunk`: silence for the other side's voice out of the
     * loudspeakers while the connection is new or still opening. It took that voice in for a moment, and a
     * reconnect in the middle of their sentence made up to 36 of 82 words the user's (2026-12-29).
     * Only once it is known that the microphone hears them: on a headset it would be the user's own
     * answer, and what is silenced here is gone. Their words taken for the user's are only a wrong line.
     */
    forMicConnection(chunk: Buffer): Buffer {
        if (!this.active || !this.deps.holdsEchoBack?.()) return chunk;
        const now = this.now();
        if (this.deps.micLineOpen?.() !== false && now - this.trackers.mic.openedAtMs >= this.opts.freshMs) return chunk;
        if (this.trackers.system.heardAt(now, this.opts.freshTailMs) !== 'voice' || this.micHearsThem(now) !== true) return chunk;
        return Buffer.alloc(chunk.length);
    }

    /** The headset was taken off, or put on: from now on the microphone tells anew which it is. */
    outputChanged(): void {
        this.trackers.system.playsHereSinceMs = this.now();
        this.hearsThem = { atMs: -Infinity, is: null };
    }

    /** Looked at every 2 s, while the other side speaks. */
    private hearsThem: { atMs: number; is: boolean | null } = { atMs: -Infinity, is: null };
    private onHeadset(now: number): boolean { return this.micHearsThem(now) === false; }
    /** Loudspeakers (true), a headset (false), or too little was said to tell (null). */
    private micHearsThem(now: number): boolean | null {
        if (Math.abs(now - this.hearsThem.atMs) >= 2_000) this.hearsThem = { atMs: now, is: this.trackers.system.isHeardBy(this.trackers.mic, now) };
        return this.hearsThem.is;
    }

    /**
     * Another language was picked, often because no text comes. What was said since the last
     * text went with the connection that did not understand it, or was dead (2026-12-25).
     */
    onLanguageChanged(source: SttSource): void {
        if (!this.active || !this.deps.watchdogEnabled(source) || !this.trackers[source].leavesUnanswered(this.now())) return;
        this.log('info', `[SttGap] ${source}: another language, and speech without a transcript; it goes to the new connection`);
        this.restart(source);
    }

    private restart(source: SttSource): void {
        this.restarting = source;
        const unanswered = () => this.trackers[source].unansweredAudio(this.now(), source === 'mic' ? this.trackers.system : undefined);
        try { this.deps.restartStt(source, unanswered); } catch (e: any) { this.log('warn', `[SttGap] ${source}: reconnect failed: ${e?.message ?? e}`); }
        this.restarting = null;
        this.keepCutOff(source);
        this.assumeOpen(source);
    }

    onProviderError(source: SttSource): void {
        if (!this.active) return;
        const tracker = this.trackers[source];
        tracker.onProviderError(this.now());
        // The connection may have survived the error, and the sentence's final still come.
        const live = tracker.live;
        if (live) this.later(() => { if (tracker.live === live) this.keepCutOff(source); }, this.opts.cutOffWaitMs);
        this.assumeOpen(source);
    }

    /** For a provider that never says so: open again when no error comes for a while. */
    private assumeOpen(source: SttSource): void {
        if (this.deps.saysWhenOpen?.(source) !== false) return;
        const tracker = this.trackers[source];
        const since = this.now();
        this.later(() => { if (tracker.lastErrorMs <= since && this.deps.watchdogEnabled(source)) this.closeQuietly(source, tracker.outage); }, this.opts.noErrorMs);
    }

    /**
     * The connection is back and nobody says anything. An outage used to end only with the next
     * text: a question asked during it, whose answer the other side then waited for, came into
     * the transcript when they spoke again, too late to be answered (2026-12-25).
     */
    private closeQuietly(source: SttSource, outage: Outage | null, waited: number = 0): void {
        const tracker = this.trackers[source];
        if (!outage || tracker.outage !== outage) return;
        // Noise in the room at the level of speech: it stalls again and again, and an hour of
        // it would be heard a second time, word for word nothing. The next text ends it.
        if (tracker.stallsInARow > 1 && tracker.heardNothing) { tracker.noWordsIn(outage, this.now()); return; }
        // Not in the middle of a sentence: its text ends the outage, or its end is heard with it.
        // A noise has no pause, and the ring keeps two minutes.
        const unheardMs = this.now() - Math.max(outage.startMs, outage.heardToMs);
        if (waited < 8 && unheardMs < 0.75 * this.opts.capMs && tracker.isSpeaking(this.now()) && this.deps.transcribers(source).length) {
            this.later(() => this.closeQuietly(source, outage, waited + 1), 1_000);
            return;
        }
        this.askAhead(outage, 0);
    }

    /**
     * The outage goes on until its audio has been heard again. It ended here whatever came of that:
     * a service that answers nothing for a while (its connections open, and it says no error) had
     * nothing to say to the second connection either, which was taken for "no word in it", and all
     * that was said until then was gone. 45 s of it: 580 of 2,237 words, 3.3.3 lost 25 (2026-12-25).
     */
    private askAhead(outage: Outage, tries: number): void {
        const { source } = outage;
        const tracker = this.trackers[source];
        if (tracker.outage !== outage) return;
        if (source === 'system' && tries === 0) this.otherSideDue++;
        // Natively cannot be asked: its new connection was sent the audio, and that was all.
        if (!this.deps.transcribers(source).length) { this.enqueue({ outage: tracker.closeOutage(this.now())!, tries }); return; }
        tracker.markLines(outage);
        this.enqueue({ outage, upToMs: this.now(), tries });
    }

    private enqueue(job: RecoveryJob): void {
        const { outage } = job;
        const { ring, level } = this.trackers[outage.source];
        // Now, not when its turn comes: the other side's clips can take minutes, and the ring keeps two (2026-12-25).
        // Cut into clips only then: one cut now held words that an earlier one was about to hear (2026-12-26).
        if (!job.clips) job.sound ??= { frames: ring.range(Math.max(outage.startMs, outage.heardToMs), job.upToMs ?? outage.recoveredAtMs ?? this.now()), speechRms: level.rms };
        this.queue.push(job);
        this.kick();
    }

    /**
     * A connection is open; `reopen` says whether it replaces one that was lost (sttReopen.ts).
     * `cut`: the old one ended by itself. Our server says why it does (a restart at every
     * deploy, "planned"), and the sentence it was hearing was lost all the same (2026-12-25).
     */
    onConnected(source: SttSource, reopen?: SttReopen | 'none', cut?: boolean): void {
        if (!this.active) return;
        const tracker = this.trackers[source];
        if (reopen === 'closed' || reopen === 'unknown' || (reopen === 'planned' && cut)) {
            this.keepCutOff(source);
            // One that ended without an error left no outage behind.
            if (!tracker.outage) tracker.onProviderError(this.now());
        }
        tracker.reopened = true;
        tracker.openedAtMs = this.now();
        const outage = tracker.outage;
        // What waited for the connection comes as text by then, or nothing was said lately.
        if (outage) this.later(() => { if (tracker.reopened) this.closeQuietly(source, outage); }, this.opts.settleMs);
    }

    /**
     * The client of a running meeting was replaced (the computer woke up, another key or
     * provider), and took the sentence it was in with it (2026-12-25). `hearAgain`: not with a
     * local model, which would be loaded a second time for a few words.
     */
    onReplaced(source: SttSource, hearAgain: boolean): void {
        if (hearAgain) this.onConnected(source, 'planned', true);
        else if (this.active) this.keepCutOff(source);
    }

    /**
     * The connection is gone and the sentence on screen with it: what was heard of it becomes
     * a line. It used to vanish, up to a whole sentence at every drop, and with Natively, which
     * cannot be asked again, for good (2026-12-25).
     */
    private keepCutOff(source: SttSource): void {
        const tracker = this.trackers[source];
        const live = tracker.live;
        tracker.live = null;
        const now = this.now();
        if (!live || tracker.heardMs - live.heardMs > this.opts.cutOffMaxAgeMs || wordsAt(live.text).length < this.opts.cutOffMinWords) return;
        const late = now - live.atMs > this.opts.cutOffLateMs;
        // A line at its own time does not pass the check of the live ones (micEchoGuard.ts).
        const other = this.trackers.system;
        if (late && source === 'mic' && repeatsTheOtherSide(live.text, [...other.saidAround({ startMs: live.atMs, endMs: live.atMs }), other.live?.text ?? ''])) return;
        tracker.noteFinal(live.text, now, late ? live.atMs : now);
        this.log('info', `[SttGap] ${source}: the connection was lost in the middle of a sentence; what was heard of it is kept`);
        try { this.deps.onCutOff?.(source, { text: live.text, atMs: live.atMs, late }); } catch (e: any) {
            this.log('warn', `[SttGap] ${source}: keeping a cut-off sentence failed: ${e?.message ?? e}`);
        }
    }

    /** For Auto Answer: a question asked before the connection came back is an old one (RECOVERED_ANSWER_MAX_AGE_MS). */
    isLateText(source: SttSource): boolean { return this.trackers[source].isLateText(this.now()); }

    onTranscript(source: SttSource, text: string, isFinal: boolean): void {
        if (!this.active) return;
        if (this.restarting === source) {
            // The old connection's stop() hands out the sentence it had begun. That was heard
            // before the stall and does not prove the new one works: taken for it, the outage
            // was over at once and its audio was tried while still offline, and dropped (2026-12-25).
            if (isFinal) this.trackers[source].noteFinal(text ?? '', this.now());
            return;
        }
        const tracker = this.trackers[source];
        // The first text after an outage, and it is not the sentence that was on screen.
        if (tracker.outage && tracker.live && text?.trim() && !isCoveredByLive(tracker.live.text, [text])) this.keepCutOff(source);
        const closed = tracker.onTranscript(text ?? '', !!isFinal, this.now());
        if (!closed) return;
        if (source === 'system') this.otherSideDue++;
        this.later(() => this.enqueue({ outage: closed, tries: 0 }), this.opts.settleMs);
    }

    /**
     * A provider hands out what it had heard of a sentence because its connection is gone
     * (OpenAI): a line like any other, but no sign of a connection that works.
     */
    onCutOffText(source: SttSource, text: string): void {
        if (this.active) this.trackers[source].noteFinal(text, this.now());
    }

    /** Runs `fn` in `ms`, unless the meeting is over by then. */
    private later(fn: () => void, ms: number): void {
        const gen = this.generation;
        const handle = this.schedule(() => {
            this.timers.delete(handle);
            if (gen === this.generation) fn();
        }, ms);
        this.timers.add(handle);
    }

    getOutage(source: SttSource): Outage | null { return this.trackers[source].outage; }
    getTracker(source: SttSource): SttGapTracker { return this.trackers[source]; }

    /** Resolves when the queue is empty and no job runs (tests). */
    async whenIdle(): Promise<void> {
        while (this.worker) await this.worker;
    }

    private reset(): void {
        this.generation++;
        for (const h of this.timers) { try { this.cancel(h); } catch { /* ignore */ } }
        this.timers.clear();
        this.queue = [];
        this.otherSideDue = 0;
        this.trackers.mic.reset();
        this.trackers.system.reset();
        this.hearsThem = { atMs: -Infinity, is: null };
    }

    private kick(): void {
        if (this.worker) return;
        this.worker = (async () => {
            await null;   // everything queued in this moment, before one is picked
            while (this.queue.length) {
                const job = this.queue.splice(Math.max(0, this.queue.findIndex((q) => q.outage.source === 'system')), 1)[0];
                const { outage } = job;
                const gen = this.generation;
                try {
                    // Text has come before its turn, and that asks for all of it.
                    const late = job.upToMs !== undefined && this.trackers[outage.source].outage !== outage;
                    // Heard already, by one that was asked ahead of its end.
                    const { sound } = job;
                    // The word it was cut in is heard whole this time; the others of that moment are known by their text.
                    const clips = late ? [] : job.clips ?? (sound ? splitIntoSpeechClips(
                        sound.frames.filter((f) => f.startMs + f.durMs > outage.heardToMs - OVERLAP_MS),
                        { speechRms: sound.speechRms, ...this.deps.clipOptions },
                    ) : []);
                    // The other side first: a microphone clip may be their voice out of the loudspeakers.
                    if (outage.source === 'mic' && (this.otherSideDue > 0 || this.trackers.system.outage) && (job.waited ?? 0) < 10) {
                        this.later(() => this.enqueue({ ...job, waited: (job.waited ?? 0) + 1 }), 3_000);
                        continue;
                    }
                    if (!late) await this.recover(job, clips);
                } catch (e: any) {
                    this.log('warn', `[SttGap] ${outage.source}: recovery failed: ${e?.message ?? e}`);
                }
                if (gen === this.generation && outage.source === 'system' && job.tries === 0) this.otherSideDue--;
            }
            // In the same step as the last look at the queue: what comes now starts a new worker.
            this.worker = null;
        })();
    }

    private async recover({ outage, tries, upToMs }: RecoveryJob, clips: SpeechClip[]): Promise<void> {
        const gen = this.generation;
        const tracker = this.trackers[outage.source];
        const other = this.trackers[outage.source === 'mic' ? 'system' : 'mic'];
        const transcribers = clips.length ? this.deps.transcribers(outage.source) : [];
        // Nobody can listen again (Natively). There was no word in it when the service has written the
        // other channel's since the reconnect; when it answers neither, the next connection may get one.
        if (!transcribers.length) {
            tracker.heardNothing = outage.reason === 'stall' && !tracker.hadTextSince(tracker.openedAtMs)
                && (other.hadTextSince(tracker.openedAtMs) || tracker.stallsInARow >= this.opts.unheardStalls);
            tracker.guessed = !other.hadTextSince(tracker.openedAtMs);
            if (tracker.heardNothing) tracker.noWordsIn(outage, this.now());
        }
        if (!clips.length) {
            if (upToMs !== undefined) tracker.settle(outage, upToMs, this.now());
            return;
        }
        if (!transcribers.length) {
            this.log('warn', `[SttGap] ${outage.source}: ${clips.length} missed clip(s), but no transcriber is allowed to recover them`);
            return;
        }
        let recovered = 0;
        const failed: SpeechClip[] = [];
        const heard = { words: false, unsure: 0, empty: [] as SpeechClip[] };
        try {
            recovered = await this.recoverClips(outage, upToMs, clips, transcribers, gen, failed, heard);
        } finally {
            for (const t of transcribers) { try { t.dispose?.(); } catch { /* ignore */ } }
        }
        if (gen !== this.generation) return;
        const unheard = !heard.words && failed.length === 0;
        // Nothing shows that the service works. After so many reconnects it is a noise all the same,
        // unless the other side gets no answer either.
        const noise = !heard.words && failed.length === heard.unsure && tracker.stallsInARow >= this.opts.unheardStalls && !other.isUnanswered;
        // Its connection can have died as silently as the one before.
        if (tries === 0 && heard.empty.length && tracker.spokeAround(outage)) this.later(() => this.enqueue({ outage, clips: heard.empty, tries: this.opts.retries }), this.opts.retryMs);
        if (tries < this.opts.retries) {
            tracker.heardNothing = outage.reason === 'stall' && (unheard || noise);
            tracker.guessed = !unheard;
            if (tracker.heardNothing) tracker.noWordsIn(outage, this.now());
        } else if (heard.words) tracker.forgetNoise();
        this.log('info', `[SttGap] ${outage.source}: outage ${outage.id} (${outage.reason}) recovered ${recovered} line(s) from ${clips.length} clip(s)`);
        if (upToMs !== undefined) {
            if (heard.words || unheard) tracker.settle(outage, upToMs, this.now());
            else {
                outage.noAnswer ||= heard.unsure > 0;
                // It goes on until a text shows that the service answers again. A question may be in it that everybody waits for.
                if (!noise && tries < this.opts.retries && (outage.source === 'system' || failed.length > heard.unsure)) this.later(() => this.askAhead(outage, tries + 1), this.opts.retryMs * 2 ** tries);
                return;
            }
        }
        // Dropped for good when the network was gone again at that moment (2026-12-25).
        if (failed.length && tries < this.opts.retries) this.later(() => this.enqueue({ outage, clips: failed, tries: tries + 1 }), this.opts.retryMs * 2 ** tries);
    }

    /**
     * `failed` takes the clips no transcriber could take, and those (`heard.unsure` of them) nothing came of
     * while nothing showed that the service works, `heard.empty` the long ones it had no word for;
     * `heard.words` says whether there was a word in any other.
     */
    private async recoverClips(outage: Outage, upToMs: number | undefined, clips: SpeechClip[], transcribers: RecoveryTranscriber[], gen: number, failed: SpeechClip[], heard: { words: boolean; unsure: number; empty: SpeechClip[] }): Promise<number> {
        const tracker = this.trackers[outage.source];
        const endMs = upToMs ?? outage.recoveredAtMs ?? this.now();
        const sinceMs = Math.min(this.now() - this.opts.worksMs, outage.recoveredAtMs ?? Infinity);
        const works = () => this.trackers.mic.hadTextSince(sinceMs) || this.trackers.system.hadTextSince(sinceMs);
        // A slow service was taken for one that heard no words. One long wait: a noise in every clip would hold up the rest.
        let patient = true;
        let recovered = 0;
        let inARow = 0;
        // Nothing came back the last time: its newest clip alone shows whether it does now.
        const probe = upToMs !== undefined && !!outage.noAnswer && clips.length > 1;
        if (probe) clips = [clips[clips.length - 1], ...clips.slice(0, -1)];
        for (const [i, clip] of clips.entries()) {
            if (probe && i === 1 && heard.unsure) { failed.push(...clips.slice(1)); heard.unsure += clips.length - 1; break; }
            // Two in a row: it is not the clip. The rest waits with them. Nor is it asked for twice:
            // text has come meanwhile, and that asks for all of it.
            if (inARow === 2 || (upToMs !== undefined && tracker.outage !== outage && !heard.words)) { failed.push(...clips.slice(i)); break; }
            if (gen !== this.generation) return recovered;
            // Behind anything the live path has queued.
            await new Promise<void>((r) => setImmediate(r));
            let text = '';
            let usedId = '';
            // Known before it was asked: one that answered nothing until a moment ago has not heard this either.
            let sure = works();
            for (const t of transcribers) {
                try {
                    // Not a long wait for one that showed no sign of life: Stop would lose the end meanwhile (2026-12-26).
                    text = (await t.transcribe(clip, () => patient && sure && works())).trim();
                    usedId = t.id;
                    if (t.kind === 'local') sure = true;
                    break;
                } catch (e: any) {
                    this.log('warn', `[SttGap] ${outage.source}: ${t.id} could not transcribe a missed clip: ${e?.message ?? e}`);
                }
            }
            if (gen !== this.generation) return recovered;
            if (!usedId) { failed.push(clip); inARow++; continue; }
            inARow = 0;
            if (!text) {
                if (!sure) { failed.push(clip); heard.unsure++; continue; }
                patient = false;
                if (clip.speechMs >= this.opts.emptyClipMs) heard.empty.push(clip);
                continue;
            }
            // The service came back in the middle of this clip: its beginning went where the clips before it went.
            const by = transcribers.find((t) => t.id === usedId);
            if ((heard.unsure || outage.noAnswer || !sure) && !heard.words) try { text = (await by!.transcribe(clip, () => true)).trim() || text; } catch { /* what there is of it */ }
            if (gen !== this.generation) return recovered;
            heard.words = true;
            const live = tracker.liveFinalsBetween(outage.startMs - 5_000, Math.min(this.now(), endMs + 40_000));
            if (tracker.live) live.push(tracker.live.text);   // on screen, and a line in a moment
            const { before, after } = tracker.linesAround(outage);
            const rest = withoutRepeats(text, before, after);
            if (!rest || isCoveredByLive(rest, live)) continue;
            // The live path keeps such a line out of the session too (micEchoGuard.ts).
            if (outage.source === 'mic' && repeatsTheOtherSide(rest, this.trackers.system.saidAround(clip))) continue;
            recovered++;
            tracker.noteRecovered(rest, clip.startMs, clip.endMs);
            // Never in front of the line it continues, whose time is that of its arrival.
            const timestamp = Math.max(clip.startMs, outage.afterMs + 1);
            try {
                this.deps.onRecovered({
                    source: outage.source,
                    text: rest,
                    timestamp,
                    endTimestamp: Math.max(clip.endMs, timestamp),
                    marker: 'recovered',
                    transcriberId: usedId,
                    reason: outage.reason,
                    heard: text,
                    // With a new end it may be the question itself: "…tell me, what is your current" was
                    // the line the drop left, and "notice period" what it asks for.
                    mostlyKnown: isCoveredByLive(text, live) && !text.endsWith(rest),
                });
            } catch (e: any) {
                this.log('warn', `[SttGap] ${outage.source}: inserting a recovered line failed: ${e?.message ?? e}`);
            }
        }
        return recovered;
    }
}
