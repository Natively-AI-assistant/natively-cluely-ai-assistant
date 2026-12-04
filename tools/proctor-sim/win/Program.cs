// proctor-sim Windows observer — runs OUTSIDE the app under test.
//
//   ProctorSim.exe dump <out.json>
//   ProctorSim.exe capture <bitblt|printwindow|dxgi|wgc> <out.png> [hwnd]
//   ProctorSim.exe all <outdir> [hwnd]
//
// `dump` is the proctor-side scan: every HWND (top-level + children) with
// title/class/ex-styles/rect/WDA affinity/DWM attrs, plus the process tree,
// command lines, Authenticode signatures and loaded modules.
// `capture` covers the four Windows capture APIs a proctor can use:
//   bitblt      GDI BitBlt of the desktop (classic screen share)
//   printwindow PrintWindow(PW_RENDERFULLCONTENT) of one window
//   dxgi        DXGI Desktop Duplication (OBS Display Capture / Teams class)
//   wgc         Windows.Graphics.Capture (modern Chromium/Teams/Zoom class)
//
// No app cooperation: everything here is a normal user-mode process reading
// Win32/WinRT state. Build and run on Windows; compile-only is possible with
// `dotnet build` and EnableWindowsTargeting.
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using SharpDX.Direct3D11;
using SharpDX.DXGI;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;
using WinRT;
using D3D11Device = SharpDX.Direct3D11.Device;
using D3D11Texture2D = SharpDX.Direct3D11.Texture2D;

namespace ProctorSim;

internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        // Rects and captures must be in physical pixels; without this a
        // DPI-unaware process gets virtualized coordinates on scaled displays.
        try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { /* older Windows */ }
        if (args.Length < 2)
        {
            Console.Error.WriteLine("usage: ProctorSim dump <out.json> | capture <bitblt|printwindow|dxgi|wgc> <out.png> [hwnd] | all <outdir> [hwnd]");
            return 2;
        }
        try
        {
            switch (args[0])
            {
                case "dump":
                    File.WriteAllText(args[1], JsonSerializer.Serialize(Dump(), Json.Options));
                    Console.WriteLine($"ok dump {args[1]}");
                    return 0;
                case "capture":
                    if (args.Length < 3) { Console.Error.WriteLine("capture needs a stack and an output path"); return 2; }
                    await Capture(args[1], args[2], args.Length > 3 ? long.Parse(args[3]) : 0);
                    Console.WriteLine($"ok capture {args[1]} {args[2]}");
                    return 0;
                case "all":
                    await All(args[1], args.Length > 2 ? long.Parse(args[2]) : 0);
                    return 0;
                default:
                    Console.Error.WriteLine($"unknown command {args[0]}");
                    return 2;
            }
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"FAILED: {e.GetType().Name}: {e.Message}");
            return 1;
        }
    }

    private static async Task All(string dir, long hwnd)
    {
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "dump.json"), JsonSerializer.Serialize(Dump(), Json.Options));
        foreach (var stack in new[] { "bitblt", "dxgi", "wgc" })
        {
            try { await Capture(stack, Path.Combine(dir, $"{stack}.png"), 0); }
            catch (Exception e) { File.WriteAllText(Path.Combine(dir, $"{stack}.error.txt"), e.ToString()); }
        }
        if (hwnd != 0)
        {
            try { await Capture("printwindow", Path.Combine(dir, "printwindow.png"), hwnd); }
            catch (Exception e) { File.WriteAllText(Path.Combine(dir, "printwindow.error.txt"), e.ToString()); }
        }
        else
        {
            var target = Dump().Windows
                .Where(w => w.IsOnscreen && w.IsToolWindow && w.Title.Length > 0)
                .OrderByDescending(w => w.Rect.Width * w.Rect.Height)
                .FirstOrDefault();
            if (target != null)
            {
                try { await Capture("printwindow", Path.Combine(dir, "printwindow.png"), target.Hwnd); }
                catch (Exception e) { File.WriteAllText(Path.Combine(dir, "printwindow.error.txt"), e.ToString()); }
            }
        }
    }

    private static async Task Capture(string stack, string outPath, long hwnd)
    {
        switch (stack)
        {
            case "bitblt": CaptureBitBlt(outPath); break;
            case "printwindow": CapturePrintWindow(outPath, hwnd == 0 ? throw new ArgumentException("printwindow needs an HWND") : (IntPtr)hwnd); break;
            case "dxgi": CaptureDxgi(outPath); break;
            case "wgc": await CaptureWgc(outPath); break;
            default: throw new ArgumentException($"unknown capture stack {stack}");
        }
    }

    // ── scan ─────────────────────────────────────────────────────────────
    private static DumpModel Dump()
    {
        var windows = new List<WindowModel>();
        Native.EnumWindows((hwnd, _) => { AddWindow(windows, hwnd, 0); return true; }, IntPtr.Zero);

        var processRows = ProcessRows();
        var wanted = windows.Select(w => w.Pid).Where(p => p != 0).ToHashSet();
        var tree = new List<ProcessModel>();
        var seen = new HashSet<int>();
        void AddTree(int pid)
        {
            if (!seen.Add(pid)) return;
            var row = processRows.FirstOrDefault(p => p.Pid == pid);
            if (row != null) tree.Add(row);
            foreach (var child in processRows.Where(p => p.ParentPid == pid)) AddTree(child.Pid);
        }
        foreach (var pid in wanted) AddTree(pid);

        var signatures = new Dictionary<string, SignatureModel>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in tree.Where(p => !string.IsNullOrEmpty(p.Exe)).Take(12))
        {
            if (!signatures.ContainsKey(p.Exe)) signatures[p.Exe] = Signature.Verify(p.Exe);
        }
        foreach (var p in tree) p.Signature = signatures.TryGetValue(p.Exe ?? "", out var sig) ? sig : null;

        return new DumpModel
        {
            CapturedAt = DateTimeOffset.UtcNow.ToString("O"),
            Host = new
            {
                os = Environment.OSVersion.VersionString,
                build = Environment.OSVersion.Version.Build,
                arch = RuntimeInformation.OSArchitecture.ToString(),
                user = Environment.UserName,
                session = Process.GetCurrentProcess().SessionId,
            },
            Displays = Displays(),
            Windows = windows,
            Processes = tree,
            CapturePaths = new[] { "bitblt", "printwindow", "dxgi", "wgc" },
        };
    }

    private static void AddWindow(List<WindowModel> list, IntPtr hwnd, int depth)
    {
        if (depth > 8) return;
        var pid = 0;
        Native.GetWindowThreadProcessId(hwnd, out pid);
        var ex = Native.GetWindowLongPtr(hwnd, -20).ToInt64();
        Native.GetWindowDisplayAffinity(hwnd, out var affinity);
        Native.DwmGetInt(hwnd, 14, out var cloaked);
        var frame = new Native.RECT();
        Native.DwmGetRect(hwnd, 9, out frame);
        if (frame.Right == 0 && frame.Bottom == 0) Native.GetWindowRect(hwnd, out frame);
        var owner = Native.GetWindow(hwnd, 4);
        var cls = new StringBuilder(256);
        Native.GetClassName(hwnd, cls, cls.Capacity);
        var title = new StringBuilder(Native.GetWindowTextLength(hwnd) + 2);
        Native.GetWindowText(hwnd, title, title.Capacity);

        list.Add(new WindowModel
        {
            Hwnd = hwnd.ToInt64(),
            Parent = Native.GetParent(hwnd).ToInt64(),
            Owner = owner.ToInt64(),
            Depth = depth,
            Title = title.ToString(),
            Class = cls.ToString(),
            Pid = pid,
            ExStyle = ex,
            Style = Native.GetWindowLongPtr(hwnd, -16).ToInt64(),
            IsOnscreen = Native.IsWindowVisible(hwnd),
            IsToolWindow = (ex & 0x80) != 0,
            IsNoActivate = (ex & 0x08000000) != 0,
            IsTopmost = (ex & 0x8) != 0,
            IsLayered = (ex & 0x80000) != 0,
            Affinity = affinity,
            AffinityName = affinity switch { 0 => "WDA_NONE", 1 => "WDA_MONITOR", 0x11 => "WDA_EXCLUDEFROMCAPTURE", _ => $"0x{affinity:X}" },
            DwmCloaked = cloaked,
            Rect = new RectModel(frame.Left, frame.Top, frame.Right - frame.Left, frame.Bottom - frame.Top),
        });

        Native.EnumChildWindows(hwnd, (child, _) => { AddWindow(list, child, depth + 1); return true; }, IntPtr.Zero);
    }

    private static List<ProcessModel> ProcessRows()
    {
        var rows = new List<ProcessModel>();
        using var searcher = new ManagementObjectSearcher("SELECT ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine FROM Win32_Process");
        foreach (var o in searcher.Get())
        {
            var pid = Convert.ToInt32(o["ProcessId"]);
            var exe = o["ExecutablePath"] as string ?? "";
            var modules = new List<string>();
            try
            {
                using var p = Process.GetProcessById(pid);
                foreach (ProcessModule m in p.Modules) { if (modules.Count >= 60) break; if (!string.IsNullOrEmpty(m.FileName)) modules.Add(m.FileName); }
            }
            catch { /* access denied / bitness */ }
            rows.Add(new ProcessModel
            {
                Pid = pid,
                ParentPid = Convert.ToInt32(o["ParentProcessId"]),
                Name = o["Name"] as string ?? "",
                Exe = exe,
                CommandLine = o["CommandLine"] as string ?? "",
                Modules = modules,
            });
        }
        return rows;
    }

    private static List<DisplayModel> Displays()
    {
        var list = new List<DisplayModel>();
        Native.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hmon, IntPtr hdc, ref Native.RECT rect, IntPtr data) =>
        {
            var info = new Native.MONITORINFO { cbSize = Marshal.SizeOf<Native.MONITORINFO>() };
            Native.GetMonitorInfo(hmon, ref info);
            list.Add(new DisplayModel
            {
                Monitor = hmon.ToInt64(),
                Primary = (info.dwFlags & 1) != 0,
                Rect = new RectModel(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top),
                Work = new RectModel(info.rcWork.Left, info.rcWork.Top, info.rcWork.Right - info.rcWork.Left, info.rcWork.Bottom - info.rcWork.Top),
                Dpi = Native.GetDpiForMonitor(hmon, 0, out var dx, out var dy) == 0 ? new { x = dx, y = dy } : null,
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    // ── captures ─────────────────────────────────────────────────────────
    private static void CaptureBitBlt(string path)
    {
        var bounds = System.Windows.Forms.Screen.PrimaryScreen?.Bounds ?? new Rectangle(0, 0, 1920, 1080);
        using var bmp = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppRgb);
        using var g = Graphics.FromImage(bmp);
        g.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
        bmp.Save(path, ImageFormat.Png);
    }

    private static void CapturePrintWindow(string path, IntPtr hwnd)
    {
        Native.GetWindowRect(hwnd, out var r);
        var width = Math.Max(1, r.Right - r.Left);
        var height = Math.Max(1, r.Bottom - r.Top);
        using var bmp = new Bitmap(width, height, PixelFormat.Format32bppRgb);
        using var g = Graphics.FromImage(bmp);
        var hdc = g.GetHdc();
        try { Native.PrintWindow(hwnd, hdc, 2); }
        finally { g.ReleaseHdc(hdc); }
        bmp.Save(path, ImageFormat.Png);
    }

    private static void CaptureDxgi(string path)
    {
        using var factory = new Factory1();
        using var adapter = factory.GetAdapter1(0);
        using var output = adapter.GetOutput(0);
        using var output1 = output.QueryInterface<Output1>();
        using var device = new D3D11Device(adapter, DeviceCreationFlags.BgraSupport);
        using var duplication = output1.DuplicateOutput(device);
        duplication.TryAcquireNextFrame(3000, out _, out var resource);
        using var texture = resource.QueryInterface<D3D11Texture2D>();
        var desc = texture.Description;
        using var staging = new D3D11Texture2D(device, new Texture2DDescription
        {
            Width = desc.Width,
            Height = desc.Height,
            MipLevels = 1,
            ArraySize = 1,
            Format = desc.Format,
            SampleDescription = new SampleDescription(1, 0),
            Usage = ResourceUsage.Staging,
            BindFlags = BindFlags.None,
            CpuAccessFlags = CpuAccessFlags.Read,
            OptionFlags = ResourceOptionFlags.None,
        });
        device.ImmediateContext.CopyResource(texture, staging);
        var map = device.ImmediateContext.MapSubresource(staging, 0, MapMode.Read, SharpDX.Direct3D11.MapFlags.None);
        try
        {
            using var bmp = new Bitmap(desc.Width, desc.Height, PixelFormat.Format32bppRgb);
            var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppRgb);
            try
            {
                for (var y = 0; y < desc.Height; y++)
                    Native.CopyMemory(data.Scan0 + y * data.Stride, map.DataPointer + y * map.RowPitch, Math.Min(data.Stride, map.RowPitch));
            }
            finally { bmp.UnlockBits(data); }
            bmp.Save(path, ImageFormat.Png);
        }
        finally
        {
            device.ImmediateContext.UnmapSubresource(staging, 0);
            duplication.ReleaseFrame();
        }
    }

    [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IGraphicsCaptureItemInterop
    {
        IntPtr CreateForWindow(IntPtr window, ref Guid iid);
        IntPtr CreateForMonitor(IntPtr monitor, ref Guid iid);
    }

    private static async Task CaptureWgc(string path)
    {
        var monitor = Native.MonitorFromPoint(new Native.POINT { X = 0, Y = 0 }, 1);
        var item = CreateItemForMonitor(monitor);

        using var factory = new Factory1();
        using var adapter = factory.GetAdapter1(0);
        using var dxgiDevice = adapter.QueryInterface<SharpDX.DXGI.Device>();
        using var device = new D3D11Device(adapter, DeviceCreationFlags.BgraSupport);
        Marshal.ThrowExceptionForHR(Native.CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.NativePointer, out var inspectable));
        var d3dDevice = MarshalInterface<IDirect3DDevice>.FromAbi(inspectable);

        var tcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(d3dDevice, DirectXPixelFormat.B8G8R8A8UIntNormalized, 1, item.Size);
        var session = pool.CreateCaptureSession(item);
        pool.FrameArrived += async (Direct3D11CaptureFramePool _, object args) =>
        {
            var frame = (Direct3D11CaptureFrame)args;
            try
            {
                using (frame)
                using (var bitmap = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface))
                using (var stream = new InMemoryRandomAccessStream())
                {
                    var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
                    encoder.SetSoftwareBitmap(bitmap);
                    await encoder.FlushAsync();
                    var bytes = new byte[stream.Size];
                    using var input = stream.GetInputStreamAt(0);
                    using var reader = new DataReader(input);
                    await reader.LoadAsync((uint)stream.Size);
                    reader.ReadBytes(bytes);
                    File.WriteAllBytes(path, bytes);
                }
                tcs.TrySetResult(path);
            }
            catch (Exception e) { tcs.TrySetException(e); }
            finally { try { session.Dispose(); pool.Dispose(); } catch { /* ignore */ } }
        };
        session.StartCapture();
        var done = await Task.WhenAny(tcs.Task, Task.Delay(5000));
        if (done != tcs.Task) throw new TimeoutException("WGC produced no frame in 5s");
        await tcs.Task;
    }

    private static GraphicsCaptureItem CreateItemForMonitor(IntPtr monitor)
    {
        const string className = "Windows.Graphics.Capture.GraphicsCaptureItem";
        var hrCreate = Native.WindowsCreateString(className, className.Length, out var classId);
        Marshal.ThrowExceptionForHR(hrCreate);
        try
        {
            // The activation factory implements IGraphicsCaptureItemInterop, so
            // asking for that IID directly is the documented path.
            var iidInterop = typeof(IGraphicsCaptureItemInterop).GUID;
            var hr = Native.RoGetActivationFactory(classId, ref iidInterop, out var interopPtr);
            Marshal.ThrowExceptionForHR(hr);
            var interop = (IGraphicsCaptureItemInterop)Marshal.GetObjectForIUnknown(interopPtr);
            var iidItem = typeof(GraphicsCaptureItem).GUID;
            var itemPtr = interop.CreateForMonitor(monitor, ref iidItem);
            return MarshalInterface<GraphicsCaptureItem>.FromAbi(itemPtr);
        }
        finally { Native.WindowsDeleteString(classId); }
    }
}

// ── models ───────────────────────────────────────────────────────────────
internal sealed class DumpModel
{
    public string CapturedAt { get; set; } = "";
    public object? Host { get; set; }
    public List<DisplayModel> Displays { get; set; } = new();
    public List<WindowModel> Windows { get; set; } = new();
    public List<ProcessModel> Processes { get; set; } = new();
    public string[] CapturePaths { get; set; } = Array.Empty<string>();
}
internal sealed class DisplayModel
{
    public long Monitor { get; set; }
    public bool Primary { get; set; }
    public RectModel Rect { get; set; } = new();
    public RectModel Work { get; set; } = new();
    public object? Dpi { get; set; }
}
internal sealed class RectModel
{
    public RectModel() { }
    public RectModel(int x, int y, int width, int height) { X = x; Y = y; Width = width; Height = height; }
    public int X { get; set; }
    public int Y { get; set; }
    public int Width { get; set; }
    public int Height { get; set; }
}
internal sealed class WindowModel
{
    public long Hwnd { get; set; }
    public long Parent { get; set; }
    public long Owner { get; set; }
    public int Depth { get; set; }
    public string Title { get; set; } = "";
    public string Class { get; set; } = "";
    public int Pid { get; set; }
    public long ExStyle { get; set; }
    public long Style { get; set; }
    public bool IsOnscreen { get; set; }
    public bool IsToolWindow { get; set; }
    public bool IsNoActivate { get; set; }
    public bool IsTopmost { get; set; }
    public bool IsLayered { get; set; }
    public uint Affinity { get; set; }
    public string AffinityName { get; set; } = "";
    public int DwmCloaked { get; set; }
    public RectModel Rect { get; set; } = new();
}
internal sealed class ProcessModel
{
    public int Pid { get; set; }
    public int ParentPid { get; set; }
    public string Name { get; set; } = "";
    public string Exe { get; set; } = "";
    public string CommandLine { get; set; } = "";
    public List<string> Modules { get; set; } = new();
    public SignatureModel? Signature { get; set; }
}
internal sealed class SignatureModel
{
    public string Status { get; set; } = "";
    public string Subject { get; set; } = "";
    public string Issuer { get; set; } = "";
    public int HResult { get; set; }
}

internal static class Json
{
    public static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };
}

// ── Win32 / WinRT interop ───────────────────────────────────────────────
internal static class Native
{
    public const int GWL_STYLE = -16;
    public const int GWL_EXSTYLE = -20;

    public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    public delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdc, ref RECT rect, IntPtr data);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder cls, int max);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);

    [DllImport("dwmapi.dll")] public static extern int DwmGetInt(IntPtr hwnd, int attr, out int value);
    [DllImport("dwmapi.dll")] public static extern int DwmGetRect(IntPtr hwnd, int attr, out RECT value);

    [DllImport("kernel32.dll", EntryPoint = "RtlMoveMemory")] public static extern void CopyMemory(IntPtr dest, IntPtr src, int count);

    [DllImport("combase.dll", PreserveSig = true)] public static extern int RoGetActivationFactory(IntPtr classId, ref Guid iid, out IntPtr factory);
    [DllImport("combase.dll", CharSet = CharSet.Unicode, PreserveSig = true)] public static extern int WindowsCreateString(string src, int length, out IntPtr hstr);
    [DllImport("combase.dll")] public static extern int WindowsDeleteString(IntPtr hstr);
    [DllImport("d3d11.dll", PreserveSig = true)] public static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);
}

internal static class Signature
{
    public static SignatureModel Verify(string path)
    {
        if (string.IsNullOrEmpty(path) || !File.Exists(path)) return new SignatureModel { Status = "missing" };
        try
        {
            var fileInfo = new WINTRUST_FILE_INFO
            {
                cbStruct = Marshal.SizeOf<WINTRUST_FILE_INFO>(),
                pcwszFilePath = path,
            };
            var filePtr = Marshal.AllocHGlobal(Marshal.SizeOf<WINTRUST_FILE_INFO>());
            Marshal.StructureToPtr(fileInfo, filePtr, false);
            var data = new WINTRUST_DATA
            {
                cbStruct = Marshal.SizeOf<WINTRUST_DATA>(),
                dwUIChoice = 2,
                fdwRevocationChecks = 0,
                dwUnionChoice = 1,
                pFile = filePtr,
                dwStateAction = 0,
                dwProvFlags = 0x00000010,
            };
            var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
            var hr = WinVerifyTrust(IntPtr.Zero, ref action, ref data);
            var status = hr switch
            {
                0 => "valid",
                unchecked((int)0x800B0100) => "unsigned",
                unchecked((int)0x800B0101) => "expired",
                unchecked((int)0x800B0109) => "untrusted-root",
                _ => $"error-0x{hr:X8}",
            };
            return new SignatureModel { Status = status, HResult = hr };
        }
        catch (Exception e)
        {
            return new SignatureModel { Status = $"error-{e.GetType().Name}", HResult = e.HResult };
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WINTRUST_FILE_INFO
    {
        public int cbStruct;
        public string pcwszFilePath;
        public IntPtr hFile;
        public IntPtr pgKnownSubject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WINTRUST_DATA
    {
        public int cbStruct;
        public IntPtr pPolicyCallbackData;
        public IntPtr pSIPClientData;
        public int dwUIChoice;
        public int fdwRevocationChecks;
        public int dwUnionChoice;
        public IntPtr pFile;
        public int dwStateAction;
        public IntPtr hWVTStateData;
        public IntPtr pwszURLReference;
        public int dwProvFlags;
        public int dwUIContext;
    }

    [DllImport("wintrust.dll", PreserveSig = true)]
    private static extern int WinVerifyTrust(IntPtr hwnd, ref Guid action, ref WINTRUST_DATA data);
}
