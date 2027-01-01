//! Where the app's main thread stands, read from another thread while it does
//! not answer (2026-12-30).
//!
//! The freeze watch (electron/diagnostics/freezeWatch.ts) knew how long the main
//! thread stood still, not in what: 159 of 231 freezes told in three days began
//! with no work of the app's own. Its thread asks here, and the report names the
//! functions, like a crash report does.
//!
//! What comes out is a list of places in program files, nearest first:
//!   "CoreAudio:AudioObjectGetPropertyData"   a system library's public function
//!   "Electron Framework+0x8859d1c"           a file and the position in it
//!   "<jit>"                                  JavaScript compiled by V8
//! Never a value from the stack, an address in memory or a folder.
//!
//! The main thread is stopped for the few microseconds its stack is copied.
//! While it is stopped nothing here may allocate, print or take a lock: it may
//! hold the very lock. Every buffer is made before, every name looked up after.
//!
//!   macOS    thread_suspend, then the chain of frame records (Apple's and
//!            Chromium's code keep them), each read through the kernel, so a
//!            broken chain ends the walk instead of the app.
//!   Windows  SuspendThread, then a copy of the stack's upper end. x64 code keeps
//!            no frame records, and unwinding needs the loader's lock, so the copy
//!            is searched for return addresses (each must follow a call): some of
//!            them can be left over from earlier calls.

use std::sync::atomic::{AtomicU64, Ordering};

/// The main thread as the system names it. 0: not told yet.
static MAIN_THREAD: AtomicU64 = AtomicU64::new(0);

/// How many places are told.
const MAX_FRAMES: usize = 24;

/// To be called on the main thread, once.
pub fn note_main_thread() {
    MAIN_THREAD.store(os::current_thread(), Ordering::Release);
}

/// Where the main thread stands. None: not told which one it is, asked on that
/// very thread, or this system cannot say.
pub fn main_thread_stack() -> Option<Vec<String>> {
    let main = MAIN_THREAD.load(Ordering::Acquire);
    if main == 0 { return None; }
    stack_of(main)
}

fn stack_of(thread: u64) -> Option<Vec<String>> {
    if thread == os::current_thread() { return None; }
    let frames = os::stack(thread)?;
    (!frames.is_empty()).then_some(frames)
}

/// A file's or a function's name as it may be sent: no folder, nothing that
/// would split the list, a bounded length.
fn plain_name(name: &str, max: usize) -> String {
    let file = name.rsplit(['/', '\\']).next().unwrap_or(name);
    file.chars()
        .map(|c| if c.is_ascii_alphanumeric() || " ._+-:[]()~$@".contains(c) { c } else { '_' })
        .take(max)
        .collect()
}

/// The longest run of letters and digits in a name. The server takes a longer one
/// for a key and blacks it out (natively-api lib/serverErrorReport.js).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MAX_WORD: usize = 38;

/// A function's name, short: of a C++ one (_ZNK16HALC_ProxyObject15GetPropertyDataERK...)
/// the class and the function, without its arguments.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn function_name(symbol: &str) -> String {
    let words = cpp_words(symbol).unwrap_or_else(|| vec![symbol]);
    let mut out = String::new();
    for word in words {
        if !out.is_empty() { out.push_str("::"); }
        let mut run = 0;
        for c in plain_name(word, 80).chars() {
            run = if c.is_ascii_alphanumeric() || c == '_' || c == '-' { run + 1 } else { 0 };
            if run <= MAX_WORD { out.push(c); }
        }
    }
    out.truncate(70);
    out
}

/// The parts of a C++ name, each written as its length and its text; None for any other name.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn cpp_words(symbol: &str) -> Option<Vec<&str>> {
    let mut rest = symbol.strip_prefix("_Z")?.trim_start_matches(['N', 'K', 'L']);
    let mut words = Vec::new();
    loop {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 { break; }
        let end = digits.checked_add(rest[..digits].parse::<usize>().ok()?)?;
        words.push(rest.get(digits..end)?);
        rest = &rest[end..];
    }
    (!words.is_empty()).then_some(words)
}

/// JavaScript has many frames in a row: one says it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn push_frame(out: &mut Vec<String>, frame: String) {
    if frame == "<jit>" && out.last().is_some_and(|last| last == "<jit>") { return; }
    if out.len() < MAX_FRAMES { out.push(frame); }
}

#[cfg(target_os = "macos")]
mod os {
    use super::{function_name, plain_name, push_frame, MAX_FRAMES};
    use std::ffi::{c_char, c_int, c_void, CStr};

    type MachPort = u32;

    #[repr(C)]
    struct DlInfo {
        file: *const c_char,
        base: *mut c_void,
        symbol: *const c_char,
        symbol_at: *mut c_void,
    }

    extern "C" {
        static mach_task_self_: MachPort;
        fn pthread_self() -> *mut c_void;
        fn pthread_mach_thread_np(thread: *mut c_void) -> MachPort;
        fn thread_suspend(thread: MachPort) -> c_int;
        fn thread_resume(thread: MachPort) -> c_int;
        fn thread_get_state(thread: MachPort, flavor: c_int, state: *mut u32, count: *mut u32) -> c_int;
        fn mach_vm_read_overwrite(task: MachPort, from: u64, size: u64, to: u64, read: *mut u64) -> c_int;
        fn dladdr(address: *const c_void, info: *mut DlInfo) -> c_int;
    }

    /// More records than are told: those of JavaScript fold into one.
    const MAX_WALK: usize = 96;

    /// ARM_THREAD_STATE64: x0-x28, fp, lr, sp, pc, cpsr.
    #[cfg(target_arch = "aarch64")]
    const STATE: (c_int, usize) = (6, 68);
    /// x86_THREAD_STATE64: rax rbx rcx rdx rdi rsi rbp rsp r8-r15 rip rflags cs fs gs.
    #[cfg(target_arch = "x86_64")]
    const STATE: (c_int, usize) = (4, 42);

    pub fn current_thread() -> u64 {
        unsafe { pthread_mach_thread_np(pthread_self()) as u64 }
    }

    /// (pc, frame record, return address still in a register)
    fn registers(state: &[u64; 40]) -> (u64, u64, u64) {
        #[cfg(target_arch = "aarch64")]
        return (state[32], state[29], state[30]);
        #[cfg(target_arch = "x86_64")]
        return (state[16], state[6], 0);
    }

    /// System libraries sign their return addresses (arm64e): the signature is above bit 47.
    fn unsigned(address: u64) -> u64 { address & 0x0000_7fff_ffff_ffff }

    pub fn stack(thread: u64) -> Option<Vec<String>> {
        let thread = thread as MachPort;
        let mut state = [0u64; 40];
        let mut count = STATE.1 as u32;
        let mut found = [0u64; MAX_WALK];
        let mut n = 0;
        unsafe {
            let task = mach_task_self_;
            if thread_suspend(thread) != 0 { return None; }
            // ── stopped: no allocation, no lock, no printing until thread_resume ──
            let ok = thread_get_state(thread, STATE.0, state.as_mut_ptr() as *mut u32, &mut count) == 0;
            if ok {
                let (pc, mut record, lr) = registers(&state);
                found[0] = pc;
                n = 1;
                let mut pair = [0u64; 2];
                while n < MAX_WALK && record != 0 && record % 8 == 0 {
                    let mut read = 0u64;
                    if mach_vm_read_overwrite(task, record, 16, pair.as_mut_ptr() as u64, &mut read) != 0 || read != 16 { break; }
                    // A function that calls nothing (a system call) has no record of
                    // its own: its caller is still in the register.
                    if n == 1 && lr != 0 && unsigned(lr) != unsigned(pair[1]) { found[n] = lr; n += 1; }
                    if pair[1] == 0 || n >= MAX_WALK { break; }
                    found[n] = pair[1];
                    n += 1;
                    if pair[0] <= record { break; }
                    record = pair[0];
                }
            }
            thread_resume(thread);
            // ── running again ──
            if !ok { return None; }
        }
        let mut out = Vec::with_capacity(MAX_FRAMES);
        for (i, address) in found[..n].iter().enumerate() {
            // A return address is the instruction after the call.
            let at = unsigned(*address).saturating_sub(if i == 0 { 0 } else { 1 });
            push_frame(&mut out, name_of(at));
        }
        Some(out)
    }

    fn name_of(address: u64) -> String {
        let mut info = DlInfo { file: std::ptr::null(), base: std::ptr::null_mut(), symbol: std::ptr::null(), symbol_at: std::ptr::null_mut() };
        let known = unsafe { dladdr(address as *const c_void, &mut info) } != 0 && !info.file.is_null();
        if !known { return "<jit>".to_string(); }
        let path = unsafe { CStr::from_ptr(info.file) }.to_string_lossy();
        let file = plain_name(&path, 60);
        let system = path.starts_with("/usr/lib/") || path.starts_with("/System/");
        if system && !info.symbol.is_null() {
            let symbol = unsafe { CStr::from_ptr(info.symbol) }.to_string_lossy();
            // Apple leaves "<redacted>" where a function is not public.
            if !symbol.starts_with('<') && !symbol.is_empty() { return format!("{file}:{}", function_name(&symbol)); }
        }
        format!("{file}+0x{:x}", address.saturating_sub(info.base as u64))
    }
}

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
mod os {
    use super::{plain_name, MAX_FRAMES};
    use std::ffi::c_void;
    use windows::Win32::Foundation::{CloseHandle, HMODULE};
    use windows::Win32::System::Diagnostics::Debug::{GetThreadContext, ReadProcessMemory, CONTEXT, CONTEXT_FLAGS};
    use windows::Win32::System::Memory::{
        VirtualQuery, MEMORY_BASIC_INFORMATION, PAGE_EXECUTE, PAGE_EXECUTE_READ, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY,
    };
    use windows::Win32::System::ProcessStatus::{EnumProcessModules, GetModuleBaseNameW, GetModuleInformation, MODULEINFO};
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentThreadId, OpenThread, ResumeThread, SuspendThread, THREAD_GET_CONTEXT, THREAD_QUERY_INFORMATION,
        THREAD_SUSPEND_RESUME,
    };

    /// How much of the stack is searched.
    const STACK_WORDS: usize = 8 * 1024;
    const MAX_MODULES: usize = 1024;
    /// CONTEXT_AMD64 | CONTEXT_CONTROL | CONTEXT_INTEGER
    const CONTEXT_WANTED: CONTEXT_FLAGS = CONTEXT_FLAGS(0x0010_0003);

    /// GetThreadContext refuses a CONTEXT that is not on a 16-byte boundary.
    #[repr(C, align(16))]
    struct Aligned(CONTEXT);

    struct Module { from: u64, to: u64, handle: HMODULE }

    pub fn current_thread() -> u64 {
        unsafe { GetCurrentThreadId() as u64 }
    }

    pub fn stack(thread: u64) -> Option<Vec<String>> {
        let mut context: Box<Aligned> = Box::new(unsafe { std::mem::zeroed() });
        context.0.ContextFlags = CONTEXT_WANTED;
        let mut words = vec![0u64; STACK_WORDS];
        let mut read = 0usize;
        let ok;
        unsafe {
            let process = GetCurrentProcess();
            let handle = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION, false, thread as u32).ok()?;
            if SuspendThread(handle) == u32::MAX {
                let _ = CloseHandle(handle);
                return None;
            }
            // ── stopped: no allocation, no lock, no printing until ResumeThread ──
            ok = GetThreadContext(handle, &mut context.0).is_ok();
            if ok {
                let top = context.0.Rsp & !7;
                let mut region: MEMORY_BASIC_INFORMATION = std::mem::zeroed();
                if VirtualQuery(Some(top as *const c_void), &mut region, std::mem::size_of::<MEMORY_BASIC_INFORMATION>()) != 0 {
                    let end = region.BaseAddress as u64 + region.RegionSize as u64;
                    let size = (end.saturating_sub(top) as usize).min(STACK_WORDS * 8);
                    let _ = ReadProcessMemory(process, top as *const c_void, words.as_mut_ptr() as *mut c_void, size, Some(&mut read));
                }
            }
            ResumeThread(handle);
            // ── running again ──
            let _ = CloseHandle(handle);
        }
        if !ok { return None; }
        let modules = modules();
        let mut out = Vec::with_capacity(MAX_FRAMES);
        if let Some(name) = place(&modules, context.0.Rip) { out.push(name); }
        for word in &words[..read / 8] {
            if out.len() >= MAX_FRAMES { break; }
            if !modules.iter().any(|m| *word > m.from && *word < m.to) || !follows_a_call(*word) { continue; }
            if let Some(name) = place(&modules, *word) { out.push(name); }
        }
        Some(out)
    }

    /// The loaded program files, read without the loader's lock (the main thread may hold it).
    fn modules() -> Vec<Module> {
        let mut handles = vec![HMODULE::default(); MAX_MODULES];
        let mut needed = 0u32;
        let size = (handles.len() * std::mem::size_of::<HMODULE>()) as u32;
        unsafe {
            let process = GetCurrentProcess();
            if EnumProcessModules(process, handles.as_mut_ptr(), size, &mut needed).is_err() { return Vec::new(); }
            handles.truncate(needed as usize / std::mem::size_of::<HMODULE>());
            handles
                .into_iter()
                .filter_map(|handle| {
                    let mut info = MODULEINFO::default();
                    GetModuleInformation(process, handle, &mut info, std::mem::size_of::<MODULEINFO>() as u32).ok()?;
                    let from = info.lpBaseOfDll as u64;
                    Some(Module { from, to: from + info.SizeOfImage as u64, handle })
                })
                .collect()
        }
    }

    fn place(modules: &[Module], address: u64) -> Option<String> {
        let module = modules.iter().find(|m| address >= m.from && address < m.to)?;
        let mut name = [0u16; 128];
        let n = unsafe { GetModuleBaseNameW(GetCurrentProcess(), module.handle, &mut name) } as usize;
        if n == 0 { return None; }
        Some(format!("{}+0x{:x}", plain_name(&String::from_utf16_lossy(&name[..n.min(name.len())]), 60), address - module.from))
    }

    /// Whether the instruction that ends at `address` is a call: only then is it a return address.
    fn follows_a_call(address: u64) -> bool {
        let mut code = [0u8; 7];
        let mut read = 0usize;
        unsafe {
            let mut region: MEMORY_BASIC_INFORMATION = std::mem::zeroed();
            if VirtualQuery(Some(address as *const c_void), &mut region, std::mem::size_of::<MEMORY_BASIC_INFORMATION>()) == 0 { return false; }
            let run = PAGE_EXECUTE.0 | PAGE_EXECUTE_READ.0 | PAGE_EXECUTE_READWRITE.0 | PAGE_EXECUTE_WRITECOPY.0;
            if region.Protect.0 & run == 0 { return false; }
            if ReadProcessMemory(GetCurrentProcess(), (address - 7) as *const c_void, code.as_mut_ptr() as *mut c_void, 7, Some(&mut read)).is_err() { return false; }
        }
        read == 7 && super::ends_in_a_call(&code)
    }
}

/// Whether the last bytes of `code` (the 7 before a return address) are an x64 call:
/// E8 rel32, or FF /2 with a register, or with memory and no, a short or a long offset.
#[cfg_attr(not(all(target_os = "windows", target_arch = "x86_64")), allow(dead_code))]
fn ends_in_a_call(code: &[u8; 7]) -> bool {
    let by_modrm = |at: usize, wanted: fn(u8, u8) -> bool| code[at] == 0xff && (code[at + 1] >> 3) & 7 == 2 && wanted(code[at + 1] >> 6, code[at + 1] & 7);
    code[2] == 0xe8                                                    // call rel32
        || by_modrm(5, |mode, base| mode == 3 || (mode == 0 && base != 4 && base != 5)) // call reg, call [reg]
        || by_modrm(4, |mode, base| (mode == 1 && base != 4) || (mode == 0 && base == 4)) // call [reg+8], call [reg+reg]
        || by_modrm(3, |mode, base| mode == 1 && base == 4)              // call [reg+reg+8]
        || by_modrm(1, |mode, base| (mode == 2 && base != 4) || (mode == 0 && base == 5)) // call [reg+32], call [rip+32]
        || by_modrm(0, |mode, base| mode == 2 && base == 4)              // call [reg+reg+32]
}

#[cfg(not(any(target_os = "macos", all(target_os = "windows", target_arch = "x86_64"))))]
mod os {
    pub fn current_thread() -> u64 { 0 }
    pub fn stack(_thread: u64) -> Option<Vec<String>> { None }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    #[test]
    fn a_name_carries_no_folder_and_cannot_split_the_list() {
        assert_eq!(plain_name("/Users/someone/Library/Thing,1.dylib", 60), "Thing_1.dylib");
        assert_eq!(plain_name("C:\\Users\\someone\\Thing.dll", 60), "Thing.dll");
        assert_eq!(plain_name("-[NSApplication nextEventMatchingMask:untilDate:]", 60), "-[NSApplication nextEventMatchingMask:untilDate:]");
        assert_eq!(plain_name(&"x".repeat(200), 60).len(), 60);
    }

    #[test]
    fn a_function_name_is_short_enough_to_arrive() {
        for (symbol, name) in [
            ("AudioObjectGetPropertyData", "AudioObjectGetPropertyData"),
            ("_ZNK16HALC_ProxyObject15GetPropertyDataERK26AudioObjectPropertyAddress", "HALC_ProxyObject::GetPropertyData"),
            ("_ZL40HAL_HardwarePlugIn_ObjectGetPropertyDataPP28AudioHardware", "HAL_HardwarePlugIn_ObjectGetPropertyDa"),
            ("__CFRUNLOOP_IS_CALLING_OUT_TO_A_SOURCE0_PERFORM_FUNCTION__", "__CFRUNLOOP_IS_CALLING_OUT_TO_A_SOURCE"),
            ("-[NSApplication(NSEventRouting) sendEvent:]", "-[NSApplication(NSEventRouting) sendEvent:]"),
            // Not what it looks like: told as it is, never a panic.
            ("_Z", "_Z"),
            ("_Z99short", "_Z99short"),
            ("_Z99999999999999999999999x", "_Z99999999999999999999999x"),
            ("_ZN3\u{e9}\u{e9}E", "_ZN3__E"),
        ] {
            let got = function_name(symbol);
            assert_eq!(got, name);
            assert!(got.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).all(|w| w.len() <= MAX_WORD), "{got}");
        }
    }

    #[test]
    fn many_javascript_frames_are_told_as_one() {
        let mut out = Vec::new();
        for f in ["a+0x1", "<jit>", "<jit>", "b+0x2", "<jit>"] { push_frame(&mut out, f.to_string()); }
        assert_eq!(out, ["a+0x1", "<jit>", "b+0x2", "<jit>"]);
    }

    #[test]
    fn a_return_address_follows_a_call() {
        for (code, call) in [
            ([0x90, 0x90, 0xe8, 1, 2, 3, 4], true),               // call rel32
            ([0x90, 0x90, 0x90, 0x90, 0x90, 0xff, 0xd0], true),   // call rax
            ([0x90, 0x90, 0x90, 0x90, 0x41, 0xff, 0xd3], true),   // call r11
            ([0x90, 0xff, 0x15, 1, 2, 3, 4], true),               // call [rip+x]
            ([0x90, 0x90, 0x90, 0x90, 0xff, 0x50, 0x18], true),   // call [rax+18h]
            ([0x90, 0xff, 0x90, 1, 2, 0, 0], true),               // call [rax+201h]
            ([0x90, 0x90, 0x90, 0xff, 0x54, 0x24, 0x20], true),   // call [rsp+20h]
            ([0x90, 0x90, 0x90, 0x90, 0x90, 0xff, 0xe0], false),  // jmp rax
            ([0x48, 0x8b, 0x05, 1, 2, 3, 4], false),              // mov rax, [rip+x]
            ([0; 7], false),
        ] {
            assert_eq!(ends_in_a_call(&code), call, "{code:02x?}");
        }
    }

    #[test]
    fn a_thread_is_never_asked_about_itself() {
        assert_eq!(stack_of(os::current_thread()), None);
    }

    #[cfg(any(target_os = "macos", all(target_os = "windows", target_arch = "x86_64")))]
    #[test]
    fn a_thread_that_waits_is_found_waiting_and_goes_on() {
        let (told, id) = mpsc::channel();
        let (let_go, wait) = mpsc::channel::<()>();
        let sleeper = std::thread::spawn(move || {
            told.send(os::current_thread()).unwrap();
            wait.recv().unwrap();
            42
        });
        let thread = id.recv().unwrap();
        std::thread::sleep(Duration::from_millis(100));
        let first = stack_of(thread).expect("a stack");
        println!("{first:#?}");
        assert!(first.len() >= 3, "{first:?}");
        // It waits in the system, called from this very program.
        #[cfg(target_os = "macos")]
        assert!(first[0].starts_with("libsystem_kernel.dylib:"), "{first:?}");
        #[cfg(target_os = "windows")]
        assert!(first[0].starts_with("ntdll.dll+0x"), "{first:?}");
        assert!(first.iter().any(|f| f.starts_with("natively_audio")), "{first:?}");
        assert!(first.iter().all(|f| !f.contains('/') && !f.contains('\\') && !f.contains(',')), "{first:?}");
        // Asked again, it still stands in the same place.
        assert_eq!(stack_of(thread).unwrap()[0], first[0]);
        let_go.send(()).unwrap();
        assert_eq!(sleeper.join().unwrap(), 42);
    }

    /// The danger of stopping a thread: it holds a lock this one then needs. The
    /// thread allocates, frees and prints without pause, and is asked 2,000 times.
    #[cfg(any(target_os = "macos", all(target_os = "windows", target_arch = "x86_64")))]
    #[test]
    fn a_thread_that_allocates_all_the_time_never_locks_the_asker_out() {
        let stop = Arc::new(AtomicBool::new(false));
        let (told, id) = mpsc::channel();
        let theirs = stop.clone();
        let busy = std::thread::spawn(move || {
            told.send(os::current_thread()).unwrap();
            let mut rounds = 0usize;
            while !theirs.load(Ordering::Relaxed) {
                let parts: Vec<String> = (0..50).map(|i| format!("{i}-{rounds}")).collect();
                rounds += usize::from(parts.concat().len() > 10);
            }
            rounds
        });
        let thread = id.recv().unwrap();
        let (done, finished) = mpsc::channel();
        std::thread::spawn(move || {
            let started = Instant::now();
            let got = (0..2_000).filter(|_| stack_of(thread).is_some()).count();
            done.send((got, started.elapsed())).unwrap();
        });
        let (got, took) = finished.recv_timeout(Duration::from_secs(60)).expect("asking stood still");
        println!("2,000 stacks in {took:?}");
        assert_eq!(got, 2_000);
        stop.store(true, Ordering::Relaxed);
        assert!(busy.join().unwrap() > 0);
    }
}
