# cpal 0.15.3, patched for Natively

This is the crates.io release of cpal 0.15.3 with two changes, applied through
`[patch.crates-io]` in `native-module/Cargo.toml`.

**1. What:** `src/host/coreaudio/macos/mod.rs`, `add_disconnect_listener`: the
disconnect listener now holds a weak reference to the stream instead of a
strong one (marked `NATIVELY PATCH`). This is the change cpal 0.16.0 shipped
as "CoreAudio: Fix callback being called after dropping the stream".

**Why:** the listener is stored inside the stream it pointed to, so every
stream on a chosen (non-default) macOS input device was a reference cycle and
never freed: its AudioUnit, its input callback with the ring buffer, and the
listener, which stayed registered on the device. The microphone is reopened
on every start, so each start and stop leaked one.

**2. What (2026-12-29):** in the same file, `supported_configs` and `default_config`
read the buffer size range from the device (`device_buffer_frame_size_range`) and
no longer make an input AudioUnit for it.

**Why:** making an input unit asks macOS for the microphone, on the calling
thread. With the permission still undecided, the app's list of microphones (the
first opening of Settings) stood still until the user had answered: 8 to 177 s
in four reports. The answers are the same for every device, and the list takes
1 ms instead of 99 ms. Keep this when moving to a newer cpal: check that listing
devices makes no AudioUnit there.

**Windows** code is untouched. cpal 0.16.0 also fixes a small WASAPI leak in
`is_format_supported`; it is not ported here because it cannot be compiled
on macOS.

**Remove this folder** when moving to cpal 0.16 or later (which needs both
platforms tested), together with the `[patch.crates-io]` entry.
