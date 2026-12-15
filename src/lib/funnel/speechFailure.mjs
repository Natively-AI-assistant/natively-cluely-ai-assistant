// speech_failed (funnelCatalog.mjs): the pure half. Which route a speech
// provider id is, and which cause a stop is, so the main process passes ids
// and verdicts and never a message. No platform branches.

import { SPEECH_FAILURE_CAUSES, SPEECH_ROUTES } from './funnelCatalog.mjs'

const LOCAL = new Set(['local-whisper', 'apple-speech'])

/** The CredentialsManager speech provider id → natively / own / local / none. */
export function speechRoute(provider) {
  const id = typeof provider === 'string' ? provider : ''
  if (!id || id === 'none') return 'none'
  if (id === 'natively') return 'natively'
  if (LOCAL.has(id)) return 'local'
  return 'own'
}

/**
 * Why transcription stopped, from what the error handler already knows.
 * @param {{ kind?: string, quota?: boolean }} stop
 *   kind: the classifier's verdict ('auth' | 'local_unavailable' | ...) or
 *   'gave_up' for the reconnect policy / failover running out.
 */
export function speechFailureCause(stop) {
  const kind = stop && typeof stop.kind === 'string' ? stop.kind : ''
  if (kind === 'auth') return 'auth'
  if (kind === 'local_unavailable') return 'local_unavailable'
  if (kind === 'quota' || (stop && stop.quota === true)) return 'quota'
  return 'gave_up'
}

export function isSpeechFailureCause(cause) {
  return SPEECH_FAILURE_CAUSES.includes(cause)
}

export function isSpeechRoute(route) {
  return SPEECH_ROUTES.includes(route)
}
