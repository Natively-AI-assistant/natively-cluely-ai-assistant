// Microphone Capture - Lock-Free Real-Time Compliant
//
// Architecture:
// 1. CPAL callback: ONLY pushes to lock-free ring buffer
// 2. No mutexes, allocations, or DSP in callback
// 3. Background thread: drains buffer, resamples, emits to JS

use anyhow::Result;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream};
use ringbuf::{
    traits::{Producer, Split},
    HeapCons, HeapProd, HeapRb,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use crate::audio_config::RING_BUFFER_SAMPLES;

/// Runs a cpal call that may panic, and treats a panic as "not available".
///
/// cpal 0.15's WASAPI backend panics instead of returning an error in a few
/// places: `Device::name()` does `OpenPropertyStore(STGM_READ).expect(..)`, the
/// device iterator does `collection.Item(i).unwrap()`, and endpoint data-flow
/// reads `.expect(..)`. An endpoint that goes away between the enumeration and
/// the read (a Bluetooth headset unpaired, a driver removed) can set one off.
/// Some of these calls run on the Electron main thread inside napi calls, where a
/// panic aborts the whole app, and `getDefaultInputDeviceId` is polled every
/// 4 s during a meeting. The guard is on every platform: it costs nothing
/// when nothing panics.
fn without_cpal_panic<T>(what: &str, f: impl FnOnce() -> T) -> Option<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(value) => Some(value),
        Err(_) => {
            crate::capture_log::record(format!(
                "[Microphone] {} panicked inside cpal; treated as unavailable",
                what
            ));
            None
        }
    }
}

/// Name of the system default input device ("" if none). The same string the
/// device list uses as the id, so JS can compare it and reopen by it.
pub fn default_input_device_name() -> String {
    without_cpal_panic("default input device name", || {
        cpal::default_host()
            .default_input_device()
            .and_then(|d| d.name().ok())
    })
    .flatten()
    .unwrap_or_default()
}

/// The devices that can be recorded from.
///
/// cpal asks every device about some 65 formats to find out: 0.2-0.3 s on the JS
/// thread with one microphone on a Windows laptop, at every opening of Settings
/// (2026-12-29). There the device's own format answers it: cpal's list starts from
/// that one and is empty without it.
#[cfg(target_os = "windows")]
fn input_devices(host: &cpal::Host) -> Result<impl Iterator<Item = cpal::Device>, cpal::DevicesError> {
    Ok(host.devices()?.filter(|device| device.default_input_config().is_ok()))
}

#[cfg(not(target_os = "windows"))]
fn input_devices(host: &cpal::Host) -> Result<impl Iterator<Item = cpal::Device>, cpal::DevicesError> {
    host.input_devices()
}

/// macOS: the microphones of the last list, to open one by its name.
///
/// To find that one in cpal's list, every device before it is asked whether it can
/// record. That was on the JS thread, and a device that is slow to answer held the
/// whole app as the microphone opened (2027-01-01). The app makes its lists on a
/// worker thread (list_devices), just before it opens a microphone.
#[cfg(target_os = "macos")]
static LISTED: Mutex<Vec<(String, cpal::Device)>> = Mutex::new(Vec::new());

/// The device of that exact name in the last list, if it still answers to it as a
/// microphone. It is the only one asked. None: look for it in a new list.
#[cfg(target_os = "macos")]
fn listed_input_device(name: &str) -> Option<cpal::Device> {
    let device = LISTED.lock().ok()?.iter().find(|(listed, _)| listed == name)?.1.clone();
    let unchanged = device.name().is_ok_and(|now| now == name) && device.default_input_config().is_ok();
    unchanged.then_some(device)
}

/// List available input devices
pub fn list_input_devices() -> Result<Vec<(String, String)>> {
    let mut list = Vec::new();
    list.push(("default".to_string(), "Default Microphone".to_string()));

    // A panic part-way through keeps "Default Microphone" and drops the rest
    // of this listing; the next poll lists again.
    let found = without_cpal_panic("input device list", || {
        let mut found = Vec::new();
        if let Ok(devices) = input_devices(&cpal::default_host()) {
            for device in devices {
                if let Ok(name) = device.name() {
                    found.push((name, device));
                }
            }
        }
        found
    })
    .unwrap_or_default();
    list.extend(found.iter().map(|(name, _)| (name.clone(), name.clone())));
    #[cfg(target_os = "macos")]
    if let Ok(mut listed) = LISTED.lock() {
        *listed = found;
    }
    Ok(list)
}

/// Normalize a cpal device name for fuzzy matching across plug/unplug cycles
/// where the OS may renumber the device or use a different unicode dash.
/// Examples handled:
///   "(2- USB Audio Device)" → "usb audio device"
///   "AirPods Pro – Hands-Free" → "airpods pro - hands-free"  (en-dash → hyphen)
///   "  AirPods Pro  " → "airpods pro"
fn normalize_device_name(s: &str) -> String {
    let stripped = s
        .trim()
        // Strip the WASAPI "(N- " or "(NN- " index prefix that cpal sometimes
        // includes. The trailing close-paren is left in the suffix to compare.
        .trim_start_matches(|c: char| c == '(' || c.is_ascii_digit() || c == '-' || c == ' ')
        .trim_end_matches([')', ' ']);
    // Replace common unicode dashes with ASCII hyphen so en-dash / em-dash / minus
    // all collapse to the same character.
    stripped
        .chars()
        .map(|c| match c {
            '\u{2013}' | '\u{2014}' | '\u{2212}' => '-',
            other => other,
        })
        .collect::<String>()
        .to_lowercase()
}

fn resolve_input_device(host: &cpal::Host, device_id: Option<&str>) -> Result<cpal::Device> {
    let requested_id = device_id
        .map(str::trim)
        .filter(|id| !id.is_empty() && !id.eq_ignore_ascii_case("default"));

    if let Some(requested_id) = requested_id {
        #[cfg(target_os = "macos")]
        if let Some(device) = listed_input_device(requested_id) {
            return Ok(device);
        }
        let normalized_request = normalize_device_name(requested_id);
        // Tier each candidate so we pick the best match without borrow-juggling
        // the cpal::Device handles. 0 = exact, 1 = case-insensitive, 2 = fuzzy.
        let mut best: Option<(u8, cpal::Device, String)> = None;
        let mut available_devices = Vec::new();

        for device in input_devices(host)? {
            let name = device
                .name()
                .unwrap_or_else(|_| "<unknown input>".to_string());

            let tier = if name == requested_id {
                Some(0u8)
            } else if name.eq_ignore_ascii_case(requested_id) {
                Some(1u8)
            } else if normalize_device_name(&name) == normalized_request {
                Some(2u8)
            } else {
                None
            };

            available_devices.push(name.clone());

            if let Some(t) = tier {
                if best.as_ref().map(|(bt, _, _)| t < *bt).unwrap_or(true) {
                    best = Some((t, device, name));
                    if t == 0 {
                        // Exact match — short-circuit, no need to keep enumerating.
                        break;
                    }
                }
            }
        }

        if let Some((tier, device, matched_name)) = best {
            let label = match tier {
                0 => "exact",
                1 => "case-insensitive",
                _ => "fuzzy",
            };
            println!(
                "[Microphone] Using {} match for input device: requested='{}' matched='{}'",
                label, requested_id, matched_name
            );
            return Ok(device);
        }

        return Err(anyhow::anyhow!(
            "Input device '{}' not found. Available devices: {}",
            requested_id,
            available_devices.join(", ")
        ));
    }

    host.default_input_device()
        .ok_or_else(|| anyhow::anyhow!("No input device found"))
}

/// How many microphones are being opened now.
static OPENING: Mutex<u32> = Mutex::new(0);
static OPENED: Condvar = Condvar::new();

/// A microphone is being opened, until this is dropped. System audio opens after it: on
/// macOS a tap that starts while a microphone's stream is set up can deadlock the audio
/// system (2026-06-27). The app starts the microphone first, but it opens on a thread of
/// its own, so the order is kept here.
pub(crate) struct Opening(());

impl Opening {
    pub(crate) fn begin() -> Self {
        *OPENING.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        Opening(())
    }
}

impl Drop for Opening {
    fn drop(&mut self) {
        *OPENING.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        OPENED.notify_all();
    }
}

/// Waits until no microphone is being opened, or `stop` is set.
pub(crate) fn wait_until_open(stop: &AtomicBool) {
    let mut opening = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    while *opening > 0 && !stop.load(Ordering::SeqCst) {
        opening = OPENED
            .wait_timeout(opening, Duration::from_millis(50))
            .unwrap_or_else(|e| e.into_inner())
            .0;
    }
}

/// Lock-free microphone stream
///
/// Callback pushes raw f32 samples to ring buffer.
/// Consumer is polled by DSP thread.
pub struct MicrophoneStream {
    stream: Option<Stream>,
    consumer: Option<HeapCons<f32>>,
    sample_rate: u32,
    /// Channels the device delivers (one is kept; see ChannelChooser).
    channels: u16,
    device_name: String,
    is_running: Arc<AtomicBool>,
    /// Condvar for DSP thread to wait on audio data
    data_ready: Arc<(Mutex<bool>, Condvar)>,
    /// Set by the cpal err_fn (audio callback thread) when a device error
    /// fires. Polled by the DSP thread so the error can be surfaced to JS.
    /// Without this, USB-mic-unplug or device-reset events were logged to
    /// stderr only and the JS layer never learned that capture had stopped
    /// producing samples.
    err_signal: Arc<Mutex<Option<String>>>,
}

/// Pick a usable `SupportedStreamConfig` for the given device.
///
/// The device's "default" config is what cpal reports as the OS-recommended
/// format — but on some hardware it lands on a SampleFormat we don't support
/// in `build_input_stream` (we handle F32/I16/I32 only). Common offenders:
/// some Bluetooth HFP profiles report U16, some pro audio interfaces return
/// F64, and a few USB cards return formats cpal exposes but no STT pipeline
/// downstream can consume. Pre-fix, this caused a hard failure at meeting
/// start with a "Unsupported sample format" error instead of just picking a
/// usable config the device also advertises.
///
/// Strategy: try the default first (it's usually best). If unsupported,
/// enumerate `supported_input_configs()`, prefer F32 (lossless, what our
/// downstream already expects without conversion), then I16 (universal),
/// then I32 (rare on input). For each candidate format we pick the highest
/// sample rate it supports up to 48kHz (the rate STT providers natively
/// accept).
fn pick_supported_config(device: &cpal::Device) -> Result<cpal::SupportedStreamConfig> {
    let default_cfg = device
        .default_input_config()
        .map_err(|e| anyhow::anyhow!("Failed to get default input config: {}", e))?;

    if matches!(
        default_cfg.sample_format(),
        SampleFormat::F32 | SampleFormat::I16 | SampleFormat::I32
    ) {
        return Ok(default_cfg);
    }

    println!(
        "[Microphone] Default config has unsupported format ({:?}); negotiating from supported_input_configs()...",
        default_cfg.sample_format()
    );

    let configs: Vec<_> = device
        .supported_input_configs()
        .map_err(|e| anyhow::anyhow!("supported_input_configs failed: {}", e))?
        .collect();

    // Preference order: F32 first (no resample loss), then I16, then I32.
    for preferred in [SampleFormat::F32, SampleFormat::I16, SampleFormat::I32] {
        if let Some(range) = configs
            .iter()
            .find(|r| r.sample_format() == preferred)
        {
            // Clamp to 48kHz max; STT expects 48k or below.
            let target_rate = range
                .max_sample_rate()
                .0
                .min(48_000)
                .max(range.min_sample_rate().0);
            let cfg = (*range)
                .with_sample_rate(cpal::SampleRate(target_rate));
            println!(
                "[Microphone] Negotiated fallback config: {}Hz, {}ch, {:?}",
                cfg.sample_rate().0,
                cfg.channels(),
                cfg.sample_format()
            );
            return Ok(cfg);
        }
    }

    Err(anyhow::anyhow!(
        "Microphone exposes no supported format (need F32/I16/I32). Default was {:?}.",
        default_cfg.sample_format()
    ))
}

impl MicrophoneStream {
    pub fn new(device_id: Option<String>) -> Result<Self> {
        // Opening a device walks the same cpal calls that can panic (device
        // names, the iterator, config and stream setup); see without_cpal_panic.
        without_cpal_panic("opening the microphone", || Self::open(device_id)).unwrap_or_else(|| {
            Err(anyhow::anyhow!(
                "the audio backend failed while opening the microphone (device removed?)"
            ))
        })
    }

    fn open(device_id: Option<String>) -> Result<Self> {
        let host = cpal::default_host();
        let device = resolve_input_device(&host, device_id.as_deref())?;

        let config = pick_supported_config(&device)?;

        let sample_rate = config.sample_rate().0;
        let channels = config.channels() as usize;
        let device_name = device.name().unwrap_or_default();

        crate::capture_log::record(format!(
            "[Microphone] Device: {}, Rate: {}Hz, Channels: {}, Format: {:?}",
            device_name,
            sample_rate,
            channels,
            config.sample_format()
        ));

        // Create lock-free SPSC ring buffer
        let rb = HeapRb::<f32>::new(RING_BUFFER_SAMPLES);
        let (producer, consumer) = rb.split();

        let is_running = Arc::new(AtomicBool::new(false));
        let is_running_clone = is_running.clone();

        // Shared Condvar for DSP thread wakeup
        let data_ready = Arc::new((Mutex::new(false), Condvar::new()));
        let data_ready_clone = data_ready.clone();

        let err_signal: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let err_signal_clone = err_signal.clone();

        // Build the stream with minimal callback
        crate::capture_log::record("[Microphone] Building input stream...".to_string());
        let stream = build_input_stream(
            &device,
            &config,
            producer,
            channels,
            is_running_clone,
            data_ready_clone,
            err_signal_clone,
        )?;

        Ok(Self {
            stream: Some(stream),
            consumer: Some(consumer),
            sample_rate,
            channels: channels.min(u16::MAX as usize) as u16,
            device_name,
            is_running,
            data_ready,
            err_signal,
        })
    }

    /// Start capturing audio
    pub fn play(&self) -> Result<()> {
        if let Some(ref stream) = self.stream {
            stream
                .play()
                .map_err(|e| anyhow::anyhow!("Failed to start stream: {}", e))?;
            self.is_running.store(true, Ordering::SeqCst);
            crate::capture_log::record("[Microphone] Stream started".to_string());
        }
        Ok(())
    }

    /// Pause capturing
    pub fn pause(&self) -> Result<()> {
        if let Some(ref stream) = self.stream {
            stream
                .pause()
                .map_err(|e| anyhow::anyhow!("Failed to pause stream: {}", e))?;
            self.is_running.store(false, Ordering::SeqCst);
            println!("[Microphone] Stream paused");
        }
        Ok(())
    }

    /// Get the input sample rate
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// Channels the device delivers before one is kept (diagnostics).
    pub fn channels(&self) -> u16 {
        self.channels
    }

    /// The device that was opened, by the name default_input_device_name() gives it.
    pub fn device_name(&self) -> &str {
        &self.device_name
    }

    /// Take ownership of the consumer for the DSP thread
    pub fn take_consumer(&mut self) -> Option<HeapCons<f32>> {
        self.consumer.take()
    }

    /// Check if stream is running
    pub fn is_running(&self) -> bool {
        self.is_running.load(Ordering::SeqCst)
    }

    /// Get the Condvar for DSP thread to wait on audio data
    pub fn data_ready_signal(&self) -> Arc<(Mutex<bool>, Condvar)> {
        self.data_ready.clone()
    }

    /// Hand the DSP thread a clone of the err-signal cell so it can poll
    /// for callback-thread errors and report them to JS.
    pub fn err_signal(&self) -> Arc<Mutex<Option<String>>> {
        self.err_signal.clone()
    }
}

/// Below this RMS (-80 dBFS) a channel carries nothing a person could be
/// speaking into — an unconnected interface input or a dead array element.
const DEAD_CHANNEL_RMS: f32 = 1e-4;
/// Callback-stack bound for per-channel energy; wider devices keep channel 0.
const MAX_PICK_CHANNELS: usize = 32;

/// Channel 0 must be continuously dead this long before another channel is
/// used — far longer than any pause in speech, including mics whose noise
/// suppression outputs digital zero between words. A per-buffer choice would
/// hand the user channel to an interface's instrument/hum input or a
/// speakerphone's far-end reference in every pause.
const DEAD_CHANNEL_SWITCH_SECS: u64 = 10;

/// Which channel of a multi-channel input to keep. Channel 0, as before,
/// unless channel 0 has been dead silent for DEAD_CHANNEL_SWITCH_SECS — then
/// the loudest live channel, until channel 0 carries anything again. Only ever
/// taking channel 0 left a mic wired to input 2+ of an audio interface as pure
/// silence. Not averaging: that costs a single live channel 6 dB against the
/// mic gate, and cancels array mics whose elements are phase-inverted.
/// Real-time safe: lives in the callback closure, stack array only.
struct ChannelChooser {
    channels: usize,
    current: usize,
    dead_frames: u64,
    switch_after_frames: u64,
}

impl ChannelChooser {
    fn new(channels: usize, sample_rate: u32) -> Self {
        Self {
            channels,
            current: 0,
            dead_frames: 0,
            switch_after_frames: sample_rate as u64 * DEAD_CHANNEL_SWITCH_SECS,
        }
    }

    fn pick<T: Copy>(&mut self, data: &[T], to_f32: impl Fn(T) -> f32) -> usize {
        let channels = self.channels;
        if channels <= 1 || channels > MAX_PICK_CHANNELS {
            return 0;
        }
        let mut energy = [0f32; MAX_PICK_CHANNELS];
        let mut frames = 0usize;
        for frame in data.chunks_exact(channels) {
            for (c, &s) in frame.iter().enumerate() {
                let v = to_f32(s);
                energy[c] += v * v;
            }
            frames += 1;
        }
        if frames == 0 {
            return self.current;
        }
        let rms = |c: usize| (energy[c] / frames as f32).sqrt();
        if rms(0) >= DEAD_CHANNEL_RMS {
            self.current = 0;
            self.dead_frames = 0;
            return 0;
        }
        self.dead_frames += frames as u64;
        if self.current == 0 && self.dead_frames >= self.switch_after_frames {
            let mut best = 0;
            for c in 1..channels {
                if rms(c) >= DEAD_CHANNEL_RMS && (best == 0 || energy[c] > energy[best]) {
                    best = c;
                }
            }
            self.current = best;
        }
        self.current
    }
}

/// Build input stream with lock-free callback
///
/// The callback ONLY pushes to the ring buffer.
/// No mutexes, allocations, or DSP.
fn build_input_stream(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    mut producer: HeapProd<f32>,
    channels: usize,
    is_running: Arc<AtomicBool>,
    data_ready: Arc<(Mutex<bool>, Condvar)>,
    err_signal: Arc<Mutex<Option<String>>>,
) -> Result<Stream> {
    let err_fn = move |err: cpal::StreamError| {
        let msg = format!("{}", err);
        eprintln!("[Microphone] Stream error: {}", msg);
        // Publish error to err_signal so the DSP thread can forward to JS.
        // First-error-wins; subsequent errors are dropped to avoid log spam.
        if let Ok(mut slot) = err_signal.lock() {
            if slot.is_none() {
                *slot = Some(msg);
            }
        }
    };

    let sample_rate = config.sample_rate().0;
    let stream = match config.sample_format() {
        SampleFormat::F32 => {
            let mut chooser = ChannelChooser::new(channels, sample_rate);
            let data_ready_f32 = data_ready.clone();
            device.build_input_stream(
                &config.clone().into(),
                move |data: &[f32], _: &cpal::InputCallbackInfo| {
                    if !is_running.load(Ordering::Relaxed) {
                        return;
                    }
                    // REAL-TIME SAFE: Only lock-free push
                    if channels > 1 {
                        let ch = chooser.pick(data, |s| s);
                        for frame in data.chunks_exact(channels) {
                            let _ = producer.try_push(frame[ch]);
                        }
                    } else {
                        let _ = producer.push_slice(data);
                    }
                    // Signal DSP thread
                    let (lock, cvar) = &*data_ready_f32;
                    if let Ok(mut ready) = lock.lock() {
                        *ready = true;
                        cvar.notify_one();
                    }
                },
                err_fn,
                None,
            )?
        }
        SampleFormat::I16 => {
            let data_ready_i16 = data_ready.clone();
            let mut chooser = ChannelChooser::new(channels, sample_rate);
            device.build_input_stream(
                &config.clone().into(),
                move |data: &[i16], _: &cpal::InputCallbackInfo| {
                    if !is_running.load(Ordering::Relaxed) {
                        return;
                    }
                    // REAL-TIME SAFE: Convert and push
                    if channels > 1 {
                        let ch = chooser.pick(data, |s| s as f32 / 32768.0);
                        for frame in data.chunks_exact(channels) {
                            let _ = producer.try_push(frame[ch] as f32 / 32768.0);
                        }
                    } else {
                        for &sample in data {
                            let _ = producer.try_push(sample as f32 / 32768.0);
                        }
                    }
                    // Signal DSP thread
                    let (lock, cvar) = &*data_ready_i16;
                    if let Ok(mut ready) = lock.lock() {
                        *ready = true;
                        cvar.notify_one();
                    }
                },
                err_fn,
                None,
            )?
        }
        SampleFormat::I32 => {
            let data_ready_i32 = data_ready;
            let mut chooser = ChannelChooser::new(channels, sample_rate);
            device.build_input_stream(
                &config.clone().into(),
                move |data: &[i32], _: &cpal::InputCallbackInfo| {
                    if !is_running.load(Ordering::Relaxed) {
                        return;
                    }
                    // REAL-TIME SAFE: Convert and push
                    if channels > 1 {
                        let ch = chooser.pick(data, |s| s as f32 / 2147483648.0);
                        for frame in data.chunks_exact(channels) {
                            let _ = producer.try_push(frame[ch] as f32 / 2147483648.0);
                        }
                    } else {
                        for &sample in data {
                            let _ = producer.try_push(sample as f32 / 2147483648.0);
                        }
                    }
                    // Signal DSP thread
                    let (lock, cvar) = &*data_ready_i32;
                    if let Ok(mut ready) = lock.lock() {
                        *ready = true;
                        cvar.notify_one();
                    }
                },
                err_fn,
                None,
            )?
        }
        format => {
            return Err(anyhow::anyhow!("Unsupported sample format: {:?}", format));
        }
    };

    Ok(stream)
}

impl Drop for MicrophoneStream {
    fn drop(&mut self) {
        self.is_running.store(false, Ordering::SeqCst);
        // Stream will be dropped and stopped automatically
    }
}

#[cfg(test)]
mod tests {
    use super::{normalize_device_name, wait_until_open, ChannelChooser, Opening, DEAD_CHANNEL_SWITCH_SECS};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    // One test: the count is process-wide, so parallel tests would race.
    #[test]
    fn system_audio_waits_until_every_microphone_is_open_or_it_is_stopped() {
        let waiting = |stop: &Arc<AtomicBool>| {
            let stop = stop.clone();
            std::thread::spawn(move || {
                let began = Instant::now();
                wait_until_open(&stop);
                began.elapsed()
            })
        };
        let go = Arc::new(AtomicBool::new(false));
        assert!(waiting(&go).join().unwrap() < Duration::from_millis(40), "nothing is being opened");

        let (first, second) = (Opening::begin(), Opening::begin());
        let system = waiting(&go);
        std::thread::sleep(Duration::from_millis(80));
        drop(first);
        std::thread::sleep(Duration::from_millis(80));
        assert!(!system.is_finished(), "one is still being opened");
        drop(second);
        assert!(system.join().unwrap() >= Duration::from_millis(150));

        // One that never opens: the system audio that is stopped does not wait on.
        let _hangs = Opening::begin();
        let stop = Arc::new(AtomicBool::new(false));
        let system = waiting(&stop);
        std::thread::sleep(Duration::from_millis(30));
        assert!(!system.is_finished());
        stop.store(true, Ordering::SeqCst);
        assert!(system.join().unwrap() < Duration::from_secs(1));
    }

    // 100 Hz keeps "seconds" cheap: one 100-frame buffer = 1 s.
    const RATE: u32 = 100;

    fn interleave(chans: &[&[f32]]) -> Vec<f32> {
        (0..chans[0].len()).flat_map(|i| chans.iter().map(move |c| c[i])).collect()
    }
    fn second(level: f32) -> Vec<f32> {
        (0..RATE).map(|i| if i % 2 == 0 { level } else { -level }).collect()
    }

    #[test]
    fn chooser_keeps_channel_zero_when_it_is_live() {
        let mut ch = ChannelChooser::new(2, RATE);
        // Louder line/hum on input 2 must not steal a working input 1.
        for _ in 0..30 {
            assert_eq!(ch.pick(&interleave(&[&second(0.3), &second(0.9)]), |s| s), 0);
        }
        // Phase-inverted pair: unchanged (averaging would cancel to zero).
        let voice = second(0.3);
        let inverted: Vec<f32> = voice.iter().map(|v| -v).collect();
        assert_eq!(ch.pick(&interleave(&[&voice, &inverted]), |s| s), 0);
    }

    #[test]
    fn chooser_moves_to_a_live_channel_only_after_channel_zero_stays_dead() {
        let mut ch = ChannelChooser::new(2, RATE);
        let buf = interleave(&[&second(0.0), &second(0.3)]);
        // A pause in speech (even 9 s of digital zero) never switches.
        for _ in 0..(DEAD_CHANNEL_SWITCH_SECS - 1) {
            assert_eq!(ch.pick(&buf, |s| s), 0);
        }
        assert_eq!(ch.pick(&buf, |s| s), 1, "dead for the full window: use input 2");
        assert_eq!(ch.pick(&buf, |s| s), 1, "and stay there");
        // Channel 0 carries anything again: straight back, window restarts.
        assert_eq!(ch.pick(&interleave(&[&second(0.3), &second(0.3)]), |s| s), 0);
        assert_eq!(ch.pick(&buf, |s| s), 0);
    }

    #[test]
    fn chooser_stays_on_zero_when_every_channel_is_dead() {
        let mut ch = ChannelChooser::new(4, RATE);
        let silent = interleave(&[&second(0.0), &second(0.0), &second(0.0), &second(0.0)]);
        for _ in 0..(DEAD_CHANNEL_SWITCH_SECS * 2) {
            assert_eq!(ch.pick(&silent, |s| s), 0);
        }
    }

    #[test]
    fn chooser_is_a_no_op_for_mono_and_huge_channel_counts() {
        assert_eq!(ChannelChooser::new(1, RATE).pick(&[0.0f32, 0.0, 0.0], |s| s), 0);
        assert_eq!(ChannelChooser::new(64, RATE).pick(&vec![0.0f32; 64], |s| s), 0);
    }

    #[test]
    fn normalize_strips_wasapi_index_prefix() {
        // cpal on Windows often returns "(2- USB Audio Device)" or similar.
        assert_eq!(normalize_device_name("(2- USB Audio Device)"), "usb audio device");
        assert_eq!(normalize_device_name("(15- Microphone)"), "microphone");
    }

    #[test]
    fn normalize_collapses_unicode_dashes() {
        assert_eq!(normalize_device_name("AirPods Pro – Hands-Free"), "airpods pro - hands-free");
        assert_eq!(normalize_device_name("AirPods Pro — Hands-Free"), "airpods pro - hands-free");
    }

    #[test]
    fn normalize_trims_and_lowercases() {
        assert_eq!(normalize_device_name("  AirPods Pro  "), "airpods pro");
        assert_eq!(normalize_device_name("AIRPODS PRO"), "airpods pro");
    }

    #[test]
    fn normalize_idempotent_on_clean_name() {
        assert_eq!(normalize_device_name("built-in microphone"), "built-in microphone");
    }
}

#[cfg(test)]
mod cpal_panic_guard_tests {
    use super::*;

    #[test]
    fn a_panic_inside_the_guard_is_unavailable_not_an_abort() {
        let r: Option<String> = without_cpal_panic("test", || panic!("could not open property store"));
        assert_eq!(r, None);
    }

    #[test]
    fn values_and_errors_pass_through() {
        assert_eq!(without_cpal_panic("test", || 7), Some(7));
        let r: Option<Result<(), String>> = without_cpal_panic("test", || Err("no device".to_string()));
        assert_eq!(r, Some(Err("no device".to_string())));
    }

    #[test]
    fn the_device_entry_points_go_through_the_guard() {
        // Every main-thread entry that walks cpal devices: the 4 s default
        // poll, the device list, and opening the microphone.
        let src = include_str!("microphone.rs");
        let body = |name: &str| {
            let start = src.find(name).unwrap_or_else(|| panic!("{name} not found"));
            &src[start..start + 400.min(src.len() - start)]
        };
        assert!(body("pub fn default_input_device_name()").contains("without_cpal_panic("));
        assert!(body("pub fn list_input_devices()").contains("without_cpal_panic("));
        assert!(body("pub fn new(device_id: Option<String>) -> Result<Self>").contains("without_cpal_panic("));
    }

    /// Listing the devices must not open one: an input unit asks macOS for the
    /// microphone, and the JS thread then stands still until the user has answered
    /// (8 to 177 s at the first opening of Settings, 2026-12-29).
    #[test]
    fn asking_a_mac_device_about_its_formats_opens_no_input_unit() {
        let src = include_str!("../vendor/cpal/src/host/coreaudio/macos/mod.rs");
        for name in ["    fn supported_configs(", "    fn default_config("] {
            let start = src.find(name).unwrap_or_else(|| panic!("{name} not found"));
            let body = &src[start..start + src[start..].find("\n    }").expect("end of the function")];
            assert!(body.contains("AudioObjectGetPropertyData("), "{name} asks the device");
            assert!(!body.contains("audio_unit_from_device("), "{name} opens an input unit");
        }
    }

    /// A microphone opened by its name is the one cpal's own list has under it, and
    /// one that is not in the last list, or no longer what it was, is not made up.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_microphone_is_found_in_the_last_list() {
        use cpal::platform::DeviceInner::CoreAudio;
        use cpal::traits::{DeviceTrait, HostTrait};
        let names: Vec<_> = super::list_input_devices().unwrap().into_iter().skip(1).map(|(name, _)| name).collect();
        let mut found = 0;
        for name in &names {
            // The microphone of an iPhone nearby comes and goes by itself.
            let Some(short) = super::listed_input_device(name) else { continue };
            let long = cpal::default_host().input_devices().unwrap().find(|d| d.name().is_ok_and(|n| n == *name));
            let Some(long) = long else { continue };
            let (CoreAudio(short), CoreAudio(long)) = (short.as_inner(), long.as_inner());
            assert!(short == long, "{name}: the same device, also when two have one name");
            found += 1;
        }
        assert!(found > 0 || names.is_empty(), "none of {names:?} was found again");
        assert!(super::listed_input_device("No Such Microphone").is_none());

        // Another device answers under that number now.
        let Some((_, device)) = super::LISTED.lock().unwrap().last().cloned() else { return };
        super::LISTED.lock().unwrap().push(("Unplugged".into(), device));
        assert!(super::listed_input_device("Unplugged").is_none());
    }

    /// The short way and cpal's own name the same devices in the same order.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_short_list_is_cpals_list() {
        use cpal::traits::{DeviceTrait, HostTrait};
        let host = cpal::default_host();
        let names = |devices: Vec<cpal::Device>| devices.iter().filter_map(|d| d.name().ok()).collect::<Vec<_>>();
        // A build machine without an audio service has no list at all.
        let (Ok(short), Ok(long)) = (super::input_devices(&host), host.input_devices()) else { return };
        let started = std::time::Instant::now();
        let short = names(short.collect());
        let short_ms = started.elapsed().as_millis();
        let started = std::time::Instant::now();
        let long = names(long.collect());
        println!("{} devices, {} ms instead of {} ms", short.len(), short_ms, started.elapsed().as_millis());
        assert_eq!(short, long);
    }
}
