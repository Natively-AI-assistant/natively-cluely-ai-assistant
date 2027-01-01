// Sends renderer_error, resource_summary and memory_high (rendererErrorsCore.mjs and
// resourceCore.mjs say what they are and what stops a flood). One call per event,
// with its name written out, so the catalogue test can read what is sent.

import os from 'os';
import { getDiagnosticState } from '../../diagnostics/diagnosticState';
import { memoryNow } from '../../diagnostics/computer';
import { createCpuLoad } from '../../diagnostics/computerCore.mjs';
import { telemetryService } from './TelemetryService';
import { createRendererErrorReporter, windowFromUrl } from './rendererErrorsCore.mjs';
import { createResourceMonitor, type ResourceMonitor } from './resourceCore.mjs';

function send(name: string, properties: Record<string, unknown>): void {
  switch (name) {
    case 'renderer_error': return telemetryService.track({ name: 'renderer_error', status: 'error', properties });
    case 'resource_summary': return telemetryService.track({ name: 'resource_summary', properties });
    case 'memory_high': return telemetryService.track({ name: 'memory_high', properties });
  }
}

/** Every window of this launch shares one reporter: at most 10 renderer_error a launch. */
const rendererErrors = createRendererErrorReporter({ emit: send });

/**
 * The renderer:error IPC message (preload's logErrorToMain). The window is the
 * sender's own page, never a field of the payload; anything malformed is
 * ignored. Never throws back to the window.
 */
export function rendererErrorFromIpc(event: unknown, payload: unknown): void {
  try {
    let url: unknown;
    try { url = (event as { sender?: { getURL?: () => unknown } } | null)?.sender?.getURL?.(); } catch { return; }
    const windowName = windowFromUrl(url);
    if (!windowName) return;
    rendererErrors.report(windowName, payload);
  } catch { /* diagnostics never break the app */ }
}

/** The run's memory and CPU monitor, fed by the stability heartbeat (main.ts). */
export function createResourceUsage(): ResourceMonitor {
  const cpuLoad = createCpuLoad(() => os.cpus());
  return createResourceMonitor({
    emit: send,
    about: () => {
      const s = getDiagnosticState();
      return { models: s.models, model_ids: s.modelIds };
    },
    onHigh: () => ({ ...memoryNow() }),
    computer: () => ({ cpuPct: cpuLoad(), freeGb: memoryNow().ram_free_gb }),
  });
}
