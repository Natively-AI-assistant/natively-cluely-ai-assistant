//! The on-screen app windows, front to back, with their bounds: for the
//! "Active Window Screenshot" shortcut (electron/activeWindowCapture.ts), which
//! crops the screen capture to the window the user is working in. Read-only;
//! nothing here opens a window, a device or a permission prompt.
//!
//!   macOS   — CGWindowListCopyWindowInfo (on screen, no desktop elements),
//!             normal layer (0) only, in the order CoreGraphics gives it: front
//!             to back. Bounds and owner need no permission; titles are empty
//!             without Screen Recording (the capture needs that grant anyway).
//!             No window is marked foreground: the front layer-0 window is the
//!             active app's (overlays, the menu bar and the Dock sit on other
//!             layers).
//!   Windows — GetForegroundWindow first (marked foreground), then the rest in
//!             z-order (EnumWindows, top to bottom). Visible, not minimised, not
//!             cloaked (other virtual desktops, suspended Store apps); below the
//!             foreground window also titled and not tool windows. Bounds are DWMWA_EXTENDED_FRAME_BOUNDS
//!             (without the invisible resize border), in physical pixels; JS
//!             converts them with screen.screenToDipRect.
//!
//! The caller drops Natively's own windows (by pid) and picks the window.

use napi_derive::napi;

#[napi(object)]
pub struct FrontWindow {
    /// macOS kCGWindowNumber; Windows the HWND.
    pub id: i64,
    pub pid: i32,
    /// The owning app's name (macOS kCGWindowOwnerName; Windows the exe's file name).
    pub owner: String,
    /// Empty when unknown (macOS without Screen Recording permission).
    pub title: String,
    /// macOS: points, global display coordinates with the origin at the top
    /// left of the main display (Electron's screen coordinates). Windows:
    /// physical pixels.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Windows: this is GetForegroundWindow(). Always false on macOS.
    pub foreground: bool,
}

/// The on-screen app windows, front to back, at most `limit` (capped at 64);
/// null where the OS can't say.
#[napi]
pub fn get_front_windows(limit: u32) -> Option<Vec<FrontWindow>> {
    imp::front_windows(limit.clamp(1, 64) as usize)
}

#[cfg(target_os = "macos")]
mod imp {
    use super::FrontWindow;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer,
        kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly, kCGWindowName, kCGWindowNumber,
        kCGWindowOwnerName, kCGWindowOwnerPID,
    };

    fn key(k: core_foundation::string::CFStringRef) -> CFString {
        // SAFETY: the kCGWindow* keys are static CFStrings owned by CoreGraphics.
        unsafe { CFString::wrap_under_get_rule(k) }
    }

    pub fn front_windows(limit: usize) -> Option<Vec<FrontWindow>> {
        let list = copy_window_info(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID)?;
        let (k_number, k_pid, k_owner, k_name, k_layer, k_alpha, k_bounds) = unsafe {
            (
                key(kCGWindowNumber),
                key(kCGWindowOwnerPID),
                key(kCGWindowOwnerName),
                key(kCGWindowName),
                key(kCGWindowLayer),
                key(kCGWindowAlpha),
                key(kCGWindowBounds),
            )
        };
        let (k_x, k_y, k_w, k_h) =
            (CFString::from_static_string("X"), CFString::from_static_string("Y"), CFString::from_static_string("Width"), CFString::from_static_string("Height"));
        let mut out = Vec::new();
        for item in list.iter() {
            // SAFETY: each element of the window-info array is a CFDictionary
            // (documented), alive for as long as `list` is.
            let dict: CFDictionary<CFString, CFType> =
                unsafe { CFDictionary::wrap_under_get_rule(*item as core_foundation::dictionary::CFDictionaryRef) };
            let int = |k: &CFString| dict.find(k).and_then(|v| v.downcast::<CFNumber>()).and_then(|n| n.to_i64());
            let float = |k: &CFString| dict.find(k).and_then(|v| v.downcast::<CFNumber>()).and_then(|n| n.to_f64());
            let string = |k: &CFString| dict.find(k).and_then(|v| v.downcast::<CFString>()).map(|s| s.to_string());
            if int(&k_layer).unwrap_or(0) != 0 || float(&k_alpha).unwrap_or(1.0) <= 0.0 {
                continue;
            }
            let Some(id) = int(&k_number) else { continue };
            // kCGWindowBounds is a CGRect dictionary: X, Y, Width, Height.
            let Some(bounds) = dict.find(&k_bounds).and_then(|v| v.downcast::<CFDictionary>()) else { continue };
            // SAFETY: the bounds dictionary maps CFString keys to CFNumbers.
            let bounds: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_get_rule(bounds.as_concrete_TypeRef()) };
            let side = |k: &CFString| bounds.find(k).and_then(|v| v.downcast::<CFNumber>()).and_then(|n| n.to_f64());
            let (Some(x), Some(y), Some(width), Some(height)) = (side(&k_x), side(&k_y), side(&k_w), side(&k_h)) else {
                continue;
            };
            out.push(FrontWindow {
                id,
                pid: int(&k_pid).unwrap_or(-1) as i32,
                owner: string(&k_owner).unwrap_or_default(),
                title: string(&k_name).unwrap_or_default(),
                x,
                y,
                width,
                height,
                foreground: false,
            });
            if out.len() >= limit {
                break;
            }
        }
        Some(out)
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use super::FrontWindow;
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    fn exe_name(pid: u32) -> String {
        // SAFETY: a query-only handle, closed below; the buffer length is passed in `size`.
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = [0u16; 1024];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size).is_ok();
            let _ = CloseHandle(handle);
            if !ok {
                return String::new();
            }
            let path = String::from_utf16_lossy(&buf[..size as usize]);
            path.rsplit('\\').next().unwrap_or_default().to_string()
        }
    }

    /// The window as a FrontWindow, or None when it is not an app window the
    /// user can see (hidden, minimised, cloaked, empty). The windows below the
    /// foreground one must also be titled and not tool windows; the foreground
    /// window is the one the user is working in, whatever its styles, so it
    /// skips those two checks (dropping it would hand the pick to whatever
    /// always-on-top window heads the z-order).
    unsafe fn describe(hwnd: HWND, foreground: bool) -> Option<FrontWindow> {
        if hwnd.0 == 0 || !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        if !foreground && (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW.0 != 0 {
            return None;
        }
        let mut cloaked = 0u32;
        let read = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        );
        if read.is_ok() && cloaked != 0 {
            return None;
        }
        let len = GetWindowTextLengthW(hwnd).max(0);
        if len == 0 && !foreground {
            return None;
        }
        let mut buf = vec![0u16; len as usize + 1];
        let n = GetWindowTextW(hwnd, &mut buf);
        let mut rect = RECT::default();
        let frame = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut _,
            std::mem::size_of::<RECT>() as u32,
        );
        if frame.is_err() && GetWindowRect(hwnd, &mut rect).is_err() {
            return None;
        }
        if rect.right <= rect.left || rect.bottom <= rect.top {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        Some(FrontWindow {
            id: hwnd.0 as i64,
            pid: pid as i32,
            owner: exe_name(pid),
            title: String::from_utf16_lossy(&buf[..n.max(0) as usize]),
            x: rect.left as f64,
            y: rect.top as f64,
            width: (rect.right - rect.left) as f64,
            height: (rect.bottom - rect.top) as f64,
            foreground,
        })
    }

    struct Walk {
        skip: HWND,
        limit: usize,
        out: Vec<FrontWindow>,
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let walk = &mut *(lparam.0 as *mut Walk);
        if walk.out.len() >= walk.limit {
            return BOOL(0);
        }
        if hwnd != walk.skip {
            if let Some(w) = describe(hwnd, false) {
                walk.out.push(w);
            }
        }
        BOOL(1)
    }

    pub fn front_windows(limit: usize) -> Option<Vec<FrontWindow>> {
        // SAFETY: `walk` outlives the synchronous EnumWindows call and the
        // callback only touches it through the LPARAM it was given.
        unsafe {
            let fg = GetForegroundWindow();
            let mut walk = Walk { skip: fg, limit, out: Vec::new() };
            if let Some(w) = describe(fg, true) {
                walk.out.push(w);
            }
            let _ = EnumWindows(Some(visit), LPARAM(&mut walk as *mut Walk as isize));
            Some(walk.out)
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod imp {
    use super::FrontWindow;
    pub fn front_windows(_limit: usize) -> Option<Vec<FrontWindow>> {
        None
    }
}
