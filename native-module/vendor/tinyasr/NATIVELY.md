# TinyASR, for Natively

`src/` and `LICENSE` are unmodified from https://github.com/dkaraush/tinyasr at
commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (2026-12-30). Apache-2.0. No
dependencies. The language packs are not here; the app downloads them
(`electron/audio/whisper/tinyasr/packs.ts`).

**Why a copy:** the repository holds the models too, about 1.3 GB, which every
clean build would fetch as a git dependency. The `tinyasr` 0.1.0 on crates.io
is an older GPL-3.0 release: do not use it.

**To update:** replace `src/` and `LICENSE` from a newer commit, write that
commit here, and run the TinyASR tests with `NATIVELY_TINYASR_MODELS_DIR` set.
