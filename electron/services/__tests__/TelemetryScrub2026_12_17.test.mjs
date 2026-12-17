// scrubDiagnosticText and errorFields (electron/services/telemetry/scrubCore.mjs).
//
// The first part is natively-api tests/scrubDiagnostic.test.mjs at commit
// 70fb98b, copied verbatim with only the import changed: the app scrubs error
// text with the server's exact rules, so the same inputs must give the same
// outputs. Then: the Gumroad key shape from the server's desktopTelemetry test
// (final review I2), a parity run against the server's own function when
// NATIVELY_API_DIR points at a natively-api checkout, and errorFields on the
// stack frames a packaged and a dev build really produce, on macOS and Windows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { scrubDiagnosticText, errorFields } from '../telemetry/scrubCore.mjs'

// ── natively-api tests/scrubDiagnostic.test.mjs @ 70fb98b (verbatim from here) ──
test('identifying text is scrubbed from an error message', () => {
  const s = scrubDiagnosticText('ENOENT C:\\Users\\Zoë Müller\\AppData\\x.json \\\\srv\\share\\a.txt /Users/jo/Library/y.db from 10.0.0.12 and fe80::1ff:fe23:4567:890a for jo@example.com at https://api.x.com/v1?key=abc&user=jo')
  for (const bad of ['Zoë', 'Müller', 'srv', '/Users/jo', '10.0.0.12', 'fe80::', 'jo@example.com', 'user=jo', 'abc']) assert.ok(!s.includes(bad), bad)
  assert.ok(s.length <= 301)
  assert.equal(s, 'ENOENT [path].json [path].txt [path].db from [ip] and [ip] for [REDACTED] at https://api.x.com/v1?[query]')
})

// [input, exact output]
const SCRUBBED = [
  // Windows: a folder name with spaces and non-ASCII letters, quoted by Node.
  ["open 'C:\\Users\\Zoë Müller\\AppData\\Roaming\\Natively\\settings.json'", "open '[path].json'"],
  // JSON-escaped text doubles every backslash.
  ['"C:\\\\Users\\\\jo\\\\AppData\\\\x.json"', '"[path].json"'],
  // Forward slashes after a drive.
  ['C:/Users/Zoë Müller/Documents/notes.txt failed', '[path].txt failed'],
  ['C:\\Program Files (x86)\\Natively\\natively.exe crashed', '[path].exe crashed'],
  ["C:\\Users\\O'Brien\\x.json", '[path].json'],
  // A stack frame keeps its line and column.
  ['at load (C:\\Users\\jo\\app\\main.js:12:5)', 'at load ([path].js:12:5)'],
  ['at load (/Users/jo/app/main.js:12:5)', 'at load ([path].js:12:5)'],
  // The folder that names the user keeps no "extension": ".smith" is the name.
  ["scandir 'C:\\Users\\john.smith'", "scandir '[path]'"],
  ['/home/jo.smith', '[path]'],
  ['\\\\srv.corp.local\\jo.smith', '[path]'],
  ['\\\\srv.corp.local', '[path]'],
  // Quoted, the last segment may hold spaces too: up to the closing quote.
  ["scandir 'C:\\Users\\Zoë Müller'", "scandir '[path]'"],
  ["mkdir 'C:\\Users\\Zoë Müller'.", "mkdir '[path]'."],
  ['stat "/Users/jo/My Files/a b.txt" failed', 'stat "[path].txt" failed'],
  ["rename 'C:\\a b\\x.tmp' -> 'C:\\a b\\y.json'", "rename '[path].tmp' -> '[path].json'"],
  ["open 'C:\\Users\\O'Brien\\x.json'", "open '[path].json'"],
  // macOS home paths, folders with spaces, as file URLs.
  ['/Users/jo/Library/Application Support/natively/x.db', '[path].db'],
  ['file:///Users/jo/x.db', 'file://[path].db'],
  ['see /home/jo/.config/natively/log.txt.', 'see [path].txt.'],
  // Query strings, any scheme, and relative URLs.
  ['wss://host/v1/stt?token=x&user=jo', 'wss://host/v1/stt?[query]'],
  ['https://x.com/a?jo', 'https://x.com/a?[query]'],
  ['GET /v1/chat?user=jo&x=1 failed', 'GET /v1/chat?[query] failed'],
  // A user name in a URL.
  ['postgres://jo:secret@db.example.com:5432/x', 'postgres://[user]@db.example.com:5432/x'],
  // Emails that the ASCII sweep would only half catch.
  ['for zoë.m@example.com', 'for [email]'],
  ['user jo%40example.com', 'user [email]'],
  // Addresses.
  ['from 10.0.0.12.', 'from [ip].'],
  ['connect ECONNREFUSED 10.0.0.12:443', 'connect ECONNREFUSED [ip]:443'],
  ['[fe80::1]:443', '[[ip]]:443'],
  ['listen ::1', 'listen [ip]'],
  ['address:fe80::1%en0', 'address:[ip]'],
  // A label that ends in a hex letter or digit before the colon.
  ['source:fe80::1', 'source:[ip]'],
  ['remote:fe80::1 closed', 'remote:[ip] closed'],
  ['ipv6:2001:db8::1', 'ipv6:[ip]'],
  ['2001:0db8:85a3:0000:0000:8a2e:0370:7334 refused', '[ip] refused'],
]

test('paths, addresses, emails and query strings: each shape', () => {
  for (const [input, want] of SCRUBBED) assert.equal(scrubDiagnosticText(input), want, input)
})

test('an IPv4-mapped IPv6 address leaves no part of the IPv4 address', () => {
  const s = scrubDiagnosticText('peer ::ffff:10.0.0.12 closed')
  assert.ok(!s.includes('10.0.0.12') && !s.includes('0.0.12'), s)
})

// Text that must come out exactly as it went in.
const UNCHANGED = [
  '3f1c2a9e-1111-4222-8333-444455556666',
  'a1b2c3d4e5f60718',
  '5f3c9a1b2d4e6f708192a3b4',
  'app 3.3.1 on Electron 33.2.1',
  'Chrome/120.0.6099.109 Windows 10.0.22631 Darwin 24.1.0 v1.2.3.4',
  'at 12:30:45 and 10:30',
  '2026-12-17T10:30:00.000Z',
  'std::bad_alloc in core::fmt',
  'net::ERR_CONNECTION_REFUSED',
  'cert 0a:1b:2c:3d:4e:5f:60:71:82:93:a4:b5:c6:d7:e8:f9:0a:1b:2c:3d',
  'SHA256:ab:cd:ef:01:23:45:67:89:ab:cd',
  'Failed to open the Users folder at home; retry?',
  'C: drive is full',
  'ratio 3:2',
  'https://api.natively.software/v1/chat',
  'POST /v1/stt/relays answered 503',
  'ENOENT: no such file or directory',
  '/tmp/natively/x.json',
  'https://app.example.com/home/feed',
]

test('ids, versions, times and ordinary words survive', () => {
  for (const s of UNCHANGED) assert.equal(scrubDiagnosticText(s), s, s)
})

test('cut last: an email across the cut is still removed whole', () => {
  const s = scrubDiagnosticText(`${'x '.repeat(145)}jo@example.com and more`)
  assert.ok(!s.includes('jo@') && !s.includes('example'), s)
  assert.ok(s.length <= 301)
  const long = scrubDiagnosticText('word '.repeat(100))
  assert.equal(long.length, 301)
  assert.ok(long.endsWith('…'))
  assert.equal(scrubDiagnosticText('abc', 2), 'ab…')
})

test('not a string: empty or the string form, never a throw', () => {
  assert.equal(scrubDiagnosticText(undefined), '')
  assert.equal(scrubDiagnosticText(null), '')
  assert.equal(scrubDiagnosticText(42), '42')
})

test('a huge string costs little: the input is bounded before the sweep', () => {
  const t = Date.now()
  for (const s of ['a'.repeat(250_000), 'a.'.repeat(125_000), `C:\\${'a '.repeat(100_000)}`, `${'a://'.repeat(50_000)}`]) {
    assert.ok(scrubDiagnosticText(s).length <= 301)
  }
  assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`)
})

// ── Review fixes (2026-12-17) ──

// [input, exact output]; String.raw, so a backslash here is one backslash in the text.
const REVIEW_SCRUBBED = [
  // 1. The last segment of an unquoted path may hold spaces when it ends in an
  //    extension; the shortest such run wins.
  [String.raw`Failed to parse C:\Users\ann\Downloads\Ann Lee Resume.pdf`, 'Failed to parse [path].pdf'],
  ['pdf parse error /Users/ann/Downloads/Ann Lee Resume.pdf', 'pdf parse error [path].pdf'],
  [String.raw`java.io.FileNotFoundException: C:\Users\Ann Lee\Documents\Ann Lee CV.pdf (The system cannot find the file specified)`, 'java.io.FileNotFoundException: [path].pdf (The system cannot find the file specified)'],
  [String.raw`C:\Users\Ann\Documents\Résumé Final.docx`, '[path].docx'],
  [String.raw`open C:\Users\ann\Downloads\Ann Lee Resume.pdf, retrying`, 'open [path].pdf, retrying'],
  [String.raw`C:\logs\a.txt failed to open b.txt`, '[path].txt failed to open b.txt'],
  // An "extension" of digits only does not pull words in: a version or an address follows.
  [String.raw`C:\Users\ann\data\v1 at 3.3.1`, '[path] at 3.3.1'],
  [String.raw`C:\x\log from 10.0.0.12 and more`, '[path] from [ip] and more'],
  // 1b. The user's own folder may hold spaces and runs to the next separator,
  //     ; , ( ) ] } " ' or the end: a few words too many beat a surname.
  [String.raw`cwd=C:\Users\Ann Lee; retry`, 'cwd=[path]; retry'],
  [String.raw`C:\Users\Ann Lee`, '[path]'],
  [String.raw`C:\Users\Ann Lee (Access is denied)`, '[path] (Access is denied)'],
  ['C:/Users/Ann Lee, then', '[path], then'],
  ['home is /Users/Ann Lee', 'home is [path]'],
  ['HOME=/home/Ann Lee) unset', 'HOME=[path]) unset'],
  [String.raw`c:\users\Ann Lee\x.json`, '[path].json'],
  // 2. Win32 namespace prefixes.
  [String.raw`\\?\UNC\srv\share\bob\f.txt`, '[path].txt'],
  [String.raw`\\.\C:\Users\bob\x.txt`, '[path].txt'],
  [String.raw`\\?\C:\Users\bob\x.txt`, '[path].txt'],
  [String.raw`\\?\UNC\srv\bob.smith`, '[path]'],
  // A JSON-escaped UNC path.
  [String.raw`at "\\\\srv\\share\\a.txt"`, 'at "[path].txt"'],
]

test('review: last segments with spaces, user folders and namespace prefixes', () => {
  for (const [input, want] of REVIEW_SCRUBBED) assert.equal(scrubDiagnosticText(input), want, input)
})

test('review: an escaped newline in doubly encoded JSON is not a UNC path', () => {
  for (const s of [
    String.raw`{"error":"{\"error\":{\"message\":\"The model failed.\\nPlease retry later.\\nRequest id abc123 for this call\"}}"}`,
    String.raw`upstream said: "{\"message\":\"Line one is fine\\nnext line has words in it\"}"`,
    String.raw`first\\nsecond\\nthird`,
    String.raw`a \\n b`,
  ]) assert.equal(scrubDiagnosticText(s, 1000), s, s)
})

test('review: 10,000 characters of spaces and letters after C:\\Users\\ and after \\\\ stay linear', () => {
  const inputs = [
    String.raw`C:\Users\ ` + 'a '.repeat(5000),
    String.raw`C:\Users\a\ ` + 'ab cd.'.repeat(1667),
    String.raw`C:\x\ ` + 'a b.'.repeat(2500),
    String.raw`\\ ` + 'ab '.repeat(3333),
    String.raw`\\srv\ ` + 'a '.repeat(5000),
    '/Users/' + 'a '.repeat(5000),
    'C:/Users/a/' + 'b c'.repeat(3333),
  ].map((s) => s.replace('\\ ', '\\'))
  for (const s of inputs) {
    const t = performance.now()
    scrubDiagnosticText(s, Infinity)
    const ms = performance.now() - t
    assert.ok(ms < 200, `${s.slice(0, 12)}…: ${ms.toFixed(1)} ms`)
  }
})

// ── Final review (2026-12-17): no part of a name survives a path ──
//
// Ruling (6b, still binding): over-scrub is acceptable, a leak is not. After
// the last separator, words that start with an uppercase or non-ASCII letter
// are taken as part of the name; a segment that ends in an extension takes its
// words up to the extension (at most 16 words); /Volumes/<name>/ is a home
// folder like /Users and /home.

// [input, exact output]
const FINAL_SCRUBBED = [
  // The reviewer's probes, each with its exact output.
  [String.raw`D:\Clients\Ann Lee`, '[path]'],
  [String.raw`C:\Users\Public\Documents\Ann Lee notes`, '[path] notes'],
  [String.raw`C:\Users\ann\Downloads\my notes from the call with ann and bob.txt`, '[path].txt'],
  [String.raw`C:\Users\ann\Downloads\Ann Lee Final Signed Offer Letter From Acme Corp.pdf`, '[path].pdf'],
  ['/Volumes/John Smith SSD/Clients/notes.txt', '[path].txt'],
  // More of the same shapes.
  [String.raw`EPERM D:\Clients\Ann Lee, retrying`, 'EPERM [path], retrying'],
  [String.raw`D:\Clients\Ann Lee (Access is denied)`, '[path] (Access is denied)'],
  ['C:/Clients/Ann Lee', '[path]'],
  [String.raw`\\srv\share\Ann Lee`, '[path]'],
  ['/home/ann/Ann Lee', '[path]'],
  [String.raw`D:\Kunden\Zoë Müller`, '[path]'],
  [String.raw`C:\Daten\王 小明`, '[path]'],
  [String.raw`C:\x\one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.txt done`, '[path].txt done'],
  ['/Volumes/John Smith SSD', '[path]'],
  ['open /Volumes/John Smith SSD/Clients, retrying', 'open [path], retrying'],
  ['/Volumes/john.smith', '[path]'],
  ['file:///Volumes/Ann Lee/x.db', 'file://[path].db'],
  ["stat '/Volumes/John Smith SSD/a b.txt' failed", "stat '[path].txt' failed"],
  // Kept: the shortest run that ends in an extension, and what follows it.
  [String.raw`C:\logs\a.txt failed to open b.txt`, '[path].txt failed to open b.txt'],
  [String.raw`open C:\Users\ann\Downloads\Ann Lee Resume.pdf, retrying in 5s`, 'open [path].pdf, retrying in 5s'],
  [String.raw`java.io.FileNotFoundException: C:\Users\Ann Lee\Documents\Ann Lee CV.pdf (The system cannot find the file specified)`, 'java.io.FileNotFoundException: [path].pdf (The system cannot find the file specified)'],
  [String.raw`C:\x\log from 10.0.0.12 and more`, '[path] from [ip] and more'],
  [String.raw`C:\Users\ann\data\v1 at 3.3.1`, '[path] at 3.3.1'],
]

test('final review: no word of a name after the last separator, /Volumes like /Users', () => {
  for (const [input, want] of FINAL_SCRUBBED) assert.equal(scrubDiagnosticText(input), want, input)
})

test('final review: name runs, 16-word file names and /Volumes stay linear (10k and 100k characters)', () => {
  const shapes = [
    (n) => String.raw`D:\Clients\ ` + 'Ab '.repeat(n / 3),
    (n) => String.raw`D:\Clients\ ` + 'Zö '.repeat(n / 3),
    (n) => String.raw`C:\x\ ` + 'ab cd ef gh ij kl mn op qr st uv wx yz ab cd ef gh.'.repeat(n / 52),
    (n) => String.raw`C:\x\ ` + 'a '.repeat(n / 2),
    (n) => '/Volumes/' + 'John Smith '.repeat(n / 11),
    (n) => '/Volumes/a/' + 'Ab '.repeat(n / 3),
    (n) => String.raw`\\srv\share\ ` + 'Ab '.repeat(n / 3),
    (n) => 'C:/x/' + 'Ab '.repeat(n / 3),
  ].map((f) => (n) => f(n).replace('\\ ', '\\'))
  for (const shape of shapes) {
    const time = (n) => { const s = shape(n); const t = performance.now(); scrubDiagnosticText(s, Infinity); return performance.now() - t }
    const small = time(10_000)
    const big = time(100_000)
    assert.ok(small < 200, `${shape(30).slice(0, 14)}… 10k: ${small.toFixed(1)} ms`)
    assert.ok(big < 2000, `${shape(30).slice(0, 14)}… 100k: ${big.toFixed(1)} ms`)
  }
})
// ── end of the server's test file ──

// ── The Gumroad licence shape (server tests/desktopTelemetry.test.mjs, I2) ──
const GUMROAD_KEY = 'A1B2C3D4-E5F6A7B8-C9D0E1F2-A3B4C5D6' // 8-8-8-8 hex, 35 characters

test('a Gumroad-shaped key inside error text is redacted; a uuid is not a licence key', () => {
  for (const msg of [`licence ${GUMROAD_KEY} rejected`, `verify failed for ${GUMROAD_KEY.toLowerCase()}.`, `key=${GUMROAD_KEY}`]) {
    const s = scrubDiagnosticText(msg)
    assert.ok(!s.toUpperCase().includes(GUMROAD_KEY), msg)
    assert.ok(s.includes('[REDACTED]'), msg)
  }
  assert.equal(scrubDiagnosticText('request 3f1c2a9e-1111-4222-8333-444455556666 failed'), 'request 3f1c2a9e-1111-4222-8333-444455556666 failed')
})

test('an ASCII email is [REDACTED] (the server\'s key sweep takes it first), a non-ASCII one [email]', () => {
  assert.equal(scrubDiagnosticText('for jo@example.com'), 'for [REDACTED]')
  assert.equal(scrubDiagnosticText('for zoë.m@example.com'), 'for [email]')
})

// ── Parity with the server's function, when a natively-api checkout is given ──
const apiDir = process.env.NATIVELY_API_DIR ? path.resolve(process.env.NATIVELY_API_DIR) : ''
const serverLib = apiDir ? path.join(apiDir, 'lib', 'serverErrorReport.js') : ''
const haveServer = Boolean(serverLib && fs.existsSync(serverLib))

test('every vector gives the same output as the server\'s scrubDiagnosticText', { skip: haveServer ? false : 'set NATIVELY_API_DIR to a natively-api checkout' }, async () => {
  const server = await import(pathToFileURL(serverLib).href)
  const inputs = [
    'ENOENT C:\\Users\\Zoë Müller\\AppData\\x.json \\\\srv\\share\\a.txt /Users/jo/Library/y.db from 10.0.0.12 and fe80::1ff:fe23:4567:890a for jo@example.com at https://api.x.com/v1?key=abc&user=jo',
    ...SCRUBBED.map(([i]) => i), ...REVIEW_SCRUBBED.map(([i]) => i), ...FINAL_SCRUBBED.map(([i]) => i), ...UNCHANGED,
    `licence ${GUMROAD_KEY} rejected`, `${'x '.repeat(145)}jo@example.com and more`, 'word '.repeat(100), 'peer ::ffff:10.0.0.12 closed',
  ]
  for (const s of inputs) {
    assert.equal(scrubDiagnosticText(s), server.scrubDiagnosticText(s), s)
    assert.equal(scrubDiagnosticText(s, 40), server.scrubDiagnosticText(s, 40), `${s} (max 40)`)
  }
})

// ── errorFields ──
const withStack = (name, message, stack, extra = {}) => Object.assign(Object.assign(new Error(message), { name }), { stack: `${name}: ${message}\n${stack}` }, extra)

test('error_where is a file and line, never a path (macOS dev frame)', () => {
  const err = withStack('TypeError', 'x is undefined', [
    '    at Object.next (node:internal/streams/x:1:1)',
    '    at LLMHelper.streamChat (/Users/evin/natively-cluely-ai-assistant/electron/LLMHelper.ts:123:9)',
    '    at main (/Users/evin/natively-cluely-ai-assistant/electron/main.ts:44:2)',
  ].join('\n'))
  const f = errorFields(err)
  assert.equal(f.error_where, 'LLMHelper.ts:123')
  assert.equal(f.error_type, 'TypeError')
  assert.equal(f.error_message, 'x is undefined')
})

test('error_where on Windows, in a packaged app.asar and in other shapes: File.ts:line or bundle.js:line', () => {
  const cases = [
    // Windows dev checkout, a user folder with spaces and non-ASCII letters.
    ['    at LLMHelper.streamChat (C:\\Users\\Zoë Müller\\natively\\electron\\LLMHelper.ts:123:9)', 'LLMHelper.ts:123'],
    // Packaged macOS: no source maps ship, the frame is the bundle file.
    ['    at Object.<anonymous> (/Applications/Natively.app/Contents/Resources/app.asar/dist-electron/electron/main.js:4567:12)', 'main.js:4567'],
    // Packaged Windows, per-user install and machine-wide install.
    ['    at a (C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\natively\\resources\\app.asar\\dist-electron\\electron\\main.js:99:1)', 'main.js:99'],
    ['    at a (C:\\Program Files (x86)\\Natively\\resources\\app.asar\\dist-electron\\electron\\main.js:12:3)', 'main.js:12'],
    // An unpacked worker next to the asar.
    ['    at w (C:\\Program Files\\Natively\\resources\\app.asar.unpacked\\dist-electron\\electron\\audio\\whisperWorker.js:8:1)', 'whisperWorker.js:8'],
    // A frame with no function name, and a file:// frame (renderer, ESM).
    ['    at /Users/jo/dev/natively/premium/electron/autoAnswer/SimpleAutoAnswer.ts:77:5', 'SimpleAutoAnswer.ts:77'],
    ['    at load (file:///Applications/Natively.app/Contents/Resources/app.asar/dist/assets/index-abc123.js:1:2345)', 'index-abc123.js:1'],
    // Vite dev server (renderer): a URL with a query.
    ['    at Overlay (http://localhost:5180/src/components/Overlay.tsx?t=1712:45:6)', 'Overlay.tsx:45'],
  ]
  for (const [frame, want] of cases) {
    const f = errorFields(withStack('Error', 'boom', `    at node:internal/process/task_queues:95:5\n${frame}`))
    assert.equal(f.error_where, want, frame)
    assert.ok(!/[\\/]/.test(f.error_where), `${want}: no separator`)
  }
})

test('frames outside our code are skipped: node internals, Electron internals, node_modules (also inside app.asar)', () => {
  const stack = [
    '    at node:electron/js2c/browser_init:2:94251',
    '    at Socket.emit (node:events:517:28)',
    '    at f (/Applications/Natively.app/Contents/Resources/app.asar/node_modules/ws/lib/websocket.js:1:2)',
    '    at g (C:\\Users\\jo\\natively\\node_modules\\electron\\dist\\resources\\default_app.asar\\main.js:3:4)',
    '    at h (electron/js2c/browser_init.js:161:1)',
    '    at Promise.all (index 0)',
  ].join('\n')
  assert.equal(errorFields(withStack('Error', 'x', stack)).error_where, undefined)
  const ours = `${stack}\n    at k (/Users/jo/natively/electron/services/CredentialsManager.ts:900:3)`
  assert.equal(errorFields(withStack('Error', 'x', ours)).error_where, 'CredentialsManager.ts:900')
})

test('error_where never reads a line of the message: only frames, and only script files', () => {
  const real = (message) => new Error(message) // V8 writes the stack: "Error: <message>\n    at …"
  for (const message of [
    'parse failed\nat C:\\Users\\ann\\src\\Ann Lee Resume.pdf:3',
    'x\nat the meeting (notes/electron/secret plan:4)',
    // A message line that looks exactly like one of our frames.
    'x\n    at Ann.Lee (/Users/ann/src/AnnLee.ts:3:1)',
    'x\r\n    at C:\\Users\\ann\\electron\\AnnLee.js:3:1\r\n',
  ]) {
    const where = errorFields(real(message)).error_where
    // The first real frame is this test file (under electron/), never the message's line.
    assert.match(where ?? '', /^TelemetryScrub2026_12_17\.test\.mjs:\d+$/, JSON.stringify(message))
    // No frames at all: nothing to report.
    assert.equal(errorFields({ name: 'Error', message, stack: `Error: ${message}` }).error_where, undefined, JSON.stringify(message))
  }
  // The message was changed after the stack was written, so it cannot be found in it.
  for (const line of ['at C:\\Users\\ann\\src\\Ann Lee Resume.pdf:3', 'at the meeting (notes/electron/secret plan:4)', '    at Ann (/Users/ann/src/AnnLee.ts:3:1)\nand more']) {
    const err = { name: 'Error', message: 'changed later', stack: `Error: first\n${line}\n    at run (/Users/jo/natively/electron/LLMHelper.ts:9:1)` }
    assert.equal(errorFields(err).error_where, 'LLMHelper.ts:9', line)
  }
  // Text a library puts after the frames (a cause, with its own message) is not read either.
  const appended = `    at f (node:fs:1:1)\nCaused by: Error: y\n    at Ann (/Users/ann/src/AnnLee.ts:3:1)`
  assert.equal(errorFields(withStack('Error', 'x', appended)).error_where, undefined)
  // A frame in our folders whose file is not a script is skipped, not reported.
  assert.equal(errorFields(withStack('Error', 'x', '    at a (/Users/ann/src/Ann Lee Resume.pdf:3:1)\n    at b (/Users/ann/src/Ann Lee.ts:3:1)')).error_where, undefined)
})

test('error_where after a multi-line message: the first frame that is ours, on Windows and on macOS', () => {
  const message = 'bad reply\nat C:\\Users\\ann\\src\\Ann Lee Resume.pdf:3\nat the meeting (notes/electron/secret plan:4)'
  const win = withStack('Error', message, [
    '    at a (C:\\Program Files (x86)\\Natively\\resources\\app.asar\\dist-electron\\electron\\main.js:12:3)',
    '    at b (C:\\Users\\Zoë Müller\\natively\\electron\\LLMHelper.ts:123:9)',
  ].join('\n'))
  assert.equal(errorFields(win).error_where, 'main.js:12')
  const mac = withStack('Error', message, [
    '    at async LLMHelper.streamChat (/Users/jo/natively/electron/LLMHelper.ts:123:9)',
    '    at b (/Applications/Natively.app/Contents/Resources/app.asar/dist-electron/electron/main.js:4567:12)',
  ].join('\n'))
  assert.equal(errorFields(mac).error_where, 'LLMHelper.ts:123')
  // A message of more lines than any stack has does not hide the frames.
  assert.equal(errorFields(withStack('Error', 'line\n'.repeat(500), '    at b (/Users/jo/natively/electron/main.ts:7:1)')).error_where, 'main.ts:7')
})

test('errorFields: code, provider status and code, scrubbed message; never throws on odd input', () => {
  const err = withStack('Error', 'connect ECONNREFUSED 10.0.0.12:443 for jo@example.com', '    at x (/Users/jo/natively/electron/main.ts:1:1)', { code: 'ECONNREFUSED' })
  const f = errorFields(err, { provider: 'openai', httpStatus: 503, providerCode: 'server_error' })
  assert.equal(f.error_code, 'ECONNREFUSED')
  assert.equal(f.http_status, 503)
  assert.equal(f.provider_code, 'server_error')
  assert.equal(f.error_message, 'connect ECONNREFUSED [ip]:443 for [REDACTED]')
  // A provider error that carries its own code and status (OpenAI and Gemini SDK shapes).
  const sdk = Object.assign(new Error('quota'), { status: 429, error: { code: 'insufficient_quota' } })
  const g = errorFields(sdk, { provider: 'openai' })
  assert.equal(g.http_status, 429)
  assert.equal(g.provider_code, 'insufficient_quota')
  // Not an Error.
  assert.deepEqual(errorFields('plain text with /Users/jo/x.txt'), { error_type: 'string', error_message: 'plain text with [path].txt' })
  assert.deepEqual(errorFields(undefined), { error_type: 'undefined', error_message: '' })
  assert.deepEqual(errorFields(null), { error_type: 'null', error_message: '' })
  // A code that is not code-shaped, a status outside HTTP, a message of 2,000 characters (cut to 300 with the mark).
  const odd = Object.assign(new Error('word '.repeat(400)), { code: 'has spaces and a /Users/jo path', status: 9999 })
  const o = errorFields(odd)
  assert.equal(o.error_code, undefined)
  assert.equal(o.http_status, undefined)
  assert.equal(o.error_message.length, 300)
  // A getter that throws, a stack that is not a string.
  const hostile = { get message() { throw new Error('no') }, stack: 42, name: 'Weird Name!' }
  assert.doesNotThrow(() => errorFields(hostile))
  assert.equal(errorFields(hostile).error_type, 'WeirdName')
})

// ── what the user typed to name their own AIs (AR12) ──
test('errorFields: the names the user typed for their own AIs are left out, and the rest stays readable', () => {
  const said = (message, typed, opts = {}) => errorFields(new Error(message), { typed, ...opts }).error_message
  const ACME = ['Acme (staging)']
  for (const [message, typed, expected] of [
    ['Custom (Acme (staging)) failed repeatedly (503 unavailable); not calling it again for 9s', ACME, 'Custom failed repeatedly (503 unavailable); not calling it again for 9s'],
    ['Custom (Acme (staging)) (parallel retry): this turn (attempt 1/3)', ACME, 'Custom (parallel retry): this turn (attempt 1/3)'],
    ['cURL Provider (Acme (staging)): timeout | Custom Provider (Acme (staging)): 500', ACME, 'cURL Provider: timeout | Custom Provider: 500'],
    ['<b>ACME  (Staging)</b> is down, not acme (staging)!', ACME, '<b>Custom</b> is down, not Custom!'],
    // One name inside another, and the characters a pattern reads as its own.
    ['Custom (Acme) and Custom (Acme (staging)): Acme, Acme (staging)', ['Acme', 'Acme (staging)'], 'Custom and Custom: Custom, Custom'],
    ['Custom (a+b|c$1 [x]) says a+b|c$1 [x]', ['a+b|c$1 [x]'], 'Custom says Custom'],
    ['Müller GmbH: 管理网关失败', ['Müller GmbH', '管理网关'], 'Custom: Custom失败'],
    // Also where it is written together with another word.
    ['AcmeCloud at llm.acme.example, acme_prod, northwindcorp', ['Acme', 'Northwind'], 'CustomCloud at llm.Custom.example, Custom_prod, Customcorp'],
    // Short or common names: never out of the middle of a word.
    ['The latest test failed', ['test'], 'The latest Custom failed'],
    ['Custom (AI) failed: No AI provider is available', ['AI'], 'Custom failed: No AI provider is available'],
    ['Custom (x) failed at x in text', ['x'], 'Custom failed at x in text'],
    ['Custom () failed', ['', '   ', null, undefined, 7], 'Custom () failed'],
    ['Rate limit reached (parallel retry)', ACME, 'Rate limit reached (parallel retry)'],
  ]) assert.equal(said(message, typed), expected, message)
  for (const typed of [undefined, null, 'Acme', {}, []]) assert.equal(said('Acme says no', typed), 'Acme says no')
})

test('errorFields: a typed name never keeps a key, a path or an address from being scrubbed', () => {
  const said = (message, typed) => errorFields(new Error(message), { typed }).error_message
  for (const [message, typed] of [
    ['open /Users/zoe/notes.pdf', ['Users']],
    ['GET ?key=abcdef123456 failed', ['key']],
    ['Authorization: Bearer abcdefgh12345678', ['Bearer']],
    ['bad key sk-abcdefgh12345678XYZ', ['sk-abc']],
    ['cannot reach https://jo:secretpw@gw.example/v1?user=zoe', ['secretpw@gw.example']],
  ]) assert.doesNotMatch(said(message, typed), /zoe|abcdef|12345678|secretpw/, message)
  // The scrubber takes words that follow a path: no piece of the name is left behind.
  assert.doesNotMatch(said('cwd /home/jo Acme (staging) failed', ['Acme (staging)']), /acme|staging/i)
  assert.doesNotMatch(said('D:\\Clients\\gw Acme (staging) failed', ['Acme (staging)']), /acme|staging/i)
  // Nor at the 300 characters where the message is cut.
  for (let n = 270; n < 310; n++) {
    const m = said(`${'x '.repeat(n / 2)}Acme (staging) ${'y '.repeat(900)}`, ['Acme (staging)'])
    assert.doesNotMatch(m, /acme|staging/i)
    assert.ok(m.length <= 300)
  }
})

test('errorFields: a typed name in the AI\'s own code, and one that is the name of the AI the event is about', () => {
  const f = errorFields(Object.assign(new Error('no'), { code: 'acme_down', error: { code: 'model.acme.gone' } }), { provider: 'custom', typed: ['Acme'] })
  assert.deepEqual([f.error_code, f.provider_code], ['Custom_down', 'model.Custom.gone'])
  const found = errorFields(Object.assign(new Error('no'), { code: 'ENOTFOUND' }), { provider: 'openai', typed: ['Found'] })
  assert.equal(found.error_code, 'ENOTFOUND')
  const own = errorFields(new Error('OpenAI: gpt-5.5 is busy. Custom (OpenAI) too'), { provider: 'openai', typed: ['OpenAI', 'gpt-5.5'], known: ['openai', 'gpt-5.5'] })
  assert.equal(own.error_message, 'OpenAI: gpt-5.5 is busy. Custom too')
})
