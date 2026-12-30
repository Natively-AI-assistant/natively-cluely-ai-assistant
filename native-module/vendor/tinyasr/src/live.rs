//! NATIVELY PATCH (NATIVELY.md): this file is not in the original. The live session's streaming pass by itself,
//! without its re-decodes, for a caller that shows text while someone speaks and reads the finished segment again.

use alloc::string::String;
use alloc::vec::Vec;

use crate::model::{Stream, Token};
use crate::text::{units, words};
use crate::Models;

/// Text of one growing piece of audio. Each sample is read once, so the cost follows the new audio and not the length.
pub struct Live<'m> {
    m: &'m Models,
    lang: usize,
    stream: Stream<'m>,
    tokens: Vec<Token>,
}

impl Models {
    /// None for a Zapformer recognizer: its streaming pass reads its whole window again for every chunk and gets most
    /// words wrong (measured 2026-12-30). An unknown language is an error, as in [`crate::Transcription::new`].
    pub fn live(&self, lang: &str) -> Result<Option<Live<'_>>, String> {
        let lang = self.one_lang(lang)?;
        if self.asr.zap.is_some() {
            return Ok(None);
        }
        Ok(Some(Live { m: self, lang, stream: self.asr.stream(lang), tokens: Vec::new() }))
    }
}

impl Live<'_> {
    /// Reads the next 16 kHz mono samples. Text follows about 0.13 s behind, in steps of 0.32 s.
    pub fn push(&mut self, pcm: &[f32]) {
        let stream = &mut self.stream;
        let new = self.m.with_threads(|| stream.accept(pcm));
        self.tokens.extend(new);
    }

    /// All words so far, each with whether it is written without a space before it. Only the last one can still grow.
    pub fn words(&self) -> Vec<(String, bool)> {
        let ws = words(&self.m.asr.pieces, &self.tokens, 0.0);
        units(ws, self.m.asr.langs[self.lang].units).into_iter().map(|w| (w.w, w.join)).collect()
    }
}
