//! TinyASR: on-device speech recognition with small language packs
//! (vendor/tinyasr). One object holds one loaded pack; the speech worker
//! (electron/audio/whisper/tinyasr/tinyAsrEngine.ts) owns it.
//!
//! Every call runs on the calling thread and blocks it until it is done, so
//! this is for that worker, never for the main process. It uses one thread and
//! no GPU. The code is the same on macOS and Windows: files, memory and
//! arithmetic only, with the CPU's features looked up when it runs.
//!
//! `catch_unwind`: a panic becomes a JavaScript error instead of ending the
//! process.

use std::collections::HashMap;
use std::sync::Arc;

use napi::bindgen_prelude::*;
use tinyasr::{lid, Live, Models, Transcription};

#[napi(object)]
pub struct TinyAsrWord {
    pub text: String,
    /// Written without a space before it (Chinese, Japanese, Thai).
    pub join: bool,
}

#[napi(object)]
pub struct TinyAsrLanguage {
    pub language: String,
    pub probability: f64,
}

// "invalid model" is what electron/audio/whisper/loadFailure.ts reads as damaged files.
fn invalid(what: &str) -> Error {
    Error::from_reason(format!("invalid model: {what}"))
}

const NOTHING_READ: u64 = 0xcbf2_9ce4_8422_2325;

/// The live text of one channel's open segment.
struct LiveSegment {
    pass: Live<'static>,
    language: String,
    /// How many samples `pass` has read, and what they were.
    read: usize,
    print: u64,
}

/// Tells one stretch of audio from another (FNV-1a over the samples). `before`
/// is the print of what came before `audio`.
fn fingerprint(before: u64, audio: &[f32]) -> u64 {
    audio.iter().fold(before, |h, x| (h ^ u64::from(x.to_bits())).wrapping_mul(0x100_0000_01b3))
}

#[napi]
pub struct TinyAsrModel {
    // Borrows `models`, so it is declared, and dropped, before it.
    live: HashMap<String, LiveSegment>,
    models: Arc<Models>,
    vad_path: String,
    language_id: Option<lid::Model>,
}

#[napi]
impl TinyAsrModel {
    /// Loads a pack from its unpacked files. The file is read one tensor at a
    /// time, so it is never in memory as a whole beside the loaded model.
    #[napi(constructor, catch_unwind)]
    pub fn new(model_path: String, vad_path: String) -> Result<Self> {
        let models = Arc::new(Models::load_file(&model_path, &vad_path).map_err(invalid)?);
        Ok(Self { live: HashMap::new(), models, vad_path, language_id: None })
    }

    /// Loads the language identifier, which only Auto Detect needs.
    #[napi(catch_unwind)]
    pub fn load_language_id(&mut self, path: String) -> Result<()> {
        let mut model = lid::Model::from_file(&path).map_err(invalid)?;
        let vad = std::fs::read(&self.vad_path).map_err(|_| invalid("vad file: cannot read"))?;
        model.set_vad(&vad).map_err(invalid)?;
        self.language_id = Some(model);
        Ok(())
    }

    /// The most likely of `candidates` in 16 kHz mono audio. Null when there is
    /// no speech in it, or before `loadLanguageId`.
    #[napi(catch_unwind)]
    pub fn detect_language(&self, audio: Float32Array, candidates: Vec<String>) -> Option<TinyAsrLanguage> {
        let candidates: Vec<&str> = candidates.iter().map(String::as_str).collect();
        let (language, probability) = self.language_id.as_ref()?.detect(&audio, &candidates)?;
        Some(TinyAsrLanguage { language, probability: f64::from(probability) })
    }

    /// The words of 16 kHz mono audio, in one language of the pack. `beam` 1 is
    /// greedy, the cheapest.
    #[napi(catch_unwind)]
    pub fn transcribe(&self, audio: Float32Array, language: String, beam: u32) -> Result<Vec<TinyAsrWord>> {
        let mut pass = Transcription::new(&self.models, &language, beam as usize).map_err(Error::from_reason)?;
        // The app has already cut the speech at its pauses (vadProcessor.ts), so
        // asking at each one whether the speaker has finished is wasted passes.
        pass.skip_end_of_turn();
        pass.push(&audio);
        pass.finish();
        Ok(pass.flatten().map(|w| TinyAsrWord { text: w.text, join: w.join }).collect())
    }

    /// The words so far of a channel's open segment, for live text. `audio` is
    /// the segment from sample `from` on, and no sample is read twice. From 0 it
    /// is the whole segment, and one that does not begin with what was read
    /// before is a new one. Null when there is nothing to go on from: the pass
    /// for this language has not read exactly `from` samples, or, from 0, the
    /// pack has no streaming pass worth using and `transcribe` is the way.
    #[napi(catch_unwind)]
    pub fn transcribe_live(&mut self, channel: String, audio: Float32Array, from: u32, language: String) -> Result<Option<Vec<TinyAsrWord>>> {
        let from = from as usize;
        // Out of the map while it runs: after a panic it is gone, not half-read.
        let known = self.live.remove(&channel).filter(|s| {
            s.language == language
                && if from > 0 {
                    s.read == from
                } else {
                    s.read <= audio.len() && s.print == fingerprint(NOTHING_READ, &audio[..s.read])
                }
        });
        let mut segment = match known {
            Some(segment) => segment,
            None if from > 0 => return Ok(None),
            None => {
                // SAFETY: the models are on the heap behind an Arc that this
                // object never replaces or hands out, and `live` is dropped
                // before it, so they outlive every pass kept here.
                let models: &'static Models = unsafe { &*Arc::as_ptr(&self.models) };
                let Some(pass) = models.live(&language).map_err(Error::from_reason)? else {
                    return Ok(None);
                };
                LiveSegment { pass, language, read: 0, print: NOTHING_READ }
            }
        };
        let new = &audio[segment.read - from..];
        segment.pass.push(new);
        segment.read += new.len();
        segment.print = fingerprint(segment.print, new);
        let words = segment.pass.words().into_iter().map(|(text, join)| TinyAsrWord { text, join }).collect();
        self.live.insert(channel, segment);
        Ok(Some(words))
    }

    /// Forgets a channel's live segment: it is finished, or the channel stopped.
    #[napi(catch_unwind)]
    pub fn end_live(&mut self, channel: String) {
        self.live.remove(&channel);
    }
}
