import { EventEmitter } from 'events';
import { CaptureStartWatch, effectiveSystemAudioDevice, systemAudioForceSck } from './captureStartGuard';
import { loadNativeModule } from './nativeModuleLoader';
import { normalizeSpeechEdge } from './speechEdge';
import { rendererCaptureFallbackActive } from './fallback/fallbackPolicy';

// RustAudioCapture is the native Rust class (napi-rs) that captures system audio.
// May be null if the .node binary isn't available — constructor logs an error in that case.
const NativeModule: any = loadNativeModule();
// See MicrophoneCapture.ts: the Chromium capture fallback when the native
// module is missing on Windows (loopback of the default output device).
const RustAudioCapture: any = rendererCaptureFallbackActive(!!NativeModule?.SystemAudioCapture)
    ? (console.warn('[SystemAudioCapture] Native audio module unavailable: using the Chromium loopback fallback.'),
       require('./fallback/rendererCaptureMonitor').RendererSystemAudioCapture)
    : NativeModule?.SystemAudioCapture;

/**
 * Copies the native capture lifecycle lines into the app log: which backend
 * started and how long init took, a requested device that failed over to the
 * default, how each run ended, how long joins took. Native println output
 * never reaches natively_debug.log, least of all in a packaged Windows build,
 * so without this a capture failure there left only the final error string.
 */
function flushNativeCaptureLog(): string[] {
    const take = NativeModule?.takeNativeCaptureLog;
    if (typeof take !== 'function') return []; // a .node older than #729, or no native module
    let lines: Array<{ atMs: number; message: string }>;
    try {
        lines = take();
    } catch (e) {
        console.warn('[SystemAudioCapture] Reading the native capture log failed:', e);
        return [];
    }
    const now = Date.now();
    const messages: string[] = [];
    for (const line of lines) {
        // Lines are drained at checkpoints, so say when one is old news.
        const lagMs = Math.round(now - line.atMs);
        console.log(lagMs > 1000 ? `${line.message} (${lagMs} ms ago)` : line.message);
        messages.push(String(line.message));
    }
    return messages;
}

/**
 * Windows: the native side waits for the stream to close on a worker thread; 0.1-0.2 s on this
 * thread kept the main window from coming up after Stop (2026-12-29). macOS keeps the wait here:
 * a new tap must not be opened while the old one is being torn down. An older native module has
 * only stop().
 */
export function stopNative(
    monitor: { stop(): void; stopInBackground?: () => Promise<void> } | null | undefined,
    platform: NodeJS.Platform = process.platform,
): Promise<void> | void {
    if (platform === 'win32' && typeof monitor?.stopInBackground === 'function') return monitor.stopInBackground();
    monitor?.stop();
}

export class SystemAudioCapture extends EventEmitter {
    private isRecording: boolean = false;
    private deviceId: string | null = null;
    private detectedSampleRate: number = 48000;
    private monitor: any = null;
    private chunkCount: number = 0;
    private sampleRatePollTimers: NodeJS.Timeout[] = [];
    // See MicrophoneCapture for the full rationale — same idempotent
    // teardown-tracking pattern. Awaiting stop() guarantees the CoreAudio
    // Tap / SCK / WASAPI handle has been released before the caller
    // constructs a new instance or restarts capture.
    private _teardownPromise: Promise<void> | null = null;
    // Start breadcrumb (captureStartGuard): set just before the native start,
    // cleared at the first chunk, an error, stop(), or after the start window.
    // The window stays open while the native init is still running (no active
    // backend yet), up to START_HARD_CAP_MS.
    private readonly startWatch = new CaptureStartWatch('system', {
        flush: flushNativeCaptureLog,
        stillStarting: () => !!this.monitor && this.getActiveBackend() === '',
    });

    constructor(deviceId?: string | null) {
        super();
        // A run that died while system audio was starting on the Core Audio tap
        // moves it to ScreenCaptureKit for this app version (macOS only; see
        // captureStartGuard). Every construction site goes through here.
        const effective = effectiveSystemAudioDevice(process.platform, deviceId || null, systemAudioForceSck());
        if (effective !== (deviceId || null)) {
            console.warn(`[SystemAudioCapture] Using ScreenCaptureKit instead of "${deviceId || 'default'}": a previous run closed while system audio was starting.`);
        }
        this.deviceId = effective;
        if (!RustAudioCapture) {
            console.error('[SystemAudioCapture] Rust class implementation not found.');
        } else {
            // LAZY INIT: Don't create native monitor here - it causes 1-second audio mute + quality drop
            // The monitor will be created in start() when the meeting actually begins
            console.log(`[SystemAudioCapture] Initialized (lazy). Device ID: ${this.deviceId || 'default'}`);
        }
    }

    /**
     * The EMITTED sample rate handed to STT — canonical 16000 after the DSP
     * resampler (or the native rate if resampling was unavailable). Declare THIS
     * to STT providers. (Pre-resampler this returned the native rate; the DSP now
     * normalizes to 16kHz so providers receive one consistent, anti-aliased rate.)
     */
    public getSampleRate(): number {
        if (this.monitor) {
            // NAPI-RS V3 auto-converts Rust snake_case to camelCase
            if (typeof this.monitor.getSampleRate === 'function') {
                const emittedRate = this.monitor.getSampleRate();
                if (emittedRate !== this.detectedSampleRate) {
                    console.log(`[SystemAudioCapture] Emitted STT rate: ${emittedRate}`);
                    this.detectedSampleRate = emittedRate;
                }
                return emittedRate;
            } else if (typeof this.monitor.get_sample_rate === 'function') {
                const emittedRate = this.monitor.get_sample_rate();
                if (emittedRate !== this.detectedSampleRate) {
                    console.log(`[SystemAudioCapture] Emitted STT rate: ${emittedRate}`);
                    this.detectedSampleRate = emittedRate;
                }
                return emittedRate;
            }
        }
        return this.detectedSampleRate;
    }

    /**
     * NATIVE hardware sample rate (e.g. 48000) — diagnostics only, NOT the rate
     * of emitted bytes. Returns 0 if unavailable.
     */
    public getNativeSampleRate(): number {
        if (!this.monitor) return 0;
        try {
            if (typeof this.monitor.getNativeSampleRate === 'function') {
                return this.monitor.getNativeSampleRate();
            }
        } catch (e) {
            console.warn('[SystemAudioCapture] getNativeSampleRate failed:', e);
        }
        return 0;
    }

    /**
     * Which native backend is actually capturing: 'sck' | 'coreaudio' |
     * 'wasapi', or '' while the background init is still running (and after
     * the monitor has been retired). main.ts compares it with the backend the
     * user asked for to notice a silent fallback (see startSckReprobeWatcher).
     */
    public getActiveBackend(): string {
        try {
            if (this.monitor && typeof this.monitor.getActiveBackend === 'function') {
                return String(this.monitor.getActiveBackend() ?? '');
            }
        } catch (e) {
            console.warn('[SystemAudioCapture] getActiveBackend failed:', e);
        }
        return '';
    }

    /**
     * macOS: the one output device this capture hears. '' when it hears every
     * device, before init completes, on Windows and with an older binary.
     */
    public getBoundOutputId(): string {
        try {
            if (this.monitor && typeof this.monitor.getBoundOutputId === 'function') {
                return String(this.monitor.getBoundOutputId() ?? '');
            }
        } catch (e) {
            console.warn('[SystemAudioCapture] getBoundOutputId failed:', e);
        }
        return '';
    }

    /** The output device id this capture was asked to bind to; null = the default route. */
    public getRequestedDeviceId(): string | null {
        return this.deviceId;
    }

    /**
     * Start capturing audio
     */
    public start(): void {
        if (this.isRecording) return;

        if (!RustAudioCapture) {
            console.error('[SystemAudioCapture] Cannot start: Rust module missing');
            // F-107: a bare return here made a missing/wrong-arch native
            // module a SILENT no-op — no 'error', no 'start' (so the stuck
            // watchdog never armed), empty device lists, and a meeting that
            // reported success with zero transcript. Throw instead: every
            // start() call site (startCaptureChannels, recovery, resume,
            // audio test) catches and surfaces a terminal channel banner.
            throw new Error('Native audio engine unavailable — the audio capture module failed to load. Reinstall the app (dev: npm run build:native).');
        }

        // LAZY INIT: Create monitor here when meeting starts (not in constructor)
        // This prevents the 1-second audio mute + quality drop at app launch
        if (!this.monitor) {
            console.log('[SystemAudioCapture] Creating native monitor (lazy init)...');
            try {
                this.monitor = new RustAudioCapture(this.deviceId);
            } catch (e) {
                console.error('[SystemAudioCapture] Failed to create native monitor:', e);
                this.emit('error', e);
                return;
            }
        }

        try {
            console.log('[SystemAudioCapture] Starting native capture...');
            this.chunkCount = 0;

            this.isRecording = true; // Set BEFORE start() to prevent re-entrant calls

            this.startWatch.begin(this.deviceId);
            this.monitor.start((err: Error | null, chunk: Buffer) => {
                // napi v3 ThreadsafeFunction passes (err, arg) format
                if (err) {
                    flushNativeCaptureLog();
                    this.startWatch.settle('error');
                    console.error('[SystemAudioCapture] Callback error:', err);
                    this.isRecording = false; // Allow recovery via restart
                    // The Rust DSP thread has exited (a fatal init failure, or the
                    // platform stopped the stream — see speaker/stop_signal.rs).
                    // Since #729 the native start() joins such a thread and can
                    // restart, but a .node built before that fix still answers
                    // "Capture already running". Retire the monitor anyway so the
                    // next start() takes the lazy-init branch and builds a fresh
                    // native instance either way; stop() is deferred as in the failed-
                    // start path below. isRecording is already false, so stop()
                    // would otherwise skip the native teardown entirely.
                    const dying = this.monitor;
                    this.monitor = null;
                    if (dying) {
                        // Published as the teardown promise so the recovery
                        // handler's `await destroy()` still means "native side
                        // released" (F-104) even though stop() short-circuits.
                        const retire = new Promise<void>((resolve) => {
                            setImmediate(() => {
                                try { dying.stop(); } catch (e) {
                                    console.error('[SystemAudioCapture] Error retiring monitor after callback error:', e);
                                }
                                flushNativeCaptureLog();
                                resolve();
                            });
                        });
                        this._teardownPromise = retire;
                        void retire.then(() => {
                            if (this._teardownPromise === retire) this._teardownPromise = null;
                        });
                    }
                    this.emit('error', err);
                    return;
                }
                if (chunk && chunk.length > 0) {
                    // POST-STOP GUARD: stop() defers the native monitor.stop() to
                    // setImmediate, so during that brief window the Rust DSP thread
                    // is still running and may invoke this callback. Drop chunks at
                    // the JS boundary so STT.finalize() can see "end of audio" and
                    // emit trailing finals deterministically.
                    if (!this.isRecording) return;
                    this.chunkCount++;
                    // Init has finished by the first chunk: log how it went.
                    if (this.chunkCount === 1) {
                        flushNativeCaptureLog();
                        this.startWatch.settle('flowing');
                    }
                    if (this.chunkCount <= 3 || this.chunkCount % 500 === 0) {
                        console.log(`[SystemAudioCapture] Chunk #${this.chunkCount}: ${chunk.length} bytes from Rust`);
                    }
                    // PERF: napi-rs already returns an owned Node Buffer from Rust's
                    // Buffer::from(bytes). The previous `Buffer.from(chunk)` was a
                    // redundant ~1.9KB copy per chunk × 50/sec = ~95KB/sec of GC pressure.
                    // Downstream (googleSTT.write) does not mutate the buffer.
                    this.emit('data', chunk);
                }
            }, (err: Error | null, _ended: boolean) => {
                // Speech-ended callback from Rust SilenceSuppressor.
                // _ended is always `true` when fired (Rust only invokes on speech→silence transition).
                if (err) {
                    console.error('[SystemAudioCapture] Speech ended callback error:', err);
                    return;
                }
                this.emit('speech_ended');
            }, (err: Error | null, edge: any) => {
                // Joint dual-channel transition (Auto Answer V3, Amendment 1).
                // Optional third callback; absent consumers cost nothing.
                if (err) {
                    console.error('[SystemAudioCapture] Speech edge callback error:', err);
                    return;
                }
                const normalized = normalizeSpeechEdge(edge);
                if (normalized) this.emit('speech_edge', normalized);
            });

            // getSampleRate MUST be called AFTER start() — background init updates
            // the atomic once SCK/CoreAudio initialises (~5-7s). Reading before start()
            // always returns the constructor default (48000), not the real hardware rate.
            // Fetch real sample rate as soon as monitor starts
            if (typeof this.monitor.getSampleRate === 'function' || typeof this.monitor.get_sample_rate === 'function') {
                const pollRate = () => {
                    // Also a drain checkpoint: a silent capture sends no chunk,
                    // and its init line should not wait for the next error/stop.
                    flushNativeCaptureLog();
                    const rate = typeof this.monitor?.getSampleRate === 'function' 
                        ? this.monitor.getSampleRate() 
                        : this.monitor?.get_sample_rate?.();
                    if (rate && rate !== this.detectedSampleRate) {
                        this.detectedSampleRate = rate;
                        console.log(`[SystemAudioCapture] Detected sample rate: ${rate}Hz`);
                        this.emit('sample_rate_changed', rate);
                    }
                };
                
                // Poll quickly initially, then once after SCK is likely fully initialized.
                // Store timer IDs so stop() can cancel them if called before they fire —
                // prevents a stale poll from reading a null or re-created monitor instance.
                this.sampleRatePollTimers.push(setTimeout(pollRate, 1000));
                this.sampleRatePollTimers.push(setTimeout(pollRate, 8000));
            }

            this.emit('start');
        } catch (error) {
            console.error('[SystemAudioCapture] Failed to start:', error);
            this.isRecording = false;
            this.startWatch.settle('error');
            // ORPHAN-HANDLE FIX: monitor.start() can throw AFTER the Rust
            // constructor has allocated CoreAudio Tap / aggregate-device /
            // SCK resources and possibly spun up its DSP thread. The
            // previous code just nulled this.monitor, leaving those native
            // resources held by an unreachable JS object until GC ran —
            // potentially seconds to minutes later. If the user retries via
            // the recovery handler in main.ts, the FRESH monitor constructed
            // for the next start() races the dying one for the CoreAudio
            // HAL property-listener lock and produces "0 chunks in 8s".
            //
            // Stop the dying instance on the next tick so its native side
            // releases its handles deterministically. Run on setImmediate
            // (not synchronously) for two reasons:
            //   (a) we're already inside an exception handler — the user
            //       will see the 'error' emit at the bottom of this block,
            //       and we don't want a blocking native stop on the
            //       JS error path,
            //   (b) the partial init may still be holding non-reentrant
            //       Rust locks; deferring sidesteps that completely.
            const dying = this.monitor;
            this.monitor = null;
            if (dying) {
                setImmediate(() => {
                    try {
                        dying.stop();
                    } catch (e) {
                        console.error('[SystemAudioCapture] Error stopping orphaned monitor after failed start:', e);
                    }
                    flushNativeCaptureLog();
                });
            }
            flushNativeCaptureLog();
            this.emit('error', error);
        }
    }

    /**
     * Stop capturing.
     *
     * PERF: The native `monitor.stop()` is a synchronous Rust call that waits for
     * the DSP thread to join AND tears down platform audio handles (CoreAudio
     * Tap / SCK / WASAPI). On Windows this can block 100–300ms. We flip
     * `isRecording = false` synchronously so the rest of the JS world sees the
     * stopped state immediately, then run the native stop on the next tick of
     * the libuv event loop. The Electron main process returns to the IPC caller
     * (renderer's "Stop" button) without waiting on the native teardown.
     *
     * Since 2026-12-22 the native stop waits at most 3 s for a run that is
     * capturing and not at all for one still setting up: that run reads its
     * own stop flag when set-up ends and drops what it opened. "Released"
     * below then means "will be released when its set-up ends".
     *
     * Safety: once `isRecording = false`, no more `'data'` events will be wired
     * (the JS-side guard short-circuits) and the native callback is a no-op
     * after the Rust side flips its own atomic. So deferring the native stop is
     * race-free with respect to this object's external contract.
     */
    public stop(): Promise<void> {
        // Idempotent — see MicrophoneCapture.stop().
        if (!this.isRecording) {
            return this._teardownPromise ?? Promise.resolve();
        }

        // Cancel pending sample-rate polls before nulling the monitor to prevent
        // stale timers from reading a null or re-created monitor on the next start().
        for (const t of this.sampleRatePollTimers) clearTimeout(t);
        this.sampleRatePollTimers = [];

        console.log('[SystemAudioCapture] Stopping capture (deferred native teardown)...');
        this.isRecording = false;
        // Keep the start breadcrumb until the deferred native stop returns: it
        // joins the init thread, which may still be inside the tap or SCK start.
        const startToken = this.startWatch.token();
        this.startWatch.holdForStop();
        const monitor = this.monitor;
        // Null the field synchronously so the next start() takes the lazy-init
        // branch and constructs a fresh Rust monitor. The Rust monitor.stop()
        // tears down the CoreAudio Tap / aggregate device — calling start() on
        // the same Rust instance afterwards leaves the Tap in a half-initialised
        // state that produces zero chunks for 5–8s (manifest symptom on second
        // meeting: "produced 0 chunks in 8s" + STT handshake timeout).
        this.monitor = null;

        const teardownPromise = new Promise<void>((resolve) => {
            // Defer the blocking native call. setImmediate runs after the current
            // poll iteration completes, which is enough to release the Electron
            // main thread back to the IPC caller before the native teardown
            // begins. The resolve() at the end of this body is what makes
            // `await capture.stop()` mean "native HAL handle is now released".
            setImmediate(async () => {
                // No backend yet: the run is still setting up, and the native
                // stop lets it finish that in the background instead of
                // waiting for it (lib.rs SystemAudioCapture::stop).
                let settingUp = false;
                try { settingUp = startToken !== null && typeof monitor?.getActiveBackend === 'function' && String(monitor.getActiveBackend() ?? '') === ''; } catch { settingUp = false; }
                try {
                    await stopNative(monitor);
                } catch (e) {
                    console.error('[SystemAudioCapture] Error stopping (deferred):', e);
                }
                const flushed = flushNativeCaptureLog();
                if (startToken !== null) {
                    if (settingUp) this.startWatch.settleAfterDetachedSetup(startToken, flushed);
                    else this.startWatch.settle('stopped', startToken);
                }
                resolve();
            });
        });
        this._teardownPromise = teardownPromise;
        void teardownPromise.then(() => {
            if (this._teardownPromise === teardownPromise) {
                this._teardownPromise = null;
            }
        });

        this.emit('stop');
        return teardownPromise;
    }

    /**
     * Permanently dispose this instance.
     * Stops capture, removes all event listeners, and releases the native monitor.
     * After destroy(), do not reuse this instance.
     */
    public async destroy(): Promise<void> {
        // Await teardown BEFORE removing listeners so in-flight Rust callbacks
        // (data / speech_ended) cannot fire on a wrapper the caller considers
        // dead. See MicrophoneCapture.destroy() for the parallel rationale.
        await this.stop();
        this.removeAllListeners();
        // The native side can still deliver an error it had queued (a device that is gone often sends
        // more than one). Without a listener emitting it throws, which would end the app.
        this.on('error', () => {});
        this.monitor = null;
    }
}
