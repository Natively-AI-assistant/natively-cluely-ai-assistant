// 2026-12-07: what a run that vanished was doing (the last power signal, the
// windows open) and the live process_gone report. About 17% of Windows runs
// vanish with the computer still on and nothing recorded since startup; these
// say whether the computer was going to sleep, and whether a window was there
// to hear a shutdown. Pure, so both platforms' cases run anywhere.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  summarizeRunEnd, processGoneProps, windowOfUrl, POWER_EVENTS, PROCESS_GONE_WINDOWS, PROCESS_GONE_PER_RUN,
} from '../runEnd.mjs'
import { checkFunnelProps, FUNNEL_CATALOG } from '../funnelCatalog.mjs'

const MIN = 60_000
const T = Date.parse('2026-12-07T10:00:00Z')
const iso = (ms) => new Date(ms).toISOString()
const base = { pid: 42, startedAt: iso(T), lastEvent: 'app-start', lastEventAt: iso(T), aliveAt: iso(T + 30 * MIN), quitReason: null, version: '3.3.2' }

test('a vanished run says its last power signal, how long before the end, and the windows open', () => {
  const r = summarizeRunEnd({ ...base, power: { event: 'suspend', at: iso(T + 28 * MIN) }, windows: 3 }, '3.3.2')
  assert.equal(r.props.how, 'vanished')
  assert.equal(r.props.last_power, 'suspend')
  assert.equal(r.props.power_min, 2)
  assert.equal(r.props.windows_open, 3)
  assert.equal(checkFunnelProps('app_run_ended', r.props).ok, true)
})

test('every power event the tracker records maps to a catalogue value', () => {
  for (const event of POWER_EVENTS) {
    const r = summarizeRunEnd({ ...base, power: { event, at: iso(T) } }, '3.3.2')
    assert.ok(FUNNEL_CATALOG.app_run_ended.last_power.includes(r.props.last_power), event)
  }
})

test('an unknown power event, a bad time or a bad count is left out, not guessed', () => {
  const r = summarizeRunEnd({ ...base, power: { event: 'hibernate', at: iso(T) }, windows: -1 }, '3.3.2')
  assert.equal(r.props.last_power, undefined)
  assert.equal(r.props.windows_open, undefined)
  const noTime = summarizeRunEnd({ ...base, power: { event: 'resume', at: 'yesterday' } }, '3.3.2')
  assert.equal(noTime.props.last_power, 'resume')
  assert.equal(noTime.props.power_min, undefined)
  const zero = summarizeRunEnd({ ...base, windows: 0 }, '3.3.2')
  assert.equal(zero.props.windows_open, 0, 'no window open is the case that matters on Windows')
})

test('a marker from a build before these fields reports as before', () => {
  const r = summarizeRunEnd(base, '3.3.2')
  for (const k of ['last_power', 'power_min', 'windows_open']) assert.equal(k in r.props, false, k)
})

test('windowOfUrl names the window, never returns the URL', () => {
  assert.equal(windowOfUrl('http://127.0.0.1:5173/?window=overlay'), 'overlay')
  assert.equal(windowOfUrl('file:///C:/Program%20Files/Natively/resources/app.asar/dist/index.html?window=launcher'), 'launcher')
  assert.equal(windowOfUrl('file:///Applications/Natively.app/Contents/Resources/app.asar/dist/index.html?window=model-selector'), 'model_selector')
  assert.equal(windowOfUrl('file:///x/index.html?window=notes'), 'notes')
  assert.equal(windowOfUrl('file:///x/index.html?window=something-new'), 'other')
  assert.equal(windowOfUrl('file:///x/audio/capture.html'), 'capture')
  assert.equal(windowOfUrl('file:///C:/Users/a/AppData/Local/Temp/natively-pdf-1/notes.html'), 'pdf')
  assert.equal(windowOfUrl(''), 'none')
  assert.equal(windowOfUrl(undefined), 'none')
  assert.equal(windowOfUrl('not a url'), 'other')
  for (const w of ['overlay', 'launcher', 'settings', 'cropper']) assert.ok(PROCESS_GONE_WINDOWS.includes(windowOfUrl(`file:///x/index.html?window=${w}`)))
})

test('process_gone: a renderer that crashed in a meeting', () => {
  const p = processGoneProps({ kind: 'renderer', reason: 'crashed', url: 'file:///x/index.html?window=overlay', startedAt: T, now: T + 12.5 * MIN, nth: 1, inMeeting: true })
  assert.deepEqual(p, { kind: 'renderer', reason: 'crashed', window: 'overlay', in_meeting: true, minutes: 12, nth: 1 })
  assert.equal(checkFunnelProps('process_gone', p).ok, true)
})

test('process_gone: a helper or GPU process has no window; reasons are spelled as the catalogue', () => {
  const p = processGoneProps({ kind: 'helper', reason: 'abnormal-exit', url: 'file:///x/index.html?window=overlay', startedAt: T, now: T, nth: 2, inMeeting: false })
  assert.equal(p.window, 'none')
  assert.equal(p.reason, 'abnormal_exit')
  for (const reason of ['crashed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure', 'memory-eviction']) {
    const q = processGoneProps({ kind: 'gpu', reason, startedAt: T, now: T, nth: 1, inMeeting: false })
    assert.equal(checkFunnelProps('process_gone', q).ok, true, reason)
  }
})

test('process_gone is not sent for a clean exit, during a quit, past the limit, or for anything unknown', () => {
  const ok = { kind: 'renderer', reason: 'crashed', startedAt: T, now: T, nth: 1, inMeeting: false }
  assert.equal(processGoneProps({ ...ok, reason: 'clean-exit' }), null)
  assert.equal(processGoneProps({ ...ok, reason: 'killed' }), null, 'stopped on purpose in normal use')
  assert.equal(processGoneProps({ ...ok, quitting: true }), null)
  assert.equal(processGoneProps({ ...ok, nth: PROCESS_GONE_PER_RUN + 1 }), null)
  assert.equal(processGoneProps({ ...ok, nth: 0 }), null)
  assert.equal(processGoneProps({ ...ok, kind: 'utility' }), null)
  assert.equal(processGoneProps({ ...ok, reason: undefined }), null)
  assert.notEqual(processGoneProps({ ...ok, nth: PROCESS_GONE_PER_RUN }), null)
})
