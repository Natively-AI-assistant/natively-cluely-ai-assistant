//! CFString → Rust String without a panic.
//!
//! core-foundation 0.10's `CFString::to_string()` (and its `Display`) copies
//! non-ASCII text with `CFStringGetBytes(UTF-8, lossByte 0)`, which stops at a
//! character UTF-8 cannot hold, and then asserts that every character was
//! copied (string.rs: `assert_eq!(chars_written, char_len)`). A lone UTF-16
//! surrogate is such a character: a web page title that JavaScript cut in the
//! middle of an emoji is enough. The assert panics, and a panic inside a
//! `#[napi]` function or an async task's `compute` aborts the whole app (no
//! `catch_unwind` there). Window titles reach this code on the main thread
//! every time meeting detection or the active-window screenshot reads them.
//!
//! This reads the UTF-16 units and decodes them lossily: a lone surrogate
//! becomes U+FFFD and the rest of the text is kept.

use core_foundation::base::{CFRange, TCFType};
use core_foundation::string::{CFString, CFStringGetCharacters, CFStringGetLength};

/// The string's text; a lone surrogate becomes U+FFFD. Never panics.
pub(crate) fn cfstring_lossy(s: &CFString) -> String {
    let string_ref = s.as_concrete_TypeRef();
    // SAFETY: `s` is a live CFString for the duration of this call.
    let len = unsafe { CFStringGetLength(string_ref) };
    if len <= 0 {
        return String::new();
    }
    let mut units = vec![0u16; len as usize];
    // SAFETY: the buffer holds exactly `len` UTF-16 units, the range is the
    // whole string, and CFStringGetCharacters writes only that range.
    unsafe {
        CFStringGetCharacters(string_ref, CFRange { location: 0, length: len }, units.as_mut_ptr());
    }
    String::from_utf16_lossy(&units)
}

#[cfg(test)]
mod tests {
    use super::*;
    use core_foundation::base::kCFAllocatorDefault;
    use core_foundation::string::CFStringCreateWithCharacters;

    fn from_units(units: &[u16]) -> CFString {
        // SAFETY: the buffer outlives the call; the created string is owned
        // (create rule) and released by the wrapper.
        unsafe {
            let raw = CFStringCreateWithCharacters(kCFAllocatorDefault, units.as_ptr(), units.len() as isize);
            assert!(!raw.is_null());
            CFString::wrap_under_create_rule(raw)
        }
    }

    #[test]
    fn plain_and_non_ascii_text_round_trips() {
        assert_eq!(cfstring_lossy(&CFString::new("Zoom Meeting")), "Zoom Meeting");
        assert_eq!(cfstring_lossy(&CFString::new("Réunion — 会議 🎉")), "Réunion — 会議 🎉");
        assert_eq!(cfstring_lossy(&CFString::new("")), "");
    }

    #[test]
    fn a_lone_surrogate_becomes_a_replacement_character() {
        // "Daily 🎉 standup" cut after the high surrogate of the emoji.
        let mut units: Vec<u16> = "Daily ".encode_utf16().collect();
        units.push(0xD83C); // high surrogate of U+1F389, low half missing
        units.extend("standup".encode_utf16());
        let s = from_units(&units);
        assert_eq!(cfstring_lossy(&s), "Daily \u{FFFD}standup");

        // A lone low surrogate at the start, and one at the very end.
        let s = from_units(&[0xDF89, b'x' as u16, 0xD83C]);
        assert_eq!(cfstring_lossy(&s), "\u{FFFD}x\u{FFFD}");
    }

    #[test]
    fn the_crate_conversion_this_replaces_panics_on_the_same_text() {
        // Documents why the call sites do not use `to_string()`: if a
        // core-foundation update makes it lossy, this test says so and the
        // helper can go.
        let mut units: Vec<u16> = "Café ".encode_utf16().collect();
        units.push(0xD83C);
        let s = from_units(&units);
        let result = std::panic::catch_unwind(|| s.to_string());
        assert!(result.is_err(), "core-foundation's CFString::to_string() no longer panics on a lone surrogate");
    }
}
