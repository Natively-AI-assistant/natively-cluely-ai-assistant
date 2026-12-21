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

impl SpeakerInput {
    pub fn new(device_id: Option<String>) -> Result<Self> {
        let force_sck = device_id.as_deref() == Some("sck");

        if !force_sck {
            // Try CoreAudio Tap first (Default)
            crate::capture_log::record("[SpeakerInput] Initializing CoreAudio Tap backend...".to_string());
            match core_audio::SpeakerInput::new(device_id.clone()) {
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
        let input = sck::SpeakerInput::new(device_id)?;
        Ok(Self {
            backend: BackendInput::Sck(input),
        })
    }

    pub fn stream(self) -> Result<SpeakerStream> {
        match self.backend {
            BackendInput::CoreAudio(input) => {
                let stream = input.stream()?;
                Ok(SpeakerStream {
                    backend: BackendStream::CoreAudio(stream),
                })
            }
            BackendInput::Sck(input) => {
                let stream = input.stream()?;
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
