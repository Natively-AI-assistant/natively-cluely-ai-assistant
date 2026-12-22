# cpal 0.15.3, patched for Natively

This is the crates.io release of cpal 0.15.3 with one change, applied through
`[patch.crates-io]` in `native-module/Cargo.toml`.

**What:** `src/host/coreaudio/macos/mod.rs`, `add_disconnect_listener`: the
disconnect listener now holds a weak reference to the stream instead of a
strong one (marked `NATIVELY PATCH`). This is the change cpal 0.16.0 shipped
as "CoreAudio: Fix callback being called after dropping the stream".

**Why:** the listener is stored inside the stream it pointed to, so every
stream on a chosen (non-default) macOS input device was a reference cycle and
never freed: its AudioUnit, its input callback with the ring buffer, and the
listener, which stayed registered on the device. The microphone is reopened
on every start, so each start and stop leaked one.

**Windows** code is untouched. cpal 0.16.0 also fixes a small WASAPI leak in
`is_format_supported`; it is not ported here because it cannot be compiled
on macOS.

**Remove this folder** when moving to cpal 0.16 or later (which needs both
platforms tested), together with the `[patch.crates-io]` entry.
