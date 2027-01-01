// previous_run (2026-12-26): how the last launch ended, when it did not end the
// normal way. app_run_ended (FunnelTelemetry) counts such runs; this one says
// what the run carried: which models, how much memory, the last events, and the
// launch id its own events have, so the rest of its timeline can be read.
//
// Pure apart from telemetryService: the marker and its reading come in.

import type { LifecycleMarker } from '../../utils/lifecycleTracker';
import type { FreezeMarker } from '../../diagnostics/freezeWatch';
import { frameFields } from '../../diagnostics/crashReportsCore.mjs';
import { telemetryService } from './TelemetryService';

/** Ways to end that need no explaining. */
const NORMAL = new Set(['quit', 'update', 'restart', 'os_shutdown']);

export interface RunEnd { props: Record<string, unknown> }

/**
 * The event's properties, or null for a run that ended normally. `end`: runEnd.mjs summarizeRunEnd of the same
 * marker. `freeze`: what the freeze watch left of that run; where it stood is told only of a run that ended frozen.
 */
export function previousRunProps(marker: LifecycleMarker | null | undefined, end: RunEnd | null | undefined, freeze?: FreezeMarker | null): Record<string, unknown> | null {
  if (!marker || !end) return null;
  const how = String(end.props.how);
  const frozen = end.props.frozen === true;
  if (NORMAL.has(how) && !frozen) return null;
  const props: Record<string, unknown> = {
    how,
    frozen: frozen || undefined,
    minutes: end.props.minutes,
    computer_restarted: end.props.computer_restarted,
    version: marker.version,
    launch: marker.launchId,
    models: marker.models?.length ? marker.models : undefined,
    model_ids: marker.modelIds?.length ? marker.modelIds : undefined,
    main_mb: marker.rssMb,
    app_mb: marker.appMb,
    ram_free_gb: marker.ramFreeGb,
    last_events: marker.events?.length ? marker.events : undefined,
    audio_start: marker.audioStart ? Object.keys(marker.audioStart) : undefined,
    startup_phase: marker.startedUp ? undefined : marker.startupPhase,
    gpu_turned_off: marker.env?.gpuOff === true ? true : undefined,
    ...(frozen ? frameFields(freeze?.stack) : {}),
  };
  for (const k of Object.keys(props)) if (props[k] === undefined) delete props[k];
  return props;
}

/** Sends it. Never throws. */
export function reportPreviousRun(marker: LifecycleMarker | null | undefined, end: RunEnd | null | undefined, freeze?: FreezeMarker | null): void {
  try {
    const properties = previousRunProps(marker, end, freeze);
    if (properties) telemetryService.track({ name: 'previous_run', properties });
  } catch { /* diagnostics never break a launch */ }
}
