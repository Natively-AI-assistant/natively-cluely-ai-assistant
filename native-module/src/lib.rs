#![deny(clippy::all)]

#[macro_use]
extern crate napi_derive;

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use capture_thread::{CaptureThread, JoinOutcome, SlotState};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use ringbuf::traits::Consumer;

pub mod audio_config;
pub mod capture_log;
mod capture_thread;
pub mod channel_state;
mod fault_injection;
pub mod license;
pub mod microphone;
pub mod resampler;
pub mod silence_suppression;
pub mod speaker;

#[cfg(target_os = "macos")]
pub mod stealth_window;

// CFString → String that never panics (core-foundation's to_string() asserts on
// a lone UTF-16 surrogate, and a panic in a napi call aborts the app).
#[cfg(target_os = "macos")]
mod cf_text;

// Undetectable mode: keeps file pickers, message boxes, tooltips and popups
// (every non-BrowserWindow window of the process) out of screen capture.
// macOS and Windows implementations live side by side in the module.
pub mod capture_exclusion;

// Undetectable mode: whether the screen is mirrored to a projector or another
// display (a mirror is not a capture, so the app hides its windows instead).
// macOS and Windows implementations live side by side in the module.
pub mod display_mirror;

// Meeting detection: which processes hold a microphone, and the visible windows
// (owner + title). macOS and Windows implementations side by side.
pub mod meeting_signals;

// The active-window screenshot: the on-screen app windows, front to back, with
// their bounds. macOS and Windows implementations side by side; the Windows
// window rules are pure (front_window_rules) so they are tested on any OS.
pub mod front_windows;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod front_window_rules;

// Where the main thread stands while it does not answer: the freeze report's
// places. macOS and Windows implementations side by side.
pub mod main_stack;

// A screenshot's picture on Windows, without stopping the app for a second.
// Null everywhere else, with the same export.
pub mod screen_grab;

// Who speaks in a desktop call: the meeting app's (Zoom, Teams) accessibility
// tree, flattened for the JS solvers. macOS AX and Windows UI Automation side
// by side; read on a worker thread.
pub mod call_tree;

// TinyASR local speech recognition: the same code on macOS and Windows.
pub mod tiny_asr;

// Apple Calendar for Natively's calendar sources: EventKit's permission and the
// events of every calendar the Calendar app shows, read on a worker thread.
// macOS only; every other OS answers "unsupported" / null with the same exports.
pub mod calendar_events;

#[cfg(target_os = "macos")]
pub mod keyboard_tap;

// Windows counterpart of keyboard_tap (macOS CGEventTap): a WH_KEYBOARD_LL
// low-level hook exposing the IDENTICAL napi surface (StealthKeyboardTap +
// is_accessibility_granted), so StealthKeyboardManager and the renderer's
// stealth-key-captured contract are cross-platform. Lets the user type into
// the overlay without the window taking OS focus (no meeting-app blur).
// Pure (winapi-free) app-hotkey chord matching used by the Windows hook to
// swallow + self-dispatch the app's own shortcuts. Declared unconditionally so
// it compiles and unit-tests on every platform (cargo test on macOS), even
// though only keyboard_hook_windows uses it.
pub mod app_chord;

// Paste / select all / copy / cut inside the overlay's text box while stealth
// typing is engaged (both hooks). Pure, so it unit-tests on every platform.
pub mod edit_shortcut;

#[cfg(target_os = "windows")]
pub mod keyboard_hook_windows;

// Windows: a no-activate window's clicks are delivered, not eaten (MA_NOACTIVATE).
#[cfg(target_os = "windows")]
pub mod no_activate_window;

use crate::audio_config::{CHUNK_BATCH_COUNT, CHUNK_BATCH_TIMEOUT_MS, DSP_POLL_MS};
use crate::resampler::Resampler;
use crate::silence_suppression::{FrameAction, SilenceSuppressionConfig, SilenceSuppressor, SpeechEdge};
use std::time::Instant;

/// Canonical pipeline sample rate. All STT providers receive audio at this rate,
/// produced once (with proper anti-aliasing) by the rubato resampler in the DSP
/// loop — instead of each provider re-deriving it via crude decimation. Google
/// STT best practices recommend capturing at >=16kHz; speech energy is sub-8kHz
/// so 16kHz (8kHz Nyquist) is the correct universal floor for streaming STT.
const CANONICAL_STT_RATE: u32 = 16000;

// ============================================================================
// HELPERS — i16 slice → zero-copy LE bytes
// ============================================================================

/// Convert an i16 slice to little-endian bytes.
///
/// All targets supported by Natively (macOS x64/arm64, Windows x64, Linux x64)
/// are little-endian, so `i16` in memory IS the little-endian byte
/// representation. `bytemuck::cast_slice` produces a `&[u8]` view of the same
/// memory in O(1) with no per-sample work; we then `to_vec` once into the
/// owned buffer napi requires for `Buffer::from(Vec<u8>)`.
///
/// Replaces the previous per-sample `extend_from_slice(&s.to_le_bytes())` loop,
/// which did 960 sequential 2-byte appends per 20ms chunk × 50 chunks/sec.
#[inline]
fn i16_slice_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    bytemuck::cast_slice::<i16, u8>(samples).to_vec()
}

/// Coalesces up to `CHUNK_BATCH_COUNT` Send/SendSilence DSP frames into a
/// single tsfn (V8 boundary) call. Each tsfn invocation traverses the napi
/// scheduler, allocates a JS Buffer wrapper, and dispatches an event-loop
/// task — non-trivial overhead per ~1.9 KB chunk. Coalescing 3 frames cuts
/// boundary crossings 3× while keeping latency below STT framing thresholds
/// (Google / Soniox / Deepgram all accept 60–100 ms framing).
///
/// Flush triggers:
///   - `frames` == CHUNK_BATCH_COUNT (capacity reached), or
///   - `(now - first_push_at) > CHUNK_BATCH_TIMEOUT_MS` (timeout for trailing
///     speech in light traffic), or
///   - explicit `flush()` (DSP loop exit).
struct BatchEmitter {
    buffer: Vec<u8>,
    frames: usize,
    first_push_at: Option<Instant>,
}
impl BatchEmitter {
    fn new(estimated_chunk_bytes: usize) -> Self {
        Self {
            buffer: Vec::with_capacity(estimated_chunk_bytes * CHUNK_BATCH_COUNT),
            frames: 0,
            first_push_at: None,
        }
    }
    fn push(&mut self, bytes: &[u8], tsfn: &ThreadsafeFunction<Buffer>) {
        if self.first_push_at.is_none() {
            self.first_push_at = Some(Instant::now());
        }
        self.buffer.extend_from_slice(bytes);
        self.frames += 1;
        if self.frames >= CHUNK_BATCH_COUNT {
            self.flush(tsfn);
        }
    }
    fn maybe_flush_timeout(&mut self, tsfn: &ThreadsafeFunction<Buffer>) {
        if let Some(t) = self.first_push_at {
            if t.elapsed().as_millis() >= CHUNK_BATCH_TIMEOUT_MS {
                self.flush(tsfn);
            }
        }
    }
    fn flush(&mut self, tsfn: &ThreadsafeFunction<Buffer>) {
        if self.buffer.is_empty() {
            self.first_push_at = None;
            self.frames = 0;
            return;
        }
        // Move buffer's contents out into a fresh Vec for the napi Buffer.
        // Keep the original allocation for the next batch.
        let take = std::mem::take(&mut self.buffer);
        self.buffer.reserve(take.capacity());
        tsfn.call(
            Ok(Buffer::from(take)),
            ThreadsafeFunctionCallMode::NonBlocking,
        );
        self.frames = 0;
        self.first_push_at = None;
    }
}

// ============================================================================
// SYSTEM AUDIO CAPTURE (CoreAudio Tap / ScreenCaptureKit on macOS)
// ============================================================================

/// One joint-state transition from the dual-channel tracker
/// (`channel_state.rs`), delivered to JS through the optional third `start()`
/// callback of both captures. `atMs` is epoch ms (Date.now() timeline).
#[napi(object)]
pub struct SpeechEdgeEvent {
    /// "interviewer" | "user"
    pub channel: String,
    pub speaking: bool,
    /// "neither" | "interviewer_speaking" | "user_speaking" | "both"
    pub joint: String,
    pub at_ms: f64,
    /// ms since the OTHER channel's last edge; -1 when it has none yet.
    pub ms_since_other_edge: f64,
    /// false on Windows (mic is RMS-only, PR #497): user edges are weak evidence.
    pub user_edges_vad_backed: bool,
}

fn speech_edge_event(t: channel_state::ChannelTransition) -> SpeechEdgeEvent {
    SpeechEdgeEvent {
        channel: t.channel.as_str().to_string(),
        speaking: t.speaking,
        joint: t.joint.as_str().to_string(),
        at_ms: t.at_ms as f64,
        ms_since_other_edge: if t.ms_since_other_edge == u64::MAX { -1.0 } else { t.ms_since_other_edge as f64 },
        user_edges_vad_backed: t.user_edges_vad_backed,
    }
}

/// Fold a per-channel edge into the shared tracker and notify JS if the joint
/// state changed. Lock scope is the update only; the tsfn call is NonBlocking.
fn report_speech_edge(
    channel: channel_state::Channel,
    speaking: bool,
    tsfn: &Option<ThreadsafeFunction<SpeechEdgeEvent>>,
) {
    let Some(tsfn) = tsfn else { return };
    let now = channel_state::epoch_ms();
    let transition = match channel_state::global().lock() {
        Ok(mut tracker) => tracker.on_edge(channel, speaking, now),
        Err(poisoned) => poisoned.into_inner().on_edge(channel, speaking, now),
    };
    if let Some(t) = transition {
        tsfn.call(Ok(speech_edge_event(t)), ThreadsafeFunctionCallMode::NonBlocking);
    }
}

/// A system-audio device id whose init failure must not be retried on the default
/// device (see lib.rs start). Only macOS issues one ("sck-strict"); Windows never does.
fn is_strict_device(device_id: Option<&str>) -> bool {
    device_id == Some("sck-strict")
}

/// How long stop() waits for a run that is already capturing to drop its
/// stream (SpeakerStream's own stop wait is 2 s). A run still setting up is
/// not waited for at all: it reads its stop flag when set-up ends and goes.
const STOP_JOIN_LIMIT: Duration = Duration::from_millis(3000);

#[napi]
pub struct SystemAudioCapture {
    /// The current run's stop flag. Each start() makes a new one, so a run
    /// stop() let go during set-up cannot be revived by the next start().
    stop_signal: Arc<AtomicBool>,
    /// Raised by the current run once set-up is done and it is capturing.
    capturing: Arc<AtomicBool>,
    capture_thread: CaptureThread,
    /// Shared atomic EMITTED sample rate — the rate of the PCM actually handed to
    /// JS/STT. Equals CANONICAL_STT_RATE (16000) when the resampler is active,
    /// or the native rate if resampler init failed (passthrough). Updated by the
    /// background thread once the device + resampler are initialized.
    sample_rate: Arc<AtomicU32>,
    /// Shared atomic NATIVE hardware rate (e.g. 48000). Kept for diagnostics and
    /// HFP/Bluetooth-degradation detection — distinct from the emitted rate above.
    native_sample_rate: Arc<AtomicU32>,
    device_id: Option<String>,
    /// Which backend the background thread actually ended up on ("sck",
    /// "coreaudio", "wasapi"); empty until init completes. main.ts compares
    /// it with the requested backend to notice a silent fallback.
    active_backend: Arc<Mutex<String>>,
    /// macOS: the one output device the running tap hears; empty when it hears
    /// every device, before init completes, and on other platforms.
    bound_output: Arc<Mutex<String>>,
    /// "sys#<n>" — tells instances apart in the capture log (the app builds a
    /// fresh one per meeting and per recovery).
    log_id: String,
    /// start() calls on this instance; each run's lines carry its number.
    runs: u32,
}

static NEXT_SYSTEM_CAPTURE_ID: AtomicU32 = AtomicU32::new(1);

#[napi]
impl SystemAudioCapture {
    #[napi(constructor)]
    pub fn new(device_id: Option<String>) -> napi::Result<Self> {
        let log_id = format!("sys#{}", NEXT_SYSTEM_CAPTURE_ID.fetch_add(1, Ordering::Relaxed));
        capture_log::record(format!("[SystemAudioCapture] {} created (device: {:?})", log_id, device_id));
        if let Some(faults) = fault_injection::describe() {
            capture_log::record(format!("[SystemAudioCapture] {} {}", log_id, faults));
        }

        Ok(SystemAudioCapture {
            stop_signal: Arc::new(AtomicBool::new(false)),
            capturing: Arc::new(AtomicBool::new(false)),
            capture_thread: CaptureThread::new(),
            // Emitted rate is the canonical STT rate by default (resampler active).
            sample_rate: Arc::new(AtomicU32::new(CANONICAL_STT_RATE)),
            // Native default 48kHz (standard macOS CoreAudio rate) until the
            // background thread reports the real hardware rate.
            native_sample_rate: Arc::new(AtomicU32::new(48000)),
            device_id,
            active_backend: Arc::new(Mutex::new(String::new())),
            bound_output: Arc::new(Mutex::new(String::new())),
            log_id,
            runs: 0,
        })
    }

    /// "sck" | "coreaudio" | "wasapi", or "" until the background init finished.
    #[napi]
    pub fn get_active_backend(&self) -> String {
        match self.active_backend.lock() {
            Ok(s) => s.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// macOS: the UID of the one output device this capture hears. Empty when it
    /// hears every device (ScreenCaptureKit, the global tap, a Multi-Output
    /// Device), until the background init finished, and on Windows.
    #[napi]
    pub fn get_bound_output_id(&self) -> String {
        match self.bound_output.lock() {
            Ok(s) => s.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// EMITTED sample rate — the rate of the PCM handed to STT (16000 when the
    /// resampler is active). This is what callers must declare to STT providers.
    #[napi]
    pub fn get_sample_rate(&self) -> u32 {
        self.sample_rate.load(Ordering::Acquire)
    }

    /// NATIVE hardware sample rate (e.g. 48000) — for diagnostics and
    /// HFP/Bluetooth-degradation detection only. NOT the rate of emitted bytes.
    #[napi]
    pub fn get_native_sample_rate(&self) -> u32 {
        self.native_sample_rate.load(Ordering::Acquire)
    }

    #[napi]
    pub fn start(
        &mut self,
        callback: ThreadsafeFunction<Buffer>,
        on_speech_ended: Option<ThreadsafeFunction<bool>>,
        on_speech_edge: Option<ThreadsafeFunction<SpeechEdgeEvent>>,
    ) -> napi::Result<()> {
        // Guard against double-start — prevents spawning concurrent threads.
        // A thread that already ended (failed init, stream stopped by the
        // system) is joined here and does not block a restart.
        match self.capture_thread.check() {
            SlotState::Running => {
                capture_log::record(format!(
                    "[SystemAudioCapture] {} start refused: run {} is still capturing",
                    self.log_id, self.runs
                ));
                return Err(napi::Error::from_reason("Capture already running"));
            }
            SlotState::Reaped { join } => capture_log::record(format!(
                "[SystemAudioCapture] {} run {} had ended on its own; joined in {} ms before restarting",
                self.log_id,
                self.runs,
                join.as_millis()
            )),
            SlotState::Idle => {}
        }
        self.runs += 1;
        let tag = format!("{} run {}", self.log_id, self.runs);
        capture_log::record(format!(
            "[SystemAudioCapture] {}: starting (device: {:?})",
            tag, self.device_id
        ));

        let tsfn = callback;
        let speech_ended_tsfn = on_speech_ended;
        let speech_edge_tsfn = on_speech_edge;
        // A (re)start means this channel is silent until proven otherwise.
        report_speech_edge(channel_state::Channel::Interviewer, false, &speech_edge_tsfn);

        // Everything this run writes is its own (2026-12-22): a run that stop()
        // let go during set-up may still be finishing it when this one starts,
        // and must neither be revived by a reset flag nor publish its rate or
        // backend over this run's.
        self.stop_signal = Arc::new(AtomicBool::new(false));
        self.capturing = Arc::new(AtomicBool::new(false));
        self.sample_rate = Arc::new(AtomicU32::new(CANONICAL_STT_RATE));
        self.native_sample_rate = Arc::new(AtomicU32::new(48000));
        self.active_backend = Arc::new(Mutex::new(String::new()));
        self.bound_output = Arc::new(Mutex::new(String::new()));
        let stop_signal = self.stop_signal.clone();
        let capturing = self.capturing.clone();
        let sample_rate_shared = self.sample_rate.clone();
        let native_rate_shared = self.native_sample_rate.clone();
        let active_backend_shared = self.active_backend.clone();
        #[cfg(target_os = "macos")]
        let bound_output_shared = self.bound_output.clone();
        let device_id = self.device_id.clone();

        // ALL init + DSP runs in background thread — start() returns INSTANTLY
        self.capture_thread.spawn(move |ending| {
            microphone::wait_until_open(&stop_signal);
            if stopped_during_setup(&stop_signal, &tag, "opening the device") {
                return;
            }
            let run_started = Instant::now();
            // Dev builds with the fault-injection feature only: fail this
            // run's init the way a busy or missing output does. cfg'd out of
            // the statements, not left to the optimiser, so shipped binaries
            // carry none of it.
            #[cfg(feature = "fault-injection")]
            let inject_init_failure = fault_injection::take_init_failure();
            let open = |id: Option<String>| {
                #[cfg(feature = "fault-injection")]
                if inject_init_failure {
                    return Err(anyhow::anyhow!("injected init failure (fault-injection)"));
                }
                speaker::SpeakerInput::new(id)
            };
            // 1. SpeakerInput Init (takes 5-7 seconds — runs OFF main thread)
            capture_log::record(format!("[SystemAudioCapture] {}: background init starting", tag));
            let input = match open(device_id.clone()) {
                Ok(i) => i,
                Err(e) => {
                    // "sck-strict" (macOS) is the app's fallback after a crash in a
                    // Core Audio tap start; the default device is that tap, so a
                    // retry there could crash again. Its failure is final.
                    let retry_default = !is_strict_device(device_id.as_deref());
                    capture_log::record(format!(
                        "[SystemAudioCapture] {}: init on requested device failed after {} ms: {}. {}",
                        tag,
                        run_started.elapsed().as_millis(),
                        e,
                        if retry_default { "Trying default..." } else { "Strict device: no retry on the default." }
                    ));
                    // No retry for a run that was stopped meanwhile.
                    let retried = if retry_default && !stop_signal.load(Ordering::SeqCst) { open(None) } else { Err(e) };
                    match retried {
                        Ok(i) => i,
                        Err(e2) => {
                            if stopped_during_setup(&stop_signal, &tag, "a failed set-up") {
                                return;
                            }
                            let msg = format!(
                                "[SystemAudioCapture] FATAL: All init attempts failed: {}",
                                e2
                            );
                            eprintln!("{}", msg);
                            capture_log::record(format!(
                                "[SystemAudioCapture] {}: ended, default device init failed too after {} ms",
                                tag,
                                run_started.elapsed().as_millis()
                            ));
                            ending.set();
                            // Notify JS so it can emit 'error' and reset isRecording
                            tsfn.call(
                                Err(napi::Error::from_reason(msg)),
                                ThreadsafeFunctionCallMode::NonBlocking,
                            );
                            return;
                        }
                    }
                }
            };

            if stopped_during_setup(&stop_signal, &tag, "opening the stream") {
                return;
            }
            let mut stream = match input.stream() {
                Ok(s) => s,
                Err(e) => {
                    if stopped_during_setup(&stop_signal, &tag, "a failed stream()") {
                        return;
                    }
                    let msg = format!(
                        "[SystemAudioCapture] FATAL: stream() failed: {}",
                        e
                    );
                    eprintln!("{}", msg);
                    capture_log::record(format!("[SystemAudioCapture] {}: ended, stream() failed: {}", tag, e));
                    ending.set();
                    tsfn.call(
                        Err(napi::Error::from_reason(msg)),
                        ThreadsafeFunctionCallMode::NonBlocking,
                    );
                    return;
                }
            };
            if stopped_during_setup(&stop_signal, &tag, "publishing the stream") {
                return; // the stream is dropped here, which stops it
            }
            if let Ok(mut b) = active_backend_shared.lock() {
                *b = stream.backend_name().to_string();
            }
            #[cfg(target_os = "macos")]
            if let Ok(mut b) = bound_output_shared.lock() {
                *b = stream.bound_output().unwrap_or_default().to_string();
            }
            println!("[SystemAudioCapture] Active backend: {}", stream.backend_name());

            let mut consumer = match stream.take_consumer() {
                Some(c) => c,
                None => {
                    let msg = "[SystemAudioCapture] FATAL: Failed to get consumer".to_string();
                    eprintln!("{}", msg);
                    capture_log::record(format!("[SystemAudioCapture] {}: ended, no ring-buffer consumer", tag));
                    ending.set();
                    tsfn.call(
                        Err(napi::Error::from_reason(msg)),
                        ThreadsafeFunctionCallMode::NonBlocking,
                    );
                    return;
                }
            };

            let mut native_rate = stream.sample_rate();
            // Publish the real native hardware rate for diagnostics / HFP detection.
            native_rate_shared.store(native_rate, Ordering::Release);

            // Build the high-quality anti-aliased resampler (native -> 16kHz).
            // If native is already 16kHz, or construction fails, fall back to
            // passthrough at the native rate so the DECLARED rate always matches
            // the bytes (a mismatch is what produced garbled "chipmunk" STT).
            let mut resampler: Option<Resampler> = resampler_for(native_rate).unwrap_or_else(|e| {
                eprintln!("[SystemAudioCapture] Resampler init failed ({}); passthrough at {}Hz", e, native_rate);
                None
            });
            // The emitted rate is 16kHz when resampling, else the native rate.
            let emitted_rate = if resampler.is_some() { CANONICAL_STT_RATE } else { native_rate };
            sample_rate_shared.store(emitted_rate, Ordering::Release);
            println!(
                "[SystemAudioCapture] Background init complete. Native: {}Hz, Emitted: {}Hz. DSP starting.",
                native_rate, emitted_rate
            );
            let capture_started = Instant::now();
            capture_log::record(format!(
                "[SystemAudioCapture] {}: capturing on {} after {} ms (native {} Hz, emitted {} Hz{})",
                tag,
                stream.backend_name(),
                run_started.elapsed().as_millis(),
                native_rate,
                emitted_rate,
                if resampler.is_none() && native_rate != CANONICAL_STT_RATE { ", resampler unavailable" } else { "" }
            ));
            // Dev builds with the fault-injection feature only.
            let mut injected_stop_after = fault_injection::stop_after();
            let mut frames_sent: u64 = 0;

            // 2. DSP loop with silence suppression + WebRTC VAD.
            // Suppressor operates on the EMITTED-rate stream, so its internal VAD
            // decimation is a no-op when emitted_rate == 16000.
            let mut suppressor = SilenceSuppressor::new(SilenceSuppressionConfig {
                native_sample_rate: emitted_rate,
                ..SilenceSuppressionConfig::for_system_audio()
            });

            // 20ms chunks at the EMITTED rate (320 samples at 16kHz).
            let chunk_size = (emitted_rate as usize / 1000) * 20;
            let mut frame_buffer: Vec<i16> = Vec::with_capacity(chunk_size * 4);
            let mut raw_batch: Vec<f32> = Vec::with_capacity(4096);
            // PERF: pre-allocated frame scratch (avoids per-chunk Vec alloc).
            let mut frame_scratch: Vec<i16> = Vec::with_capacity(chunk_size);
            // PERF: coalesce up to CHUNK_BATCH_COUNT frames into one tsfn call.
            // Cuts V8 boundary crossings 3× with no perceptible STT-side latency.
            let mut emitter = BatchEmitter::new(chunk_size * 2);
            let mut rate_checked = Instant::now();
            let mut opened = Instant::now();
            let mut reopen_at: Option<Instant> = None;
            capturing.store(true, Ordering::SeqCst);

            loop {
                if stop_signal.load(Ordering::Relaxed) {
                    break;
                }

                // The platform stopped the stream underneath us (SCK delegate on
                // macOS, WASAPI read failures on Windows; the CoreAudio tap has
                // no stop callback and relies on main.ts's route watcher). A
                // quiet ring buffer is exactly what a silent meeting looks like,
                // so for those backends this is the only signal that tells the
                // two apart. Flush what we have, hand
                // the reason to JS as a capture error (the SystemAudioCapture
                // wrapper emits 'error' → main.ts rebuilds the capture), and
                // end this thread.
                let stop_error = stream.take_stop_error().or_else(|| {
                    let due = injected_stop_after.is_some_and(|after| capture_started.elapsed() >= after);
                    if !due {
                        return None;
                    }
                    // Spent only when it fires; another run may have used it up.
                    injected_stop_after = None;
                    fault_injection::take_stop().then(|| "injected system stop (fault-injection)".to_string())
                });
                if let Some(reason) = stop_error {
                    let msg = format!("[SystemAudioCapture] Capture stream stopped by the system: {}", reason);
                    eprintln!("{}", msg);
                    capture_log::record(format!(
                        "[SystemAudioCapture] {}: ended, stream stopped by the system after {} ms ({} frames sent): {}",
                        tag,
                        capture_started.elapsed().as_millis(),
                        frames_sent,
                        reason
                    ));
                    emitter.flush(&tsfn);
                    ending.set();
                    tsfn.call(
                        Err(napi::Error::from_reason(msg)),
                        ThreadsafeFunctionCallMode::NonBlocking,
                    );
                    break;
                }

                // Drain ALL available samples from ring buffer (lock-free)
                while let Some(sample) = consumer.try_pop() {
                    raw_batch.push(sample);
                }

                // Resample (anti-aliased) to 16kHz then convert to i16, OR convert
                // f32 -> i16 directly when passthrough. The resampler already
                // returns 16kHz i16; passthrough scales f32 -> i16 at native rate.
                if !raw_batch.is_empty() {
                    match resampler.as_mut() {
                        Some(r) => match r.resample_to_i16(&raw_batch) {
                            Ok(out) => frame_buffer.extend_from_slice(&out),
                            Err(e) => eprintln!("[SystemAudioCapture] Resample error: {}", e),
                        },
                        None => {
                            for &f in &raw_batch {
                                let scaled = (f * 32767.0).clamp(-32768.0, 32767.0);
                                frame_buffer.push(scaled as i16);
                            }
                        }
                    }
                    raw_batch.clear();
                }

                // macOS: the output can change its rate mid-call (AirPods into call
                // mode, 48 -> 24 kHz). Resampled as before, speech came out at
                // double speed. The emitted rate never changes.
                if emitted_rate == CANONICAL_STT_RATE && rate_checked.elapsed() >= RATE_CHECK_EVERY {
                    rate_checked = Instant::now();
                    let rate = stream.sample_rate();
                    if rate != native_rate {
                        match resampler_for(rate) {
                            Ok(r) => {
                                capture_log::record(format!("[SystemAudioCapture] {}: input rate changed, {} -> {} Hz", tag, native_rate, rate));
                                resampler = r;
                                native_rate = rate;
                                native_rate_shared.store(rate, Ordering::Release);
                                reopen_at = Some(reopen_time(Instant::now(), opened));
                            }
                            Err(e) => eprintln!("[SystemAudioCapture] No resampler for {} Hz ({}); still at {} Hz", rate, e, native_rate),
                        }
                    }
                }

                // A tap that lived through the change has a 43 ms hole every 0.7 s
                // (AirPods, macOS 27, 2026-12-24); a new one has none. The old one
                // records until the new one runs.
                if reopen_at.is_some_and(|at| Instant::now() >= at) {
                    reopen_at = None;
                    let reopened = open(device_id.clone()).and_then(|input| input.stream()).and_then(|mut fresh| {
                        let same = fresh.backend_name() == stream.backend_name();
                        let rate = fresh.sample_rate();
                        match (fresh.take_consumer(), resampler_for(rate)) {
                            (Some(c), Ok(r)) if same => Ok((fresh, c, r, rate)),
                            _ => Err(anyhow::anyhow!("not the same kind of capture")),
                        }
                    });
                    match reopened {
                        Ok((fresh, mut fresh_consumer, fresh_resampler, rate)) => {
                            // What the old tap still holds; the new one recorded that too.
                            let rest: Vec<f32> = std::iter::from_fn(|| consumer.try_pop()).collect();
                            while fresh_consumer.try_pop().is_some() {}
                            match resampler.as_mut() {
                                Some(r) => frame_buffer.extend(r.resample_to_i16(&rest).unwrap_or_default()),
                                None => frame_buffer.extend(rest.iter().map(|f| (f * 32767.0).clamp(-32768.0, 32767.0) as i16)),
                            }
                            consumer = fresh_consumer;
                            resampler = fresh_resampler;
                            native_rate = rate;
                            native_rate_shared.store(rate, Ordering::Release);
                            stream = fresh; // closes the old one
                            opened = Instant::now();
                            #[cfg(target_os = "macos")]
                            if let Ok(mut b) = bound_output_shared.lock() {
                                *b = stream.bound_output().unwrap_or_default().to_string();
                            }
                            capture_log::record(format!("[SystemAudioCapture] {}: reopened at {} Hz", tag, rate));
                        }
                        Err(e) => capture_log::record(format!("[SystemAudioCapture] {}: kept the old stream after the rate change: {}", tag, e)),
                    }
                }

                // Process in 20ms chunks through the two-stage gate
                while frame_buffer.len() >= chunk_size {
                    frame_scratch.clear();
                    frame_scratch.extend(frame_buffer.drain(0..chunk_size));

                    let (action, edge) = suppressor.process_edges(&frame_scratch);
                    let speech_ended = edge == SpeechEdge::Ended;

                    match action {
                        FrameAction::Send(data) => {
                            frames_sent += 1;
                            let bytes = i16_slice_to_le_bytes(&data);
                            emitter.push(&bytes, &tsfn);
                        }
                        FrameAction::SendSilence => {
                            // Zero-filled bytes to keep streaming APIs alive.
                            let silence = vec![0u8; chunk_size * 2];
                            emitter.push(&silence, &tsfn);
                        }
                        FrameAction::Suppress => {
                            // Do nothing — bandwidth saving. A pending partial
                            // batch can age out via the timeout check below.
                        }
                    }

                    if edge == SpeechEdge::Started {
                        report_speech_edge(channel_state::Channel::Interviewer, true, &speech_edge_tsfn);
                    }

                    // Fire speech_ended callback on the exact transition frame.
                    // Flush any pending batch FIRST so STT sees the trailing audio
                    // before being told the utterance ended.
                    if speech_ended {
                        emitter.flush(&tsfn);
                        if let Some(ref se_tsfn) = speech_ended_tsfn {
                            se_tsfn.call(Ok(true), ThreadsafeFunctionCallMode::NonBlocking);
                        }
                        report_speech_edge(channel_state::Channel::Interviewer, false, &speech_edge_tsfn);
                    }
                }

                // Flush partial batch on timeout so trailing speech in light
                // traffic isn't held up.
                emitter.maybe_flush_timeout(&tsfn);

                // Keep the sleep small so we quickly read the ring buffer
                thread::sleep(Duration::from_millis(DSP_POLL_MS));
            }

            // Flush any remaining batched audio before exit.
            emitter.flush(&tsfn);
            println!("[SystemAudioCapture] DSP thread stopped.");
            if stop_signal.load(Ordering::Relaxed) {
                capture_log::record(format!(
                    "[SystemAudioCapture] {}: stopped after {} ms of capture ({} frames sent)",
                    tag,
                    capture_started.elapsed().as_millis(),
                    frames_sent
                ));
            }
            // stream is dropped here → SpeakerStream::Drop calls stop_with_ch
        });

        Ok(())
    }

    /// Stops the current run without holding the JS thread for long: a run
    /// still setting up is let go at once (it reads its own stop flag when
    /// set-up ends, drops what it opened and returns, reporting nothing); a
    /// run that is capturing gets STOP_JOIN_LIMIT to drop its stream.
    #[napi]
    pub fn stop(&mut self) {
        self.stopping().wait();
    }

    /// stop(), with the wait on a worker thread: the promise settles when stop()
    /// would have returned. The run is told to stop before this returns. On
    /// Windows the stream takes 0.1-0.2 s to close, in which the main window
    /// could not come up (2026-12-29).
    #[napi(ts_return_type = "Promise<void>")]
    pub fn stop_in_background(&mut self) -> napi::bindgen_prelude::AsyncTask<StoppingRun> {
        napi::bindgen_prelude::AsyncTask::new(self.stopping())
    }

    /// Tells the current run to stop and hands out its thread; the slot is free.
    fn stopping(&mut self) -> StoppingRun {
        self.stop_signal.store(true, Ordering::SeqCst);
        let capturing = self.capturing.load(Ordering::SeqCst);
        StoppingRun {
            limit: if capturing { STOP_JOIN_LIMIT } else { Duration::ZERO },
            capturing,
            thread: std::mem::replace(&mut self.capture_thread, CaptureThread::new()),
            log_id: format!("[SystemAudioCapture] {}", self.log_id),
            run: self.runs,
            opening: None,
        }
    }
}

/// A run that was told to stop, and still has to be waited for.
pub struct StoppingRun {
    limit: Duration,
    capturing: bool,
    thread: CaptureThread,
    log_id: String,
    run: u32,
    /// A microphone's: given up once the wait is over.
    opening: Option<Arc<Mutex<Option<microphone::Opening>>>>,
}

impl StoppingRun {
    fn wait(&mut self) {
        let started = Instant::now();
        match self.thread.join_within(self.limit) {
            JoinOutcome::Idle => {}
            JoinOutcome::Joined => capture_log::record(format!(
                "{} stop: run {} joined in {} ms",
                self.log_id,
                self.run,
                started.elapsed().as_millis()
            )),
            JoinOutcome::Detached => capture_log::record(format!(
                "{} stop: run {} was still {} after {} ms; it finishes on its own",
                self.log_id,
                self.run,
                if self.capturing { "stopping its stream" } else { "setting up" },
                started.elapsed().as_millis()
            )),
        }
        if let Some(opening) = &self.opening {
            release(opening);
        }
    }
}

impl napi::Task for StoppingRun {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> napi::Result<()> {
        self.wait();
        Ok(())
    }

    fn resolve(&mut self, _env: napi::Env, _output: ()) -> napi::Result<()> {
        Ok(())
    }
}

/// How often the capture thread looks at the input's rate.
const RATE_CHECK_EVERY: Duration = Duration::from_millis(100);

/// When to reopen a stream whose input rate changed: once the rate has settled,
/// and never closing a tap younger than 3 s, which on a Bluetooth output can
/// freeze the machine (process_output.rs, MIN_OPEN).
fn reopen_time(changed: Instant, opened: Instant) -> Instant {
    (changed + Duration::from_secs(1)).max(opened + Duration::from_secs(3))
}

/// The resampler from this input rate to the canonical one; None when it needs none.
fn resampler_for(native_rate: u32) -> anyhow::Result<Option<Resampler>> {
    if native_rate == CANONICAL_STT_RATE {
        return Ok(None);
    }
    Resampler::new(native_rate as f64).map(Some)
}

/// For the capture thread: true (and logged) when stop() came while this run
/// was still setting up, so it should drop what it opened and return quietly.
/// A stopped run reports no error: the wrapper would read one as a failed
/// capture and rebuild it.
fn stopped_during_setup(stop_signal: &AtomicBool, tag: &str, at: &str) -> bool {
    if !stop_signal.load(Ordering::SeqCst) {
        return false;
    }
    capture_log::record(format!("[SystemAudioCapture] {}: stopped during set-up, before {}; ends quietly", tag, at));
    true
}

impl Drop for SystemAudioCapture {
    fn drop(&mut self) {
        self.stop();
    }
}

// ============================================================================
// MICROPHONE CAPTURE (CPAL)
//
// Design: every start() opens a new MicrophoneStream (CPAL handle), on the
// thread that reads it and closes it. The ring buffer consumer is always fresh,
// allowing seamless stop→start restart cycles (e.g. between meetings).
// ============================================================================

#[napi]
pub struct MicrophoneCapture {
    /// The current run's stop flag. Each start() makes a new one (see SystemAudioCapture).
    stop_signal: Arc<AtomicBool>,
    /// Raised by the current run once the microphone is open.
    capturing: Arc<AtomicBool>,
    /// Held from start() until the microphone is open, or stop().
    opening: Arc<Mutex<Option<microphone::Opening>>>,
    capture_thread: CaptureThread,
    /// Shared atomic EMITTED sample rate (16000 when resampling, else native).
    /// This is what callers declare to STT providers.
    sample_rate: Arc<AtomicU32>,
    /// Shared atomic NATIVE hardware rate — diagnostics / HFP detection only.
    /// 0 until the microphone is open.
    native_sample_rate: Arc<AtomicU32>,
    /// Channels the device delivers (one is kept) — diagnostics only.
    channel_count: Arc<AtomicU32>,
    /// The device that is open; empty until the microphone is open.
    device_name: Arc<Mutex<String>>,
    device_id: Option<String>,
    /// start() calls on this instance.
    runs: u32,
}

/// How long stop_in_background() waits for a microphone to close, or to finish opening
/// and then close. One that takes longer is let go and closes on its own.
const MIC_CLOSE_LIMIT: Duration = Duration::from_secs(10);

#[napi]
impl MicrophoneCapture {
    /// Opens nothing: the microphone is opened by start().
    #[napi(constructor)]
    pub fn new(device_id: Option<String>) -> Self {
        MicrophoneCapture {
            stop_signal: Arc::new(AtomicBool::new(false)),
            capturing: Arc::new(AtomicBool::new(false)),
            opening: Arc::new(Mutex::new(None)),
            capture_thread: CaptureThread::new(),
            sample_rate: Arc::new(AtomicU32::new(CANONICAL_STT_RATE)),
            native_sample_rate: Arc::new(AtomicU32::new(0)),
            channel_count: Arc::new(AtomicU32::new(0)),
            device_name: Arc::new(Mutex::new(String::new())),
            device_id,
            runs: 0,
        }
    }

    /// EMITTED sample rate — the rate of the PCM handed to STT (16000 when the
    /// resampler is active). Declare THIS to STT providers.
    #[napi]
    pub fn get_sample_rate(&self) -> u32 {
        self.sample_rate.load(Ordering::Acquire)
    }

    /// NATIVE hardware rate (e.g. 24000 for AirPods HFP, 48000 built-in) — for
    /// diagnostics and HFP/Bluetooth-degradation detection only.
    #[napi]
    pub fn get_native_sample_rate(&self) -> u32 {
        self.native_sample_rate.load(Ordering::Acquire)
    }

    /// Channels the device delivers before one is kept (2-4 on many laptop
    /// mic arrays) — diagnostics only; the emitted PCM is always mono.
    #[napi]
    pub fn get_channel_count(&self) -> u32 {
        self.channel_count.load(Ordering::Acquire)
    }

    /// The device that was opened, also when the default one was asked for: by the
    /// name getDefaultInputDeviceId() gives it. Empty until the microphone is open.
    #[napi]
    pub fn get_device_name(&self) -> String {
        self.device_name.lock().map(|name| name.clone()).unwrap_or_default()
    }

    /// Returns at once; the promise settles when the microphone is open, or could not be
    /// opened. The run's own thread opens it, reads it and closes it: a device that is
    /// slow to answer held the whole app when that was done here (2027-01-01).
    ///
    /// After a failure system audio stays waiting (microphone::Opening) until stop().
    #[napi(ts_return_type = "Promise<void>")]
    pub fn start<'env>(
        &mut self,
        env: &'env Env,
        callback: ThreadsafeFunction<Buffer>,
        on_speech_ended: Option<ThreadsafeFunction<bool>>,
        on_speech_edge: Option<ThreadsafeFunction<SpeechEdgeEvent>>,
    ) -> napi::Result<Object<'env>> {
        if self.capture_thread.check() == SlotState::Running {
            return Err(napi::Error::from_reason("Capture already running"));
        }
        let (opened, promise) = env.create_deferred::<(), fn(Env) -> napi::Result<()>>()?;
        self.runs += 1;

        let tsfn = callback;
        let speech_ended_tsfn = on_speech_ended;
        let speech_edge_tsfn = on_speech_edge;
        report_speech_edge(channel_state::Channel::User, false, &speech_edge_tsfn);

        // Everything this run writes is its own, as in SystemAudioCapture.
        self.stop_signal = Arc::new(AtomicBool::new(false));
        self.capturing = Arc::new(AtomicBool::new(false));
        self.opening = Arc::new(Mutex::new(Some(microphone::Opening::begin())));
        self.sample_rate = Arc::new(AtomicU32::new(CANONICAL_STT_RATE));
        self.native_sample_rate = Arc::new(AtomicU32::new(0));
        self.channel_count = Arc::new(AtomicU32::new(0));
        self.device_name = Arc::new(Mutex::new(String::new()));
        let stop_signal = self.stop_signal.clone();
        let capturing = self.capturing.clone();
        let opening = self.opening.clone();
        let sample_rate_shared = self.sample_rate.clone();
        let native_rate_shared = self.native_sample_rate.clone();
        let channel_count_shared = self.channel_count.clone();
        let device_name_shared = self.device_name.clone();
        let device_id = self.device_id.clone();

        self.capture_thread.spawn(move |ending| {
            let started = Instant::now();
            let ready = microphone::MicrophoneStream::new(device_id).and_then(|mut input| {
                // Stopped meanwhile: it is closed again without having recorded.
                if stop_signal.load(Ordering::SeqCst) {
                    return Ok(None);
                }
                input.play()?;
                let consumer = input.take_consumer().ok_or_else(|| anyhow::anyhow!("Failed to get consumer"))?;
                Ok(Some((input, consumer)))
            });
            let (input, mut consumer) = match ready {
                Ok(Some(ready)) => ready,
                Ok(None) => {
                    opened.resolve(|_| Ok(()));
                    return;
                }
                Err(e) => {
                    capture_log::record(format!(
                        "[MicrophoneCapture] not opened after {} ms: {}",
                        started.elapsed().as_millis(),
                        e
                    ));
                    ending.set();
                    opened.reject(napi::Error::from_reason(format!("Failed: {}", e)));
                    return;
                }
            };
            let native_rate = input.sample_rate();
            native_rate_shared.store(native_rate, Ordering::Release);
            channel_count_shared.store(input.channels() as u32, Ordering::Release);
            if let Ok(mut name) = device_name_shared.lock() {
                *name = input.device_name().to_string();
            }
            // Surfaces CPAL callback-thread errors (USB unplug, device reset,
            // exclusive-mode steal) to the JS layer.
            let err_signal = input.err_signal();
            capturing.store(true, Ordering::SeqCst);
            release(&opening);
            opened.resolve(|_| Ok(()));

            // Anti-aliased resampler native -> 16kHz. Passthrough if native is
            // already 16kHz or construction fails (declared rate always matches
            // the bytes — a mismatch is what produced garbled STT).
            let mut resampler: Option<Resampler> = if native_rate == CANONICAL_STT_RATE {
                None
            } else {
                match Resampler::new(native_rate as f64) {
                    Ok(r) => Some(r),
                    Err(e) => {
                        eprintln!("[MicrophoneCapture] Resampler init failed ({}); passthrough at {}Hz", e, native_rate);
                        None
                    }
                }
            };
            let emitted_rate = if resampler.is_some() { CANONICAL_STT_RATE } else { native_rate };
            // Declare what is really emitted, as SystemAudioCapture does. A
            // failed resampler passed native-rate PCM while get_sample_rate()
            // still said 16000: STT then heard 48 kHz audio as 16 kHz — three
            // times slow — and ElevenLabs returned Cyrillic nonsense for
            // English (measured 2026-11-03: "Ага." for an English sentence).
            // Stored before the first chunk, so JS reads it on chunk one.
            sample_rate_shared.store(emitted_rate, Ordering::Release);

            let mut suppressor = SilenceSuppressor::new(SilenceSuppressionConfig {
                native_sample_rate: emitted_rate,
                ..SilenceSuppressionConfig::for_microphone()
            });

            // 20ms chunks at the EMITTED rate (320 samples at 16kHz).
            let chunk_size = (emitted_rate as usize / 1000) * 20;
            let mut frame_buffer: Vec<i16> = Vec::with_capacity(chunk_size * 4);
            let mut raw_batch: Vec<f32> = Vec::with_capacity(4096);
            // PERF: pre-allocated scratch — see SystemAudioCapture for rationale.
            let mut frame_scratch: Vec<i16> = Vec::with_capacity(chunk_size);
            // PERF: coalesce up to CHUNK_BATCH_COUNT frames into one tsfn call.
            let mut emitter = BatchEmitter::new(chunk_size * 2);

            println!("[MicrophoneCapture] DSP thread started (VAD + suppression active, native={}Hz, emitted={}Hz, chunk={})", native_rate, emitted_rate, chunk_size);

            loop {
                if stop_signal.load(Ordering::Relaxed) {
                    break;
                }

                // Surface any callback-thread error to JS exactly once. After
                // reporting, we keep looping so a subsequent device recovery
                // (e.g. user re-plugged the USB mic) is still observed via the
                // ringbuf — but main.ts will typically destroy + recreate this
                // capture on receiving the error. Flush any batched audio first
                // so partial trailing speech reaches STT before the error event.
                if let Ok(mut slot) = err_signal.lock() {
                    if let Some(msg) = slot.take() {
                        let full = format!("[MicrophoneCapture] CPAL error: {}", msg);
                        eprintln!("{}", full);
                        emitter.flush(&tsfn);
                        tsfn.call(
                            Err(napi::Error::from_reason(full)),
                            ThreadsafeFunctionCallMode::NonBlocking,
                        );
                    }
                }

                // 1. Drain ALL available samples from ring buffer (lock-free)
                while let Some(sample) = consumer.try_pop() {
                    raw_batch.push(sample);
                }

                // 2. Resample (anti-aliased) to 16kHz then i16, OR convert
                // f32 -> i16 directly when passthrough.
                if !raw_batch.is_empty() {
                    match resampler.as_mut() {
                        Some(r) => match r.resample_to_i16(&raw_batch) {
                            Ok(out) => frame_buffer.extend_from_slice(&out),
                            Err(e) => eprintln!("[MicrophoneCapture] Resample error: {}", e),
                        },
                        None => {
                            for &f in &raw_batch {
                                let scaled = (f * 32767.0).clamp(-32768.0, 32767.0);
                                frame_buffer.push(scaled as i16);
                            }
                        }
                    }
                    raw_batch.clear();
                }

                // 3. Process in 20ms chunks through the two-stage gate
                while frame_buffer.len() >= chunk_size {
                    frame_scratch.clear();
                    frame_scratch.extend(frame_buffer.drain(0..chunk_size));

                    let (action, edge) = suppressor.process_edges(&frame_scratch);
                    let speech_ended = edge == SpeechEdge::Ended;

                    match action {
                        FrameAction::Send(data) => {
                            let bytes = i16_slice_to_le_bytes(&data);
                            emitter.push(&bytes, &tsfn);
                        }
                        FrameAction::SendSilence => {
                            let silence = vec![0u8; chunk_size * 2];
                            emitter.push(&silence, &tsfn);
                        }
                        FrameAction::Suppress => {
                            // Do nothing — partial batch can age out via timeout.
                        }
                    }

                    if edge == SpeechEdge::Started {
                        report_speech_edge(channel_state::Channel::User, true, &speech_edge_tsfn);
                    }

                    if speech_ended {
                        emitter.flush(&tsfn);
                        if let Some(ref se_tsfn) = speech_ended_tsfn {
                            se_tsfn.call(Ok(true), ThreadsafeFunctionCallMode::NonBlocking);
                        }
                        report_speech_edge(channel_state::Channel::User, false, &speech_edge_tsfn);
                    }
                }

                emitter.maybe_flush_timeout(&tsfn);

                // 4. Short sleep
                thread::sleep(Duration::from_millis(DSP_POLL_MS));
            }

            emitter.flush(&tsfn);
            // Closes the device.
            let _ = input.pause();
            drop(input);
            println!("[MicrophoneCapture] DSP thread stopped.");
        });

        Ok(promise)
    }

    /// Does not hold the JS thread for long, as SystemAudioCapture::stop().
    #[napi]
    pub fn stop(&mut self) {
        let limit = if self.capturing.load(Ordering::SeqCst) { STOP_JOIN_LIMIT } else { Duration::ZERO };
        self.stopping(limit).wait();
    }

    /// stop(), with the wait on a worker thread: the promise settles when the microphone is
    /// closed, also when it was still being opened, or after MIC_CLOSE_LIMIT. The run is
    /// told to stop before this returns.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn stop_in_background(&mut self) -> napi::bindgen_prelude::AsyncTask<StoppingRun> {
        napi::bindgen_prelude::AsyncTask::new(self.stopping(MIC_CLOSE_LIMIT))
    }

    fn stopping(&mut self, limit: Duration) -> StoppingRun {
        self.stop_signal.store(true, Ordering::SeqCst);
        StoppingRun {
            limit,
            capturing: self.capturing.load(Ordering::SeqCst),
            thread: std::mem::replace(&mut self.capture_thread, CaptureThread::new()),
            log_id: "[MicrophoneCapture] mic".to_string(),
            run: self.runs,
            opening: Some(self.opening.clone()),
        }
    }
}

/// System audio need not wait for this microphone any longer.
fn release(opening: &Mutex<Option<microphone::Opening>>) {
    opening.lock().unwrap_or_else(|e| e.into_inner()).take();
}

impl Drop for MicrophoneCapture {
    fn drop(&mut self) {
        self.stop();
    }
}

// ============================================================================
// DEVICE ENUMERATION
// ============================================================================

#[napi(object)]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
}

#[napi]
pub fn get_input_devices() -> Vec<AudioDeviceInfo> {
    match microphone::list_input_devices() {
        Ok(devs) => devs
            .into_iter()
            .map(|(id, name)| AudioDeviceInfo { id, name })
            .collect(),
        Err(e) => {
            eprintln!("[get_input_devices] Error: {}", e);
            Vec::new()
        }
    }
}

#[napi]
pub fn get_output_devices() -> Vec<AudioDeviceInfo> {
    match speaker::list_output_devices() {
        Ok(devs) => devs
            .into_iter()
            .map(|(id, name)| AudioDeviceInfo { id, name })
            .collect(),
        Err(e) => {
            eprintln!("[get_output_devices] Error: {}", e);
            Vec::new()
        }
    }
}

pub struct ListDevicesTask {
    outputs: bool,
}

impl napi::Task for ListDevicesTask {
    type Output = Vec<AudioDeviceInfo>;
    type JsValue = Vec<AudioDeviceInfo>;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let outputs = self.outputs;
        // napi catches no panic here, and one would end the app.
        std::panic::catch_unwind(|| if outputs { get_output_devices() } else { get_input_devices() })
            .map_err(|_| napi::Error::from_reason("the device list failed"))
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output)
    }
}

/// get_input_devices / get_output_devices on a worker thread: on macOS a device
/// that is slow to answer held the main thread for 10 to 12 s, and on Windows the
/// first list after a start loads its audio system, 65-92 ms (2026-12-29).
#[napi(ts_return_type = "Promise<Array<AudioDeviceInfo>>")]
pub fn list_devices(outputs: bool) -> napi::bindgen_prelude::AsyncTask<ListDevicesTask> {
    napi::bindgen_prelude::AsyncTask::new(ListDevicesTask { outputs })
}

/// Tells main_thread_stack which thread to look at. Called once, on the main thread.
#[napi]
pub fn note_main_thread() {
    main_stack::note_main_thread()
}

/// Where the main thread stands now, nearest first: names of functions and
/// positions in program files, never a value. Asked from the freeze watch's
/// thread; null on the main thread itself, or before note_main_thread.
#[napi]
pub fn main_thread_stack() -> Option<Vec<String>> {
    main_stack::main_thread_stack()
}

/// macOS: whether ScreenCaptureKit can currently enumerate a display (false
/// while every display is asleep — the state in which an SCK stream stops
/// with -3815 and a rebuild would fail "No displays found"). Always true on
/// other platforms, whose backends are not display-bound.
#[napi]
pub fn screen_capture_displays_available() -> bool {
    #[cfg(target_os = "macos")]
    {
        speaker::active_display_count() > 0
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// Returns the platform-native ID of the current default output device.
/// macOS: CoreAudio device UID. Windows: WASAPI device id (eMultimedia/eConsole role).
/// Empty string on error or unsupported platform.
///
/// JS polls this every few seconds during an active meeting; when the value
/// changes, main.ts recreates SystemAudioCapture so the CoreAudio Tap follows
/// the new output route. Without this, switching output devices mid-meeting
/// (plug in headphones, swap AirPods, route to virtual cable) leaves the tap
/// bound to the original device, capturing silence.
#[napi]
pub fn get_default_output_device_id() -> String {
    speaker::default_output_device_uid()
}

/// Name of the current default input device (cpal), the id get_input_devices
/// uses for it. Empty string when there is none. JS polls it during a meeting
/// that captures from the default mic, and reopens the mic when it changes:
/// cpal binds a stream to the device it opened, so without this a new default
/// (USB headset plugged in, mic changed in system settings) went unheard while
/// the old one stayed open. Call only while the mic is already capturing: on
/// macOS cpal::default_host() registers the process with the CoreAudio HAL.
#[napi]
pub fn get_default_input_device_id() -> String {
    microphone::default_input_device_name()
}

pub struct DefaultInputTask;

impl napi::Task for DefaultInputTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        Ok(microphone::default_input_device_name())
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output)
    }
}

/// get_default_input_device_id on a worker thread: the device is asked for its name, and
/// one that is slow to answer held the main thread at every poll (2027-01-01).
#[napi(ts_return_type = "Promise<string>")]
pub fn default_input_device_id_in_background() -> napi::bindgen_prelude::AsyncTask<DefaultInputTask> {
    napi::bindgen_prelude::AsyncTask::new(DefaultInputTask)
}

/// macOS: the "System Audio Recording" grant the Core Audio tap needs:
/// "granted", "denied", or "unknown" (not asked yet, or unreadable). Read
/// through a private TCC call loaded at run time (see
/// speaker/audio_capture_permission.rs); only ever used to explain silence,
/// never to refuse capture. "unknown" on other platforms.
#[napi]
pub fn get_system_audio_recording_permission() -> String {
    #[cfg(target_os = "macos")]
    {
        speaker::audio_capture_permission::audio_capture_permission()
            .as_str()
            .to_string()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "unknown".to_string()
    }
}

#[napi(object)]
pub struct OutputDevicePeak {
    pub id: String,
    pub peak: f64,
}

#[napi(object)]
pub struct OutputRouteProbe {
    /// Live output peak (0.0–1.0) of every active render endpoint.
    pub peaks: Vec<OutputDevicePeak>,
    /// eConsole default render endpoint.
    pub default_id: String,
    /// eCommunications default render endpoint — where Teams/Zoom/Discord play.
    pub comms_id: String,
}

/// Runs the probe on a libuv worker: activating every endpoint's meter is a
/// handful of COM calls that can stall while audiosrv reconfigures (a
/// Bluetooth headset connecting), and main.ts polls it every second — on the
/// Electron main thread that would freeze IPC and the overlay.
pub struct OutputRouteProbeTask;

impl napi::Task for OutputRouteProbeTask {
    type Output = OutputRouteProbe;
    type JsValue = OutputRouteProbe;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        #[cfg(target_os = "windows")]
        {
            Ok(OutputRouteProbe {
                peaks: speaker::windows::output_device_peaks()
                    .into_iter()
                    .map(|(id, peak)| OutputDevicePeak { id, peak: peak as f64 })
                    .collect(),
                default_id: speaker::default_output_device_uid(),
                comms_id: speaker::windows::default_communications_device_uid().unwrap_or_default(),
            })
        }
        #[cfg(not(target_os = "windows"))]
        {
            Ok(OutputRouteProbe { peaks: Vec::new(), default_id: String::new(), comms_id: String::new() })
        }
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output)
    }
}

/// Windows: where audio is actually playing right now (see
/// speaker::windows::output_device_peaks) plus both role defaults. Empty
/// elsewhere: macOS has no per-device output meter, so it is asked per app
/// instead (get_playing_apps, AppOutputMeter). JS treats an empty probe as
/// "no evidence".
#[napi]
pub fn probe_output_routes() -> napi::bindgen_prelude::AsyncTask<OutputRouteProbeTask> {
    napi::bindgen_prelude::AsyncTask::new(OutputRouteProbeTask)
}

#[napi(object)]
pub struct PlayingApp {
    pub pid: i32,
    pub bundle_id: Option<String>,
    /// The executable (proc_pidpath).
    pub path: Option<String>,
    /// It is recording from a microphone right now.
    pub uses_mic: bool,
    /// Devices it may be playing to. A device it only records from can be listed
    /// too, so an AppOutputMeter has to confirm.
    pub device_ids: Vec<String>,
}

pub struct PlayingAppsTask;

impl napi::Task for PlayingAppsTask {
    type Output = Vec<PlayingApp>;
    type JsValue = Vec<PlayingApp>;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        #[cfg(target_os = "macos")]
        {
            Ok(speaker::process_output::playing_processes()
                .into_iter()
                .map(|p| PlayingApp {
                    path: meeting_signals::path_of(p.pid),
                    pid: p.pid,
                    bundle_id: p.bundle_id,
                    uses_mic: p.uses_mic,
                    device_ids: p.device_ids,
                })
                .collect())
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(Vec::new())
        }
    }

    fn resolve(&mut self, _env: napi::Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output)
    }
}

/// macOS 14+: the processes that may be playing sound, with their output
/// devices. Read-only, on a worker thread. Empty on Windows, which has
/// probe_output_routes.
#[napi]
pub fn get_playing_apps() -> napi::bindgen_prelude::AsyncTask<PlayingAppsTask> {
    napi::bindgen_prelude::AsyncTask::new(PlayingAppsTask)
}

/// macOS 14.4+: how loud these processes play to this one output device, held
/// open between readings (speaker/process_output.rs says why). Uses the System
/// Audio Recording grant the capture already has. Always 0 on Windows.
#[napi]
pub struct AppOutputMeter {
    #[cfg(target_os = "macos")]
    meter: Option<speaker::process_output::OutputMeter>,
}

#[napi]
impl AppOutputMeter {
    #[napi(constructor)]
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    pub fn new(pids: Vec<i32>, device_id: String) -> Self {
        AppOutputMeter {
            #[cfg(target_os = "macos")]
            meter: Some(speaker::process_output::OutputMeter::open(pids, device_id)),
        }
    }

    /// The loudest sample (0.0-1.0) since the last call.
    #[napi]
    pub fn take_peak(&self) -> f64 {
        #[cfg(target_os = "macos")]
        {
            self.meter.as_ref().map_or(0.0, |m| m.take_peak() as f64)
        }
        #[cfg(not(target_os = "macos"))]
        {
            0.0
        }
    }

    /// Why it cannot measure; null while it works.
    #[napi]
    pub fn get_error(&self) -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            self.meter.as_ref().and_then(|m| m.error())
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }

    /// Closes the tap, on its own thread.
    #[napi]
    pub fn stop(&mut self) {
        #[cfg(target_os = "macos")]
        {
            self.meter = None;
        }
    }
}

#[cfg(test)]
mod input_rate_tests {
    use super::{reopen_time, resampler_for, CANONICAL_STT_RATE};
    use std::time::{Duration, Instant};

    #[test]
    fn a_stream_is_reopened_after_the_rate_settles_and_never_before_it_is_3_s_old() {
        let opened = Instant::now();
        let at = |secs| opened + Duration::from_secs(secs);
        assert_eq!(reopen_time(at(60), opened), at(61));
        assert_eq!(reopen_time(at(1), opened), at(3), "Zoom taking the AirPods microphone right after the start");
    }

    #[test]
    fn one_second_of_input_is_one_second_of_output_at_every_rate() {
        for rate in [24_000u32, 44_100, 48_000, 96_000] {
            let mut r = resampler_for(rate).unwrap().expect("a resampler");
            let out = r.resample_to_i16(&vec![0.1; rate as usize]).unwrap().len() as f64;
            assert!((out / CANONICAL_STT_RATE as f64 - 1.0).abs() < 0.08, "{rate} Hz gave {out} samples");
        }
        assert!(resampler_for(CANONICAL_STT_RATE).unwrap().is_none());
    }
}

#[cfg(test)]
mod strict_device_tests {
    use super::is_strict_device;

    #[test]
    fn only_the_strict_sck_id_skips_the_default_retry() {
        assert!(is_strict_device(Some("sck-strict")));
        assert!(!is_strict_device(Some("sck")));
        assert!(!is_strict_device(Some("default")));
        assert!(!is_strict_device(None));
    }
}
