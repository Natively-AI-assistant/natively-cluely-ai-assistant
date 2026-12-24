use super::core_audio;
use super::sck;
use anyhow::Result;
use ringbuf::HeapCons;

pub use super::sck::active_display_count;
pub use super::sck::list_output_devices;

pub struct SpeakerInput {
    backend: BackendInput,
}

enum BackendInput {
    CoreAudio(core_audio::SpeakerInput),
    Sck(sck::SpeakerInput),
}

/// Device id of a ScreenCaptureKit start that must never touch the Core Audio tap:
/// the app forces it after a crash in a tap start (captureStartGuard.ts). A failure
/// here is final (lib.rs does not retry it on the default device, which is the tap).
pub const SCK_STRICT_DEVICE_ID: &str = "sck-strict";

/// Runs one step of a system-audio start and turns an Objective-C exception raised
/// inside it into an Err. Without this, a selector a macOS lacks (unrecognized
/// selector, issue #249, macOS 14.4.1 on 2026-12-21) or any other NSException in
/// Core Audio or ScreenCaptureKit is uncaught on the capture thread and AppKit
/// terminates the whole app. With it the existing fallbacks run instead. cidre
/// declares every message send "C-unwind", so the exception unwinds through the
/// Rust frames (running their Drops) to the @catch in cidre_try_catch.
pub(crate) fn objc_guard<R>(step: &str, f: impl FnOnce() -> Result<R>) -> Result<R> {
    match cidre::ns::try_catch(f) {
        Ok(result) => result,
        Err(ex) => {
            let reason = ex.reason().map(|r| r.to_string()).unwrap_or_default();
            let msg = format!("{} raised an Objective-C exception {}: {}", step, ex.name().to_string(), reason);
            crate::capture_log::record(format!("[SpeakerInput] {}", msg));
            Err(anyhow::anyhow!(msg))
        }
    }
}

impl SpeakerInput {
    pub fn new(device_id: Option<String>) -> Result<Self> {
        let strict_sck = device_id.as_deref() == Some(SCK_STRICT_DEVICE_ID);
        let force_sck = strict_sck || device_id.as_deref() == Some("sck");
        // The SCK backend reads "sck" as "no particular device"; strict is the same request.
        let device_id = if strict_sck { Some("sck".to_string()) } else { device_id };

        if !force_sck {
            // Try CoreAudio Tap first (Default)
            crate::capture_log::record("[SpeakerInput] Initializing CoreAudio Tap backend...".to_string());
            match objc_guard("CoreAudio tap init", || core_audio::SpeakerInput::new(device_id.clone())) {
                Ok(input) => {
                    crate::capture_log::record("[SpeakerInput] CoreAudio Tap backend initialized.".to_string());
                    return Ok(Self {
                        backend: BackendInput::CoreAudio(input),
                    });
                }
                Err(e) => {
                    crate::capture_log::record(format!("[SpeakerInput] CoreAudio Tap initialization failed: {}. Falling back to ScreenCaptureKit.", e));
                }
            }
        } else {
            crate::capture_log::record("[SpeakerInput] SCK backend explicitly requested.".to_string());
        }

        // Fallback to ScreenCaptureKit
        let input = objc_guard("ScreenCaptureKit init", || sck::SpeakerInput::new(device_id))?;
        Ok(Self {
            backend: BackendInput::Sck(input),
        })
    }

    pub fn stream(self) -> Result<SpeakerStream> {
        match self.backend {
            BackendInput::CoreAudio(input) => {
                let stream = objc_guard("CoreAudio tap start", || input.stream())?;
                Ok(SpeakerStream {
                    backend: BackendStream::CoreAudio(stream),
                })
            }
            BackendInput::Sck(input) => {
                let stream = objc_guard("ScreenCaptureKit start", || input.stream())?;
                Ok(SpeakerStream {
                    backend: BackendStream::Sck(stream),
                })
            }
        }
    }
}

pub struct SpeakerStream {
    backend: BackendStream,
}

enum BackendStream {
    CoreAudio(core_audio::SpeakerStream),
    Sck(sck::SpeakerStream),
}

impl SpeakerStream {
    pub fn sample_rate(&self) -> u32 {
        match &self.backend {
            BackendStream::CoreAudio(s) => s.sample_rate(),
            BackendStream::Sck(s) => s.sample_rate(),
        }
    }

    pub fn take_consumer(&mut self) -> Option<HeapCons<f32>> {
        match &mut self.backend {
            BackendStream::CoreAudio(s) => s.take_consumer(),
            BackendStream::Sck(s) => s.take_consumer(),
        }
    }

    /// The reason the platform stopped the stream underneath us, once.
    /// `None` while healthy. CoreAudio taps have no stop callback of their own;
    /// their route changes are handled by main.ts's default-output watcher.
    pub fn take_stop_error(&self) -> Option<String> {
        match &self.backend {
            BackendStream::CoreAudio(_) => None,
            BackendStream::Sck(s) => s.take_stop_error(),
        }
    }

    /// Which backend actually ended up capturing — the JS side compares this
    /// with what the user requested ("sck") to notice a silent fallback.
    pub fn backend_name(&self) -> &'static str {
        match &self.backend {
            BackendStream::CoreAudio(s) => s.backend_name(),
            BackendStream::Sck(s) => s.backend_name(),
        }
    }

    /// The UID of the one output device this capture hears. None when it hears
    /// every device (ScreenCaptureKit, the global tap, a Multi-Output Device).
    pub fn bound_output(&self) -> Option<&str> {
        match &self.backend {
            BackendStream::CoreAudio(s) => s.bound_output(),
            BackendStream::Sck(_) => None,
        }
    }

    /// Pause the underlying audio stream without destroying it.
    pub fn pause(&mut self) {
        match &mut self.backend {
            BackendStream::CoreAudio(s) => s.pause(),
            BackendStream::Sck(_s) => {
                println!("[SpeakerStream] SCK pause: no-op (managed by capture thread)");
            }
        }
    }

    /// Resume the underlying audio stream.
    /// Returns Err for CoreAudio (needs full recreation); SCK is a no-op.
    pub fn resume(&mut self) -> Result<()> {
        match &mut self.backend {
            BackendStream::CoreAudio(s) => s.resume(),
            BackendStream::Sck(_s) => {
                println!("[SpeakerStream] SCK resume: no-op (stream remains active)");
                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod objc_guard_tests {
    use super::objc_guard;
    use cidre::{ns, objc};

    #[test]
    fn an_objective_c_exception_becomes_an_error() {
        let r: anyhow::Result<u32> = objc_guard("test step", || ns::Exception::raise(ns::str!(c"boom")));
        let msg = r.expect_err("exception must become Err").to_string();
        assert!(msg.contains("test step"), "{msg}");
        assert!(msg.contains("boom"), "{msg}");
    }

    #[test]
    fn an_unrecognized_selector_becomes_an_error() {
        // The 2026-12-21 crash: a selector this macOS lacks, sent to CATapDescription.
        unsafe extern "C-unwind" {
            fn objc_msgSend();
        }
        let r: anyhow::Result<()> = objc_guard("tap init", || {
            let obj = ns::str!(c"probe");
            let sel = unsafe { objc::sel_reg_name(c"nativelyNoSuchSelector:".as_ptr()) };
            unsafe {
                let send: extern "C-unwind" fn(&ns::String, &objc::Sel, usize) =
                    std::mem::transmute(objc_msgSend as *const std::ffi::c_void);
                send(obj, sel, 0);
            }
            Ok(())
        });
        let msg = r.expect_err("unrecognized selector must become Err").to_string();
        assert!(msg.contains("unrecognized selector"), "{msg}");
    }

    #[test]
    fn success_and_plain_errors_pass_through() {
        assert_eq!(objc_guard("ok", || Ok(7)).unwrap(), 7);
        assert!(objc_guard::<()>("err", || Err(anyhow::anyhow!("plain"))).unwrap_err().to_string() == "plain");
    }
}
