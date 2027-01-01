# TinyASR, for Natively

`src/` and `LICENSE` are from https://github.com/dkaraush/tinyasr at commit
`c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (2026-12-30), with two changes (below).
Apache-2.0. No dependencies. The language packs are not here; the app downloads them
(`electron/audio/whisper/tinyasr/packs.ts`).

**Why a copy:** the repository holds the models too, about 1.3 GB, which every
clean build would fetch as a git dependency. The `tinyasr` 0.1.0 on crates.io
is an older GPL-3.0 release: do not use it.

Both changes are marked `NATIVELY PATCH`.

**1. `skip_end_of_turn()`** (`src/file.rs`). A
transcription asks a small head of the model, at every pause of 0.24 s and when
the audio stops inside a sentence, whether the speaker has finished. Each
question is an encoder pass over the audio so far, often thrown away. The app
cuts speech at pauses itself, so it asks for nothing. Measured on segments cut
by the app's own rules, 45 languages (2026-12-30): 40% less CPU for finals and
about 46% less for interim passes, words wrong 10.93 -> 10.98% with the macOS
cuts and 9.70 -> 9.72% with the Windows ones, punctuation the same.

**2. `Models::live()`** (`src/live.rs`, a new file, declared in `src/lib.rs`; the
field `zap` in `src/model.rs` is made visible to it). The library's live session
runs a streaming pass and re-reads the open sentence every 0.32 s. This is the
streaming pass alone, for live text; the app reads a finished segment again
itself. At the speed of an 11th-generation i5 (2026-12-30, 19 languages) it
takes 3% of a core while someone speaks, against 12% for re-reading, with as many
words right. The packs with a Zapformer network cannot stream (76% of the words
wrong), so for them it returns nothing.

**To update:** replace `src/` and `LICENSE` from a newer commit, make the changes
again, write that commit here, and run the TinyASR tests with `NATIVELY_TINYASR_MODELS_DIR` set.
