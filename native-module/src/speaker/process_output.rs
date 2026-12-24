//! macOS: which apps are playing to which output device, and how loud. The
//! evidence for the "Meeting Audio on Another Device" warning
//! (electron/audio/outputRouteProbe.ts), the counterpart of the Windows
//! per-endpoint output peaks: a system-audio tap hears one output device, so a
//! meeting app set to another one is not transcribed (issue #870).
//!
//! The process list alone is not evidence. Measured on macOS 27 (2026-12-24): a
//! process that only RECORDS from a device with an output side (a USB headset's
//! microphone, a virtual cable) reports "running output" and lists that device
//! as an output device too. `OutputMeter` settles it: a tap on those
//! processes and that one device reads 0.0 there, and the real level where the
//! app plays, whatever other apps play to the same device.

use anyhow::{anyhow, Result};
use cidre::core_audio::{self as ca, aggregate_device_keys as agg_keys};
use cidre::objc::Obj as _;
use cidre::{cat, cf, ns, objc, os};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long a meter's tap stays open at least. On a Bluetooth output, a tap
/// created and destroyed within 1-2 s can stall coreaudiod's HAL lock and freeze
/// the whole machine (main.ts, _audioTestSystemProbeTimer), so a meter is held
/// open between readings and is never that short-lived.
const MIN_OPEN: Duration = Duration::from_secs(3);

pub struct PlayingProcess {
    pub pid: i32,
    pub bundle_id: Option<String>,
    pub uses_mic: bool,
    /// UIDs of the devices it may be playing to (see the module note).
    pub device_ids: Vec<String>,
}

/// Every process CoreAudio reports as running output. Read-only: starts no
/// audio IO. Empty before macOS 14, which has no process list.
pub fn playing_processes() -> Vec<PlayingProcess> {
    // Not cidre's output_addr(): in 0.11.10 it asks for the INPUT scope.
    let outputs = ca::PropSelector::PROCESS_DEVICES.addr(ca::PropScope::OUTPUT, ca::PropElement::MAIN);
    ca::System::processes()
        .unwrap_or_default()
        .iter()
        .filter(|p| p.is_running_output().unwrap_or(false))
        .filter_map(|p| {
            let devices: Vec<ca::Device> = p.prop_vec(&outputs).ok()?;
            Some(PlayingProcess {
                pid: p.pid().ok()?,
                bundle_id: p.bundle_id().ok().map(|b| b.to_string()).filter(|s| !s.is_empty()),
                uses_mic: p.is_running_input().unwrap_or(false),
                device_ids: devices.iter().filter_map(|d| d.uid().ok()).map(|u| u.to_string()).collect(),
            })
        })
        .collect()
}

/// How loud some processes play to one output device. Never mutes them. The tap
/// is opened, held and closed on its own thread: neither end can block the caller.
pub struct OutputMeter {
    peak: Arc<AtomicU32>,
    error: Arc<Mutex<Option<String>>>,
    /// Dropped to close the tap.
    _open: mpsc::Sender<()>,
}

impl OutputMeter {
    pub fn open(pids: Vec<i32>, device_uid: String) -> Self {
        let peak = Arc::new(AtomicU32::new(0));
        let error = Arc::new(Mutex::new(None));
        let (open, closed) = mpsc::channel::<()>();
        let (peak_in, error_in) = (peak.clone(), error.clone());
        std::thread::spawn(move || {
            // Closed again before the thread ran: open nothing.
            if closed.try_recv() == Err(mpsc::TryRecvError::Disconnected) {
                return;
            }
            match super::macos::objc_guard("App output meter", || open_tap(&pids, &device_uid, peak_in)) {
                Ok(tap) => {
                    let opened = Instant::now();
                    let _ = closed.recv();
                    std::thread::sleep(MIN_OPEN.saturating_sub(opened.elapsed()));
                    drop(tap);
                }
                Err(e) => {
                    if let Ok(mut slot) = error_in.lock() {
                        *slot = Some(e.to_string());
                    }
                }
            }
        });
        OutputMeter { peak, error, _open: open }
    }

    /// The loudest sample (0.0-1.0) since the last call.
    pub fn take_peak(&self) -> f32 {
        f32::from_bits(self.peak.swap(0, Ordering::Relaxed))
    }

    /// Why the tap could not be opened; None while it works.
    pub fn error(&self) -> Option<String> {
        self.error.lock().ok().and_then(|e| e.clone())
    }
}

/// An open tap. Fields drop in order: IO stopped, tap destroyed, then the peak
/// the IO proc writes to.
struct OpenTap {
    _started: ca::hardware::StartedDevice<ca::AggregateDevice>,
    _tap: ca::TapGuard,
    _peak: Box<Arc<AtomicU32>>,
}

fn open_tap(pids: &[i32], device_uid: &str, peak: Arc<AtomicU32>) -> Result<OpenTap> {
    let processes: Vec<_> = pids
        .iter()
        .filter_map(|pid| ca::Process::with_pid(*pid).ok())
        .filter(|p| p.0 != ca::Obj::UNKNOWN)
        .map(|p| ns::Number::with_u32(p.0 .0))
        .collect();
    if processes.is_empty() {
        return Err(anyhow!("the processes have ended"));
    }

    // A selector this macOS lacks raises an exception (14.4.1, see core_audio.rs).
    let probe = ca::TapDesc::new();
    for sel in [c"initWithProcesses:andDeviceUID:withStream:", c"setPrivate:", c"setMuteBehavior:"] {
        if !probe.responds_to_sel(unsafe { objc::sel_reg_name(sel.as_ptr()) }) {
            return Err(anyhow!("CATapDescription lacks {}", sel.to_string_lossy()));
        }
    }
    let mut desc = ca::TapDesc::with_processes_and_device(
        &ns::Array::from_slice_retained(&processes),
        &ns::String::with_str(device_uid),
        0,
    );
    desc.set_private(true);
    desc.set_mute_behavior(ca::TapMuteBehavior::Unmuted);

    let mut peak = Box::new(peak);
    let tap = desc.create_process_tap()?;
    if !tap.asbd()?.format_flags.contains(cat::AudioFormatFlags::IS_FLOAT) {
        return Err(anyhow!("tap format is not float"));
    }
    let tap_uid = tap.uid()?;
    let sub_tap = cf::DictionaryOf::with_keys_values(&[ca::sub_device_keys::uid()], &[tap_uid.as_type_ref()]);
    let sub_taps = cf::ArrayOf::from_slice(&[sub_tap.as_ref()]);
    let name = cf::String::from_str("NativelyOutputLevel");
    let uid = cf::Uuid::new().to_cf_string();
    let aggregate = ca::AggregateDevice::with_desc(&cf::DictionaryOf::with_keys_values(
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
            name.as_type_ref(),
            uid.as_type_ref(),
            sub_taps.as_type_ref(),
        ],
    ))?;
    let proc_id = aggregate.create_io_proc_id(meter, Some(&mut *peak))?;
    let started = ca::device_start(aggregate, Some(proc_id))?;
    Ok(OpenTap { _started: started, _tap: tap, _peak: peak })
}

extern "C" fn meter(
    _device: ca::Device,
    _now: &cat::AudioTimeStamp,
    input: &cat::AudioBufList<1>,
    _input_time: &cat::AudioTimeStamp,
    _output: &mut cat::AudioBufList<1>,
    _output_time: &cat::AudioTimeStamp,
    peak: Option<&mut Arc<AtomicU32>>,
) -> os::Status {
    let (Some(peak), buffer) = (peak, &input.buffers[0]) else { return os::Status::NO_ERR };
    if input.number_buffers == 0 || buffer.data.is_null() {
        return os::Status::NO_ERR;
    }
    let len = buffer.data_bytes_size as usize / std::mem::size_of::<f32>();
    // SAFETY: CoreAudio owns `len` float samples at `data` for this callback (format checked above).
    let samples = unsafe { std::slice::from_raw_parts(buffer.data as *const f32, len) };
    let loudest = samples.iter().fold(0.0f32, |max, s| max.max(s.abs()));
    // Non-negative floats compare like their bits.
    peak.fetch_max(loudest.to_bits(), Ordering::Relaxed);
    os::Status::NO_ERR
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_process_that_is_gone_is_an_error_not_a_level() {
        // pid -1 has no CoreAudio process object, so no tap is opened.
        let meter = OutputMeter::open(vec![-1], "no-such-device".to_string());
        let until = Instant::now() + Duration::from_secs(5);
        while meter.error().is_none() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(meter.error().is_some());
        assert_eq!(meter.take_peak(), 0.0);
    }

    #[test]
    fn reading_the_peak_starts_the_next_one_from_zero() {
        let (open, _closed) = mpsc::channel();
        let meter = OutputMeter { peak: Arc::new(AtomicU32::new(0.25f32.to_bits())), error: Arc::default(), _open: open };
        assert_eq!(meter.take_peak(), 0.25);
        assert_eq!(meter.take_peak(), 0.0);
    }

    #[test]
    fn listing_processes_never_fails() {
        for p in playing_processes() {
            assert!(p.pid > 0);
            assert!(p.device_ids.iter().all(|d| !d.is_empty()));
        }
    }
}
