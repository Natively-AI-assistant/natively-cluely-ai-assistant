/**
 * Install / remove / enable / disable / list / load lifecycle.
 *
 * The manager owns the ORDER of operations and the consent gate; it owns no
 * transport (that is `ExtensionHost`) and no policy (that is
 * `PermissionBroker`). Install is deliberately a single funnel: validate,
 * present the permissions, require confirmation, only then record the grant.
 * There is no path that writes a registry record without passing the prompt.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ExtensionManifest } from './ExtensionManifest';
import { validateManifest } from './ExtensionManifest';
import { ExtensionRegistry, type ExtensionRecord } from './ExtensionRegistry';
import { ModelStore } from './ModelStore';
import { CrashSupervisor, createExtensionHost, type ExtensionHost } from './ExtensionHost';
import { createPermissionBroker } from './PermissionBroker';
import { extensionDir, isSafeExtensionId, replacedExtensionDir, stagedExtensionDir } from './paths';
import { throughLockSync } from '../outputs/atomicFile';
import {
  isHighRiskPermission,
  type ExtensionContext,
  type ExtensionLogger,
  type ExtensionPermission,
  type RankedCandidate,
  type RerankCandidate,
} from './types';

// ---------------------------------------------------------------------------
// Consent
// ---------------------------------------------------------------------------

/**
 * What Core already knows about a model, when it happens to ship the same one.
 * Declared structurally so this subsystem never imports the rerank catalogue.
 */
export interface KnownModelSupportInfo {
  catalogId: string;
  supported: boolean;
  reason?: string;
}

export type ModelSupportLookup = (repo: string | null | undefined) => KnownModelSupportInfo | null;

export interface InstallPrompt {
  extensionId: string;
  name: string;
  version: string;
  author: string;
  homepage: string;
  permissions: ExtensionPermission[];
  /** Permissions that warrant an explicit warning in the dialog. */
  highRiskPermissions: ExtensionPermission[];
  /** Models the extension would download, with their licence terms. */
  models: Array<{
    key: string;
    approxBytes: number;
    spdx: string;
    licenseUrl: string;
    commercialUseRestricted: boolean;
    requiresAcknowledgement: boolean;
    /** Source repository, so the reader can see WHICH model this is. */
    repo: string | null;
    /**
     * Set when Core ships this same model and has already determined it cannot
     * run. Advisory: the extension supplies its own runtime, so it may work
     * where Core's does not — but the user should decide knowing this.
     */
    knownUnsupportedReason?: string;
  }>;
  /** True for every extension installed through this system. */
  communityMaintained: boolean;
}

/**
 * Presents the prompt and resolves true only on an affirmative user action.
 * Phase 5 supplies the real dialog. A confirmer that throws is treated as a
 * refusal, so a broken dialog can never read as consent.
 */
export type InstallConfirmer = (prompt: InstallPrompt) => Promise<boolean>;

export interface InstallParams {
  manifestJson: unknown;
  source: string;
  /** Where the payload was staged. Verified to exist before recording. */
  payloadDir: string;
}

export type InstallResult =
  | { ok: true; record: ExtensionRecord; warnings: string[] }
  | { ok: false; errors: string[] };

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export interface ExtensionManagerOptions {
  registry: ExtensionRegistry;
  modelStore: ModelStore;
  appVersion: string;
  confirmInstall: InstallConfirmer;
  logger?: ExtensionLogger;
  supervisor?: CrashSupervisor;
  rootOverride?: string;
  /** Injected by tests; production uses the real utilityProcess host. */
  createHost?: typeof createExtensionHost;
  /** Injected rather than read from process.platform, per the platform contract. */
  platform?: NodeJS.Platform;
  /**
   * Lets the manager ask whether Core already knows a model is unrunnable.
   * Absent means "Core has no opinion", which is how every test that does not
   * care about this behaves.
   */
  modelSupport?: ModelSupportLookup;
}

export class ExtensionManager {
  private readonly registry: ExtensionRegistry;
  private readonly modelStore: ModelStore;
  private readonly appVersion: string;
  private readonly confirmInstall: InstallConfirmer;
  private readonly logger: ExtensionLogger;
  private readonly supervisor: CrashSupervisor;
  private readonly rootOverride?: string;
  private readonly hosts = new Map<string, ExtensionHost>();
  /**
   * In-flight `load()` calls, keyed by extension id.
   *
   * `hosts` alone cannot deduplicate a load, because an entry only lands there
   * after `await host.start()` resolves. Two overlapping callers both missed
   * the `hosts` check, both constructed a host, and the second `hosts.set`
   * overwrote the first — leaving a live utilityProcess with its model resident
   * that `unload`/`unloadAll` could never reach and `running()` never listed.
   * Storing the pending promise here BEFORE the first await closes that window.
   */
  private readonly loading = new Map<string, Promise<ExtensionHost | null>>();
  private readonly createHost: typeof createExtensionHost;
  private readonly platform: NodeJS.Platform;
  private readonly modelSupport: ModelSupportLookup;

  constructor(options: ExtensionManagerOptions) {
    this.registry = options.registry;
    this.modelStore = options.modelStore;
    this.appVersion = options.appVersion;
    this.confirmInstall = options.confirmInstall;
    this.logger = options.logger ?? consoleLogger('extensions');
    this.supervisor = options.supervisor ?? new CrashSupervisor();
    this.rootOverride = options.rootOverride;
    this.createHost = options.createHost ?? createExtensionHost;
    this.platform = options.platform ?? process.platform;
    this.modelSupport = options.modelSupport ?? (() => null);
  }

  // ── Load lifecycle ─────────────────────────────────────────────────────

  /**
   * Start an enabled extension in its own utilityProcess.
   *
   * Refuses to start a disabled one: `enabled` is the user's switch, and a load
   * path that ignored it would resurrect an extension that supervision had just
   * auto-disabled.
   */
  async load(id: string): Promise<ExtensionHost | null> {
    const existing = this.hosts.get(id);
    if (existing) return existing;

    // Everything from here to `this.loading.set` runs synchronously, so a
    // concurrent caller entering load() can never slip past the latch.
    const inFlight = this.loading.get(id);
    if (inFlight) return inFlight;

    const started = this.startHost(id);
    // Clear the latch on BOTH outcomes: caching a rejected/null load would
    // wedge the extension for the rest of the session after one transient
    // start failure.
    this.loading.set(id, started.finally(() => { this.loading.delete(id); }));
    return this.loading.get(id) ?? started;
  }

  private async startHost(id: string): Promise<ExtensionHost | null> {
    const record = this.registry.get(id);
    if (!record) return null;
    if (!record.enabled) {
      this.logger.warn(`refusing to load "${id}": it is disabled`);
      return null;
    }
    // Up to 3.3.3 an update was copied over the installed version before the user was
    // asked: one they declined has been in place since, with the old permissions.
    const onDisk = this.versionOnDisk(id);
    if (onDisk && onDisk !== record.manifest.version) {
      this.logger.warn(`refusing to load "${id}": its files are version ${onDisk}, agreed to is ${record.manifest.version}`);
      return null;
    }

    const host = this.createHost({
      manifest: record.manifest,
      extensionDir: extensionDir(id, this.rootOverride),
      modelDir: this.modelStore.modelDir(id),
      broker: createPermissionBroker(this.platform),
      config: { ...record.config },
      logger: this.logger,
      onCrash: () => {
        this.hosts.delete(id);
        this.reportCrash(id);
      },
    });

    try {
      await host.start();
    } catch (e) {
      this.logger.warn(`failed to start "${id}"`, errText(e));
      try { await host.stop(); } catch { /* best effort */ }
      this.reportCrash(id);
      return null;
    }

    this.hosts.set(id, host);
    return host;
  }

  private versionOnDisk(id: string): string | undefined {
    try {
      return JSON.parse(fs.readFileSync(path.join(extensionDir(id, this.rootOverride), 'extension.json'), 'utf8')).version;
    } catch {
      return undefined;
    }
  }

  /** Start every enabled extension. Failures are isolated per extension. */
  async loadEnabled(): Promise<void> {
    for (const record of this.registry.list()) {
      if (!record.enabled) continue;
      await this.load(record.id);
    }
  }

  async unload(id: string): Promise<void> {
    // Settle any in-flight load first. Without this, unloading during a cold
    // start (the user toggling an extension off while it boots) reads an empty
    // `hosts`, returns, and the load then registers a host nothing will ever
    // stop — the same orphan the `loading` latch exists to prevent.
    const inFlight = this.loading.get(id);
    if (inFlight) {
      try { await inFlight; } catch { /* a load that failed has nothing to stop */ }
    }
    const host = this.hosts.get(id);
    if (!host) return;
    this.hosts.delete(id);
    await host.stop();
  }

  /** Stop every running extension. Wire this into the app quit path. */
  async unloadAll(): Promise<void> {
    // Union of started and still-starting: a load in flight at quit time would
    // otherwise complete into an untracked host after the teardown ran.
    const ids = new Set([...this.hosts.keys(), ...this.loading.keys()]);
    await Promise.all([...ids].map((id) => this.unload(id)));
  }

  running(): string[] {
    return [...this.hosts.keys()];
  }

  /**
   * Rerank through a loaded extension. Returns null — never throws — when the
   * extension is absent, times out or fails, so a caller can fall back to the
   * existing ordering without a try/catch at every site.
   */
  async rerank(
    id: string,
    query: string,
    candidates: RerankCandidate[],
    topK: number,
    signal: AbortSignal,
  ): Promise<RankedCandidate[] | null> {
    const host = this.hosts.get(id);
    if (!host) return null;
    try {
      return await host.rerank(query, candidates, topK, signal);
    } catch (e) {
      this.logger.warn(`rerank via "${id}" failed; keeping the existing order`, errText(e));
      return null;
    }
  }

  list(): ExtensionRecord[] {
    return this.registry.list();
  }

  get(id: string): ExtensionRecord | null {
    return this.registry.get(id);
  }

  /**
   * Install from an already-staged payload directory.
   *
   * Fetching the payload is the CLI's job (Phase 5); by the time it reaches
   * here the bytes are on disk and this decides whether they may be recorded.
   */
  async install(params: InstallParams): Promise<InstallResult> {
    const result = await this.installStaged(params);
    if (!result.ok && this.isStaged(params.payloadDir)) fs.rmSync(params.payloadDir, { recursive: true, force: true });
    return result;
  }

  /** Did stageFromDirectory make it? Any other directory is the caller's, and stays where it is. */
  private isStaged(dir: string): boolean {
    return path.dirname(path.resolve(dir)) === path.dirname(stagedExtensionDir('x', this.rootOverride));
  }

  private async installStaged(params: InstallParams): Promise<InstallResult> {
    const validation = validateManifest(params.manifestJson, { appVersion: this.appVersion });
    if (!validation.ok) return { ok: false, errors: validation.errors };

    const manifest = validation.manifest;

    if (!isSafeExtensionId(manifest.id)) {
      return { ok: false, errors: [`unsafe extension id "${manifest.id}"`] };
    }

    if (!directoryExists(params.payloadDir)) {
      return { ok: false, errors: [`staged payload directory not found: ${params.payloadDir}`] };
    }

    const existing = this.registry.get(manifest.id);

    let confirmed = false;
    try {
      confirmed = await this.confirmInstall(this.buildPrompt(manifest));
    } catch (e) {
      this.logger.warn(`install confirmation failed for "${manifest.id}"`, errText(e));
      confirmed = false;
    }
    if (!confirmed) {
      return { ok: false, errors: ['installation was not confirmed'] };
    }

    if (this.isStaged(params.payloadDir)) {
      // The version being replaced is still running from the files that go.
      const wasRunning = this.hosts.has(manifest.id) || this.loading.has(manifest.id);
      await this.unload(manifest.id).catch((e) => {
        this.logger.warn(`unload before update failed for "${manifest.id}"`, errText(e));
      });
      try {
        this.putInPlace(params.payloadDir, manifest.id);
      } catch (e) {
        if (wasRunning) void this.load(manifest.id);
        return { ok: false, errors: [`could not put the payload in place: ${errText(e)}`] };
      }
    }

    const record: ExtensionRecord = {
      id: manifest.id,
      manifest,
      source: params.source,
      installedAt: new Date().toISOString(),
      // Never enabled by default. No extension ships on.
      enabled: false,
      grantedPermissions: [...manifest.permissions],
      // An update keeps the user's configuration; a fresh install starts from
      // the manifest defaults.
      config: existing?.config ?? { ...(manifest.config ?? {}) },
    };

    this.registry.upsert(record);
    fs.mkdirSync(this.modelStore.modelDir(manifest.id), { recursive: true });

    return { ok: true, record, warnings: validation.warnings };
  }

  /**
   * The staged version in place of the installed one, or that one untouched: it steps
   * aside until the new one is there. Windows refuses to rename a folder while a scanner
   * reads one of its files, which it does right after they were copied. That is waited
   * out, and after that the files are copied, which a reader does not stop. The old
   * version used to be deleted first: such an update left the extension without files,
   * while the list still showed it as enabled.
   */
  private putInPlace(staged: string, id: string): void {
    const destination = extensionDir(id, this.rootOverride);
    const aside = replacedExtensionDir(id, this.rootOverride);
    fs.rmSync(aside, { recursive: true, force: true });
    const replaces = directoryExists(destination);
    if (replaces) throughLockSync(() => fs.renameSync(destination, aside));
    try {
      try {
        throughLockSync(() => fs.renameSync(staged, destination));
      } catch {
        fs.cpSync(staged, destination, { recursive: true });
      }
    } catch (e) {
      // What stays of the new version is written over by the old one: a file of it that is held
      // open threw here before, and the version in use was lost with it.
      try { fs.rmSync(destination, { recursive: true, force: true }); } catch { /* held open */ }
      if (replaces) {
        try {
          throughLockSync(() => fs.renameSync(aside, destination));
        } catch {
          fs.cpSync(aside, destination, { recursive: true });
          try { fs.rmSync(aside, { recursive: true, force: true }); } catch { /* the next update removes it */ }
        }
      }
      throw e;
    }
    for (const dir of [aside, staged]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        this.logger.warn(`could not remove ${dir}`, errText(e));
      }
    }
  }

  /**
   * Remove an extension, its models, and its registry entry.
   *
   * `async` because the unload has to COMPLETE before the directories go: the
   * child process holds its model files open, and on Windows an open handle
   * makes rmSync fail with EBUSY/EPERM — leaving multi-gigabyte weights behind
   * while the registry entry disappears, so nothing can ever find them to
   * clean up. `void this.unload(id)` raced exactly that.
   */
  async remove(id: string): Promise<boolean> {
    const record = this.registry.get(id);
    if (!record) return false;

    await this.unload(id).catch((e) => {
      this.logger.warn(`unload before remove failed for "${id}"`, errText(e));
    });
    this.modelStore.removeAll(id);
    try {
      fs.rmSync(extensionDir(id, this.rootOverride), { recursive: true, force: true });
    } catch (e) {
      this.logger.warn(`could not remove payload directory for "${id}"`, errText(e));
    }
    this.supervisor.clear(id);
    return this.registry.remove(id);
  }

  enable(id: string): boolean {
    return this.registry.setEnabled(id, true);
  }

  disable(id: string, reason?: string): boolean {
    // Stop first, then record: leaving a disabled extension running is the
    // failure the user would actually notice.
    void this.unload(id);
    return this.registry.setEnabled(id, false, reason);
  }

  /**
   * Record a crash and disable the extension once it exceeds the session
   * limit. Returns the verdict so the caller can decide whether to restart.
   */
  reportCrash(id: string): ReturnType<CrashSupervisor['recordCrash']> {
    const verdict = this.supervisor.recordCrash(id);
    if (verdict.action === 'disable') {
      this.registry.setEnabled(id, false, verdict.reason);
      this.logger.warn(verdict.reason);
    }
    return verdict;
  }

  /**
   * Build the context handed to an extension's `init()`.
   *
   * Exactly four fields. No `fs`, no `net`, no `process`, and no object that
   * transitively reaches them: `config` is deep-cloned so an extension cannot
   * reach back into the registry's live record and mutate it, and `logger` is
   * a fresh namespaced facade rather than Core's own logger object.
   */
  buildContext(record: ExtensionRecord): ExtensionContext {
    return {
      extensionId: record.id,
      modelDir: this.modelStore.modelDir(record.id),
      logger: namespacedLogger(record.id, this.logger),
      config: deepFreeze(structuredClone(record.config ?? {})),
    };
  }

  private buildPrompt(manifest: ExtensionManifest): InstallPrompt {
    return {
      extensionId: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      homepage: manifest.homepage,
      permissions: [...manifest.permissions],
      highRiskPermissions: manifest.permissions.filter(isHighRiskPermission),
      models: manifest.models.map((m) => {
        const known = this.modelSupport(m.repo);
        return {
          key: m.key,
          approxBytes: m.approxBytes,
          spdx: m.license.spdx,
          licenseUrl: m.license.url,
          commercialUseRestricted: m.license.commercialUseRestricted,
          requiresAcknowledgement: m.license.requiresAcknowledgement,
          repo: m.repo ?? null,
          ...(known && !known.supported && known.reason
            ? { knownUnsupportedReason: known.reason }
            : {}),
        };
      }),
      communityMaintained: true,
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function directoryExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function namespacedLogger(extensionId: string, base: ExtensionLogger): ExtensionLogger {
  const tag = `[extension:${extensionId}]`;
  return {
    debug: (m, ...a) => base.debug(`${tag} ${m}`, ...a),
    info: (m, ...a) => base.info(`${tag} ${m}`, ...a),
    warn: (m, ...a) => base.warn(`${tag} ${m}`, ...a),
    error: (m, ...a) => base.error(`${tag} ${m}`, ...a),
  };
}

function consoleLogger(tag: string): ExtensionLogger {
  const prefix = `[${tag}]`;
  return {
    debug: (m, ...a) => console.debug(prefix, m, ...a),
    info: (m, ...a) => console.log(prefix, m, ...a),
    warn: (m, ...a) => console.warn(prefix, m, ...a),
    error: (m, ...a) => console.error(prefix, m, ...a),
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
