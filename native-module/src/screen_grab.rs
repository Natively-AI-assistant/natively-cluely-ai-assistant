//! One monitor's picture, for a screenshot on Windows.
//!
//! Electron's desktopCapturer sets up DXGI desktop duplication for every single
//! picture, on the main process's thread: 0.6-1.3 s in which the whole app
//! stood still, on a laptop with two graphics adapters (2026-12-29). A GDI copy
//! of the screen is the same picture (Chromium's own fallback does it) in about
//! 20 ms, here on a worker thread. Windows kept out of screen capture
//! (WDA_EXCLUDEFROMCAPTURE) are missing from it in the same way.
//!
//! Null, and the caller goes on with desktopCapturer: no monitor of about that
//! size starts there, the copy fails (locked screen), or it is black all over
//! (an exclusive full-screen game). macOS and Linux always answer null.

use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Task};
use napi_derive::napi;

/// Larger than any monitor (16K x 16K), so that a wrong size cannot ask for gigabytes.
const MAX_EDGE: i32 = 16_384;

/// Electron knows a monitor in whole points, rounded up, and so asks for a few
/// pixels too many: 2561 x 1601 for a 2560 x 1600 one at 150 %.
const ROUNDED_UP: i32 = 16;

/// One monitor's picture, in the monitor's own size.
#[napi(object)]
pub struct MonitorPicture {
    pub width: i32,
    pub height: i32,
    /// Blue, green, red, 255; rows from the top.
    pub bgra: Buffer,
}

pub struct GrabMonitorTask {
    rect: (i32, i32, i32, i32),
}

impl Task for GrabMonitorTask {
    type Output = Option<(i32, i32, Vec<u8>)>;
    type JsValue = Option<MonitorPicture>;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let (x, y, width, height) = self.rect;
        if !(1..=MAX_EDGE).contains(&width) || !(1..=MAX_EDGE).contains(&height) {
            return Ok(None);
        }
        // No catch_unwind around compute() in napi: a panic would end the app.
        let picture = std::panic::catch_unwind(|| imp::grab(x, y, width, height)).unwrap_or(None);
        Ok(picture.and_then(|(width, height, bgra)| Some((width, height, opaque_unless_black(bgra)?))))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output.map(|(width, height, bgra)| MonitorPicture { width, height, bgra: bgra.into() }))
    }
}

/// The monitor that starts at this place, in physical pixels.
#[napi(ts_return_type = "Promise<MonitorPicture | null>")]
pub fn grab_monitor(x: i32, y: i32, width: i32, height: i32) -> AsyncTask<GrabMonitorTask> {
    AsyncTask::new(GrabMonitorTask { rect: (x, y, width, height) })
}

/// The size of the monitor that starts at x, y, if it is the one asked for. `monitors`: left, top, width, height.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn size_there(monitors: &[(i32, i32, i32, i32)], x: i32, y: i32, width: i32, height: i32) -> Option<(i32, i32)> {
    let (_, _, w, h) = *monitors.iter().find(|m| (m.0, m.1) == (x, y))?;
    let near = |asked: i32, is: i32| is > 0 && (0..=ROUNDED_UP).contains(&(asked - is));
    (near(width, w) && near(height, h)).then_some((w, h))
}

/// GDI leaves the fourth byte at 0, which would be a transparent picture.
fn opaque_unless_black(mut bgra: Vec<u8>) -> Option<Vec<u8>> {
    let mut seen = 0u8;
    for pixel in bgra.chunks_exact_mut(4) {
        seen |= pixel[0] | pixel[1] | pixel[2];
        pixel[3] = 255;
    }
    (seen != 0).then_some(bgra)
}

#[cfg(target_os = "windows")]
mod imp {
    use windows::Win32::Foundation::{BOOL, LPARAM, RECT, TRUE};
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GdiFlush, GetDC,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HDC, HMONITOR,
        SRCCOPY,
    };

    unsafe extern "system" fn note(_: HMONITOR, _: HDC, rect: *mut RECT, out: LPARAM) -> BOOL {
        // SAFETY: `out` is the Vec of monitors(), alive for the whole enumeration.
        let r = *rect;
        (*(out.0 as *mut Vec<Monitor>)).push((r.left, r.top, r.right - r.left, r.bottom - r.top));
        TRUE
    }

    type Monitor = (i32, i32, i32, i32);

    pub fn monitors() -> Vec<Monitor> {
        let mut found: Vec<Monitor> = Vec::new();
        // SAFETY: the callback only runs inside this call.
        unsafe {
            let _ = EnumDisplayMonitors(None, None, Some(note), LPARAM(&mut found as *mut Vec<Monitor> as isize));
        }
        found
    }

    pub fn grab(x: i32, y: i32, width: i32, height: i32) -> Option<(i32, i32, Vec<u8>)> {
        let (width, height) = super::size_there(&monitors(), x, y, width, height)?;
        // SAFETY: every handle made here is released on every way out; `bits` belongs to
        // the bitmap and is read before that is deleted.
        unsafe {
            let screen = GetDC(None);
            if screen.is_invalid() {
                return None;
            }
            let memory = CreateCompatibleDC(screen);
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height, // rows from the top
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
            let mut picture = None;
            if let Ok(bitmap) = CreateDIBSection(memory, &info, DIB_RGB_COLORS, &mut bits, None, 0) {
                let before = SelectObject(memory, bitmap);
                let copied = BitBlt(memory, 0, 0, width, height, screen, x, y, SRCCOPY | CAPTUREBLT);
                let _ = GdiFlush();
                if copied.is_ok() && !bits.is_null() {
                    let len = width as usize * height as usize * 4;
                    picture = Some(std::slice::from_raw_parts(bits as *const u8, len).to_vec());
                }
                SelectObject(memory, before);
                let _ = DeleteObject(bitmap);
            }
            let _ = DeleteDC(memory);
            ReleaseDC(None, screen);
            picture.map(|bgra| (width, height, bgra))
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    pub fn grab(_x: i32, _y: i32, _width: i32, _height: i32) -> Option<(i32, i32, Vec<u8>)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{opaque_unless_black, size_there};

    /// What Electron asks for on a 2560 x 1600 laptop at 150 % and on two more screens beside it.
    #[test]
    fn a_monitor_is_found_though_its_points_were_rounded_up() {
        let monitors = [(0, 0, 2560, 1600), (2560, 0, 1920, 1080), (-3840, -200, 3840, 2160)];
        assert_eq!(size_there(&monitors, 0, 0, 2561, 1601), Some((2560, 1600)));
        assert_eq!(size_there(&monitors, 2560, 0, 1921, 1080), Some((1920, 1080)));
        assert_eq!(size_there(&monitors, -3840, -200, 3842, 2162), Some((3840, 2160)));
        assert_eq!(size_there(&monitors, 2560, 0, 1920, 1080), Some((1920, 1080)));
    }

    #[test]
    fn a_part_of_a_monitor_or_another_one_is_not_it() {
        let monitors = [(0, 0, 2560, 1600), (2560, 0, 1920, 1080)];
        for (x, y, w, h) in [(1, 0, 2560, 1600), (0, 0, 1280, 800), (0, 0, 2559, 1600), (0, 0, 4480, 1600), (2560, 0, 2560, 1600)] {
            assert_eq!(size_there(&monitors, x, y, w, h), None, "{x},{y} {w}x{h}");
        }
        assert_eq!(size_there(&[], 0, 0, 1920, 1080), None);
    }

    #[test]
    fn a_black_picture_is_no_picture() {
        assert_eq!(opaque_unless_black(vec![0; 16]), None);
        assert_eq!(opaque_unless_black(vec![0, 0, 0, 255]), None);
    }

    #[test]
    fn every_pixel_becomes_opaque_and_keeps_its_colour() {
        assert_eq!(opaque_unless_black(vec![0, 0, 0, 0, 1, 2, 3, 0]), Some(vec![0, 0, 0, 255, 1, 2, 3, 255]));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_place_that_is_no_monitor_gives_nothing() {
        assert!(super::imp::grab(12_345, 6_789, 321, 123).is_none());
    }

    /// Asked for a few pixels too many, as Electron does on a scaled screen.
    #[cfg(target_os = "windows")]
    #[test]
    fn every_monitor_is_copied_in_its_own_size() {
        for (x, y, w, h) in super::imp::monitors() {
            // A build machine without a desktop may refuse the copy itself.
            let Some((width, height, bgra)) = super::imp::grab(x, y, w + 1, h + 1) else { continue };
            assert_eq!((width, height, bgra.len()), (w, h, w as usize * h as usize * 4));
            println!("copied {w} x {h}");
        }
    }
}
