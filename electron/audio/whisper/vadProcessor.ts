/**
 * Energy-based Voice Activity Detection (VAD) at 16 kHz.
 *
 * Uses 30ms windows (480 samples), 120ms min speech duration (4 frames) and
 * 15000ms max segment duration (force-flush). The threshold, hangover,
 * short-phrase extension and pre-roll are per-platform (VadTuning, see
 * localSttTuning.ts): macOS keeps its original 0.008 gate and 300ms hangover,
 * Windows follows the noise floor with a 600ms hangover and 300ms pre-roll.
 */
import { localSttTuningFor, type VadTuning } from './localSttTuning';

export interface SpeechSegment {
  samples: Float32Array;
  durationMs: number;
}

export const WINDOW_SIZE = 480;       // 30ms at 16kHz
const MIN_SPEECH_FRAMES = 4;   // ~120ms minimum to avoid transcribing tiny noise bursts
const MAX_SPEECH_MS = 15000;
// softCommit: how far back a quiet place is looked for, and how long it has to be quiet.
const CUT_SEARCH_FRAMES = 166; // 5 s
const CUT_QUIET_FRAMES = 5;    // 150 ms

function rms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / (end - start));
}

export class VadProcessor {
  /** `tuning` defaults to this platform's; tests pass either platform's explicitly. */
  constructor(private readonly tuning: VadTuning = localSttTuningFor(process.platform).vad) {}

  private buffer: Float32Array[] = [];
  private speechBuffer: Float32Array[] = [];
  /** For each frame of speechBuffer: was it speech (over the gate)? */
  private voiced: boolean[] = [];
  private hangoverCount = 0;
  private inSpeech = false;
  private speechFrameCount = 0;
  private speechDurationMs = 0;
  // Monotonic counter incremented every time a new speech segment opens.
  // Allows callers to detect segment transitions even when push() opens-and-
  // closes (or closes-and-reopens) within a single buffer — boolean
  // edge-detection on isInSpeech() can miss those cases.
  private segmentIdCounter = 0;
  private recentLevels: number[] = [];
  private preRoll: Float32Array[] = [];
  private shortPhraseExtended = false;

  push(samples: Float32Array): SpeechSegment[] {
    const segments: SpeechSegment[] = [];

    // Prepend any sub-window remainder carried from the previous call
    let input = samples;
    if (this.buffer.length > 0) {
      const totalLen = this.buffer.reduce((acc, f) => acc + f.length, 0) + samples.length;
      const merged = new Float32Array(totalLen);
      let pos = 0;
      for (const f of this.buffer) { merged.set(f, pos); pos += f.length; }
      merged.set(samples, pos);
      input = merged;
      this.buffer = [];
    }

    // Process in WINDOW_SIZE chunks
    let offset = 0;
    while (offset + WINDOW_SIZE <= input.length) {
      const window = input.subarray(offset, offset + WINDOW_SIZE);
      offset += WINDOW_SIZE;

      const energy = rms(window, 0, window.length);
      const isSpeech = energy >= this.thresholdAfter(energy);

      if (isSpeech) {
        this.hangoverCount = this.tuning.hangoverFrames;
        this.shortPhraseExtended = false;
        if (!this.inSpeech) {
          this.inSpeech = true;
          this.speechFrameCount = 0;
          this.speechBuffer = this.preRoll;
          this.voiced = this.preRoll.map(() => false);
          this.speechDurationMs = this.preRoll.length * 30;
          this.preRoll = [];
          this.segmentIdCounter++;
        }
      } else if (!this.inSpeech && this.tuning.preRollFrames > 0) {
        this.preRoll.push(window.slice());
        if (this.preRoll.length > this.tuning.preRollFrames) this.preRoll.shift();
      }

      if (this.inSpeech) {
        this.speechBuffer.push(window.slice());
        this.voiced.push(isSpeech);
        this.speechDurationMs += 30;

        // Only voiced frames count toward MIN_SPEECH_FRAMES. Counting the
        // hangover too made every closed segment at least 11 frames long, so
        // the minimum never rejected a noise burst.
        if (isSpeech) {
          this.speechFrameCount++;
        } else {
          this.hangoverCount--;
        }

        // Force-flush on max duration
        if (this.speechDurationMs >= MAX_SPEECH_MS) {
          const seg = this.buildSegment();
          if (seg) segments.push(seg);
          this.resetSpeech();
        } else if (this.hangoverCount <= 0 && this.speechFrameCount >= MIN_SPEECH_FRAMES
          && this.tuning.shortPhraseFrames !== null
          && this.speechFrameCount < this.tuning.shortPhraseFrames && !this.shortPhraseExtended) {
          this.hangoverCount = this.tuning.hangoverFrames;
          this.shortPhraseExtended = true;
        } else if (this.hangoverCount <= 0) {
          // End of speech
          if (this.speechFrameCount >= MIN_SPEECH_FRAMES) {
            const seg = this.buildSegment();
            if (seg) segments.push(seg);
          }
          this.resetSpeech();
        }
      }
    }

    // Remainder goes into the carry buffer for next call
    if (offset < input.length) {
      this.buffer.push(input.subarray(offset).slice());
    }

    return segments;
  }

  /**
   * Returns the audio accumulated in the currently-open speech segment
   * WITHOUT closing it. Used by the streaming inference loop to run
   * partial Whisper passes while the user is still speaking.
   * Returns null when no segment is open or the buffer is empty.
   *
   * IMPORTANT: the returned `samples` Float32Array is freshly allocated
   * and OWNED by the caller — they may transfer / mutate it freely. (No
   * caching today; if a cache is reintroduced, callers must `.slice()`
   * before any postMessage transfer to avoid detaching the cached buffer.)
   *
   * `from`: only the samples from this one on, for a model that has read the
   * ones before it. `durationMs` is still the whole segment's.
   */
  peekOpenSegment(from = 0): { samples: Float32Array; durationMs: number } | null {
    if (!this.inSpeech || this.speechBuffer.length === 0) return null;
    const totalLen = this.speechBuffer.reduce((acc, f) => acc + f.length, 0);
    if (totalLen === 0) return null;
    const combined = new Float32Array(Math.max(0, totalLen - from));
    let pos = -from;
    for (const frame of this.speechBuffer) {
      if (pos >= 0) combined.set(frame, pos);
      else if (pos + frame.length > 0) combined.set(frame.subarray(-pos), 0);
      pos += frame.length;
    }
    return { samples: combined, durationMs: this.speechDurationMs };
  }

  /** How long the open segment is by now; 0 when none is. Copies nothing: asked with every piece of sound. */
  openSegmentMs(): number {
    return this.inSpeech ? this.speechDurationMs : 0;
  }

  /**
   * Soft-commit: closes the open segment while somebody is still speaking, at the
   * quietest place of its last seconds, and what comes after that place opens the
   * next one. Every sample is in exactly one of the two.
   *
   * It was cut where it happened to be, in the middle of a word as often as not,
   * with the last 300 ms in both: the word at the cut came out broken, or twice
   * (2026-12-26).
   *
   * `alreadyHeard`: samples of this segment a streaming engine has been given. The
   * cut is never before them, or they would be heard again. Null when there is no
   * such place yet; the caller asks again with the next piece of sound.
   */
  softCommit(alreadyHeard = 0): SpeechSegment | null {
    if (!this.inSpeech) return null;
    const frames = this.speechBuffer;
    const first = Math.max(1, frames.length - CUT_SEARCH_FRAMES, Math.ceil(alreadyHeard / WINDOW_SIZE));
    if (first >= frames.length) return null;
    const width = Math.min(CUT_QUIET_FRAMES, frames.length - first);
    const power = frames.slice(first).map((frame) => rms(frame, 0, frame.length) ** 2);
    let cut = first, quietest = Infinity;
    for (let at = 0; at + width <= power.length; at++) {
      let sum = 0;
      for (let i = at; i < at + width; i++) sum += power[i];
      // Of equals the last: the longer the first part, the more the model has to go by.
      if (sum <= quietest) { quietest = sum; cut = first + at + (width >> 1); }
    }

    const rest = frames.slice(cut), voiced = this.voiced.slice(cut);
    this.speechBuffer = frames.slice(0, cut);
    this.speechDurationMs = cut * 30;
    const seg = this.buildSegment();

    // The rest is the same speech going on: it counts in full, so a short word
    // right after the cut is still sent. Cut in a pause that has begun, there is
    // nothing in it: the pause goes on counting, and no model is asked what silence says.
    const hangover = this.hangoverCount;
    this.resetSpeech();
    this.inSpeech = true;
    this.speechBuffer = rest;
    this.voiced = voiced;
    this.speechFrameCount = voiced.includes(true) ? rest.length : 0;
    this.speechDurationMs = rest.length * 30;
    this.hangoverCount = Math.max(1, hangover);
    // A NEW logical segment (caller should re-stamp any per-segment timers):
    // bump the id so callers detect the boundary.
    this.segmentIdCounter++;
    return seg;
  }

  isInSpeech(): boolean {
    return this.inSpeech;
  }

  /**
   * Monotonic id of the currently-open speech segment. Increments each time
   * a new segment opens. Stable while a segment is open; equals the most
   * recent open's id immediately after that segment closes (until the next
   * one opens). Use this to detect "the open segment is no longer the same
   * one we were tracking" without relying on isInSpeech() boolean edges.
   */
  currentSegmentId(): number {
    return this.segmentIdCounter;
  }

  flush(): SpeechSegment[] {
    const segments: SpeechSegment[] = [];
    if (this.inSpeech && this.speechFrameCount >= MIN_SPEECH_FRAMES) {
      const seg = this.buildSegment();
      if (seg) segments.push(seg);
    }
    this.resetSpeech();
    this.buffer = [];
    this.preRoll = [];
    return segments;
  }

  reset(): void {
    this.resetSpeech();
    this.buffer = [];
    this.preRoll = [];
    this.recentLevels = [];
  }

  /**
   * The RMS a window must reach to count as speech. For the noise-floor gate the
   * window's own level is recorded first, so the quietest of the last N windows
   * includes this one.
   */
  private thresholdAfter(energy: number): number {
    const t = this.tuning.threshold;
    if (t.kind === 'fixed') return t.rms;
    this.recentLevels.push(energy);
    if (this.recentLevels.length > t.frames) this.recentLevels.shift();
    return Math.min(t.max, Math.max(t.min, Math.min(...this.recentLevels) * t.multiplier));
  }

  private buildSegment(): SpeechSegment | null {
    if (this.speechBuffer.length === 0) return null;
    const totalLen = this.speechBuffer.reduce((acc, f) => acc + f.length, 0);
    const combined = new Float32Array(totalLen);
    let pos = 0;
    for (const frame of this.speechBuffer) {
      combined.set(frame, pos);
      pos += frame.length;
    }
    return { samples: combined, durationMs: this.speechDurationMs };
  }

  private resetSpeech(): void {
    this.inSpeech = false;
    this.hangoverCount = 0;
    this.shortPhraseExtended = false;
    this.speechFrameCount = 0;
    this.speechDurationMs = 0;
    this.speechBuffer = [];
    this.voiced = [];
  }
}
