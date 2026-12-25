// The event catalogue (electron/services/telemetry/eventCatalogue.json) is the
// allowlist TelemetryService enforces and the reference an agent reads a
// customer's timeline with (plan C4). These tests hold it to the code:
//
//   - every event name the app sends is in it, including the names that reach
//     TelemetryService through a variable (a literal scan cannot see those, so
//     each such sender is listed here with the names it can send);
//   - filterByCatalogue drops what is not listed, flags what is not known;
//   - no field is named like something the server drops (a hardware id, a
//     licence, a key) or like content the sanitizer redacts;
//   - every entry says what it tells a reader, and every field what it means;
//   - TelemetryService applies it: `expected` reaches the record, `relay: false`
//     stays in the local log, an unknown name is flagged and warned about once.
//
// Pure file reads plus TelemetryService.ts bundled with esbuild in-process (the
// NativeOomTrace test's pattern), so no `npm run build:electron` is needed.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { errorFields } from '../telemetry/scrubCore.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'
import { filterByCatalogue, routeByCatalogue, catalogueEntries } from '../telemetry/catalogueCore.mjs'
import { createDesktopRelay } from '../telemetry/desktopRelayCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))
const CATALOGUE = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'))
const ENTRIES = catalogueEntries(CATALOGUE)
const NAMES = new Set(ENTRIES.map((e) => e.name))

// ── Source scanning ──────────────────────────────────────────────────────────

function sourceFiles() {
  const out = []
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p) } else if (/\.(ts|tsx|mjs)$/.test(e.name) && !/\.d\.m?ts$/.test(e.name)) out.push(p)
    }
  }
  for (const d of ['electron', 'premium/electron', 'src']) walk(path.join(ROOT, d))
  return out
}
const FILES = sourceFiles().map((p) => ({ rel: path.relative(ROOT, p).split(path.sep).join('/'), src: fs.readFileSync(p, 'utf8') }))

/** The expression under casts, brackets and `!`. */
function bare(n) {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isSatisfiesExpression(n) || ts.isAwaitExpression(n))) n = n.expression
  return n
}
/** `a.b`, `a?.b` and `a['b']`: the name and what it is read from. */
function member(n) {
  if (ts.isPropertyAccessExpression(n)) return { of: n.expression, name: n.name.text }
  if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)) return { of: n.expression, name: n.argumentExpression.text }
  return null
}
const keyOf = (n) => (n && (ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : null)

/** The event names an expression can give, and whether it can give one that is not written there (`open`). */
function namesIn(n) {
  n = bare(n)
  if (!n) return { names: [], open: true }
  if (ts.isStringLiteralLike(n)) return { names: [n.text], open: false }
  if (ts.isConditionalExpression(n)) {
    const [a, b] = [namesIn(n.whenTrue), namesIn(n.whenFalse)]
    return { names: [...a.names, ...b.names], open: a.open || b.open }
  }
  return { names: [], open: true }
}

/**
 * Every place a name reaches TelemetryService, read from the syntax tree, with the names it can send:
 *   <service>.track({ …, name: <expr>, … })   <service>.record(<expr>, …)   <service>.startSpan(<expr>, …)
 *   <trace>.mark(<expr>, …) / markFirstUseful(…)  (PiLatencyTracer, files that import it)
 * <service> is telemetryService itself, however it is reached (an import, a require, `?.`) and whatever the file
 * calls it (an alias, a default argument, a class field, a function that returns it). A call whose name is not
 * written there, and a method taken out of the service, are `open`: each must be one of VARIABLE_SENDERS.
 */
function nameSites(files = FILES) {
  const sites = []
  for (const { rel, src } of files) {
    const marks = /PiLatencyTracer/.test(src) && !rel.endsWith('PiLatencyTracer.ts')
    if (!marks && !/telemetryService/.test(src)) continue
    const tree = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const each = (fn) => { const go = (n) => { fn(n); ts.forEachChild(n, go) }; go(tree) }

    const variables = new Set(['telemetryService'])
    const fields = new Set(['telemetryService'])
    const getters = new Set()
    const isService = (n) => {
      n = bare(n)
      if (!n) return false
      if (ts.isIdentifier(n)) return variables.has(n.text)
      if (ts.isCallExpression(n)) { const f = bare(n.expression); return getters.has(ts.isIdentifier(f) ? f.text : member(f)?.name) }
      if (ts.isConditionalExpression(n)) return isService(n.whenTrue) || isService(n.whenFalse)
      if (ts.isBinaryExpression(n) && /^(\|\||\?\?|&&)$/.test(n.operatorToken.getText())) return isService(n.left) || isService(n.right)
      const m = member(n)
      return !!m && fields.has(m.name)
    }
    const returnsService = (fn) => {
      if (!fn?.body) return false
      if (!ts.isBlock(fn.body)) return isService(fn.body)
      let yes = false
      const go = (n) => { if (ts.isReturnStatement(n) && isService(n.expression)) yes = true; if (!ts.isFunctionLike(n)) ts.forEachChild(n, go) }
      ts.forEachChild(fn.body, go)
      return yes
    }
    // Names given to the service, until no new one turns up (an alias of an alias).
    for (let size = -1; size !== variables.size + fields.size + getters.size;) {
      size = variables.size + fields.size + getters.size
      each((n) => {
        if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === 'telemetryService') variables.add(n.name.text)
        else if (ts.isBindingElement(n) && keyOf(n.propertyName ?? n.name) === 'telemetryService' && ts.isIdentifier(n.name)) variables.add(n.name.text)
        else if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isPropertyDeclaration(n)) && n.initializer && keyOf(n.name)) {
          const init = bare(n.initializer)
          const to = ts.isPropertyDeclaration(n) ? fields : variables
          if (isService(init)) to.add(keyOf(n.name))
          else if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && returnsService(init)) getters.add(keyOf(n.name))
        } else if (ts.isPropertyAssignment(n) && keyOf(n.name) && isService(n.initializer)) fields.add(keyOf(n.name))
        else if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n)) && n.name && returnsService(n)) (ts.isGetAccessorDeclaration(n) ? fields : getters).add(keyOf(n.name))
        else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isService(n.right)) {
          const left = bare(n.left)
          if (ts.isIdentifier(left)) variables.add(left.text)
          else if (member(left)) fields.add(member(left).name)
        }
      })
    }

    const add = (kind, node, found) => sites.push({ rel, kind, at: node.getStart(), end: node.getEnd(), text: node.getText().replace(/\s+/g, ' ').slice(0, 120), ...found })
    const unread = { names: [], open: true }
    each((n) => {
      // A method taken out of the service: whoever calls it, this scan cannot see.
      if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && isService(n.initializer)) {
        for (const e of n.name.elements) if (SENDS.has(keyOf(e.propertyName ?? e.name))) add(keyOf(e.propertyName ?? e.name), n, unread)
      }
      const m = member(n)
      if (!m) return
      const call = ts.isCallExpression(n.parent) && n.parent.expression === n ? n.parent : null
      if (SENDS.has(m.name) && isService(m.of)) {
        if (!call) return add(m.name, n, unread)
        const arg = bare(call.arguments[0])
        if (m.name !== 'track') return add(m.name, call, namesIn(arg))
        if (!arg || !ts.isObjectLiteralExpression(arg)) return add('track', call, unread)
        const prop = arg.properties.findLast((p) => keyOf(p.name) === 'name')
        return add('track', call, prop && ts.isPropertyAssignment(prop) ? namesIn(prop.initializer) : unread)
      }
      if (marks && call && m.name === 'mark' && !/^(performance|diagramTimings)/.test(m.of.getText())) add('mark', call, namesIn(call.arguments[0]))
      if (marks && call && m.name === 'markFirstUseful') add('mark', call, { names: ['first_useful_token'], open: false })
    })
  }
  return sites
}
const SENDS = new Set(['track', 'record', 'startSpan'])

/** The calls whose name is not written there and that are not, at that very place, a sender VARIABLE_SENDERS pins. */
function unpinned(sites, sourceOf = read) {
  return sites.filter((s) => s.open && !VARIABLE_SENDERS.some((v) => v.file === s.rel
    && [...sourceOf(s.rel).matchAll(new RegExp(v.pin, 'g'))].some((m) => m.index < s.end && m.index + m[0].length > s.at)))
}

// The senders that pass the name in a variable, with every name each can send
// and where those names were read. Each entry also pins the sender's code, so
// moving or rewriting it makes this test say so.
const AUTO_ANSWER_ENGINE = ['auto_answer_candidate', 'auto_answer_ignored', 'auto_answer_judged', 'auto_answer_decision', 'auto_answer_feedback']
const VARIABLE_SENDERS = [
  {
    where: 'electron/main.ts (Auto Answer engine telemetry hook)',
    file: 'electron/main.ts',
    pin: /telemetryService\.track\(\{ name, provider, properties: \{ meetingGeneration, \.\.\.properties \} \}\)/,
    // premium/electron/autoAnswer/SimpleAutoAnswer.ts emit({ name: 'auto_answer_…' }); the other eight
    // names of AutoAnswerTelemetryEventName (AutoAnswerTypes.ts) are declared but never emitted.
    names: AUTO_ANSWER_ENGINE,
    drift: () => exists('premium/electron/autoAnswer/SimpleAutoAnswer.ts') && [...new Set([...read('premium/electron/autoAnswer/SimpleAutoAnswer.ts').matchAll(/name: '(auto_answer_[a-z_]+)'/g)].map((m) => m[1]))],
  },
  {
    where: 'electron/main.ts (Auto Answer decider telemetry hook)',
    file: 'electron/main.ts',
    pin: /const \{ name, \.\.\.properties \} = event;\s*telemetryService\.track\(\{ name, properties \}\)/,
    names: ['auto_answer_decided'], // premium/electron/autoAnswer/decider/AutoAnswerDecider.ts emit()
    drift: () => exists('premium/electron/autoAnswer/decider/AutoAnswerDecider.ts') && [...new Set([...read('premium/electron/autoAnswer/decider/AutoAnswerDecider.ts').matchAll(/name: '(auto_answer_[a-z_]+)'/g)].map((m) => m[1]))],
  },
  {
    where: 'electron/llm/performance/wiring.ts (emitTelemetry → telemetryFor in recorder.ts)',
    file: 'electron/llm/performance/wiring.ts',
    pin: /telemetryService\.record\(name, \{ \.\.\.properties, interface_class: interfaceClass \}\)/,
    names: ['llm_first_token_latency', 'llm_completed', 'provider_error'],
    drift: () => { const s = read('electron/llm/performance/recorder.ts'); const fn = s.slice(s.indexOf('export function telemetryFor')); return [...new Set([...fn.slice(0, fn.indexOf('\n}\n')).matchAll(/name: '([a-z_]+)'/g)].map((m) => m[1]))] },
  },
  {
    where: 'electron/audio/NativelyProSTT.ts (getTelemetry → emitTelemetry)',
    file: 'electron/audio/NativelyProSTT.ts',
    pin: /telemetryService\.record\(name, properties\)/,
    names: ['relay_connected', 'first_transcript_latency_bucket', 'stt_relay_disabled_flag_off', 'relay_session_resolved', 'relay_selected', 'relay_failed', 'relay_fallback_used'],
    drift: () => [...new Set([...read('electron/audio/NativelyProSTT.ts').matchAll(/emitTelemetry\('([a-z_]+)'/g)].map((m) => m[1]))],
  },
  {
    where: 'electron/services/telemetry/PiLatencyTracer.ts (mark → track({ name: milestone }))',
    file: 'electron/services/telemetry/PiLatencyTracer.ts',
    pin: /telemetryService\.track\(\{\s*name: milestone,/,
    // Its callers' literal names are found by the .mark( scan below; listed here are the ones
    // that come from a ternary or from markFirstUseful.
    names: ['question_submitted', 'what_to_answer_clicked', 'first_useful_token'],
  },
  {
    where: 'electron/IntelligenceEngine.ts (code verification onEvent → trace.mark(name as any))',
    file: 'electron/IntelligenceEngine.ts',
    pin: /onEvent: \(name, props\) => \{ try \{ trace\.mark\(name as any, props\); \}/,
    names: ['code_verify_started', 'code_verify_skipped', 'tests_extracted', 'code_executed', 'code_verify_passed', 'code_verify_failed', 'code_correction_used', 'code_correction_error', 'code_correction_reverified', 'code_verify_error'],
    drift: () => [...new Set([...read('electron/llm/codeVerification/verifyCodingAnswer.ts').matchAll(/\bemit\('([a-z_]+)'/g)].map((m) => m[1]))],
  },
]

// The scan's own test, on sources written for it: a sender it cannot see would
// leave its events unchecked.
describe('the scan for senders', () => {
  const scan = (src, rel = 'electron/x.ts') => nameSites([{ rel, src }])
  const named = (src) => scan(src).flatMap((s) => s.names).sort()

  test('finds the name wherever it stands in the event, and in every way to write the call', () => {
    const T = "import { telemetryService } from './telemetry/TelemetryService';\n"
    for (const [what, src] of [
      ['first', "telemetryService.track({ name: 'found_it', provider })"],
      ['after a shorthand', "telemetryService.track({ provider, name: 'found_it' })"],
      ['after a nested object', "telemetryService.track({ properties: { name: 'not_this', n: f(1, 2) }, name: 'found_it' })"],
      ['after a spread', "telemetryService.track({ ...base, name: 'found_it' })"],
      ['with comments and a regex around it', "telemetryService.track({ /* name: 'not_this', */ re: /[{,]/, // name: 'not_this'\n name: 'found_it' })"],
      ['double quotes and a quoted key', 'telemetryService.track({ ok, "name": "found_it" })'],
      ['a cast', "telemetryService.track({ ok, name: 'found_it' as any } as any)"],
      ['?.track', "telemetryService?.track({ provider, name: 'found_it' })"],
      ['track?.', "telemetryService.track?.({ provider, name: 'found_it' })"],
      ["['track']", "telemetryService['track']({ name: 'found_it' })"],
      ['inline require', "require('./telemetry/TelemetryService').telemetryService.track({ ok, name: 'found_it' })"],
      ['inline require, optional', "require('./telemetry/TelemetryService')?.telemetryService?.track?.({ ok, name: 'found_it' })"],
      ['an alias', "const t = telemetryService; t.track({ ok, name: 'found_it' })"],
      ['an alias of an alias', "const t = telemetryService; const u = t; u?.track({ ok, name: 'found_it' })"],
      ['an alias of a require', "const t = require('./telemetry/TelemetryService').telemetryService as any; t.track({ ok, name: 'found_it' })"],
      ['a destructured alias', "const { telemetryService: t } = require('./telemetry/TelemetryService'); t.track({ ok, name: 'found_it' })"],
      ['an import alias', "import { telemetryService as t } from './telemetry/TelemetryService'; t.track({ ok, name: 'found_it' })"],
      ['an alias set later', "let t; t = telemetryService; t.track({ ok, name: 'found_it' })"],
      ['a default argument', "function f(t = telemetryService) { t.track({ ok, name: 'found_it' }) }"],
      ['a field of a class', "class A { private t = telemetryService; f() { this.t.track({ ok, name: 'found_it' }) } }"],
      ['a getter function', "const svc = () => require('./TelemetryService').telemetryService; svc()?.track({ ok, name: 'found_it' })"],
      ['record', "telemetryService?.record('found_it', {})"],
      ['startSpan', "telemetryService.startSpan('found_it', { provider })"],
    ]) assert.deepEqual(named(T + src), ['found_it'], what)
    assert.deepEqual(named(T + "telemetryService.track({ ok, name: kind === 'not_this' ? 'one_name' : 'other_name' })"), ['one_name', 'other_name'])
  })

  test('a name it cannot read is reported, also in a file that has a known variable-name sender', () => {
    for (const src of [
      'telemetryService.track({ name })',
      'telemetryService.track({ ok, name: picked })',
      "telemetryService.track({ name: ok ? 'one_name' : picked })",
      'telemetryService.track({ ...event })',
      'telemetryService.track(event)',
      'const t = telemetryService; t.record(picked, {})',
      'const send = telemetryService.track.bind(telemetryService)',
      'const { track } = telemetryService',
    ]) {
      const sites = scan(src, 'electron/main.ts')
      assert.equal(sites.filter((s) => s.open).length, 1, src)
      assert.equal(unpinned(sites, () => src).length, 1, src)
    }
    const known = "provider; telemetryService.track({ name, provider, properties: { meetingGeneration, ...properties } })"
    assert.equal(scan(known, 'electron/main.ts').filter((s) => s.open).length, 1)
    assert.deepEqual(unpinned(scan(known, 'electron/main.ts'), () => known), [], 'the pinned sender itself')
  })

  test('other things with a track method are not the telemetry service', () => {
    assert.deepEqual(scan("import { telemetryService } from 'x'; funnelTelemetry.track('speech_failed', {}); posthog.track({ name: 'not_this' }); telemetryService.flush()"), [])
  })
})

describe('the catalogue covers what the code sends', () => {
  test('every event name the code sends is in the catalogue', () => {
    const missing = []
    const sites = nameSites()
    for (const s of sites) for (const n of s.names) if (!NAMES.has(n)) missing.push(`${n} (${s.rel} ${s.kind})`)
    assert.deepEqual(missing, [], 'add these to eventCatalogue.json')
    // The scan itself still finds the senders it is meant to see.
    const found = new Set(sites.flatMap((s) => s.names))
    for (const n of ['app_start', 'stt_error', 'main_error', 'update_error', 'credential_storage_status', 'rag_hit', 'rag_miss', 'repair_used', 'question_submitted', 'what_to_answer_clicked', 'first_useful_token']) assert.ok(found.has(n), `scan sees ${n}`)
    // Settings, windows and shortcuts (telemetry/settingsWindowsShortcuts.ts, 2026-12-17).
    for (const n of ['setting_changed', 'overlay_visibility', 'click_through', 'displays_changed', 'overlay_offscreen', 'renderer_gone', 'renderer_unresponsive', 'renderer_responsive', 'shortcuts_registered', 'shortcut_refused']) assert.ok(found.has(n), `scan sees ${n}`)
  })

  test('the variable-name senders: each is where this test says, and every name it can send is catalogued', () => {
    for (const v of VARIABLE_SENDERS) {
      assert.match(read(v.file), v.pin, `${v.where}: the sender moved or changed; update VARIABLE_SENDERS`)
      for (const n of v.names) assert.ok(NAMES.has(n), `${n} from ${v.where}`)
      const now = v.drift?.()
      if (now) assert.deepEqual([...now].sort(), [...v.names].sort(), `${v.where}: the names it can send changed`)
    }
  })

  test('every telemetry call with a non-literal name is one of the known variable-name senders', () => {
    assert.deepEqual(unpinned(nameSites()).map((s) => `${s.rel}: ${s.kind} in ${s.text}`), [])
  })

  test('the TelemetryEventName union is exactly the catalogue: no name declared that nothing sends', () => {
    const svc = read('electron/services/telemetry/TelemetryService.ts')
    const union = svc.slice(svc.indexOf('export type TelemetryEventName'), svc.indexOf('export type TelemetrySinkName'))
    const declared = [...union.matchAll(/\|\s*'([^']+)'/g)].map((m) => m[1])
    assert.equal(new Set(declared).size, declared.length, 'no duplicate in the union')
    assert.deepEqual([...declared].sort(), [...NAMES].sort())
  })
})

// ── The entries themselves ───────────────────────────────────────────────────

// natively-api lib/desktopTelemetry.js @ 70fb98b: the property names its cleaner drops.
// A catalogue field named like one of these would be listed here and vanish there.
const bareName = (name) => String(name).toLowerCase().replace(/_/g, '')
const ID_SUFFIXES = ['deviceid', 'hardwareid', 'hwid', 'machineid', 'machineguid', 'keyid', 'trialid', 'licenceid', 'licenseid']
const isIdName = (name) => { const n = bareName(name); return ID_SUFFIXES.some((x) => n.endsWith(x)) }
const DROP_KEY_RE = /(api_?key|apikey|authorization|bearer|secret|password|passwd|credential|cookie|transcript|prompt|email|resume|answer_?text|question_?text|query_?text|user_?input|clipboard|screenshot)$/i
const DROP_TOKEN_RE = /(^|access|refresh|auth|api|bearer|session|install|trial|id|jwt|csrf)_?token$/i
const isLicenceName = (name) => { const n = bareName(name); return n === 'licence' || n === 'license' || n.endsWith('licencekey') || n.endsWith('licensekey') || n.includes('serial') }
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

describe('every entry is well formed', () => {
  test('a name the server accepts, a non-empty tells, a type and a meaning for every field', () => {
    assert.ok(ENTRIES.length >= 80, `catalogue has ${ENTRIES.length} entries`)
    assert.equal(NAMES.size, ENTRIES.length, 'no duplicate names')
    for (const e of ENTRIES) {
      assert.match(e.name, /^[a-z][a-z0-9_]{0,63}$/, e.name)
      assert.ok(typeof e.tells === 'string' && e.tells.trim().length >= 20, `${e.name}: tells`)
      assert.ok(e.fields && typeof e.fields === 'object' && !Array.isArray(e.fields), `${e.name}: fields`)
      assert.ok(Object.keys(e.fields).length <= 50, `${e.name}: the server keeps 60 properties, the envelope needs room`)
      for (const [f, spec] of Object.entries(e.fields)) {
        assert.match(f, KEY_RE, `${e.name}.${f}`)
        assert.ok(['string', 'number', 'boolean'].includes(spec.type), `${e.name}.${f}: type`)
        assert.ok(typeof spec.meaning === 'string' && spec.meaning.trim().length >= 10, `${e.name}.${f}: meaning`)
        if (spec.values !== undefined) {
          assert.equal(spec.type, 'string', `${e.name}.${f}: values only on strings`)
          assert.ok(Array.isArray(spec.values) && spec.values.length && spec.values.every((v) => typeof v === 'string'), `${e.name}.${f}: values`)
        }
        if (spec.list !== undefined) assert.equal(spec.list, true, `${e.name}.${f}: list is true or absent`)
        for (const k of Object.keys(spec)) assert.ok(['type', 'meaning', 'values', 'list'].includes(k), `${e.name}.${f}: unknown key ${k}`)
      }
      for (const k of Object.keys(e)) assert.ok(['name', 'tells', 'fields', 'expected', 'routine', 'relay', 'computer', 'ram_share_of'].includes(k), `${e.name}: unknown key ${k}`)
      if ('expected' in e) assert.equal(e.expected, true, `${e.name}: expected is true or absent`)
      if ('routine' in e) assert.equal(e.routine, true, `${e.name}: routine is true or absent`)
      if ('relay' in e) assert.equal(e.relay, false, `${e.name}: relay is false or absent`)
      if ('computer' in e) assert.equal(e.computer, true, `${e.name}: computer is true or absent`)
    }
  })

  test('no field is named like a hardware id, a licence or a key (the server drops those; C8 keeps device ids out of events)', () => {
    const LITERAL = new Set(['device_id', 'deviceId', 'hardware_id', 'hwid', 'machine_id', 'machineGuid', 'licence', 'license', 'serial'])
    const bad = []
    for (const e of [...ENTRIES, { name: 'computer_fields', fields: CATALOGUE.computer_fields }]) {
      for (const [f, spec] of Object.entries(e.fields)) {
        const why = LITERAL.has(f) ? 'forbidden name'
          : /licen[cs]e_?key$/i.test(f) ? 'licence key'
          : isIdName(f) ? 'hardware or account id (server ID_SUFFIXES)'
          : isLicenceName(f) ? 'licence (server isLicenceName)'
          : DROP_KEY_RE.test(f) ? 'secret or content (server DROP_KEY_RE)'
          : DROP_TOKEN_RE.test(f) ? 'credential token (server DROP_TOKEN_RE)'
          : (bareName(f) === 'key' && !(spec.values && spec.values.every((v) => v.length < 16 && !/\s/.test(v)))) ? 'a bare key without short fixed values'
          : null
        if (why) bad.push(`${e.name}.${f}: ${why}`)
      }
    }
    assert.deepEqual(bad, [])
  })
})

// ── filterByCatalogue ────────────────────────────────────────────────────────

const FIXTURE = [
  { name: 'answer_finished', tells: 'one per answer request: who answered and how it ended', fields: { route: { type: 'string', meaning: 'who served it', values: ['natively', 'own', 'local'] }, total_ms: { type: 'number', meaning: 'ms to the end' }, ok: { type: 'boolean', meaning: 'it answered' }, layers: { type: 'string', meaning: 'layers used', list: true } }, relay: false },
  { name: 'shortcut_refused', tells: 'the OS refused a shortcut another app holds', fields: { action: { type: 'string', meaning: 'which action' } }, expected: true },
]

describe('filterByCatalogue', () => {
  test('an event outside the catalogue is flagged, not lost', () => {
    const { event, droppedFields } = filterByCatalogue({ name: 'made_up', properties: { region: 'us', attempt: 2 } }, CATALOGUE)
    assert.equal(event.properties.uncatalogued, true)
    assert.equal(event.properties.region, 'us')
    assert.equal(event.properties.attempt, 2)
    assert.deepEqual(droppedFields, [])
    assert.equal(filterByCatalogue({ name: 'made_up', properties: {} }, CATALOGUE).event.properties.uncatalogued, true)
  })

  test('unlisted fields are dropped', () => {
    const r = filterByCatalogue({ name: 'answer_finished', properties: { route: 'natively', prompt: 'x' } }, FIXTURE)
    assert.deepEqual(r.event.properties, { route: 'natively' })
    assert.deepEqual(r.droppedFields, ['prompt'])
    // On the real catalogue: provider_error from the text race carries path and stage, nothing invented.
    const real = filterByCatalogue({ name: 'provider_error', properties: { path: 'text', stage: 'race_exhausted', attempt: 2 } }, CATALOGUE)
    assert.deepEqual(real.event.properties, { path: 'text', stage: 'race_exhausted' })
    assert.deepEqual(real.droppedFields, ['attempt'])
  })

  test('a value of the wrong type is dropped, a values list is enforced, lists are joined, null and undefined are absent', () => {
    const r = filterByCatalogue({ name: 'answer_finished', properties: { route: 'elsewhere', total_ms: '120', ok: 1, layers: ['resume', 'jd', 3], extra: null, gone: undefined } }, FIXTURE)
    assert.deepEqual(r.event.properties, { layers: 'resume,jd' })
    assert.deepEqual(r.droppedFields.sort(), ['ok', 'route', 'total_ms'])
    assert.deepEqual(filterByCatalogue({ name: 'answer_finished', properties: { total_ms: Infinity, layers: 'resume' } }, FIXTURE).droppedFields.sort(), ['layers', 'total_ms'])
    assert.equal(filterByCatalogue({ name: 'answer_finished', properties: { layers: Array.from({ length: 30 }, (_, i) => `l${i}`) } }, FIXTURE).event.properties.layers.split(',').length, 20)
    // An empty list is a value ("none"), as the server's join made it; a list with no item of the type is not.
    assert.deepEqual(filterByCatalogue({ name: 'answer_finished', properties: { layers: [] } }, FIXTURE), { event: { name: 'answer_finished', properties: { layers: '' } }, droppedFields: [] })
    assert.deepEqual(filterByCatalogue({ name: 'answer_finished', properties: { layers: [1, 2] } }, FIXTURE).droppedFields, ['layers'])
  })

  test('expected is a reserved flag: kept when true, dropped otherwise; uncatalogued is set only by the filter', () => {
    assert.deepEqual(filterByCatalogue({ name: 'answer_finished', properties: { expected: true, uncatalogued: true } }, FIXTURE).event.properties, { expected: true })
    assert.deepEqual(filterByCatalogue({ name: 'answer_finished', properties: { expected: 'yes' } }, FIXTURE).event.properties, {})
  })

  test('routeByCatalogue: an expected entry marks every event; relay false keeps it local; unknown names are known: false', () => {
    const exp = routeByCatalogue({ name: 'shortcut_refused', properties: { action: 'ask' } }, FIXTURE)
    assert.deepEqual(exp.event.properties, { action: 'ask', expected: true })
    assert.equal(exp.relay, true)
    assert.equal(exp.known, true)
    assert.equal(routeByCatalogue({ name: 'answer_finished', properties: {} }, FIXTURE).relay, false)
    const unk = routeByCatalogue({ name: 'made_up', properties: {} }, FIXTURE)
    assert.equal(unk.known, false)
    assert.equal(unk.relay, true)
  })

  test('never throws on odd input', () => {
    for (const ev of [null, undefined, 42, {}, { name: 5 }, { name: 'answer_finished', properties: 'x' }, { name: 'answer_finished', properties: [1, 2] }]) {
      assert.doesNotThrow(() => filterByCatalogue(ev, FIXTURE))
      assert.doesNotThrow(() => routeByCatalogue(ev, FIXTURE))
    }
    assert.doesNotThrow(() => filterByCatalogue({ name: 'x', properties: {} }, null))
  })
})

// ── TelemetryService applies it ──────────────────────────────────────────────

async function loadTelemetryService() {
  const result = await build({
    entryPoints: [path.join(ROOT, 'electron/services/telemetry/TelemetryService.ts')],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-catalogue-'))
  const out = path.join(dir, 'TelemetryService.mjs')
  fs.writeFileSync(out, result.outputFiles[0].text)
  return import(pathToFileURL(out).href)
}
const svcMod = await loadTelemetryService()
// The PostHog sink of these tests really sent their made-up events (28 per run). withFetch() below still sees its own.
globalThis.fetch = async () => ({ ok: true })

function harness(catalogue) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-svc-'))
  const logFilePath = path.join(dir, 'telemetry.jsonl')
  const posts = []
  const relay = createDesktopRelay({ endpoint: 'https://x.test/v1/telemetry/desktop', getInstallId: () => 'i', getToken: () => 't', fetchImpl: async (u, o) => { posts.push(JSON.parse(o.body)); return { status: 200 } }, setTimer: () => 0, clearTimer: () => {} })
  const svc = new svcMod.TelemetryService({ logFilePath, sinks: [{ name: 'natively', enabled: true }, { name: 'posthog', enabled: true, apiKey: 'k' }], ...(catalogue ? { catalogue } : {}) })
  svc.setRelay((r) => relay.enqueue(r))
  const local = () => (fs.existsSync(logFilePath) ? fs.readFileSync(logFilePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  return { svc, relay, posts, local }
}
function withFetch(fn) {
  const orig = globalThis.fetch
  const calls = []
  globalThis.fetch = (u, o) => { calls.push({ u, o }); return Promise.resolve({ ok: true }) }
  try { return fn(calls) } finally { globalThis.fetch = orig }
}

describe('TelemetryService enforces the catalogue', () => {
  test('expected: true sets properties.expected on the local and the relayed record, up to the POST body', async () => {
    const h = harness(FIXTURE)
    h.svc.track({ name: 'shortcut_refused', properties: { action: 'ask', accelerator: 'Cmd+Enter' } })
    assert.deepEqual(h.local()[0].properties, { action: 'ask', expected: true })
    assert.equal(h.relay.size(), 1)
    assert.deepEqual(h.relay.snapshot()[0].properties, { action: 'ask', expected: true })
    assert.equal(await h.relay.flushNow(), 'sent')
    assert.deepEqual(h.posts[0].events.map((e) => [e.name, e.properties]), [['shortcut_refused', { action: 'ask', expected: true }]])
    // A caller may mark one event expected (a denied permission among granted ones).
    const real = harness()
    real.svc.track({ name: 'stt_error', status: 'error', properties: { kind: 'auth', channel: 'mic', expected: true } })
    assert.equal(real.relay.snapshot()[0].properties.expected, true)
  })

  test('relay: false never reaches the relay queue or any other remote sink; the local log keeps it', () => {
    const h = harness(FIXTURE)
    withFetch((calls) => {
      h.svc.track({ name: 'answer_finished', properties: { route: 'natively', total_ms: 900 } })
      assert.equal(h.relay.size(), 0, 'not queued for the relay')
      assert.equal(calls.length, 0, 'not sent to posthog either')
      h.svc.track({ name: 'shortcut_refused', properties: { action: 'ask' } })
      assert.equal(h.relay.size(), 1)
      assert.equal(calls.length, 1)
    })
    assert.deepEqual(h.local().map((r) => r.name), ['answer_finished', 'shortcut_refused'])
    assert.deepEqual(h.local()[0].properties, { route: 'natively', total_ms: 900 })
  })

  test('the in-app Sentry sink skips an expected failure, as the server does', () => {
    const svc = new svcMod.TelemetryService({ localEnabled: false, sinks: [{ name: 'sentry', enabled: true, dsn: 'https://k@o1.ingest.sentry.io/1' }] })
    withFetch((calls) => {
      svc.track({ name: 'stt_error', status: 'error', properties: { kind: 'auth', channel: 'mic', expected: true } })
      assert.equal(calls.length, 0)
      svc.track({ name: 'stt_error', status: 'error', properties: { kind: 'auth', channel: 'mic' } })
      assert.equal(calls.length, 1)
      assert.match(calls[0].u, /ingest\.sentry\.io\/api\/1\/envelope/)
    })
  })

  test('an unknown name is sent flagged, with today\'s sanitized fields, and warns once per name', () => {
    const h = harness()
    const warned = []
    const orig = console.warn
    console.warn = (...a) => warned.push(a.join(' '))
    try {
      h.svc.track({ name: 'made_up_event', properties: { region: 'us', apiKey: 'sk-abcdefghijklmnopqrstuvwxyz', rawTranscript: 'hello there' } })
      h.svc.track({ name: 'made_up_event', properties: {} })
      h.svc.track({ name: 'another_made_up', properties: {} })
    } finally { console.warn = orig }
    const rec = h.relay.snapshot()[0]
    assert.equal(rec.properties.uncatalogued, true)
    assert.equal(rec.properties.region, 'us')
    assert.ok(!JSON.stringify(rec).includes('sk-abcdefghij') && !JSON.stringify(rec).includes('hello there'))
    assert.equal(warned.filter((w) => w.includes('made_up_event')).length, 1)
    assert.equal(warned.filter((w) => w.includes('another_made_up')).length, 1)
  })

  test('a catalogued event loses its unlisted fields everywhere; debug metadata stays in the local log only', () => {
    const h = harness()
    h.svc.setDebugMetadata({ answerType: 'coding_question_answer' })
    h.svc.track({ name: 'provider_error', provider: 'openai', status: 'error', properties: { path: 'text', stage: 'race_exhausted', attempt: 2 } })
    assert.deepEqual(h.relay.snapshot()[0].properties, { path: 'text', stage: 'race_exhausted' })
    assert.equal(h.local()[0].properties.attempt, undefined)
    assert.equal(h.local()[0].properties.debug.answerType, 'coding_question_answer')
    assert.equal(h.relay.snapshot()[0].provider, 'openai', 'record fields are untouched')
  })

  test('error_message is kept only scrubbed and at most 300 characters', () => {
    const s = svcMod.sanitizeTelemetryProperties({ error_message: `ENOENT open 'C:\\Users\\Zoë Müller\\AppData\\x.json' for jo@example.com ${'y'.repeat(600)}` })
    assert.ok(s.error_message.startsWith("ENOENT open '[path].json' for [REDACTED] "), s.error_message)
    assert.ok(s.error_message.length <= 300)
    assert.equal(svcMod.sanitizeTelemetryProperties({ error_message: { nested: 'x' } }).error_message, undefined, 'only text')
    // The camelCase spelling stays redacted, as before.
    assert.equal(svcMod.sanitizeTelemetryProperties({ errorMessage: 'x' }).errorMessage, '[REDACTED]')
  })

  test('no catalogue field is one the sanitizer redacts, and error_message is the only free-text field', () => {
    const FREE_TEXT = /(message|text|detail|description|body|stack|title|label|query|url|path_name|filename|file_name)$/i
    for (const e of ENTRIES) {
      for (const [f, spec] of Object.entries(e.fields)) {
        if (f === 'error_message') continue
        const probe = spec.type === 'string' ? 'abc' : spec.type === 'number' ? 1 : true
        assert.deepEqual(svcMod.sanitizeTelemetryProperties({ [f]: probe }), { [f]: probe }, `${e.name}.${f} would arrive redacted`)
        if (!spec.values) assert.ok(!FREE_TEXT.test(f), `${e.name}.${f} reads as free text (give it a values list if it is a code)`)
      }
    }
  })
})

// ── Failure events say why ───────────────────────────────────────────────────
// The senders themselves, bundled from source, sending through TelemetryService:
// each failure carries a cause (a reason code or the error fields) and never the
// raw `message`.

async function loadSource(rel) {
  const result = await build({
    entryPoints: [path.join(ROOT, rel)], bundle: true, format: 'cjs', platform: 'node', packages: 'external',
    loader: { '.node': 'empty' }, write: false, logLevel: 'silent',
  })
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-sender-')), 'sender.cjs')
  fs.writeFileSync(out, result.outputFiles[0].text)
  return import(pathToFileURL(out).href)
}

const PRIVATE = 'for jo@example.com in C:\\Users\\Ann Lee\\notes.txt'
function assertCause(rec, type) {
  const p = rec.properties
  assert.equal(p.error_type, type, rec.name)
  assert.ok(p.error_message.length > 0 && p.error_message.length <= 300, `${rec.name}: error_message`)
  assert.ok(!('message' in p), `${rec.name}: no raw message`)
  assert.ok(!/jo@example|Ann Lee/.test(JSON.stringify(rec)), `${rec.name}: scrubbed`)
}

describe('failure events say why', () => {
  test('code_correction_error (both senders) and code_verify_error carry the error fields', async () => {
    const { verifyCodingAnswer } = await loadSource('electron/llm/codeVerification/verifyCodingAnswer.ts')
    const run = async (opts) => {
      const h = harness()
      await verifyCodingAnswer({ languageAvailable: async () => true, onEvent: (name, properties) => h.svc.track({ name, properties }), ...opts })
      return h.relay.snapshot()
    }
    const answer = (lang, code, spec) => `## Code\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n<verification_spec>\n${JSON.stringify(spec)}\n</verification_spec>`
    const python = answer('python', 'def f(x): return x+1', { entry: 'f', language: 'python', cases: [{ input: [2], expected: 4 }] })
    const correct = async () => { throw Object.assign(new TypeError(`no reply ${PRIVATE}`), { status: 503 }) }
    // The engine says whose error it is (answerTrace.ts callErrorFields): here, the app's own or a built-in AI's.
    const errorFieldsOf = (e) => errorFields(e)

    const viaCode = (await run({ answer: python, correct, errorFieldsOf, runCase: async (_l, _c, _e, tc) => ({ case: tc, status: 'fail', stdout: '', actual: 3, ms: 1 }) })).filter((r) => r.name === 'code_correction_error')
    assert.equal(viaCode.length, 1)
    assertCause(viaCode[0], 'TypeError')
    assert.equal(viaCode[0].properties.http_status, 503)

    const sql = answer('sql', 'SELECT 1', { language: 'sql', sql: { schema: ['CREATE TABLE t (a INT);'], seeds: ['INSERT INTO t VALUES (1);'], expected: [{ a: 2 }] } })
    const viaSql = (await run({ answer: sql, correct, errorFieldsOf, runSql: async () => ({ case: { input: [], expected: [{ a: 2 }] }, status: 'fail', stdout: '', actual: [{ a: 1 }], ms: 1 }) })).filter((r) => r.name === 'code_correction_error')
    assert.equal(viaSql.length, 1)
    assertCause(viaSql[0], 'TypeError')

    const failed = (await run({ answer: python, errorFieldsOf, runCase: async () => { throw new RangeError(`runner broke ${PRIVATE}`) } })).filter((r) => r.name === 'code_verify_error')
    assert.equal(failed.length, 1)
    assertCause(failed[0], 'RangeError')

    // A caller that does not say whose error it is: the AI may be one the user runs, so none of its words go out.
    const unsaid = (await run({ answer: python, correct, runCase: async (_l, _c, _e, tc) => ({ case: tc, status: 'fail', stdout: '', actual: 3, ms: 1 }) })).filter((r) => r.name === 'code_correction_error')
    assert.equal(unsaid[0].properties.error_message, 'unknown: other (HTTP 503)')
    assert.match(read('electron/IntelligenceEngine.ts'), /errorFieldsOf: \(error\) => callErrorFields\(this\.llmHelper, abortSignal, error\)/)
  })

  test('a reranker the user runs or made: neither its id nor its own words', async () => {
    const { RerankerRegistry, rerankTelemetryProps } = await loadSource('electron/services/reranking/RerankerRegistry.ts')
    const { OpenRouterReranker } = await loadSource('electron/services/reranking/OpenRouterReranker.ts')
    const sent = async (options) => {
      const outcomes = []
      await new RerankerRegistry({ isEnabled: () => true, source: null, timeoutMs: 20, onOutcome: (o) => outcomes.push(o), ...options }).resolvePort().rerank('q', ['a', 'b'])
      const h = harness()
      h.svc.track({ name: 'extension_rerank', properties: rerankTelemetryProps(outcomes.at(-1)) })
      return h.relay.snapshot()[0].properties
    }
    const boom = async () => { throw Object.assign(new TypeError('acme-rerank-v2 is not on rerank.globex.example'), { status: 404, code: 'acme_gone' }) }
    const own = { batchSize: 1, rerank: boom, userRunAi: new OpenRouterReranker({ providerId: 'custom' }).userRunAi }
    const from = (source) => ({ list: () => [{ id: 'com.acme.rerank', enabled: true, manifest: { type: 'reranker' }, source }], running: () => ['com.acme.rerank'], load: async () => {}, rerank: boom })
    for (const [options, rerankerId, message] of [
      [{ hostedPort: () => own }, 'openrouter', 'custom: error (HTTP 404)'],
      [{ hostedPort: () => own, hostedFallbackPort: () => ({ rerank: async () => [] }) }, 'openrouter->local', 'custom: error (HTTP 404)'],
      [{ source: from('local:C:\\Users\\Ann Lee\\acme') }, 'custom', 'extension: error (HTTP 404)'],
    ]) {
      const p = await sent(options)
      assert.deepEqual([p.rerankerId, p.error_message, p.error_code, p.http_status, p.error_type], [rerankerId, message, undefined, 404, 'TypeError'])
      assert.doesNotMatch(JSON.stringify(p), /acme|globex|Ann/i)
    }
    // One of Natively's own, and a hosted one: as they were.
    const listed = await sent({ source: from('registry:com.acme.rerank') })
    assert.deepEqual([listed.rerankerId, listed.error_code], ['com.acme.rerank', 'acme_gone'])
    assert.match(listed.error_message, /^acme-rerank-v2 is not on/)
    assert.equal(new OpenRouterReranker({ providerId: 'jina' }).userRunAi, undefined)
    assert.match(read('electron/services/reranking/rerankerConfig.ts'), /provider: 'custom',\s+model: modelToSend\('custom', stats\.model\)/)
  })

  test('extension_rerank carries a reason code for every way it falls back, and the error fields on a throw', async () => {
    const mod = await loadSource('electron/services/reranking/RerankerRegistry.ts')
    const REASONS = CATALOGUE.events.find((e) => e.name === 'extension_rerank').fields.reason.values
    const seen = new Set()
    const track = (outcome) => {
      const h = harness()
      h.svc.track({ name: 'extension_rerank', properties: mod.rerankTelemetryProps(outcome) })
      const [rec] = h.relay.snapshot()
      if (rec.properties.reason) seen.add(rec.properties.reason)
      return rec
    }
    const last = async (options, passages = ['a', 'b'], act) => {
      const outcomes = []
      const registry = new mod.RerankerRegistry({ isEnabled: () => true, source: null, timeoutMs: 20, onOutcome: (o) => outcomes.push(o), ...options })
      await (act ? act(registry) : registry.resolvePort().rerank('q', passages))
      return track(outcomes.at(-1))
    }
    const source = (over) => ({ list: () => [{ id: 'x', enabled: true, manifest: { type: 'reranker' } }], running: () => ['x'], load: async () => {}, rerank: async (_i, _q, c) => c.map((y) => ({ id: y.id, score: 1 })), ...over })
    const boom = async () => { throw new TypeError(`scoring broke ${PRIVATE}`) }

    const ok = await last({ source: source() })
    assert.equal(ok.properties.fallback, false)
    assert.ok(!('reason' in ok.properties) && !('error_type' in ok.properties), 'a success has no cause')

    const cases = [
      ['no_candidates', await last({ source: source() }, [])],
      ['no_extension_source', await last({}, undefined, (r) => r.rerankVia('x', 'q', ['a']))],
      ['timeout', await last({ source: source({ rerank: () => new Promise(() => {}) }) })],
      ['no_ranking', await last({ source: source({ rerank: async () => null }) })],
      ['invalid_ranking', await last({ source: source({ rerank: async () => [{ id: '0', score: 1 }] }) })],
      ['error', await last({ source: source({ rerank: boom }) })],
      ['error', await last({ source: source({ running: () => [], load: boom }) })],
      ['no_ranking', await last({ hostedPort: () => ({ rerank: async () => null }) })],
      ['error', await last({ hostedPort: () => ({ rerank: boom }) })],
      ['error', await last({ hostedPort: () => ({ rerank: boom }), hostedFallbackPort: () => ({ rerank: async () => [] }) })],
    ]
    for (const [reason, rec] of cases) {
      assert.equal(rec.properties.fallback, true)
      assert.equal(rec.properties.reason, reason)
      if (reason === 'error') assertCause(rec, 'TypeError')
      else assert.ok(!('error_type' in rec.properties) && !('error_message' in rec.properties), `${reason}: a code is enough`)
    }
    assert.deepEqual([...seen].sort(), [...REASONS].sort(), 'the catalogue lists exactly the reasons the registry has')
    // The default registry sends exactly these properties.
    assert.match(read('electron/services/reranking/RerankerRegistry.ts'), /telemetryService\.track\(\{ name: 'extension_rerank', properties: rerankTelemetryProps\(outcome\) \}\)/)
  })
})
