# proctor-sim (Windows half)

C# console tool. User mode only; it reads Win32/WinRT state and captures the
desktop the way a proctor-side recorder would.

## Build

On Windows (or macOS/Linux for a compile check — the project sets
`EnableWindowsTargeting`):

```
dotnet build tools/proctor-sim/win
```

Output: `tools/proctor-sim/win/bin/Debug/net8.0-windows10.0.19041.0/ProctorSim.exe`.

Compile status in this repo: **build succeeded** with .NET SDK 8.0.428 on
macOS. Runtime is **UNVERIFIED** (no Windows host in this environment).

## One command (on Windows)

```
npm run proctor:sim:win -- --runs=30
```

`tools/proctor-sim/run-win.mjs` launches the real dev app, shows the overlay
through the same file actuator, paints it magenta, and measures BitBlt, DXGI,
WGC, `desktopCapturer`, `getDisplayMedia` and PrintWindow from
`ProctorSim.exe`. It was written and syntax-checked on macOS but **never run
on Windows**; the first real run is the evidence.

## Manual commands

```
ProctorSim.exe dump  <out.json>
ProctorSim.exe capture <bitblt|printwindow|dxgi|wgc> <out.png> [hwnd]
ProctorSim.exe all   <outdir> [hwnd]
```

- `dump`: all top-level + child HWNDs with title, class, style/ex-style,
  rect, `GetWindowDisplayAffinity`, DWM cloaked and extended-frame bounds;
  plus the process tree (WMI: parent, command line, exe), Authenticode result
  (`WinVerifyTrust`), and loaded modules.
- `bitblt`: GDI desktop copy (classic screen share).
- `printwindow`: `PrintWindow(PW_RENDERFULLCONTENT)` of one HWND.
- `dxgi`: DXGI Desktop Duplication (OBS Display Capture / Teams class).
- `wgc`: Windows.Graphics.Capture full monitor (modern Chromium/Teams/Zoom).

`all` writes `dump.json` + one PNG per capture stack + `*.error.txt` for a
stack that failed. A capture that returns black is still a capture; the sim
must compare it with the overlay's HWND rect from `dump.json`.

## What to run on a clean Windows 11 24H2 snapshot

1. Install the build under test, turn Undetectable ON, show the overlay.
2. `ProctorSim.exe all evidence\win-before`
3. Install Pearson OnVue, start its system test, repeat into `evidence\win-onvue`.
4. Repeat 30 times; count the overlay-colored pixels inside the HWND rect.
5. Repeat with OBS Display Capture, Process Explorer, Procmon and API Monitor
   as the independent verifiers (not this tool alone).

Pass criteria and the claim split are in
`docs/audit/2026-12-04-ud-claims.md`.
