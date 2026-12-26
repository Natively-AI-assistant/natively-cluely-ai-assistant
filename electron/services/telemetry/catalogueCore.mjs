// The diagnostic event catalogue, enforced (2026-12-17, plan C4).
//
// eventCatalogue.json lists every event the app sends: its name, what it tells
// a reader, and each property with its type and meaning. It is the allowlist
// TelemetryService applies to every record (the local log and every remote
// sink), and the reference an agent reads a customer's timeline with.
//
//   known event    → only its listed fields survive; a value of the wrong type,
//                    or outside the field's `values`, is dropped; a `list` field
//                    takes an array of that type and is sent joined with commas
//                    (at most 20 items, as the server joins arrays)
//   unknown event  → sent as it is (the sanitizer's rules still apply), marked
//                    `uncatalogued: true`, so a new event nobody catalogued
//                    still reports instead of going quiet
//
// Reserved fields, on any event: `expected` (true only: a failure the app
// expects, such as a denied permission, which the server keeps out of Sentry)
// and `uncatalogued` (set here, never by a caller).
//
// Entry flags: `expected: true` marks every event of that name; `relay: false`
// keeps the event in the local log only; `routine: true` marks a high-volume
// event, which the relay limits per day and drops first (desktopRelayCore.mjs);
// `computer: true` puts the catalogue's `computer_fields` on the event (which
// computer: diagnostics/computerCore.mjs), and `ram_share_of` names its field in
// MB that ram_share_pct sets against the memory installed. A caller cannot set them.
//
// Pure: no electron, no fs. Never throws: telemetry must not break a caller.

import { ramShare } from '../../diagnostics/computerCore.mjs'

const LIST_MAX = 20

const indexCache = new WeakMap()

/** The entries of a catalogue: the JSON's `events` array, or an array of entries (tests). */
export function catalogueEntries(catalogue) {
  if (Array.isArray(catalogue)) return catalogue
  if (catalogue && Array.isArray(catalogue.events)) return catalogue.events
  return []
}

function indexOf(catalogue) {
  if (!catalogue || typeof catalogue !== 'object') return new Map()
  let idx = indexCache.get(catalogue)
  if (!idx) {
    idx = new Map()
    for (const e of catalogueEntries(catalogue)) if (e && typeof e.name === 'string') idx.set(e.name, e)
    indexCache.set(catalogue, idx)
  }
  return idx
}

/** The entry for a name, or undefined. */
export function catalogueEntry(name, catalogue) {
  return typeof name === 'string' ? indexOf(catalogue).get(name) : undefined
}

function isType(v, type) {
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v)
  return typeof v === type
}

/** The value as the field allows it, or undefined when it does not fit. */
function fit(v, spec) {
  if (!spec || typeof spec !== 'object') return undefined
  const allowed = (x) => isType(x, spec.type) && (!Array.isArray(spec.values) || spec.values.includes(x))
  if (spec.list === true) {
    if (!Array.isArray(v)) return undefined
    if (v.length === 0) return '' // an empty list says "none"
    const items = v.filter(allowed).slice(0, LIST_MAX)
    return items.length ? items.join(',') : undefined
  }
  return allowed(v) ? v : undefined
}

function plainProps(p) {
  return p && typeof p === 'object' && !Array.isArray(p) ? p : {}
}

/**
 * `{ event, droppedFields }`: the event with only what its catalogue entry
 * allows, and the names of the fields it lost. An absent value (null or
 * undefined) is left out without counting as dropped.
 */
export function filterByCatalogue(event, catalogue) {
  try {
    const name = event && typeof event.name === 'string' ? event.name : ''
    const props = plainProps(event && event.properties)
    const entry = catalogueEntry(name, catalogue)
    if (!entry) {
      const { uncatalogued: _ignored, ...rest } = props
      return { event: { ...event, name, properties: { ...rest, uncatalogued: true } }, droppedFields: [] }
    }
    const fields = plainProps(entry.fields)
    const out = {}
    const droppedFields = []
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined) continue
      if (k === 'uncatalogued') continue
      if (k === 'expected') { if (v === true) out.expected = true; continue }
      const spec = Object.prototype.hasOwnProperty.call(fields, k) ? fields[k] : undefined
      const kept = spec ? fit(v, spec) : undefined
      if (kept === undefined) droppedFields.push(k)
      else out[k] = kept
    }
    return { event: { ...event, name, properties: out }, droppedFields }
  } catch {
    return { event: { name: '', properties: { uncatalogued: true } }, droppedFields: [] }
  }
}

/** The computer's fields for an event whose entry asks for them, each as `computer_fields` allows it. */
function computerProps(entry, props, catalogue, computer) {
  if (entry?.computer !== true || !computer) return {}
  const specs = plainProps(catalogue?.computer_fields)
  const all = { ...computer.fields, ram_share_pct: entry.ram_share_of ? ramShare(props[entry.ram_share_of], computer.totalMem) : undefined }
  return Object.fromEntries(Object.entries(all).filter(([k, v]) => v !== undefined && fit(v, specs[k]) !== undefined))
}

/**
 * What TelemetryService needs for one event: the filtered event (with
 * `expected: true` added when the entry says so, and the computer when it asks
 * for it), whether the name is known, and whether it may leave the machine
 * (`relay: false` keeps it local). `computer`: diagnostics/computer.ts thisComputer().
 */
export function routeByCatalogue(event, catalogue, computer) {
  try {
    const { event: filtered, droppedFields } = filterByCatalogue(event, catalogue)
    const entry = catalogueEntry(filtered.name, catalogue)
    if (entry && entry.expected === true) filtered.properties.expected = true
    Object.assign(filtered.properties, computerProps(entry, filtered.properties, catalogue, computer))
    return { event: filtered, droppedFields, known: Boolean(entry), relay: !(entry && entry.relay === false), routine: Boolean(entry && entry.routine === true) }
  } catch {
    return { event: { name: '', properties: { uncatalogued: true } }, droppedFields: [], known: false, relay: true, routine: false }
  }
}
