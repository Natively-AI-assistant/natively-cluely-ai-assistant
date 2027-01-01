// Gathers how the app is set up and sends it (setupCore.mjs decides what each
// event may say; read that first). Also sends local_model.
//
// Off the hot path: a little after start-up, once more when the search model has
// settled, and 20 s after the last change to a setting or a key. Each event is
// built on its own turn of the event loop. Nothing is sent when nothing changed.
//
// No platform branch here: Electron answers for both systems, and the one path
// rule that differs (installPlace) is told which system it is.

import fs from 'fs';
import type { App, PowerMonitor, Screen } from 'electron';
import { telemetryService } from './TelemetryService';
import { memoryNow, noteGraphics, type MemoryFields } from '../../diagnostics/computer';
import { aiProps, createSetupReporter, deviceProps, installPlace, searchProps, settingsProps, settingsShare, speechProps } from './setupCore.mjs';
import { speechProviderToSend } from './userRunAi.mjs';
import { onSetupChanged } from '../../utils/setupSignal';
import { onLocalModelLoad, type LocalModelLoad } from '../../utils/onnxWorkerShutdown';

export const FIRST_LOOK_MS = 15_000;
export const SECOND_LOOK_MS = 120_000;
export const AFTER_CHANGE_MS = 20_000;
/** Loads told in one run; a model that loads and unloads all day says nothing new after that. */
export const MAX_LOADS = 40;

function send(name: string, properties: Record<string, unknown>): void {
  switch (name) {
    case 'device_info': return telemetryService.track({ name: 'device_info', properties });
    case 'app_settings': return telemetryService.track({ name: 'app_settings', properties });
    case 'meeting_settings': return telemetryService.track({ name: 'meeting_settings', properties });
    case 'ai_setup': return telemetryService.track({ name: 'ai_setup', properties });
    case 'speech_setup': return telemetryService.track({ name: 'speech_setup', properties });
    case 'search_setup': return telemetryService.track({ name: 'search_setup', properties });
  }
}

/** What only main.ts can reach. */
export interface SetupSources {
  app: Pick<App, 'getGPUInfo' | 'getGPUFeatureStatus' | 'getLocale' | 'getPath' | 'runningUnderARM64Translation'>;
  screen: Pick<Screen, 'getAllDisplays'>;
  powerMonitor: Pick<PowerMonitor, 'isOnBatteryPower'>;
  platform: NodeJS.Platform;
  gpuOff: boolean;
  /** LLMHelper.describeSetup. */
  ai: () => Promise<{ provider?: string; model?: string; fastProvider?: string; fastModel?: string; ollama?: unknown; ollamaRunning?: unknown; ollamaHere?: boolean }>;
  /** What a window's drawing says its graphics card is (diagnostics/computer.ts askWindowForGraphics). */
  graphics: () => Promise<string | undefined>;
  /** EmbeddingPipeline.getActiveProviderDescription. */
  embedding: () => { provider?: string | null; model?: string | null; catalogId?: string | null; dimensions?: number | null } | null | undefined;
}

const attempt = <T>(fn: () => T): T | undefined => { try { return fn(); } catch { return undefined; } };
const settings = () => require('../SettingsManager').SettingsManager.getInstance();
const credentials = () => require('../CredentialsManager').CredentialsManager.getInstance();
const readSetting = (name: string): unknown => settings().get(name);

let graphicsAsked = false;
/** Asked until a window answers, before the first event: the later ones carry it too. Not with the card turned off: that names no card. */
async function askGraphics(s: SetupSources): Promise<void> {
  if (graphicsAsked || s.gpuOff) return;
  const said = await s.graphics().catch(() => undefined);
  if (!said) return;
  graphicsAsked = true;
  noteGraphics(said);
}

type Builder = (s: SetupSources) => Promise<Record<string, unknown>> | Record<string, unknown>;

const BUILDERS: Record<string, Builder> = {
  async device_info(s) {
    await askGraphics(s);
    const disk = await fs.promises.statfs(s.app.getPath('userData')).catch(() => null);
    return deviceProps({
      memory: memoryNow(),
      gpu: await s.app.getGPUInfo('basic').catch(() => null), gpuStatus: attempt(() => s.app.getGPUFeatureStatus()), gpuOff: s.gpuOff,
      displays: attempt(() => s.screen.getAllDisplays()), onBattery: attempt(() => s.powerMonitor.isOnBatteryPower()),
      translated: s.app.runningUnderARM64Translation, diskFree: disk ? disk.bavail * disk.bsize : undefined,
      electron: process.versions.electron, locale: attempt(() => s.app.getLocale()), install: installPlace(process.execPath, s.platform),
    });
  },
  app_settings() {
    const flags = require('../../intelligence/intelligenceFlags') as typeof import('../../intelligence/intelligenceFlags');
    return settingsShare(settingsProps(readSetting, flags.changedIntelligenceFlags()), 'app_settings');
  },
  meeting_settings: () => settingsShare(settingsProps(readSetting), 'meeting_settings'),
  async ai_setup(s) {
    const ai = await s.ai();
    return aiProps({ ...ai, credentials: credentials().getAllCredentials(), settings: readSetting });
  },
  speech_setup() {
    const all = credentials().getAllCredentials();
    const provider = speechProviderToSend(all.sttProvider || 'none', { ownServer: !!attempt(() => credentials().getOpenAiSttBaseUrl()) });
    const { MODEL_CATALOG, MODEL_CATALOG_IDS, isModelCached } = require('../../audio/whisper/modelManager') as typeof import('../../audio/whisper/modelManager');
    const { resolveInferenceConfig } = require('../../audio/whisper/inferenceConfig') as typeof import('../../audio/whisper/inferenceConfig');
    const { precisionWord } = require('../../audio/whisper/speechModelAbout') as typeof import('../../audio/whisper/speechModelAbout');
    const { COHERE_SHARED_BY_DEFAULT } = require('../../audio/whisper/cohere/sharedWorker') as typeof import('../../audio/whisper/cohere/sharedWorker');
    const dtype = attempt(() => resolveInferenceConfig().dtype);
    return speechProps({
      provider, language: all.sttLanguage || 'auto', settings: readSetting, precision: precisionWord(dtype), catalogueIds: [...MODEL_CATALOG_IDS], sharedByDefault: COHERE_SHARED_BY_DEFAULT,
      sharedAlways: [...MODEL_CATALOG_IDS].filter((id) => /nemotron|tinyasr/i.test(id)),
      sizes: Object.fromEntries(MODEL_CATALOG.map((m) => [m.id, m.sizeMb])),
      model: all.sttModels?.[all.sttProvider] ? attempt(() => credentials().getSttModel(all.sttProvider)) : undefined,
      installed: MODEL_CATALOG.filter((m) => attempt(() => isModelCached(m.id, dtype))).map((m) => ({ id: m.id, sizeMb: m.sizeMb })),
    });
  },
  search_setup(s) {
    const embed = require('../../rag/embeddingModelCatalog') as typeof import('../../rag/embeddingModelCatalog');
    const rerank = require('../../rag/rerankerModelCatalog') as typeof import('../../rag/rerankerModelCatalog');
    const installed = [
      ...(attempt(() => (require('../embeddings/localEmbeddingModelInstaller') as typeof import('../embeddings/localEmbeddingModelInstaller')).listEmbeddingCatalogStatus()) ?? []),
      ...(attempt(() => (require('../reranking/localModelInstaller') as typeof import('../reranking/localModelInstaller')).listCatalogStatus()) ?? []),
    ].filter((m) => m.status.state === 'installed').map((m) => ({ id: m.id, sizeMb: m.bytes / 1048576 }));
    const active = attempt(() => s.embedding());
    return searchProps({
      settings: readSetting,
      active: active ? { provider: active.provider ?? undefined, model: active.catalogId ?? active.model ?? undefined, dimensions: active.dimensions ?? undefined } : undefined,
      embedCatalogue: embed.EMBEDDING_MODEL_CATALOG, rerankCatalogue: rerank.RERANKER_MODEL_CATALOG, installed, library: attempt(library) ?? {},
    });
  },
};

/** The active mode's files: how many, how large, their extensions. Never a name or a word of them. */
function library() {
  const { ModesManager, isCustomMode } = require('../ModesManager') as typeof import('../ModesManager');
  const { DatabaseManager } = require('../../db/DatabaseManager') as typeof import('../../db/DatabaseManager');
  const manager = ModesManager.getInstance();
  const modes = manager.getModes();
  const active = manager.getActiveMode();
  const files = active ? DatabaseManager.getInstance().getReferenceFileSizes(active.id) : [];
  return {
    files: files.length, names: files.map((f) => f.name),
    totalBytes: files.reduce((n, f) => n + f.bytes, 0), largestBytes: files.reduce((n, f) => Math.max(n, f.bytes), 0),
    modes: modes.length, ownModes: modes.filter((m) => isCustomMode(m)).length,
  };
}

const reporter = createSetupReporter({ emit: send });
let looking = false;
let again = false;

/** One look at everything; tells what is new. Never throws. */
export async function lookAtSetup(sources: SetupSources, builders: Record<string, Builder> = BUILDERS): Promise<void> {
  if (looking) { again = true; return; }
  looking = true;
  try {
    do {
      again = false;
      if (attempt(() => readSetting('telemetryEnabled')) === false) { reporter.reset(); return; }
      for (const [name, build] of Object.entries(builders)) {
        await new Promise((r) => setImmediate(r));
        try { reporter.tell(name, await build(sources)); } catch { /* the others still go */ }
      }
    } while (again);
  } finally {
    looking = false;
  }
}

/** Starts the looks. Called once, after start-up. Never throws. */
export function startSetupDiagnostics(sources: SetupSources): void {
  try {
    const later = (ms: number) => { const t = setTimeout(() => { void lookAtSetup(sources); }, ms); t.unref?.(); return t; };
    later(FIRST_LOOK_MS);
    later(SECOND_LOOK_MS);
    let due: ReturnType<typeof setTimeout> | null = null;
    onSetupChanged(() => {
      if (due) clearTimeout(due);
      due = later(AFTER_CHANGE_MS);
    });
  } catch { /* diagnostics never break a launch */ }
}

// ── local_model ──────────────────────────────────────────────────────────────

/** A load that failed for one of these is the computer's state or the network, not a bug. */
const EXPECTED = new Set(['memory', 'no_free_slot', 'network', 'file_missing']);

/** The event for one load, or for a model that ended by itself. */
export function localModelEvent(load: LocalModelLoad, now: { memory?: MemoryFields; mainMb?: number }): { properties: Record<string, unknown>; bug: boolean } {
  const a = load.about;
  const properties: Record<string, unknown> = {
    what: load.what, kind: load.kind, model: a?.id, runtime: a?.runtime, precision: a?.precision, size_mb: a?.sizeMb, threads: a?.threads,
    [load.what === 'died' ? 'ran_sec' : 'load_ms']: load.what === 'died' ? Math.round(load.ms / 1000) : Math.round(load.ms),
    reason: load.reason, exit_code: load.exitCode, ...now.memory, main_mb: now.mainMb,
  };
  for (const k of Object.keys(properties)) if (properties[k] === undefined) delete properties[k];
  return { properties, bug: load.what === 'died' || (load.what === 'failed' && !EXPECTED.has(load.reason ?? '')) };
}

/** Tells every local model that loads, fails or dies. `quitting`: a worker ended by the quit is not a death. */
export function startLocalModelDiagnostics(quitting: () => boolean): () => void {
  let loads = 0;
  return onLocalModelLoad((load) => {
    // Off the worker's own message or exit handler.
    setImmediate(() => {
      try {
        if (quitting() || (load.what === 'loaded' && ++loads > MAX_LOADS)) return;
        const { properties, bug } = localModelEvent(load, {
          memory: memoryNow(),
          mainMb: Math.round(process.memoryUsage().rss / 1048576),
        });
        telemetryService.track({ name: 'local_model', ...(bug ? { status: 'error' } : {}), properties });
      } catch { /* diagnostics never break a model */ }
    });
  });
}
