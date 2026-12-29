// electron/audio/whisper/cohere/cohereTranscribeEngine.ts
//
// Cohere Transcribe 2 and Transcribe 2 Nano on ONNX Runtime, driven directly.
//
// The models are an encoder-decoder: a FastConformer encoder and a small
// Transformer decoder (4 layers in Nano, 8 in the 2B model), exported by
// onnx-community as `encoder_model` + `decoder_model_merged`. The exports are
// made for @huggingface/transformers, but for a model type (`cohere_asr_v2`)
// that no released version of the library knows yet, and the app's pinned
// 3.8.1 never will. So, like Parakeet and Nemotron, this engine runs the two
// graphs itself:
//
//   audio -> log-mel features (melFrontend.ts) -> encoder -> hidden states
//   prompt tokens -> decoder, one token per step, greedy, until <|endoftext|>
//
// The decoder is the "merged" kind with a key/value cache. The first step
// gets the whole prompt and empty caches; each later step gets one token, the
// self-attention cache the step before returned, and the cross-attention
// cache from the FIRST step (it depends only on the audio, so it never
// changes).
//
// What the model does not have (model card, 2026-12): streaming, a free-form
// prompt or vocabulary list, speaker labels. One call transcribes one clip.
// Clips over 35 s are split at a quiet point, as the reference does.
//
// Checked against Cohere's own reference transcripts (tests/samples.json in
// CohereLabs/cohere-transcribe-2.0 and -nano) on onnxruntime-node 1.22.0: see
// __tests__/integration.test.mjs.

import { InferenceSession, Tensor } from 'onnxruntime-node';
import fs from 'fs';
import path from 'path';
import { getBoundedOnnxSessionOptions } from '../../../utils/onnxThreadConfig';
import { looksLikeLoop } from '../whisperSilenceGuard';
import { COHERE_TRANSCRIBE_LANGUAGES, cohereLanguageUsesNoSpaces, type CohereTranscribeLanguage } from './languages';
import { COHERE_HOP_LENGTH, COHERE_N_MELS, COHERE_SAMPLE_RATE, computeCohereFeatures } from './melFrontend';
import { COHERE_CONFIG_FILE, COHERE_TOKENIZER_FILE, cohereModelFileSet } from './modelFiles';
import { CohereTokenizer, type CohereTranscriptMode } from './tokenizer';

/** The reference splits longer audio (preprocessor_config.json `max_audio_clip_s`). */
export const COHERE_MAX_CLIP_SECONDS = 35;
/** How far back from the limit a quiet point is looked for (`overlap_chunk_second`). */
const SPLIT_SEARCH_SECONDS = 5;
const SPLIT_ENERGY_WINDOW_SAMPLES = 1600;
/** The decoder's own limit, prompt included (generation_config.json `max_length`). */
const MAX_DECODER_LENGTH = 512;
/** Under this the encoder's 8x subsampling has nothing to work on. */
const MIN_CLIP_SAMPLES = COHERE_HOP_LENGTH * 16;

/**
 * Below this length the model's own language detection is unreliable: the
 * model card measures it as equal to a set language from 4 s up, and worse
 * under that. Measured here on a 1 s Spanish clip: transcribed as Japanese.
 */
export const COHERE_AUTO_LANGUAGE_MIN_SECONDS = 4;

interface CohereDecoderConfig {
  layers: number;
  /** Heads of the self-attention cache (grouped-query attention: fewer than the attention heads). */
  selfHeads: number;
  /** Heads of the cross-attention cache. */
  crossHeads: number;
  headDim: number;
}

export interface CohereSharedResources {
  encoder: InferenceSession;
  decoder: InferenceSession;
  tokenizer: CohereTokenizer;
  decoderConfig: CohereDecoderConfig;
}

export interface CohereTranscript {
  text: string;
  tokenIds: number[];
}

/**
 * Tokens one pass may generate. Speech tops out near 10 tokens a second in the
 * densest languages here; 25 a second leaves room and still stops a repetition
 * loop on a short clip from running to the decoder's 512-token limit.
 */
export function cohereMaxNewTokens(samples: number, promptTokens: number, sampleRate: number = COHERE_SAMPLE_RATE): number {
  const seconds = Number.isFinite(samples) && samples > 0 ? samples / sampleRate : 0;
  return Math.max(1, Math.min(MAX_DECODER_LENGTH - promptTokens, 24 + Math.ceil(seconds * 25)));
}

/**
 * Splits a clip longer than the model's limit at the quietest 100 ms of the
 * last 5 s before the limit. Same procedure as the reference feature
 * extractor's split_audio.
 */
export function splitCohereAudio(pcm: Float32Array, sampleRate: number = COHERE_SAMPLE_RATE): Float32Array[] {
  const chunkSize = Math.round(COHERE_MAX_CLIP_SECONDS * sampleRate);
  if (pcm.length <= chunkSize) return [pcm];
  const searchSize = Math.round(SPLIT_SEARCH_SECONDS * sampleRate);
  const chunks: Float32Array[] = [];
  let start = 0;
  while (start < pcm.length) {
    if (start + chunkSize >= pcm.length) {
      chunks.push(pcm.subarray(start));
      break;
    }
    const searchStart = start + chunkSize - searchSize;
    const searchEnd = start + chunkSize;
    let quietest = searchStart;
    let minEnergy = Infinity;
    for (let i = searchStart; i + SPLIT_ENERGY_WINDOW_SAMPLES <= searchEnd; i += SPLIT_ENERGY_WINDOW_SAMPLES) {
      let energy = 0;
      for (let j = 0; j < SPLIT_ENERGY_WINDOW_SAMPLES; j++) energy += pcm[i + j] * pcm[i + j];
      if (energy < minEnergy) {
        minEnergy = energy;
        quietest = i;
      }
    }
    const split = Math.max(start + 1, Math.min(quietest, pcm.length));
    chunks.push(pcm.subarray(start, split));
    start = split;
  }
  return chunks;
}

/**
 * Names the outputs of a run that asked for only some of them.
 *
 * onnxruntime-node 1.22.0 returns the requested tensors in the order they were
 * asked for, but labels them with the session's FIRST output names instead of
 * the requested ones (measured 2026-12-16 on the Nano decoder: asking for
 * `logits` and the eight `present.N.decoder.*` gave keys `logits`,
 * `present.0.decoder.key`, `present.0.decoder.value`, `present.0.encoder.key`,
 * ... holding the decoder tensors of layers 1 to 3 under the wrong names).
 * So: when every requested name is among the keys, the labels are right and
 * are used; otherwise the values are taken by position.
 */
export function nameFetchedOutputs<T>(requested: readonly string[], result: Record<string, T>): Record<string, T> {
  if (requested.every((name) => Object.prototype.hasOwnProperty.call(result, name))) return result;
  const values = Object.values(result);
  if (values.length !== requested.length) {
    throw new Error(`Cohere Transcribe: asked the decoder for ${requested.length} outputs and got ${values.length}`);
  }
  const named: Record<string, T> = {};
  requested.forEach((name, i) => { named[name] = values[i]; });
  return named;
}

function readDecoderConfig(modelDir: string): CohereDecoderConfig {
  const config = JSON.parse(fs.readFileSync(path.join(modelDir, COHERE_CONFIG_FILE), 'utf8'));
  const d = config?.decoder_config;
  const cfg: CohereDecoderConfig = {
    layers: Number(d?.num_hidden_layers),
    selfHeads: Number(d?.num_key_value_heads),
    crossHeads: Number(d?.num_attention_heads),
    headDim: Number(d?.head_dim),
  };
  for (const [key, value] of Object.entries(cfg)) {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`Cohere Transcribe config.json: decoder_config has no usable ${key}`);
  }
  return cfg;
}

/** Nano's decoder is too small to share out: more threads made it no faster and cost a fifth more processor time (OnnxWorkload). */
export function cohereSessionOptions(modelId: string) {
  const executionProviders = ['cpu'];
  return {
    encoder: { ...getBoundedOnnxSessionOptions('cohere-transcribe'), executionProviders },
    decoder: { ...getBoundedOnnxSessionOptions(modelId.toLowerCase().includes('nano') ? 'cohere-nano-decode' : 'cohere-transcribe'), executionProviders },
  };
}

export class CohereTranscribeEngine {
  private readonly shared: CohereSharedResources;
  private readonly languageTokenIds: Array<{ language: CohereTranscribeLanguage; id: number }>;
  /**
   * In auto mode: the language the model named on the last clip long enough to
   * trust, used for the short clips after it. See transcribe().
   */
  private heardLanguage: CohereTranscribeLanguage | null = null;

  private constructor(shared: CohereSharedResources) {
    this.shared = shared;
    // The last prompt token is the language, so promptIds(l).at(-1) is its id.
    this.languageTokenIds = COHERE_TRANSCRIBE_LANGUAGES.map((language) => ({
      language,
      id: shared.tokenizer.promptIds(language).slice(-1)[0],
    }));
  }

  /**
   * Loads the two sessions of `modelId` from `modelDir` (the model's folder,
   * with `onnx/` inside), or wraps sessions another engine already loaded.
   *
   * CPU only, on every platform.
   *
   * CoreML was measured for the encoder alone (the decoder kept on the CPU,
   * since it runs once per token), Apple M4, Nano, 10 s clip, 2026-12-16:
   *
   *                          encoder    process memory
   *     CPU, 4-bit file    304-388 ms       0.5 GB
   *     CoreML, 4-bit file    871 ms        2.6 GB
   *     CoreML, fp32 file     707 ms        3.7 GB
   *
   * with the first run after loading at 1.6 to 2.9 s. DirectML has
   * not been measured: Windows uses the CPU because nothing says otherwise,
   * not because DirectML lost.
   *
   * Where the time goes on the CPU (same machine, 10 s clip): Nano encoder
   * about 60%, decoder about 35% at 5 to 6 ms a token; the 2B model encoder
   * about 87%. The fp32 Nano encoder was no faster than the 4-bit one, so the
   * 4-bit weights are not what the encoder's time is spent on.
   */
  public static async create(modelDir: string, modelId: string, existingShared?: CohereSharedResources): Promise<CohereTranscribeEngine> {
    if (existingShared) return new CohereTranscribeEngine(existingShared);
    const files = cohereModelFileSet(modelId);
    const tokenizer = CohereTokenizer.fromFile(path.join(modelDir, COHERE_TOKENIZER_FILE));
    const decoderConfig = readDecoderConfig(modelDir);
    const options = cohereSessionOptions(modelId);
    // One after the other, not Promise.all: the 2B encoder alone is 2.1 GB on
    // disk, and loading both at once only raises the peak memory.
    const encoder = await InferenceSession.create(path.join(modelDir, ...files.encoder.split('/')), options.encoder as any);
    const decoder = await InferenceSession.create(path.join(modelDir, ...files.decoder.split('/')), options.decoder as any);
    return new CohereTranscribeEngine({ encoder, decoder, tokenizer, decoderConfig });
  }

  public getSharedResources(): CohereSharedResources {
    return this.shared;
  }

  /** In auto mode, the language short clips are currently transcribed in; null before any long clip. */
  public get autoLanguage(): CohereTranscribeLanguage | null {
    return this.heardLanguage;
  }

  /**
   * Transcribes one clip of 16 kHz mono audio.
   *
   * `language` is one of the 14 trained codes, or null for auto.
   *
   * Auto is the model's own `<|unklang|>` prompt, with one addition. The model
   * card says detection is as good as a set language from 4 s up and worse
   * below, and a live transcript is full of short clips (every interim pass
   * starts under a second, and "Yes." is a whole segment). So on each clip of
   * 4 s or more the language the decoder names is remembered, and shorter
   * clips after it are transcribed in that language instead of being detected
   * again. Before any long clip has been heard, short clips use the model's
   * own detection.
   */
  public async transcribe(
    pcm: Float32Array,
    language: CohereTranscribeLanguage | null = null,
    mode: CohereTranscriptMode = 'verbatim',
  ): Promise<CohereTranscript> {
    if (!pcm || pcm.length < MIN_CLIP_SAMPLES) return { text: '', tokenIds: [] };
    if (language) this.heardLanguage = null;
    const texts: string[] = [];
    const tokenIds: number[] = [];
    for (const chunk of splitCohereAudio(pcm)) {
      if (chunk.length < MIN_CLIP_SAMPLES) continue;
      const { ids, detectedLanguage } = await this.transcribeChunk(chunk, language, mode);
      const text = this.shared.tokenizer.decode(ids).trim();
      // A repetition loop is not speech. Cut off by the token budget, it would
      // otherwise be kept as a long line of one phrase.
      if (!text || looksLikeLoop(text)) continue;
      // Only a clip with speech in it says anything about the language: on
      // silence the decoder still names one (English, on digital zeros).
      if (detectedLanguage) this.heardLanguage = detectedLanguage;
      texts.push(text);
      tokenIds.push(...ids);
    }
    const joined = texts.join('');
    return { text: texts.join(cohereLanguageUsesNoSpaces(language ?? this.heardLanguage, joined) ? '' : ' '), tokenIds };
  }

  private emptyCaches(): Record<string, Tensor> {
    const { layers, selfHeads, crossHeads, headDim } = this.shared.decoderConfig;
    const feeds: Record<string, Tensor> = {};
    for (let l = 0; l < layers; l++) {
      for (const kv of ['key', 'value']) {
        feeds[`past_key_values.${l}.decoder.${kv}`] = new Tensor('float32', new Float32Array(0), [1, selfHeads, 0, headDim]);
        feeds[`past_key_values.${l}.encoder.${kv}`] = new Tensor('float32', new Float32Array(0), [1, crossHeads, 0, headDim]);
      }
    }
    return feeds;
  }

  private async transcribeChunk(
    pcm: Float32Array,
    language: CohereTranscribeLanguage | null,
    mode: CohereTranscriptMode,
  ): Promise<{ ids: number[]; detectedLanguage: CohereTranscribeLanguage | null }> {
    const { encoder, decoder, tokenizer, decoderConfig } = this.shared;
    const features = await computeCohereFeatures(pcm);
    if (features.frames < 16) return { ids: [], detectedLanguage: null };

    // Only the hidden states are fetched. The encoder's two other outputs
    // time the words, which the app does not use.
    const encoded = nameFetchedOutputs(['last_hidden_state'], await encoder.run(
      { input_features: new Tensor('float32', features.data, [1, features.frames, COHERE_N_MELS]) },
      ['last_hidden_state'],
    ));
    const hiddenStates = encoded.last_hidden_state;

    const auto = language === null;
    const longEnoughToDetect = pcm.length >= COHERE_AUTO_LANGUAGE_MIN_SECONDS * COHERE_SAMPLE_RATE;
    const promptLanguage = auto && !longEnoughToDetect ? this.heardLanguage : language;
    const prompt = tokenizer.promptIds(promptLanguage, mode);
    // Auto on a long clip: the prompt goes in without its last token first, so
    // the decoder's next-token scores at that position say which language it
    // hears; then `<|unklang|>` follows as its own step. Otherwise the whole
    // prompt is one step.
    const detectHere = auto && longEnoughToDetect;
    let inputIds = detectHere ? prompt.slice(0, -1) : prompt;
    let pendingPromptToken: number | null = detectHere ? prompt[prompt.length - 1] : null;

    const caches = this.emptyCaches();
    // After the first step only the scores and the self-attention cache are
    // asked for. The graph also returns the cross-attention cache on every
    // step, unchanged, and copying it out each time is 12 MB a token for Nano
    // on a 30 s clip (24 MB for the 2B model): over a gigabyte of garbage per
    // clip, measured as a 1.5 GB peak before this. See nameFetchedOutputs for
    // why the result of such a run is not read by its keys directly.
    const laterFetches = ['logits'];
    for (let l = 0; l < decoderConfig.layers; l++) laterFetches.push(`present.${l}.decoder.key`, `present.${l}.decoder.value`);
    const maxNewTokens = cohereMaxNewTokens(pcm.length, prompt.length);
    const out: number[] = [];
    let detectedLanguage: CohereTranscribeLanguage | null = null;
    let firstStep = true;
    while (out.length < maxNewTokens) {
      const feeds = {
        input_ids: new Tensor('int64', BigInt64Array.from(inputIds, (id) => BigInt(id)), [1, inputIds.length]),
        encoder_hidden_states: hiddenStates,
        ...caches,
      };
      const result = firstStep ? await decoder.run(feeds) : nameFetchedOutputs(laterFetches, await decoder.run(feeds, laterFetches));
      const logits = result.logits;
      const vocab = logits.dims[2];
      const data = logits.data as Float32Array;
      const base = (logits.dims[1] - 1) * vocab;
      for (let l = 0; l < decoderConfig.layers; l++) {
        for (const kv of ['key', 'value']) {
          caches[`past_key_values.${l}.decoder.${kv}`] = result[`present.${l}.decoder.${kv}`];
          if (firstStep) caches[`past_key_values.${l}.encoder.${kv}`] = result[`present.${l}.encoder.${kv}`];
        }
      }
      firstStep = false;

      if (pendingPromptToken !== null) {
        let best: CohereTranscribeLanguage | null = null;
        let bestLogit = -Infinity;
        for (const { language: candidate, id } of this.languageTokenIds) {
          if (data[base + id] > bestLogit) {
            bestLogit = data[base + id];
            best = candidate;
          }
        }
        detectedLanguage = best;
        inputIds = [pendingPromptToken];
        pendingPromptToken = null;
        continue;
      }

      let next = 0;
      let nextLogit = -Infinity;
      for (let i = 0; i < vocab; i++) {
        const v = data[base + i];
        if (v > nextLogit) {
          nextLogit = v;
          next = i;
        }
      }
      if (next === tokenizer.eosId) break;
      out.push(next);
      inputIds = [next];
    }
    return { ids: out, detectedLanguage };
  }
}
