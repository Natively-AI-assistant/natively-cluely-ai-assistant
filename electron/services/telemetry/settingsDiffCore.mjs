// What a settings change says (2026-12-17, plan B3): which of five settings
// changed, from what to what, and who changed it. Support could not tell what a
// customer had changed, or whether the app had changed it for them.
//
//   ai_route      the AI chosen in Settings, as a route: 'natively', 'own' (one
//                 of the user's own providers), 'local' (Ollama, or a saved
//                 endpoint on this computer or its network). The same words as
//                 answer_finished.route. Read from the chosen model's id; never
//                 the id, a model name, an endpoint name or an address.
//   stt_route     the speech-to-text provider chosen in Settings, as a route:
//                 'natively', 'own', 'local', 'none' (meeting_audio.stt_route's
//                 words for a choice).
//   auto_answer   'on' / 'off'
//   undetectable  'on' / 'off'
//   mode          the active mode: a built-in mode's id, 'custom' for a mode the
//                 user made, 'none' with no mode. Never a mode's name.
//
// `by`: 'user' when the user changed it themselves (a Settings toggle, the mode
// picker), 'app' when the app did (switching a provider off moved the choice, a
// key stored or removed moved it to or from Natively, a trial switched Auto
// Answer on). Loading the settings at start is not a change and sends nothing.
//
// Values are strings so one catalogue field holds a route, a flag or a mode.
// Pure: no electron, no fs. Never throws.

import { speechRoute } from '../../../src/lib/funnel/speechFailure.mjs'
import { ANSWER_MODES } from './answerTraceCore.mjs'

export const SETTINGS = Object.freeze(['ai_route', 'stt_route', 'auto_answer', 'mode', 'undetectable'])

/** Every value `from` and `to` can hold, for the catalogue's `values` list. */
export const SETTING_VALUES = Object.freeze([...new Set(['natively', 'own', 'local', 'none', 'on', 'off', ...ANSWER_MODES])])

const BUILT_IN_MODES = ANSWER_MODES.filter((m) => m !== 'custom')

/**
 * The route of the AI a model id names. `local`: the caller found that the id is
 * a saved endpoint at an address on this computer or its network.
 * @param {unknown} model @param {{ local?: boolean }} [about]
 * @returns {'natively' | 'own' | 'local' | 'none'}
 */
export function aiRoute(model, { local = false } = {}) {
  if (typeof model !== 'string' || model.trim() === '') return 'none'
  if (model === 'natively') return 'natively'
  if (model.startsWith('ollama-') || local === true) return 'local'
  return 'own'
}

/**
 * The active mode as an event names it. A mode the user made is 'custom'
 * (ModesManager.isCustomMode: General's template under another name, or a mode
 * that says so); a template this version does not know is 'custom' too.
 * @param {unknown} mode a Mode, an ActiveModeInfo, or null for no mode
 * @returns {string}
 */
export function modeValue(mode) {
  if (mode === null || mode === undefined) return 'none'
  if (typeof mode !== 'object') return 'custom'
  const m = /** @type {{ templateType?: unknown, name?: unknown, isCustom?: unknown }} */ (mode)
  if (m.isCustom === true) return 'custom'
  if (m.templateType === 'general' && typeof m.name === 'string' && m.name !== 'General') return 'custom'
  return typeof m.templateType === 'string' && BUILT_IN_MODES.includes(m.templateType) ? m.templateType : 'custom'
}

const flag = (v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : undefined)

/** @param {string} setting @param {unknown} v @returns {string | undefined} */
function valueOf(setting, v) {
  switch (setting) {
    case 'ai_route':
      if (v && typeof v === 'object') {
        const o = /** @type {{ model?: unknown, local?: unknown }} */ (v)
        return aiRoute(o.model, { local: o.local === true })
      }
      return aiRoute(v)
    case 'stt_route':
      return speechRoute(v)
    case 'auto_answer':
    case 'undetectable':
      return flag(v)
    case 'mode':
      return modeValue(v)
    default:
      return undefined
  }
}

/**
 * The `setting_changed` properties for a change, or null when the setting, as an
 * event names it, did not change (gemini to openai is 'own' to 'own').
 *
 * `from` and `to` are what the code holds: a model id or `{ model, local }` for
 * ai_route, a speech provider id for stt_route, a boolean for auto_answer and
 * undetectable, a mode (or null) for mode.
 *
 * @param {string} setting @param {unknown} from @param {unknown} to @param {unknown} [by] 'user', else 'app'
 * @returns {{ setting: string, from: string, to: string, by: 'user' | 'app' } | null}
 */
export function settingChange(setting, from, to, by) {
  try {
    if (!SETTINGS.includes(setting)) return null
    const f = valueOf(setting, from)
    const t = valueOf(setting, to)
    if (f === undefined || t === undefined || f === t) return null
    return { setting, from: f, to: t, by: by === 'user' ? 'user' : 'app' }
  } catch {
    return null
  }
}
