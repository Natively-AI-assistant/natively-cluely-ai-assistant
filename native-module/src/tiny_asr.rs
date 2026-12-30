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

use napi::bindgen_prelude::*;
use tinyasr::{lid, Models, Transcription};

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

#[napi]
pub struct TinyAsrModel {
    models: Models,
    vad_path: String,
    language_id: Option<lid::Model>,
}

#[napi]
impl TinyAsrModel {
    /// Loads a pack from its unpacked files. The file is read one tensor at a
    /// time, so it is never in memory as a whole beside the loaded model.
    #[napi(constructor, catch_unwind)]
    pub fn new(model_path: String, vad_path: String) -> Result<Self> {
        let models = Models::load_file(&model_path, &vad_path).map_err(invalid)?;
        Ok(Self { models, vad_path, language_id: None })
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
}
