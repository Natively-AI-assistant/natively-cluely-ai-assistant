//! Which Windows windows the active-window screenshot may pick
//! (front_windows.rs). Pure and platform-independent: front_windows.rs reads
//! the class name and extended styles through Win32 and asks `keep_window`, so
//! the rules are unit-tested on any OS (`cargo test --lib` runs on both CI legs).
//!
//!   - The shell is never the window: the taskbars (Shell_TrayWnd,
//!     Shell_SecondaryTrayWnd), the desktop (Progman, WorkerW, or whatever
//!     GetShellWindow names), and the Windows 11 shell surfaces: Start and
//!     Search (Windows.UI.Core.CoreWindow as a top-level window; a Store
//!     app's own CoreWindow is a child of its ApplicationFrameWindow, which
//!     EnumWindows lists instead), the tray overflow
//!     (TopLevelWindowForOverflowXamlIsland, NotifyIconOverflowWindow) and
//!     Task View / Alt+Tab (XamlExplorerHostIslandWindow). Right after a
//!     click on one of them it is the foreground window; dropped, the pick
//!     falls through to the next window down the z-order.
//!   - The foreground window is the one the user is working in, whatever its
//!     other styles.
//!   - Below the foreground window only a window the user could have been
//!     working in counts: titled, not a tool window, not always-on-top
//!     (EnumWindows lists every topmost window before the normal ones, so a
//!     picture-in-picture player or another app's overlay would otherwise head
//!     the list whenever Natively's own window is the foreground one), not
//!     WS_EX_NOACTIVATE (it can never be the active window) and not a
//!     click-through overlay (WS_EX_LAYERED with WS_EX_TRANSPARENT).

// The WS_EX_* values (WinUser.h). front_windows.rs asserts at compile time on
// Windows that they match the `windows` crate's.
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
pub const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_LAYERED: u32 = 0x0008_0000;
pub const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

/// The window classes of the taskbars, the desktop and the Windows 11 shell
/// surfaces (Start/Search, tray overflow, Task View/Alt+Tab).
pub const SHELL_CLASSES: [&str; 8] = [
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Progman",
    "WorkerW",
    "Windows.UI.Core.CoreWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "NotifyIconOverflowWindow",
    "XamlExplorerHostIslandWindow",
];

/// What front_windows.rs reads about a window to decide whether it counts.
pub struct WindowFacts<'a> {
    /// GetClassNameW.
    pub class_name: &'a str,
    /// GetWindowLongW(GWL_EXSTYLE).
    pub ex_style: u32,
    /// GetWindowTextLengthW > 0.
    pub titled: bool,
    /// The window is GetShellWindow().
    pub is_shell_window: bool,
}

/// The taskbar, the desktop or another shell surface.
pub fn is_shell(f: &WindowFacts) -> bool {
    f.is_shell_window || SHELL_CLASSES.iter().any(|c| c.eq_ignore_ascii_case(f.class_name))
}

/// Whether the window may be picked; `foreground` is GetForegroundWindow().
pub fn keep_window(f: &WindowFacts, foreground: bool) -> bool {
    if is_shell(f) {
        return false;
    }
    if foreground {
        return true;
    }
    let has = |flag: u32| f.ex_style & flag != 0;
    let click_through = has(WS_EX_LAYERED) && has(WS_EX_TRANSPARENT);
    f.titled && !has(WS_EX_TOOLWINDOW) && !has(WS_EX_TOPMOST) && !has(WS_EX_NOACTIVATE) && !click_through
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(ex_style: u32) -> WindowFacts<'static> {
        WindowFacts { class_name: "Chrome_WidgetWin_1", ex_style, titled: true, is_shell_window: false }
    }

    #[test]
    fn taskbars_and_desktop_are_never_kept_even_in_the_foreground() {
        for class in ["Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Progman", "WorkerW", "shell_traywnd"] {
            let f = WindowFacts { class_name: class, ex_style: 0, titled: true, is_shell_window: false };
            assert!(!keep_window(&f, true), "{class} as foreground");
            assert!(!keep_window(&f, false), "{class} below");
        }
        // Windows 11: Start and Search, the tray overflow, Task View / Alt+Tab.
        for class in [
            "Windows.UI.Core.CoreWindow",
            "TopLevelWindowForOverflowXamlIsland",
            "NotifyIconOverflowWindow",
            "XamlExplorerHostIslandWindow",
        ] {
            let f = WindowFacts { class_name: class, ex_style: 0, titled: true, is_shell_window: false };
            assert!(!keep_window(&f, true), "{class} as foreground");
            assert!(!keep_window(&f, false), "{class} below");
        }
        // A Store app's top-level frame is an app window, not the shell.
        let frame = WindowFacts { class_name: "ApplicationFrameWindow", ex_style: 0, titled: true, is_shell_window: false };
        assert!(keep_window(&frame, true) && keep_window(&frame, false));
        // GetShellWindow() whatever its class.
        let f = WindowFacts { class_name: "SomethingElse", ex_style: 0, titled: true, is_shell_window: true };
        assert!(!keep_window(&f, true));
    }

    #[test]
    fn the_foreground_window_is_kept_whatever_its_styles() {
        let f = WindowFacts {
            class_name: "ApplicationFrameWindow",
            ex_style: WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT,
            titled: false,
            is_shell_window: false,
        };
        assert!(keep_window(&f, true));
    }

    #[test]
    fn below_the_foreground_a_normal_titled_window_is_kept() {
        assert!(keep_window(&app(0), false));
        // Layered alone (many apps draw their own frame) is still an app window.
        assert!(keep_window(&app(WS_EX_LAYERED), false));
    }

    #[test]
    fn below_the_foreground_always_on_top_noactivate_and_click_through_windows_are_dropped() {
        assert!(!keep_window(&app(WS_EX_TOPMOST), false), "picture-in-picture, another app's overlay");
        assert!(!keep_window(&app(WS_EX_NOACTIVATE), false), "can never be the active window");
        assert!(!keep_window(&app(WS_EX_LAYERED | WS_EX_TRANSPARENT), false), "click-through overlay");
        assert!(!keep_window(&app(WS_EX_TOOLWINDOW), false), "tool window");
        let untitled = WindowFacts { titled: false, ..app(0) };
        assert!(!keep_window(&untitled, false), "untitled");
    }
}
