// electron/audio/whisper/cohere/melFrontend.ts
//
// Log-mel features for Cohere Transcribe 2, the same steps as the reference
// feature extractor (transformers' CohereAsrFeatureExtractor, which extends
// the Parakeet / NeMo one), with the values in each export's
// preprocessor_config.json:
//
//   16 kHz, n_fft 512, Hann window 400 centred in the frame, hop 160,
//   128 mel bins (Slaney scale and norm, 0-8000 Hz), pre-emphasis 0.97,
//   dither 1e-5, power spectrum, log(mel + 2^-24),
//   then each mel bin normalised to zero mean and unit variance over the clip.
//
// The reference pads a batch and masks the padding; the ONNX encoder takes one
// unpadded clip, so only the real frames (floor(samples / hop)) are returned.
//
// Dither is kept, unlike in nemotron/melFrontend.ts. This model normalises per
// clip, so a clip of digital silence (the native gate sends zero frames) would
// otherwise come out as exactly zero in every bin; with dither it is
// unit-variance noise, which is what the reference feeds the model. Measured
// with dither, 2026-12-16: 3 s of digital zeros gives an empty transcript on
// both models. The noise is seeded by the clip length, as in the reference, so
// a clip always gives the same features. The generator differs from the
// reference's, and the transcripts still match it exactly (28 of 28 reference
// clips on the full-precision files; see modelFiles.ts).
//
// The STFT and mel filter bank come from @huggingface/transformers, loaded the
// way nemotron/melFrontend.ts loads it (the package is ESM-only).

export const COHERE_SAMPLE_RATE = 16000;
export const COHERE_N_FFT = 512;
export const COHERE_WINDOW_LENGTH = 400;
export const COHERE_HOP_LENGTH = 160;
export const COHERE_N_MELS = 128;
export const COHERE_PREEMPHASIS = 0.97;
export const COHERE_DITHER = 1e-5;
const LOG_ZERO_GUARD = 2 ** -24;
const NORMALIZE_EPSILON = 1e-5;

export interface CohereFeatures {
  /** Row-major [frames, COHERE_N_MELS]. */
  data: Float32Array;
  frames: number;
}

interface TransformersAudioExports {
  window_function: (length: number, name: string, options?: Record<string, unknown>) => Float64Array;
  mel_filter_bank: (
    num_frequency_bins: number,
    num_mel_filters: number,
    min_frequency: number,
    max_frequency: number,
    sampling_rate: number,
    norm?: string | null,
    mel_scale?: string,
  ) => number[][];
  spectrogram: (
    waveform: Float32Array | Float64Array,
    window: Float32Array | Float64Array,
    frame_length: number,
    hop_length: number,
    options?: Record<string, unknown>,
  ) => Promise<{ data: ArrayLike<number>; dims: number[] }>;
}

async function loadTransformers(): Promise<TransformersAudioExports> {
  return (new Function('return import("@huggingface/transformers")')()) as any;
}

let audio: TransformersAudioExports | null = null;
let fftWindow: Float64Array | null = null;
let melFilters: number[][] | null = null;

async function ensureInitialized(): Promise<TransformersAudioExports> {
  if (audio && fftWindow && melFilters) return audio;
  const lib = await loadTransformers();
  const hann = lib.window_function(COHERE_WINDOW_LENGTH, 'hann', { periodic: false });
  const window = new Float64Array(COHERE_N_FFT);
  window.set(hann, Math.floor((COHERE_N_FFT - COHERE_WINDOW_LENGTH) / 2));
  fftWindow = window;
  melFilters = lib.mel_filter_bank(
    Math.floor(1 + COHERE_N_FFT / 2),
    COHERE_N_MELS,
    0,
    COHERE_SAMPLE_RATE / 2,
    COHERE_SAMPLE_RATE,
    'slaney',
    'slaney',
  );
  audio = lib;
  return lib;
}

/** Adds Gaussian noise of standard deviation `amount`, seeded by the clip length. */
export function applyCohereDither(waveform: Float64Array, amount: number = COHERE_DITHER): void {
  if (!(amount > 0)) return;
  let state = waveform.length >>> 0;
  const uniform = (): number => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < waveform.length; i += 2) {
    // Box-Muller: two normal samples per pair of uniform ones.
    const radius = Math.sqrt(-2 * Math.log(Math.max(uniform(), 1e-12)));
    const angle = 2 * Math.PI * uniform();
    waveform[i] += amount * radius * Math.cos(angle);
    if (i + 1 < waveform.length) waveform[i + 1] += amount * radius * Math.sin(angle);
  }
}

/** Frames the reference keeps for a clip of `samples` samples. */
export function cohereFrameCount(samples: number): number {
  return Math.max(0, Math.floor(samples / COHERE_HOP_LENGTH));
}

export async function computeCohereFeatures(pcm: Float32Array): Promise<CohereFeatures> {
  const lib = await ensureInitialized();
  const waveform = new Float64Array(pcm);
  applyCohereDither(waveform);
  for (let j = waveform.length - 1; j >= 1; --j) {
    waveform[j] -= COHERE_PREEMPHASIS * waveform[j - 1];
  }
  const spec = await lib.spectrogram(waveform, fftWindow!, COHERE_N_FFT, COHERE_HOP_LENGTH, {
    fft_length: COHERE_N_FFT,
    power: 2.0,
    mel_filters: melFilters,
    log_mel: 'log',
    mel_floor: -Infinity,
    pad_mode: 'constant',
    center: true,
    transpose: true,
    mel_offset: LOG_ZERO_GUARD,
  });
  const [totalFrames, bins] = spec.dims;
  const frames = Math.min(totalFrames, cohereFrameCount(pcm.length));
  const source = spec.data;
  const data = new Float32Array(frames * bins);
  const divisor = frames > 1 ? frames - 1 : 1;
  for (let j = 0; j < bins; j++) {
    let sum = 0;
    let sumSquares = 0;
    for (let i = 0; i < frames; i++) {
      const v = source[i * bins + j];
      sum += v;
      sumSquares += v * v;
    }
    const mean = sum / frames;
    const std = Math.sqrt(Math.max(0, (sumSquares - frames * mean * mean) / divisor)) + NORMALIZE_EPSILON;
    for (let i = 0; i < frames; i++) {
      data[i * bins + j] = (source[i * bins + j] - mean) / std;
    }
  }
  return { data, frames };
}
