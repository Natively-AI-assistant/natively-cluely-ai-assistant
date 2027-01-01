use anyhow::Result;
use ca::aggregate_device_keys as agg_keys;
use cidre::{api, arc, av, cat, cf, core_audio as ca, ns, objc, os};
use cidre::objc::Obj as _;
use ringbuf::{
    traits::{Producer, Split},
    HeapCons, HeapProd, HeapRb,
};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

fn strip_audio_suffix(s: &str) -> &str {
    s.strip_suffix(":output")
        .or_else(|| s.strip_suffix(":input"))
        .unwrap_or(s)
}

/// Which of these device UIDs is the requested output. A Bluetooth headset is two
/// devices, `<address>:input` and `<address>:output`; the microphone is listed
/// first and has no output to tap.
fn output_position(uids: &[String], requested: &str) -> Option<usize> {
    let requested = strip_audio_suffix(requested);
    let same = |uid: &String| strip_audio_suffix(uid).eq_ignore_ascii_case(requested);
    uids.iter()
        .position(|uid| same(uid) && !uid.ends_with(":input"))
        .or_else(|| uids.iter().position(same))
}

struct Ctx {
    format: arc::R<av::AudioFormat>,
    producer: HeapProd<f32>,
    /// What the tap delivers now (SpeakerStream::sample_rate keeps it current).
    channels: Arc<AtomicU32>,
    /// Index of the tap's buffer in the aggregate's input list: the output
    /// device's own input streams come first (verified 2026-10-21: BlackHole 2ch
    /// and 16ch put the tap at 1, built-in speakers at 0).
    tap_index: usize,
}

/// Device id that forces the macOS 14.2 global-tap path on any macOS that
/// supports it. Only the native A/B harness passes it; the app never does.
pub const GLOBAL_TAP_DEVICE_ID: &str = "tap-global";

/// How the process tap is built on this macOS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TapMode {
    /// macOS 14.4+: -[CATapDescription initExcludingProcesses:andDeviceUID:withStream:],
    /// an aggregate clocked by the output device.
    DeviceBound,
    /// macOS 14.2 and 14.3: a plain -init plus the 14.2 properties (every process,
    /// mono mixdown), in an aggregate that holds only the tap. This is what
    /// Interview Coder's audiotee helper ships for 14.2+. Before it these
    /// versions went straight to ScreenCaptureKit, which needs the Screen
    /// Recording permission: a user who had only allowed system audio got none.
    Global,
}

/// `device_bound_available`: this macOS answers every selector the device-bound
/// path sends (device_bound_selectors_present). The version alone is not enough:
/// macOS 14.4.1 (23E224) lacks -initExcludingProcesses:andDeviceUID:withStream:
/// and the call raised "unrecognized selector", an Objective-C exception that
/// killed the app at every meeting start (customer crash report, 2026-12-21).
fn tap_mode(at_least_14_4: bool, at_least_14_2: bool, force_global: bool, device_bound_available: bool) -> Option<TapMode> {
    if at_least_14_4 && !force_global && device_bound_available {
        Some(TapMode::DeviceBound)
    } else if at_least_14_2 {
        Some(TapMode::Global)
    } else {
        None
    }
}

fn os_at_least(major: isize, minor: isize) -> bool {
    ns::ProcessInfo::current().is_os_at_least_version(api::OsVersion { major, minor, patch: 0 })
}

fn responds(obj: &ca::TapDesc, sel: &std::ffi::CStr) -> bool {
    obj.responds_to_sel(unsafe { objc::sel_reg_name(sel.as_ptr()) })
}

/// Every selector the device-bound path sends, checked on a plain instance
/// before any is called (see tap_mode).
const DEVICE_BOUND_SELECTORS: [&std::ffi::CStr; 4] = [
    c"initExcludingProcesses:andDeviceUID:withStream:",
    c"setMono:",
    c"setMixdown:",
    c"setMuteBehavior:",
];

fn device_bound_selectors_present() -> Result<(), &'static str> {
    let probe = ca::TapDesc::new();
    for sel in DEVICE_BOUND_SELECTORS {
        if !responds(&probe, sel) {
            return Err(sel.to_str().unwrap_or("?"));
        }
    }
    Ok(())
}

/// Whether a tap bound to stream 0 of this output hears what is played to it.
/// Measured on macOS 27 (2026-12-23): on a Multi-Output or Aggregate Device the
/// bound tap stays silent even for audio played to that very device. Stream 0 is
/// also only part of an output that has several streams. Those keep the all-device
/// mix, as does an output whose properties cannot be read: a mix that also hears
/// other devices beats losing the other side of the call.
fn bound_tap_hears_output(transport: Option<ca::DeviceTransportType>, output_streams: usize) -> bool {
    match transport {
        None | Some(ca::DeviceTransportType::AGGREGATE) => false,
        Some(_) => output_streams == 1,
    }
}

/// The 14.4 device-bound tap, one mono channel. `every_device` sets `mixdown`,
/// which makes macOS ignore the device binding and mix every process on every
/// device. That mix includes an audio mixer (Wave Link) playing the user's own
/// voice into its virtual microphone, which was then transcribed as the other
/// side (issue #870). `mono` alone gives one channel of the bound output.
fn device_bound_tap_desc(output_uid: &ns::String, every_device: bool) -> arc::R<ca::TapDesc> {
    let mut desc = ca::TapDesc::alloc().init_excluding_processes_and_device(&ns::Array::new(), output_uid, 0);
    desc.set_mono(true);
    desc.set_mixdown(every_device);
    // -[CATapDescription setMuteBehavior:] shipped in the same macOS 14.4 release as
    // the device-bound init above. Don't split this from TapMode::DeviceBound.
    desc.set_mute_behavior(ca::TapMuteBehavior::Unmuted);
    desc
}

/// The 14.2 global tap. Every selector is checked first: calling one this
/// macOS lacks raises an Objective-C exception that kills the app before the
/// ScreenCaptureKit fallback can run (issue #249).
fn global_tap_desc() -> Result<arc::R<ca::TapDesc>> {
    let mut desc = ca::TapDesc::new();
    for sel in [c"setProcesses:", c"setExclusive:", c"setMono:", c"setMixdown:"] {
        if !responds(&desc, sel) {
            return Err(anyhow::anyhow!(
                "CoreAudio global tap unavailable (CATapDescription lacks {})",
                sel.to_string_lossy()
            ));
        }
    }
    // Exclusive with an empty list: every process except none.
    desc.set_processes(&ns::Array::new());
    desc.set_exclusive(true);
    desc.set_mono(true);
    desc.set_mixdown(true);
    if responds(&desc, c"setPrivate:") {
        desc.set_private(true);
    }
    // Unmuted on purpose where the setter exists (14.4+ that lacks the device-bound
    // init lands here too): some macOS versions shipped other defaults, and a muted
    // tap silences the meeting on the user's speakers. 14.2/14.3 have no setter.
    if responds(&desc, c"setMuteBehavior:") {
        desc.set_mute_behavior(ca::TapMuteBehavior::Unmuted);
    }
    Ok(desc)
}

pub struct SpeakerInput {
    tap: ca::TapGuard,
    device: Option<ca::hardware::StartedDevice<ca::AggregateDevice>>,
    _ctx: Box<Ctx>,
    consumer: Option<HeapCons<f32>>,
    current_sample_rate: Arc<AtomicU32>,
    channels: Arc<AtomicU32>,
    /// The one output device this tap hears; None when it hears every device.
    bound_output: Option<String>,
}

impl SpeakerInput {
    pub fn new(device_id: Option<String>) -> Result<Self> {
        // 0. Gate on macOS 14.4+ AND on the selectors themselves. The class exists from 14.2,
        // so [CATapDescription alloc] succeeds there, but invoking
        // -initExcludingProcesses:andDeviceUID:withStream: on a macOS that lacks it throws
        // `unrecognized selector` and tears down the process before our Err can trigger the
        // SCK fallback in macos.rs (issue #249). 14.4 by version is not enough: 14.4.1 (23E224)
        // lacks it too (customer crash report, 2026-12-21). Where it is missing, the global
        // tap is built instead (TapMode::Global), as on 14.2 and 14.3.
        let force_global = device_id.as_deref() == Some(GLOBAL_TAP_DEVICE_ID);
        let at_least_14_4 = os_at_least(14, 4);
        let at_least_14_2 = os_at_least(14, 2);
        // Probe only where it can matter: below 14.2 CATapDescription may not exist at all.
        let device_bound_available = if at_least_14_4 && !force_global {
            match device_bound_selectors_present() {
                Ok(()) => true,
                Err(missing) => {
                    crate::capture_log::record(format!(
                        "[CoreAudioTap] This macOS lacks -[CATapDescription {}]: using the global tap",
                        missing
                    ));
                    false
                }
            }
        } else {
            false
        };
        let Some(mode) = tap_mode(at_least_14_4, at_least_14_2, force_global, device_bound_available) else {
            return Err(anyhow::anyhow!("CoreAudio process tap requires macOS 14.2+"));
        };
        crate::capture_log::record(format!("[CoreAudioTap] Tap mode: {:?}", mode));
        let device_id = if force_global { None } else { device_id };

        // 1. Find the target output device
        let output_device = match device_id {
            Some(ref uid) if !uid.is_empty() && uid != "default" => {
                let devices = ca::System::devices()?;
                let uids: Vec<String> = devices.iter().map(|d| d.uid().map(|u| u.to_string()).unwrap_or_default()).collect();
                match output_position(&uids, uid).map(|i| devices[i]) {
                    Some(device) => device,
                    None => {
                        println!(
                            "[CoreAudioTap] Requested output UID '{}' not found; falling back to default output device",
                            uid
                        );
                        ca::System::default_output_device()?
                    }
                }
            }
            _ => ca::System::default_output_device()?,
        };

        let output_uid = output_device.uid()?;
        crate::capture_log::record(format!("[CoreAudioTap] Target device UID: {}", output_uid));
        let output_uid_ns = ns::String::with_str(&output_uid.to_string());

        // 2. Create a device-scoped tap with explicit mute behavior.
        // Binding the tap to the output UID avoids the aggregate device starting
        // successfully while the tap itself only receives zero-filled buffers.
        // Apple's default is Unmuted but some macOS versions have shipped with
        // inconsistent defaults — set it explicitly to match AudioCap reference.
        let mut bound_output = None;
        let tap_desc = match mode {
            TapMode::DeviceBound => {
                let output_streams = output_device
                    .output_stream_cfg()
                    .map(|cfg| cfg.number_buffers())
                    .unwrap_or(0);
                let every_device = !bound_tap_hears_output(output_device.transport_type().ok(), output_streams);
                crate::capture_log::record(format!(
                    "[CoreAudioTap] Listening to {} (output streams: {})",
                    if every_device { "every output device" } else { "this output device only" },
                    output_streams
                ));
                if !every_device {
                    bound_output = Some(output_uid.to_string());
                }
                device_bound_tap_desc(&output_uid_ns, every_device)
            }
            TapMode::Global => global_tap_desc()?,
        };
        let tap = tap_desc.create_process_tap()?;
        crate::capture_log::record(format!("[CoreAudioTap] Tap created: {:?}", tap.uid()));

        let sub_tap = cf::DictionaryOf::with_keys_values(
            &[ca::sub_device_keys::uid()],
            &[tap.uid().unwrap().as_type_ref()],
        );

        // 3. Create aggregate device descriptor.
        // CoreAudio only accepts `main_sub_device` when the same UID is also present in
        // `sub_device_list`; otherwise HAL silently leaves the main sub-device empty
        // and the tap can start without producing input buffers.
        let agg_name = cf::String::from_str("NativelySystemAudioTap");
        let agg_uid = cf::Uuid::new().to_cf_string();

        let sub_device = cf::DictionaryOf::with_keys_values(
            &[ca::sub_device_keys::uid()],
            &[output_uid.as_type_ref()],
        );
        let sub_device_arr = cf::ArrayOf::from_slice(&[sub_device.as_ref()]);
        let sub_tap_arr = cf::ArrayOf::from_slice(&[sub_tap.as_ref()]);

        let agg_desc = match mode {
            TapMode::DeviceBound => cf::DictionaryOf::with_keys_values(
                &[
                    agg_keys::is_private(),
                    agg_keys::is_stacked(),
                    agg_keys::tap_auto_start(),
                    agg_keys::name(),
                    agg_keys::main_sub_device(),
                    agg_keys::uid(),
                    agg_keys::sub_device_list(),
                    agg_keys::tap_list(),
                ],
                &[
                    cf::Boolean::value_true().as_type_ref(),
                    cf::Boolean::value_false().as_type_ref(),
                    cf::Boolean::value_true().as_type_ref(),
                    agg_name.as_type_ref(),
                    output_uid.as_type_ref(),
                    agg_uid.as_type_ref(),
                    sub_device_arr.as_type_ref(),
                    sub_tap_arr.as_type_ref(),
                ],
            ),
            // The tap alone, no physical device (audiotee's layout): nothing to
            // clock against, and no headset microphone stream in front of it.
            TapMode::Global => cf::DictionaryOf::with_keys_values(
                &[
                    agg_keys::is_private(),
                    agg_keys::is_stacked(),
                    agg_keys::tap_auto_start(),
                    agg_keys::name(),
                    agg_keys::uid(),
                    agg_keys::tap_list(),
                ],
                &[
                    cf::Boolean::value_true().as_type_ref(),
                    cf::Boolean::value_false().as_type_ref(),
                    cf::Boolean::value_true().as_type_ref(),
                    agg_name.as_type_ref(),
                    agg_uid.as_type_ref(),
                    sub_tap_arr.as_type_ref(),
                ],
            ),
        };

        let asbd = tap
            .asbd()
            .map_err(|_| anyhow::anyhow!("Failed to get ASBD from tap"))?;
        let format = av::AudioFormat::with_asbd(&asbd).unwrap();
        crate::capture_log::record(format!(
            "[CoreAudioTap] Format: {}Hz, {}ch",
            asbd.sample_rate, asbd.channels_per_frame
        ));
        let channels = Arc::new(AtomicU32::new(asbd.channels_per_frame));

        let buffer_size = 1024 * 128;
        let rb = HeapRb::<f32>::new(buffer_size);
        let (producer, consumer) = rb.split();

        let current_sample_rate = Arc::new(AtomicU32::new(asbd.sample_rate as u32));

        // The aggregate lists the output device's own input streams before the
        // tap. A USB headset or AirPods in call mode has a microphone stream
        // there; built-in speakers have none.
        let tap_index = match mode {
            TapMode::DeviceBound => output_device
                .input_stream_cfg()
                .map(|cfg| cfg.number_buffers())
                .unwrap_or(0),
            TapMode::Global => 0,
        };
        crate::capture_log::record(format!("[CoreAudioTap] Output device input streams: {} (tap buffer index {})", tap_index, tap_index));

        let mut ctx = Box::new(Ctx {
            format,
            producer,
            channels: channels.clone(),
            tap_index,
        });

        crate::capture_log::record("[CoreAudioTap] Creating aggregate device...".to_string());
        let agg_device = ca::AggregateDevice::with_desc(&agg_desc)?;

        crate::capture_log::record("[CoreAudioTap] Aggregate device created; creating IO proc...".to_string());
        let proc_id = agg_device.create_io_proc_id(proc, Some(&mut *ctx))?;
        crate::capture_log::record("[CoreAudioTap] Starting aggregate device...".to_string());
        let started_device = ca::device_start(agg_device, Some(proc_id))?;
        crate::capture_log::record("[CoreAudioTap] Aggregate device started successfully".to_string());

        // We now return the fully started device inside Ok.
        // If anything above fails, it yields an Err(), triggering SCK fallback smoothly!
        Ok(Self {
            tap,
            device: Some(started_device),
            _ctx: ctx,
            consumer: Some(consumer),
            current_sample_rate,
            channels,
            bound_output,
        })
    }

    pub fn stream(self) -> Result<SpeakerStream> {
        Ok(SpeakerStream {
            consumer: self.consumer,
            _device: self.device,
            _ctx: self._ctx,
            _tap: self.tap,
            current_sample_rate: self.current_sample_rate,
            channels: self.channels,
            bound_output: self.bound_output,
        })
    }
}

extern "C" fn proc(
    _device: ca::Device,
    _now: &cat::AudioTimeStamp,
    input_data: &cat::AudioBufList<1>,
    _input_time: &cat::AudioTimeStamp,
    _output_data: &mut cat::AudioBufList<1>,
    _output_time: &cat::AudioTimeStamp,
    ctx: Option<&mut Ctx>,
) -> os::Status {
    let ctx = ctx.unwrap();

    // The aggregate's input is the output device's own input streams FIRST, then
    // the tap. Reading buffers[0] only worked while the output device had no input
    // (built-in speakers). On a USB headset, AirPods in call mode or any device
    // with a microphone, buffers[0] is that microphone: the "system audio" channel
    // heard the user, the far side was never transcribed.
    let Some(tap_buffer) = tap_buffer(input_data, ctx.tap_index, ctx.channels.load(Ordering::Acquire)) else {
        return os::Status::NO_ERR;
    };

    if ctx.format.common_format() == av::audio::CommonFormat::PcmF32 {
        let byte_count = tap_buffer.data_bytes_size as usize;
        let float_count = byte_count / std::mem::size_of::<f32>();

        if float_count > 0 && !tap_buffer.data.is_null() {
            let data =
                unsafe { std::slice::from_raw_parts(tap_buffer.data as *const f32, float_count) };

            let actual_ch = tap_buffer.number_channels.max(1);

            push_audio(ctx, data, actual_ch);
        }
    }

    os::Status::NO_ERR
}

/// The tap's buffer in the aggregate device's input list. Expected at
/// `tap_index` (the output device's input stream count) with the tap's channel
/// count; if the layout ever differs, the last buffer with that channel count.
/// None rather than a guess: a wrong pick would transcribe the user's own mic
/// as the other side.
fn tap_buffer(
    input_data: &cat::AudioBufList<1>,
    tap_index: usize,
    tap_channels: u32,
) -> Option<&cat::AudioBuf> {
    let count = input_data.number_buffers as usize;
    if count == 0 {
        return None;
    }
    // `AudioBufList<1>` declares one entry; CoreAudio writes `number_buffers`.
    let buffers = unsafe { std::slice::from_raw_parts(input_data.buffers.as_ptr(), count) };
    let want = tap_channels.max(1);
    match buffers.get(tap_index) {
        Some(b) if b.number_channels == want => Some(b),
        _ => buffers.iter().rev().find(|b| b.number_channels == want),
    }
}

#[inline(always)]
fn push_audio(ctx: &mut Ctx, data: &[f32], channels: u32) {
    if channels <= 1 {
        let _pushed = ctx.producer.push_slice(data);
    } else {
        let ch = channels as usize;
        let frame_count = data.len() / ch;
        for i in 0..frame_count {
            let base = i * ch;
            let mut sum: f32 = 0.0;
            for c in 0..ch {
                sum += data[base + c];
            }
            let mono = sum / channels as f32;
            let _ = ctx.producer.try_push(mono);
        }
    }
}

pub struct SpeakerStream {
    consumer: Option<HeapCons<f32>>,
    _device: Option<ca::hardware::StartedDevice<ca::AggregateDevice>>,
    _ctx: Box<Ctx>,
    _tap: ca::TapGuard,
    current_sample_rate: Arc<AtomicU32>,
    channels: Arc<AtomicU32>,
    bound_output: Option<String>,
}

impl SpeakerStream {
    /// The rate the tap delivers now, from the tap's own format (not the aggregate
    /// device's rate, which an all-device tap does not follow in its format). A
    /// bound tap follows its device: AirPods going into call mode turn it from
    /// 48 kHz mono into 24 kHz stereo, and it stays stereo afterwards (measured on
    /// macOS 27, 2026-12-24). With the format read once at the start, the IO proc
    /// refused every buffer from then on. A HAL call: not for the IO proc.
    pub fn sample_rate(&self) -> u32 {
        if let Ok(asbd) = self._tap.asbd() {
            if asbd.sample_rate >= 1.0 && asbd.channels_per_frame > 0 {
                let rate = asbd.sample_rate as u32;
                let channels = self.channels.swap(asbd.channels_per_frame, Ordering::AcqRel);
                if self.current_sample_rate.swap(rate, Ordering::AcqRel) != rate || channels != asbd.channels_per_frame {
                    crate::capture_log::record(format!("[CoreAudioTap] Format is now {}Hz, {}ch", rate, asbd.channels_per_frame));
                }
            }
        }
        self.current_sample_rate.load(Ordering::Acquire)
    }

    pub fn take_consumer(&mut self) -> Option<HeapCons<f32>> {
        self.consumer.take()
    }

    pub fn backend_name(&self) -> &'static str {
        "coreaudio"
    }

    pub fn bound_output(&self) -> Option<&str> {
        self.bound_output.as_deref()
    }

    /// Pause the aggregate device without destroying it.
    /// Allows fast restart without the 1-second audio mute.
    /// NOTE: This is a one-way operation for CoreAudio — resume() is not supported.
    pub fn pause(&mut self) {
        self._device = None;
        println!("[CoreAudioTap] Device paused (aggregate device preserved in HAL)");
    }

    /// Resume is not supported for CoreAudio aggregate devices — they must be fully recreated.
    /// Callers should detect this and recreate the SpeakerInput/SpeakerStream.
    pub fn resume(&mut self) -> Result<()> {
        if self._device.is_none() {
            println!(
                "[CoreAudioTap] Resume not supported — aggregate device needs full recreation"
            );
            return Err(anyhow::anyhow!(
                "CoreAudio aggregate device resume not supported — recreate required"
            ));
        }
        Ok(())
    }
}

impl Drop for SpeakerStream {
    fn drop(&mut self) {
        // `_device` is stopped when dropped — either by explicit `pause()` (which sets it to None)
        // or when `SpeakerStream` itself is destroyed. No explicit teardown needed.
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn buf(channels: u32, data: &mut [f32]) -> cat::AudioBuf {
        cat::AudioBuf {
            number_channels: channels,
            data_bytes_size: std::mem::size_of_val(data) as u32,
            data: data.as_mut_ptr() as *mut u8,
        }
    }

    /// An output device with a microphone (USB headset, AirPods in call mode)
    /// puts its own input first; the tap must still be the buffer we read.
    #[test]
    fn tap_buffer_skips_the_output_devices_own_input_streams() {
        let mut mic = [0.5f32; 8];
        let mut tap = [0.25f32; 4];
        let list = cat::AudioBufList::<2> {
            number_buffers: 2,
            buffers: [buf(2, &mut mic), buf(1, &mut tap)],
        };
        let as_one = unsafe { &*(&list as *const cat::AudioBufList<2> as *const cat::AudioBufList<1>) };
        let chosen = tap_buffer(as_one, 1, 1).expect("a buffer");
        assert_eq!(chosen.number_channels, 1);
        assert_eq!(chosen.data, tap.as_mut_ptr() as *mut u8);
    }

    /// Output-only device (built-in speakers): the tap is the only buffer.
    #[test]
    fn tap_buffer_is_the_only_buffer_on_an_output_only_device() {
        let mut tap = [0.25f32; 4];
        let list = cat::AudioBufList::<1> { number_buffers: 1, buffers: [buf(1, &mut tap)] };
        assert_eq!(tap_buffer(&list, 0, 1).expect("a buffer").data, tap.as_mut_ptr() as *mut u8);
        let empty = cat::AudioBufList::<1> { number_buffers: 0, buffers: [buf(1, &mut tap)] };
        assert!(tap_buffer(&empty, 0, 1).is_none());
    }

    /// A stale index (layout changed after setup) still finds the tap by its
    /// channel count, and never falls back to a buffer that is not the tap.
    #[test]
    fn tap_buffer_never_returns_the_microphone_stream() {
        let mut mic = [0.5f32; 8];
        let mut tap = [0.25f32; 4];
        let list = cat::AudioBufList::<2> {
            number_buffers: 2,
            buffers: [buf(1, &mut tap), buf(2, &mut mic)],
        };
        let as_one = unsafe { &*(&list as *const cat::AudioBufList<2> as *const cat::AudioBufList<1>) };
        assert_eq!(tap_buffer(as_one, 1, 1).expect("the tap").data, tap.as_mut_ptr() as *mut u8);
        // AirPods in call mode: the tap itself went from one channel to two.
        let mut two = [0.25f32; 8];
        let changed = cat::AudioBufList::<1> { number_buffers: 1, buffers: [buf(2, &mut two)] };
        assert_eq!(tap_buffer(&changed, 0, 2).expect("the tap").data, two.as_mut_ptr() as *mut u8);
        let only_mic = cat::AudioBufList::<1> { number_buffers: 1, buffers: [buf(2, &mut mic)] };
        assert!(tap_buffer(&only_mic, 0, 1).is_none());
    }

    /// AirPods chosen in Settings: the microphone half came first and was tapped.
    #[test]
    fn a_bluetooth_headset_is_captured_on_its_output_half() {
        let uids: Vec<String> = ["BuiltInMicrophoneDevice", "A4-F6:input", "A4-F6:output", "BuiltInSpeakerDevice"].map(String::from).into();
        assert_eq!(output_position(&uids, "A4-F6:output"), Some(2));
        assert_eq!(output_position(&uids, "a4-f6"), Some(2));
        assert_eq!(output_position(&uids, "BuiltInSpeakerDevice"), Some(3));
        assert_eq!(output_position(&uids[..2], "A4-F6:output"), Some(1), "only the microphone half is there");
        assert_eq!(output_position(&uids, "gone"), None);
    }

    /// Issue #870: with `mixdown` set, macOS ignores the device binding and mixes
    /// every process on every device. Wave Link playing the user's voice into its
    /// virtual microphone was then transcribed as the other side.
    #[test]
    fn a_bound_tap_does_not_ask_for_the_all_device_mixdown() {
        if !os_at_least(14, 4) || device_bound_selectors_present().is_err() {
            return;
        }
        let uid = ns::String::with_str("BuiltInSpeakerDevice");
        let desc = device_bound_tap_desc(&uid, false);
        assert!(!desc.is_mixdown(), "mixdown turns the bound tap into an all-device tap");
        assert!(desc.is_mono(), "the DSP loop reads one channel");
        assert_eq!(desc.device_uid().map(|u| u.to_string()).as_deref(), Some("BuiltInSpeakerDevice"));

        // Outputs a bound tap cannot hear keep the all-device mix.
        assert!(device_bound_tap_desc(&uid, true).is_mixdown());
    }

    /// Binding is only for outputs where a bound tap hears the audio.
    #[test]
    fn multi_output_and_multi_stream_outputs_keep_the_all_device_mix() {
        use ca::DeviceTransportType as T;
        for t in [T::BUILT_IN, T::USB, T::BLUETOOTH, T::DISPLAY_PORT, T::VIRTUAL] {
            assert!(bound_tap_hears_output(Some(t), 1));
        }
        assert!(!bound_tap_hears_output(Some(T::AGGREGATE), 1), "Multi-Output Device");
        assert!(!bound_tap_hears_output(Some(T::USB), 2), "stream 0 is only part of it");
        assert!(!bound_tap_hears_output(None, 1), "unreadable properties");
    }

    /// Regression test for issue #249: pins the runtime version-gate contract.
    /// `OsVersion::at_least()` resolves via `__isPlatformVersionAtLeast`, so this also proves
    /// that the C entrypoint is linked and the compile-time `cidre::api` surface used by
    /// `SpeakerInput::new` is wired correctly. Test host is macOS 14.4+ (Darwin 25.x).
    #[test]
    fn tap_mode_device_bound_from_14_4_global_on_14_2_and_14_3_none_below() {
        assert_eq!(tap_mode(true, true, false, true), Some(TapMode::DeviceBound));
        assert_eq!(tap_mode(false, true, false, false), Some(TapMode::Global));
        assert_eq!(tap_mode(false, false, false, false), None);
        // The harness can force the 14.2 path on a newer macOS, never below 14.2.
        assert_eq!(tap_mode(true, true, true, true), Some(TapMode::Global));
        assert_eq!(tap_mode(false, false, true, false), None);
    }

    #[test]
    fn tap_mode_global_when_this_macos_lacks_the_device_bound_selectors() {
        // macOS 14.4.1 (23E224): 14.4 by version, no -initExcludingProcesses:andDeviceUID:withStream:.
        assert_eq!(tap_mode(true, true, false, false), Some(TapMode::Global));
    }

    #[test]
    fn device_bound_selectors_present_on_this_development_mac() {
        // This Mac runs a macOS where the device-bound tap works; the probe must agree,
        // or every user on a current macOS would silently lose the device-bound tap.
        if os_at_least(14, 4) {
            assert_eq!(device_bound_selectors_present(), Ok(()));
        }
    }

    #[test]
    fn os_version_gate_resolves_macos_14_4_on_modern_hosts() {
        // 14.4 must be reported true on a modern host (14.4+). If this flips, the gate is broken.
        assert!(
            api::OsVersion {
                major: 14,
                minor: 4,
                patch: 0
            }
            .at_least(),
            "macOS 14.4 should report at_least() == true on a >=14.4 host"
        );
    }

    /// Inverse direction: a fictitious far-future macOS must report false. Proves we
    /// aren't accidentally short-circuiting to always-true.
    #[test]
    fn os_version_gate_rejects_future_version() {
        assert!(
            !api::OsVersion {
                major: 99,
                minor: 0,
                patch: 0
            }
            .at_least(),
            "macOS 99.0 must not report at_least() == true"
        );
    }

    /// Same contract via ProcessInfo (the API actually called from SpeakerInput::new).
    /// Locks in that the cidre selector binding matches Foundation's
    /// -[NSProcessInfo isOperatingSystemAtLeastVersion:] on this host.
    #[test]
    fn process_info_is_os_at_least_14_4_on_modern_hosts() {
        let pi = ns::ProcessInfo::current();
        assert!(
            pi.is_os_at_least_version(api::OsVersion {
                major: 14,
                minor: 4,
                patch: 0
            }),
            "ProcessInfo.isOperatingSystemAtLeastVersion(14.4) must be true on a >=14.4 host"
        );
        assert!(
            !pi.is_os_at_least_version(api::OsVersion {
                major: 99,
                minor: 0,
                patch: 0
            }),
            "ProcessInfo.isOperatingSystemAtLeastVersion(99.0) must be false"
        );
    }
}
