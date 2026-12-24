// electron/services/OllamaManager.ts
import { ChildProcess, spawn } from 'child_process';
import { resolveOllamaExecutable } from './ollamaExecutable';
import treeKill from 'tree-kill';
import { ProviderStatusRegistry } from './ProviderStatusRegistry';
import type { ProviderStatus } from './providerStatus';

// Re-exported so tests that require OllamaManager can also access the
// same singleton the manager writes to. esbuild inlines this re-export
// into the OllamaManager bundle.
export { ProviderStatusRegistry } from './ProviderStatusRegistry';

export type OllamaStartReason = 'startup-selected' | 'auto-start-setting' | 'user-action' | 'selected-model';

export interface OllamaEnsureOptions {
  reason: OllamaStartReason;
  selectedModel?: string;
  url?: string;
}

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const OPTIONAL_MISSING_BACKOFF_MS = 60_000;
/** How long after launch a selected Ollama has to answer before it is replaced. */
const AFTER_LAUNCH_WAIT_MS = 6_000;

export class OllamaManager {
  private static instance: OllamaManager;
  private ollamaProcess: ChildProcess | null = null;
  private isAppManaged: boolean = false;
  private pollInterval: NodeJS.Timeout | null = null;
  private maxRetries = 24; // 24 attempts * 5 seconds = 120 seconds (2 minutes)
  private attempts = 0;
  private missingBackoffUntil = 0;
  private lastStatus: ProviderStatus | null = null;
  // Single-flight gate for ensureRunning. Two near-simultaneous calls (e.g.
  // startup gating + a user toggle) would otherwise both pass checkIsRunning
  // and both spawn a daemon, leaving the second poll running against the
  // first process. The shared in-flight Promise ensures only one ensureRunning
  // runs at a time and the second call awaits the first's resolution.
  private ensuringPromise: Promise<ProviderStatus> | null = null;

  private constructor() {}

  public static getInstance(): OllamaManager {
    // Instance anchored on globalThis (15 dist bundles). `ensuringPromise`
    // dedupe and `missingBackoffUntil` are only meaningful per PROCESS —
    // per-bundle copies could run duplicate ensure/spawn/restart loops, the
    // same racing texture as the logo-stuck incident this state serializes.
    const g = globalThis as unknown as Record<string, OllamaManager | undefined>;
    if (!g.__nativelyOllamaManagerV1__) {
      g.__nativelyOllamaManagerV1__ = OllamaManager.instance ?? new OllamaManager();
    }
    OllamaManager.instance = g.__nativelyOllamaManagerV1__;
    return g.__nativelyOllamaManagerV1__;
  }

  /**
   * True only when THIS app spawned the Ollama daemon (via startOllama()).
   * False when a user-managed `ollama serve` was already running at init.
   * Consulted before any destructive restart so we never `kill -9` a daemon
   * the user (or another app) owns.
   */
  public getIsAppManaged(): boolean {
    return this.isAppManaged;
  }

  public getLastStatus(): ProviderStatus | null {
    return this.lastStatus ? { ...this.lastStatus, details: this.lastStatus.details ? { ...this.lastStatus.details } : undefined } : null;
  }

  /**
   * Side-effect-free probe. This never spawns `ollama serve`; use ensureRunning()
   * only after the user selects Ollama, enables auto-start, or clicks Start.
   */
  public async probe(url: string = DEFAULT_OLLAMA_URL): Promise<ProviderStatus> {
    const running = await this.checkIsRunning(url);
    if (running) {
      this.isAppManaged = this.ollamaProcess != null;
      return this.recordStatus({
        id: 'ollama',
        kind: 'external_local',
        health: 'ready',
        requiredForStartup: false,
        requiredForCoreFallback: false,
        message: 'Ollama is running',
        recoverable: true,
        details: { url, appManaged: this.isAppManaged },
      });
    }

    return this.recordStatus({
      id: 'ollama',
      kind: 'external_local',
      health: 'missing_optional_dependency',
      requiredForStartup: false,
      requiredForCoreFallback: false,
      message: 'Ollama is not running; optional external provider unavailable',
      recoverable: true,
      details: { url },
    });
  }

  /**
   * Compatibility wrapper. Startup code should prefer skipStartup()/probe() unless
   * Ollama is explicitly selected. Explicit user-action IPC may pass a reason.
   */
  public async init(options?: Partial<OllamaEnsureOptions>): Promise<void> {
    if (!options?.reason) {
      this.skipStartup('Ollama provider not selected; startup skipped');
      console.log('[OllamaManager] Skipping Ollama startup; Ollama provider not selected');
      return;
    }
    await this.ensureRunning({ reason: options.reason, selectedModel: options.selectedModel, url: options.url });
  }

  public skipStartup(message = 'Ollama not selected; startup skipped'): ProviderStatus {
    return this.recordStatus({
      id: 'ollama',
      kind: 'external_local',
      health: 'missing_optional_dependency',
      requiredForStartup: false,
      requiredForCoreFallback: false,
      message,
      recoverable: true,
    });
  }

  /**
   * Ensure Ollama is running only for explicit opt-in/selection flows. Missing
   * binary is a recoverable optional-provider state, not a startup fatal error.
   */
  public async ensureRunning(options: OllamaEnsureOptions): Promise<ProviderStatus> {
    if (this.ensuringPromise) return this.ensuringPromise;
    this.ensuringPromise = this.runEnsure(options).finally(() => {
      this.ensuringPromise = null;
    });
    return this.ensuringPromise;
  }

  private async runEnsure(options: OllamaEnsureOptions): Promise<ProviderStatus> {
    const url = options.url || DEFAULT_OLLAMA_URL;
    console.log('[OllamaManager] Checking Ollama availability...', { reason: options.reason, selectedModel: options.selectedModel || null });

    const isRunning = await this.checkIsRunning(url);
    if (isRunning) {
      // Ours stays ours when it is asked for again (picking another Ollama model):
      // disowned here, `ollama serve` kept running after the app was quit.
      this.isAppManaged = this.ollamaProcess != null;
      console.log(`[OllamaManager] Ollama is already running${this.isAppManaged ? ' (started by this app)' : '. App will not manage its lifecycle.'}`);
      return this.recordStatus({
        id: 'ollama',
        kind: 'external_local',
        health: 'ready',
        requiredForStartup: false,
        requiredForCoreFallback: false,
        message: 'Ollama is running',
        recoverable: true,
        details: { url, reason: options.reason, selectedModel: options.selectedModel || null, appManaged: this.isAppManaged },
      });
    }

    // Ours is alive but does not answer yet (starting, or busy loading a model).
    // A second `ollama serve` could not take the port, and its exit made the app
    // forget the first one.
    if (this.ollamaProcess) {
      if (!this.pollInterval) this.pollUntilReady(url);
      return this.recordStatus(this.waitingStatus(url, options));
    }

    const now = Date.now();
    if (now < this.missingBackoffUntil) {
      const seconds = Math.ceil((this.missingBackoffUntil - now) / 1000);
      return this.recordStatus({
        id: 'ollama',
        kind: 'external_local',
        health: 'missing_optional_dependency',
        requiredForStartup: false,
        requiredForCoreFallback: false,
        message: `Ollama is not installed or unavailable in PATH. Retrying is on cooldown for ${seconds}s.`,
        recoverable: true,
        details: { url, reason: options.reason, selectedModel: options.selectedModel || null, cooldownSeconds: seconds },
      });
    }

    console.log('[OllamaManager] Ollama selected but not running. Attempting to start external provider...');
    const startResult = await this.startOllama();
    if (startResult.ok) {
      this.pollUntilReady(url);
      return this.recordStatus(this.waitingStatus(url, options));
    }

    this.missingBackoffUntil = Date.now() + OPTIONAL_MISSING_BACKOFF_MS;
    const isEnoent = (startResult.ok === false) && (startResult.errorCode === 'ENOENT' || /ENOENT/i.test(startResult.error || ''));
    const errorText = (startResult.ok === false) ? startResult.error : 'unknown error';
    const errorCode = (startResult.ok === false) ? startResult.errorCode : undefined;
    const status: ProviderStatus = {
      id: 'ollama',
      kind: 'external_local',
      health: isEnoent ? 'missing_optional_dependency' : 'unavailable',
      requiredForStartup: false,
      requiredForCoreFallback: false,
      message: isEnoent
        ? 'Ollama is not installed or not available in PATH. Install Ollama or switch to another provider.'
        : `Ollama could not be started: ${errorText}`,
      recoverable: true,
      details: { url, reason: options.reason, selectedModel: options.selectedModel || null, error: errorText, errorCode: errorCode || null },
    };
    console.warn('[OllamaManager] Ollama not available:', status.message);
    return this.recordStatus(status);
  }

  private waitingStatus(url: string, options: OllamaEnsureOptions): ProviderStatus {
    return {
      id: 'ollama',
      kind: 'external_local',
      health: 'degraded',
      requiredForStartup: false,
      requiredForCoreFallback: false,
      message: 'Ollama process started; waiting for readiness',
      recoverable: true,
      details: { url, reason: options.reason, selectedModel: options.selectedModel || null, appManaged: true },
    };
  }

  /**
   * The daemon that held the port was stopped: a start that failed because of it says nothing any more.
   * If it was ours (`pid`), its exit is no failure either, and the next start is a new one.
   */
  public forgetFailedStart(pid?: number): void {
    this.missingBackoffUntil = 0;
    if (pid !== undefined && this.ollamaProcess?.pid === pid) {
      this.ollamaProcess = null;
      this.isAppManaged = false;
      this.clearPoll();
    }
  }

  /** Ours, still alive although the port has no Ollama on it (a restart was asked for): it goes, so that a new one can start. */
  public endOwnProcess(): void {
    const pid = this.ollamaProcess?.pid;
    if (!pid) return;
    this.forgetFailedStart(pid);
    treeKill(pid, 'SIGKILL', (err) => {
      if (err) console.warn('[OllamaManager] Could not end the Ollama this app started:', err);
    });
  }

  /**
   * Once, after launch: an Ollama that is selected but holds its port without
   * answering is replaced. The model picker did this while it loaded its list
   * at launch; it is now built with the first overlay, where a restart could
   * cut off an answer that is being written.
   */
  public async replaceIfDeafAfterLaunch(
    llm: { isUsingOllama(): boolean; isOllamaReachable(): Promise<boolean>; forceRestartOllama(): Promise<boolean> },
    waitMs = AFTER_LAUNCH_WAIT_MS,
  ): Promise<void> {
    await new Promise<void>((resolve) => { setTimeout(resolve, waitMs).unref?.(); });
    // Our own may still be coming up: pollUntilReady is watching it.
    if (this.lastStatus?.health === 'degraded') return;
    if (llm.isUsingOllama() && !(await llm.isOllamaReachable())) await llm.forceRestartOllama();
  }

  /**
   * Ping the local Ollama server to see if it responds.
   */
  private async checkIsRunning(url: string = DEFAULT_OLLAMA_URL): Promise<boolean> {
    try {
      const base = url.replace('localhost', '127.0.0.1').replace(/\/+$/, '');
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1000); // 1s timeout

      const response = await fetch(`${base}/api/tags`, {
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      return response.ok;
    } catch (error) {
      // ECONNREFUSED or timeout means it's not running
      return false;
    }
  }

  /**
   * Spawns the 'ollama serve' command invisibly.
   */
  private startOllama(): Promise<{ ok: true } | { ok: false; error: string; errorCode?: string }> {
    return new Promise((resolve) => {
      try {
        this.clearPoll();
        this.isAppManaged = true;

        // Not the bare name: a Finder/Dock launch has no Homebrew PATH
        // (ollamaExecutable.ts).
        const executable = resolveOllamaExecutable();
        console.log(`[OllamaManager] Starting ${executable} serve`);
        const child = spawn(executable, ['serve'], {
          detached: false, // Keep attached to app lifecycle
          windowsHide: true, // Hide terminal on Windows
          stdio: 'ignore', // We don't care about its logs
        });
        this.ollamaProcess = child;

        let settled = false;
        const settle = (result: { ok: true } | { ok: false; error: string; errorCode?: string }) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };

        child.once('spawn', () => {
          settle({ ok: true });
        });

        child.on('error', (err: NodeJS.ErrnoException) => {
          if (this.ollamaProcess !== child) return;
          this.isAppManaged = false;
          this.ollamaProcess = null;
          this.clearPoll();
          settle({ ok: false, error: err.message, errorCode: err.code });
        });

        child.on('close', (code) => {
          // Stopped on purpose for a restart (forgetFailedStart).
          if (this.ollamaProcess !== child) return;
          // 2026-07-07 fix: surface the close event in the ProviderStatus
          // contract. Without this, an app-managed spawn that died would leave
          // the status at `degraded: "Ollama process started; waiting for
          // readiness"` — even though our process is gone. The poll loop may
          // then see a DIFFERENT (user-managed) daemon on 11434 and flip the
          // status to `ready`, which is misleading. We only publish the
          // `unavailable` status when this app owned the process (otherwise
          // exit-by-another-app would falsely mark Ollama as broken).
          const wasAppManaged = this.isAppManaged;
          this.ollamaProcess = null;
          if (this.isAppManaged) this.isAppManaged = false;
          if (wasAppManaged && code !== 0) {
            console.warn(`[OllamaManager] App-managed Ollama process exited with code ${code}`);
            this.missingBackoffUntil = Date.now() + OPTIONAL_MISSING_BACKOFF_MS;
            this.recordStatus({
              id: 'ollama',
              kind: 'external_local',
              health: 'unavailable',
              requiredForStartup: false,
              requiredForCoreFallback: false,
              message: code === null || code === undefined
                ? 'Ollama process ended unexpectedly. Install Ollama or switch to another provider.'
                : `Ollama process exited with code ${code}. Install Ollama or switch to another provider.`,
              recoverable: true,
              details: { exitCode: code, cooldownSeconds: OPTIONAL_MISSING_BACKOFF_MS / 1000 },
            });
          } else {
            console.log(`[OllamaManager] Process exited with code ${code}`);
          }
        });
      } catch (err: any) {
        this.isAppManaged = false;
        this.ollamaProcess = null;
        this.clearPoll();
        resolve({ ok: false, error: err?.message || String(err), errorCode: err?.code });
      }
    });
  }

  /**
   * Polls every 5 seconds for up to 2 minutes.
   */
  private pollUntilReady(url: string): void {
    this.attempts = 0;
    this.clearPoll();

    this.pollInterval = setInterval(async () => {
      this.attempts++;
      const isRunning = await this.checkIsRunning(url);

      if (isRunning) {
        console.log(
          `[OllamaManager] Successfully connected to Ollama after ${this.attempts * 5} seconds!`,
        );
        this.clearPoll();
        this.recordStatus({
          id: 'ollama',
          kind: 'external_local',
          health: 'ready',
          requiredForStartup: false,
          requiredForCoreFallback: false,
          message: 'Ollama is running',
          recoverable: true,
          details: { url, appManaged: this.isAppManaged },
        });
        return;
      }

      if (this.attempts >= this.maxRetries) {
        console.warn(
          '[OllamaManager] Timeout: Failed to connect to Ollama after 2 minutes. Please check if it is installed properly.',
        );
        this.clearPoll();
        this.recordStatus({
          id: 'ollama',
          kind: 'external_local',
          health: 'unavailable',
          requiredForStartup: false,
          requiredForCoreFallback: false,
          message: 'Ollama process was started but did not become ready within 2 minutes',
          recoverable: true,
          details: { url, appManaged: this.isAppManaged },
        });
      } else {
        console.log(
          `[OllamaManager] Waiting for Ollama... (Attempt ${this.attempts}/${this.maxRetries})`,
        );
      }
    }, 5000);
    this.pollInterval.unref?.();
  }

  private clearPoll(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  private recordStatus(status: ProviderStatus): ProviderStatus {
    this.lastStatus = ProviderStatusRegistry.getInstance().setStatus(status);
    return this.lastStatus;
  }

  /**
   * Test-only: clear the poll interval and reset internal state. Useful for
   * test isolation so a long-lived poll doesn't keep the test runner alive.
   */
  public __resetForTests(): void {
    this.clearPoll();
    this.ollamaProcess = null;
    this.isAppManaged = false;
    this.missingBackoffUntil = 0;
    this.attempts = 0;
    this.lastStatus = null;
  }

  /**
   * Kills the Ollama process ONLY if this app started it.
   * Called when Electron is quitting.
   */
  public stop(): void {
    this.clearPoll();

    if (this.isAppManaged && this.ollamaProcess && this.ollamaProcess.pid) {
      console.log('[OllamaManager] App is quitting. Terminating managed Ollama process tree...');
      try {
        // Use tree-kill to ensure Ollama and all its nested runner processes die
        treeKill(this.ollamaProcess.pid, 'SIGTERM', (err) => {
          if (err) {
            console.error('[OllamaManager] Failed to tree-kill Ollama process:', err);
          } else {
            console.log('[OllamaManager] Successfully killed Ollama process tree.');
          }
        });
      } catch (e) {
        console.error('[OllamaManager] Exception during kill:', e);
      }
    }
  }
}
