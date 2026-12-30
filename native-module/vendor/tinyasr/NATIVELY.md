# TinyASR, for Natively

`src/` and `LICENSE` are from https://github.com/dkaraush/tinyasr at commit
`c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (2026-12-30), with one change (below).
Apache-2.0. No dependencies. The language packs are not here; the app downloads them
(`electron/audio/whisper/tinyasr/packs.ts`).

**Why a copy:** the repository holds the models too, about 1.3 GB, which every
clean build would fetch as a git dependency. The `tinyasr` 0.1.0 on crates.io
is an older GPL-3.0 release: do not use it.

**The change** (`src/file.rs`, marked `NATIVELY PATCH`): `skip_end_of_turn()`. A
transcription asks a small head of the model, at every pause of 0.24 s and when
the audio stops inside a sentence, whether the speaker has finished. Each
question is an encoder pass over the audio so far, often thrown away. The app
cuts speech at pauses itself, so it asks for nothing. Measured on segments cut
by the app's own rules, 45 languages (2026-12-30): 40% less CPU for finals and
about 46% less for interim passes, words wrong 10.93 -> 10.98% with the macOS
cuts and 9.70 -> 9.72% with the Windows ones, punctuation the same.

**To update:** replace `src/` and `LICENSE` from a newer commit, make the change
again, write that commit here, and run the TinyASR tests with `NATIVELY_TINYASR_MODELS_DIR` set.
