
// cidre's define_obj_type! transmutes a reference to a pointer inside its
// expansion; the lint can't be scoped to the macro call, only to the file.
#![allow(clippy::useless_transmute)]
// ScreenCaptureKit-based system audio capture
// Uses cidre 0.11.10 API with correct class registration and inner state

use super::stop_signal::StopSignal;
use anyhow::Result;
use cidre::sc::StreamOutput;
use cidre::{api, arc, cm, define_obj_type, dispatch, ns, objc, sc};
use ringbuf::{
    traits::{Producer, Split},
    HeapCons, HeapProd, HeapRb,
};
use std::sync::Arc;

// keep for compatibility
use cidre::core_audio as ca;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGGetActiveDisplayList(max_displays: u32, active_displays: *mut u32, display_count: *mut u32) -> i32;
}

/// Number of active displays. ScreenCaptureKit enumerates NO displays while
/// they are asleep (SCShareableContent comes back empty and a running stream
/// stops with -3815), so main.ts polls this to know when an SCK rebuild can
/// succeed again after a system-initiated stop. 0 on error.
pub fn active_display_count() -> u32 {
    let mut count: u32 = 0;
    let err = unsafe { CGGetActiveDisplayList(0, std::ptr::null_mut(), &mut count) };
    if err != 0 { 0 } else { count }
}

pub fn list_output_devices() -> Result<Vec<(String, String)>> {
    let all_devices = ca::System::devices()?;
    let mut list = Vec::new();
    for device in all_devices {
        if let Ok(cfg) = device.output_stream_cfg() {
            if cfg.number_buffers() > 0 {
                let uid = device.uid().map(|u| u.to_string()).unwrap_or_default();
                let name = device.name().map(|n| n.to_string()).unwrap_or_default();
                if !uid.is_empty() {
                    list.push((uid, name));
                }
            }
        }
    }
    Ok(list)
}

/// Returns the UID of the current macOS default output device, or empty string
/// if none can be resolved. Used by main.ts to detect mid-meeting output route
/// changes (user plugs in headphones, switches to AirPods) — when the default
/// changes, the JS side recreates SystemAudioCapture so the CoreAudio Tap
/// follows the new route instead of capturing silence on the old device.
pub fn default_output_device_uid() -> String {
    match ca::System::default_output_device() {
        Ok(dev) => dev.uid().map(|u| u.to_string()).unwrap_or_default(),
        Err(_) => String::new(),
    }
}

pub struct AudioHandlerInner {
    producer: HeapProd<f32>,
}

define_obj_type!(
    AudioHandler + sc::stream::OutputImpl,
    AudioHandlerInner,
    AUDIO_HANDLER_CLS
);

impl sc::stream::Output for AudioHandler {}

#[objc::add_methods]
impl sc::stream::OutputImpl for AudioHandler {
    extern "C" fn impl_stream_did_output_sample_buf(
        &mut self,
        _cmd: Option<&objc::Sel>,
        _stream: &sc::Stream,
        sample_buf: &mut cm::SampleBuf,
        kind: sc::stream::OutputType,
    ) {
        if kind != sc::stream::OutputType::Audio {
            return;
        }

        // Access inner state safely
        let inner = self.inner_mut();

        match sample_buf.audio_buf_list_in::<1>(cm::sample_buffer::Flags(0), None, None) {
            Ok(buf_list) => {
                let buffer_count = buf_list.list().number_buffers as usize;
                for i in 0..buffer_count {
                    let buffer = &buf_list.list().buffers[i];
                    let data_ptr = buffer.data as *const f32;
                    let byte_count = buffer.data_bytes_size as usize;

                    // Validate sample format (must be f32 aligned)
                    if byte_count == 0 || !byte_count.is_multiple_of(4) {
                        continue;
                    }

                    let float_count = byte_count / 4;

                    if float_count > 0 && !data_ptr.is_null() {
                        unsafe {
                            let slice = std::slice::from_raw_parts(data_ptr, float_count);
                            // Push audio to ring buffer
                            let _pushed = inner.producer.push_slice(slice);
                        }
                    }
                }
            }
            Err(e) => {
                println!("[SystemAudio-SCK] Failed to get audio buffer: {:?}", e);
            }
        }
    }
}

/// SCStreamDelegate. Until 2026-09-11 the stream was created with NO delegate,
/// so a stream the system stopped underneath us was indistinguishable from a
/// silent meeting: the ring buffer just went quiet, JS saw 0 chunks, no error,
/// no recovery. Live-reproduced on macOS 26: display sleep stops the stream
/// with SCStreamErrorDomain -3815 ("Failed to find any displays or windows to
/// capture") and it never resumes — even after the display wakes and audio
/// plays. The same class covers a display unplugged mid-meeting and the user
/// (or macOS) stopping the capture from the screen-sharing menu-bar item.
/// The delegate raises the reason on a shared StopSignal; the DSP loop in
/// lib.rs takes it and surfaces a capture error so main.ts rebuilds the capture.
///
/// The reports are declared here and not taken from cidre: its declaration says
/// the error is always there. macOS 13 also sends nil for it (seen on 13.7.8, an
/// Intel Mac, a minute after its display had slept in a meeting: 3.3.4 read the
/// error's text through nil and the whole app ended).
#[objc::protocol(SCStreamDelegate)]
trait StopReports: objc::Obj {
    #[objc::optional]
    #[objc::msg_send(stream:didStopWithError:)]
    fn stream_did_stop_with_err(&mut self, stream: Option<&sc::Stream>, error: Option<&ns::Error>);

    #[objc::optional]
    #[objc::msg_send(userDidStopStream:)]
    fn user_did_stop_stream(&mut self, stream: Option<&sc::Stream>);
}

pub struct StopDelegateInner {
    signal: Arc<StopSignal>,
}

define_obj_type!(
    StopDelegate + StopReportsImpl,
    StopDelegateInner,
    STOP_DELEGATE_CLS
);

// What `Stream::with_delegate` asks for; none of its methods is used.
impl sc::stream::Delegate for StopDelegate {}
impl StopReports for StopDelegate {}

/// The sentence for a stop. Its beginning is what meetingAudioCore.mjs knows it by.
fn stop_reason(error: Option<&ns::Error>) -> String {
    let Some(error) = error else {
        return "ScreenCaptureKit stopped the system-audio stream (macOS gave no error)".to_string();
    };
    let domain: &ns::String = &error.domain();
    format!(
        "ScreenCaptureKit stopped the system-audio stream ({} code {}): {}",
        domain,
        error.code(),
        error.localized_desc()
    )
}

#[objc::add_methods]
impl StopReportsImpl for StopDelegate {
    extern "C" fn impl_stream_did_stop_with_err(
        &mut self,
        _cmd: Option<&objc::Sel>,
        _stream: Option<&sc::Stream>,
        error: Option<&ns::Error>,
    ) {
        let reason = stop_reason(error);
        println!("[SystemAudio-SCK] {}", reason);
        self.inner_mut().signal.raise(reason);
    }

    extern "C" fn impl_user_did_stop_stream(&mut self, _cmd: Option<&objc::Sel>, _stream: Option<&sc::Stream>) {
        let reason = "ScreenCaptureKit system-audio stream was stopped from the macOS screen-sharing menu".to_string();
        println!("[SystemAudio-SCK] {}", reason);
        self.inner_mut().signal.raise(reason);
    }
}

pub struct SpeakerInput {
    cfg: arc::R<sc::StreamCfg>,
    filter: arc::R<sc::ContentFilter>,
}

impl SpeakerInput {
    pub fn new(device_id: Option<String>) -> Result<Self> {
        // Gate on macOS 13.0+. sc::StreamCfg.set_captures_audio (and the rest of the
        // ScreenCaptureKit audio surface) was introduced in 13.0; on macOS 12 the
        // selector dispatch would abort the process the same way #249 did for
        // CoreAudio on 14.0-14.3. Fail clean so the JS layer can surface
        // "unsupported macOS" instead of a process crash.
        if !ns::ProcessInfo::current().is_os_at_least_version(api::OsVersion {
            major: 13,
            minor: 0,
            patch: 0,
        }) {
            return Err(anyhow::anyhow!(
                "ScreenCaptureKit audio capture requires macOS 13.0+ (current OS lacks SCStreamConfiguration.capturesAudio)"
            ));
        }

        crate::capture_log::record("[SpeakerInput] Initializing ScreenCaptureKit audio capture...".to_string());

        // ScreenCaptureKit captures ALL system audio, not per-device. If the
        // user picked a non-default output device they should be told that
        // this fallback path silently ignores it.
        if let Some(ref id) = device_id {
            if !id.is_empty() && id != "default" && id != "sck" {
                eprintln!(
                    "[SpeakerInput] WARNING: ScreenCaptureKit fallback ignores device_id '{}' — will capture global system audio.",
                    id
                );
            }
        }

        // Get available content (triggers permission check) and wait for the
        // callback on a Condvar instead of polling. Pre-fix this loop slept
        // 100ms × 100 iterations; on a cold TCC dialog the user-perceived
        // hang was up to 10s with no UI feedback. Condvar wakes the instant
        // the callback fires.
        use std::sync::{Arc, Condvar, Mutex};

        type WaitSlot = Mutex<Option<Result<arc::R<sc::ShareableContent>>>>;
        let pair: Arc<(WaitSlot, Condvar)> = Arc::new((Mutex::new(None), Condvar::new()));
        let pair_clone = pair.clone();

        sc::ShareableContent::current_with_ch(move |content_opt, error_opt| {
            let result: Result<arc::R<sc::ShareableContent>> = if let Some(e) = error_opt {
                println!(
                    "[SpeakerInput] ERROR: ScreenCaptureKit access denied: {:?}",
                    e
                );
                Err(anyhow::anyhow!("ScreenCaptureKit access denied: {:?}", e))
            } else if let Some(c) = content_opt {
                Ok(c.retained())
            } else {
                Err(anyhow::anyhow!("SCK callback fired with neither content nor error"))
            };
            let (lock, cvar) = &*pair_clone;
            if let Ok(mut slot) = lock.lock() {
                *slot = Some(result);
                cvar.notify_all();
            }
        });

        let (lock, cvar) = &*pair;
        let mut slot = lock.lock().map_err(|_| anyhow::anyhow!("SCK content lock poisoned"))?;
        let timeout = std::time::Duration::from_secs(10);
        while slot.is_none() {
            let (s, wait_res) = cvar
                .wait_timeout(slot, timeout)
                .map_err(|_| anyhow::anyhow!("SCK wait poisoned"))?;
            slot = s;
            if wait_res.timed_out() {
                println!("[SpeakerInput] Please grant Screen Recording permission in System Settings > Privacy & Security");
                return Err(anyhow::anyhow!(
                    "ScreenCaptureKit content callback never fired (10s) — likely Screen Recording permission denied"
                ));
            }
        }
        let content = slot.take().unwrap()?;

        let displays = content.displays();
        if displays.is_empty() {
            return Err(anyhow::anyhow!("No displays found"));
        }

        let display = &displays[0];
        println!(
            "[SpeakerInput] Using display: {}x{}",
            display.width(),
            display.height()
        );

        // Create filter for desktop audio capture (entire display, no excluded windows)
        let empty_windows = ns::Array::<sc::Window>::new();
        let filter = sc::ContentFilter::with_display_excluding_windows(display, &empty_windows);

        // Configure for audio capture
        let mut cfg = sc::StreamCfg::new();
        cfg.set_captures_audio(true);
        cfg.set_sample_rate(48000);
        cfg.set_channel_count(1); // Mono - SCK doesn't affect system audio output quality
        cfg.set_excludes_current_process_audio(true);
        cfg.set_queue_depth(8);

        // Minimize video overhead
        cfg.set_width(2);
        cfg.set_height(2);
        cfg.set_minimum_frame_interval(cm::Time::new(1, 1)); // 1 FPS

        println!("[SpeakerInput] Config: 48kHz mono, queue_depth=8");

        Ok(Self { cfg, filter })
    }

    #[allow(dead_code)]
    pub fn sample_rate(&self) -> f64 {
        self.cfg.sample_rate() as f64
    }

    pub fn stream(self) -> Result<SpeakerStream> {
        let buffer_size = 1024 * 128;
        let rb = HeapRb::<f32>::new(buffer_size);
        let (producer, consumer) = rb.split();

        let stop_signal = Arc::new(StopSignal::new());
        let delegate = StopDelegate::with(StopDelegateInner {
            signal: stop_signal.clone(),
        });
        let stream = sc::Stream::with_delegate(&self.filter, &self.cfg, delegate.as_ref());

        // Initialize handler
        let inner = AudioHandlerInner { producer };
        let handler = AudioHandler::with(inner);

        let queue = dispatch::Queue::serial_with_ar_pool();

        if let Err(e) = stream.add_stream_output(
            handler.as_ref(),
            sc::stream::OutputType::Audio,
            Some(&queue),
        ) {
            return Err(anyhow::anyhow!(
                "ScreenCaptureKit add_stream_output failed: {:?}",
                e
            ));
        }

        crate::capture_log::record("[SpeakerInput] Starting ScreenCaptureKit stream...".to_string());

        use std::sync::{Condvar, Mutex};

        // Wait on a Condvar instead of polling so we wake the instant the
        // start callback fires (was: 100 × 10ms polls + a stale "2s" log).
        let pair = std::sync::Arc::new((Mutex::new(None::<Result<()>>), Condvar::new()));
        let pair_clone = pair.clone();

        stream.start_with_ch(move |err| {
            let result = if let Some(e) = err {
                println!("[SpeakerInput] ERROR: Stream start FAILED: {:?}", e);
                println!("[SpeakerInput] Check Screen Recording permission in System Settings!");
                Err(anyhow::anyhow!("SCK start failed: {:?}", e))
            } else {
                crate::capture_log::record("[SpeakerInput] ScreenCaptureKit stream started".to_string());
                Ok(())
            };
            let (lock, cvar) = &*pair_clone;
            if let Ok(mut slot) = lock.lock() {
                *slot = Some(result);
                cvar.notify_all();
            }
        });

        let (lock, cvar) = &*pair;
        let mut slot = lock.lock().map_err(|_| anyhow::anyhow!("SCK lock poisoned"))?;
        let timeout = std::time::Duration::from_secs(3);
        while slot.is_none() {
            let (s, wait_res) = cvar
                .wait_timeout(slot, timeout)
                .map_err(|_| anyhow::anyhow!("SCK wait poisoned"))?;
            slot = s;
            if wait_res.timed_out() {
                return Err(anyhow::anyhow!(
                    "SCK start callback never fired (3s) — likely Screen Recording permission denied or revoked"
                ));
            }
        }
        slot.take().unwrap()?;

        Ok(SpeakerStream {
            consumer: Some(consumer),
            stream,
            stop_signal,
            _delegate: delegate,
            _handler: handler,
            _filter: self.filter,
            _cfg: self.cfg,
        })
    }
}

pub struct SpeakerStream {
    consumer: Option<HeapCons<f32>>,
    stream: arc::R<sc::Stream>,
    stop_signal: Arc<StopSignal>,
    // The delegate is only weakly referenced by SCStream; we own it.
    _delegate: arc::R<StopDelegate>,
    _handler: arc::R<AudioHandler>,
    _filter: arc::R<sc::ContentFilter>,
    _cfg: arc::R<sc::StreamCfg>,
}

impl SpeakerStream {
    pub fn sample_rate(&self) -> u32 {
        48000
    }

    pub fn take_consumer(&mut self) -> Option<HeapCons<f32>> {
        self.consumer.take()
    }

    /// The reason the system stopped this stream, once. `None` while healthy.
    pub fn take_stop_error(&self) -> Option<String> {
        self.stop_signal.take()
    }

    pub fn backend_name(&self) -> &'static str {
        "sck"
    }
}

impl Drop for SpeakerStream {
    fn drop(&mut self) {
        use std::sync::{Arc, Condvar, Mutex};

        if self.stop_signal.was_ever_raised() {
            // Already stopped by the system (the DSP loop has usually taken
            // the reason by now, hence the sticky flag); stopCapture on a dead
            // stream only errors back (or never calls back), and the JS
            // recovery path is awaiting this drop before it rebuilds.
            println!("[SpeakerStream] ScreenCaptureKit stream already stopped by the system — skipping stopCapture.");
            return;
        }

        println!("[SpeakerStream] Stopping ScreenCaptureKit stream...");

        let stop_pair = Arc::new((Mutex::new(false), Condvar::new()));
        let pair_clone = stop_pair.clone();

        // An NSException here would be uncaught on this thread and end the app
        // (see macos.rs objc_guard); a failed stop only skips the wait below.
        let stream = &self.stream;
        if let Err(ex) = cidre::ns::try_catch(|| {
            stream.stop_with_ch(move |_| {
                println!("[SpeakerStream] Stream stopped");
                let (lock, cvar) = &*pair_clone;
                let mut stopped = lock.lock().unwrap();
                *stopped = true;
                cvar.notify_one();
            })
        }) {
            crate::capture_log::record(format!(
                "[SpeakerStream] stopCapture raised an Objective-C exception: {}",
                ex.reason().map(|r| r.to_string()).unwrap_or_default()
            ));
            return;
        }

        // Wait for stop completion (max 2 seconds)
        let (lock, cvar) = &*stop_pair;
        let mut stopped = lock.lock().unwrap();
        if !*stopped {
            let result = cvar
                .wait_timeout(stopped, std::time::Duration::from_secs(2))
                .unwrap();
            stopped = result.0;
            if !*stopped {
                println!("[SpeakerStream] WARNING: Stop callback not received after 2s");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::c_void;

    extern "C" {
        fn objc_msgSend();
    }

    /// Sends `stream:didStopWithError:` the way ScreenCaptureKit does, by message
    /// through the Objective-C runtime, and returns what the stream's owner is told.
    fn told_after_stop(error: *const c_void) -> Option<String> {
        let signal = Arc::new(StopSignal::new());
        let mut delegate = StopDelegate::with(StopDelegateInner { signal: signal.clone() });
        let receiver = delegate.as_mut() as *mut StopDelegate as *mut c_void;
        unsafe {
            let sel = objc::sel_reg_name(c"stream:didStopWithError:".as_ptr());
            let send: unsafe extern "C" fn(*mut c_void, &objc::Sel, *const c_void, *const c_void) =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            send(receiver, sel, std::ptr::null(), error);
        }
        assert!(signal.was_ever_raised());
        signal.take()
    }

    /// 3.3.4 ended here with a bad access: macOS 13 reports a stop without an error.
    #[test]
    fn a_stop_without_an_error_is_told_and_ends_nothing() {
        let told = told_after_stop(std::ptr::null()).expect("the stop must be told");
        assert!(told.starts_with("ScreenCaptureKit stopped the system-audio stream "), "{told}");
    }

    #[test]
    fn a_stop_with_an_error_names_its_domain_and_number() {
        let error = ns::Error::with_domain(ns::ErrorDomain::posix(), -3815, None);
        let told = told_after_stop(error.as_ref() as *const ns::Error as *const c_void).expect("the stop must be told");
        assert!(told.starts_with("ScreenCaptureKit stopped the system-audio stream (NSPOSIXErrorDomain code -3815): "), "{told}");
    }

    /// Regression test for the macOS 13.0 gate on SCK audio capture. Pins the contract so
    /// a future cidre refactor that breaks `OsVersion::at_least` doesn't silently let the
    /// fallback crash on macOS 12 hosts (where SCStreamConfiguration.capturesAudio doesn't exist).
    #[test]
    fn os_version_gate_resolves_macos_13_on_modern_hosts() {
        assert!(
            api::OsVersion {
                major: 13,
                minor: 0,
                patch: 0
            }
            .at_least(),
            "macOS 13.0 should report at_least() == true on a >=13.0 host"
        );
    }

    #[test]
    fn os_version_gate_rejects_future_version_sck() {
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

    /// Same contract via ProcessInfo — this is the exact API called from
    /// `SpeakerInput::new` on the SCK side.
    #[test]
    fn process_info_is_os_at_least_13_on_modern_hosts() {
        let pi = ns::ProcessInfo::current();
        assert!(
            pi.is_os_at_least_version(api::OsVersion {
                major: 13,
                minor: 0,
                patch: 0
            }),
            "ProcessInfo.isOperatingSystemAtLeastVersion(13.0) must be true on a >=13.0 host"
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
