// Error text, scrubbed before it leaves the machine (2026-12-17, plan C2).
//
// The one free-text field a diagnostic event may carry is `error_message`: an
// error's own message, so an agent reading a customer's timeline can see WHAT
// failed. A provider or file-system error on a user's machine also quotes WHO
// and WHERE: C:\Users\Zoë Müller\..., /Users/jo/..., an email, an address, a
// URL with its query, a key. scrubDiagnosticText removes those and cuts the
// text to 300 characters. The server scrubs the same text again on arrival.
//
// MIRROR, NOT A COPY TO EDIT: the block between the two "server rules" lines
// below is natively-api lib/serverErrorReport.js (KEYISH, boundForScrub,
// scrubMessage, the path/address/email/query patterns and scrubDiagnosticText)
// as it stands at natively-api commit 70fb98b (the file last changed in
// cfbec8f), copied line for line. The app must not import the natively-api
// checkout at runtime, so the rules live here too; the test file runs the
// server's own test vectors against this copy, and against the server's
// function when NATIVELY_API_DIR points at a checkout. Change both together.
//
// errorFields (below the mirror) is app-only: it turns a thrown value into the
// event fields every error event carries.
//
// Pure: no electron, no fs, no platform branch. Windows and macOS paths are
// both handled by the same patterns, whatever machine runs this.

// ── server rules: natively-api lib/serverErrorReport.js @ 70fb98b ────────────
const KEYISH = [
  /natively_sk_[A-Za-z0-9._-]+/g,
  /Bearer\s+[A-Za-z0-9._~+/=:-]{12,}/gi,
  /\b(sk|gsk|tvly|dg|xai)[-_][A-Za-z0-9_-]{16,}/g,
  /[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g,
  // A database error can quote a row's value: Key (email)=(someone@x.com).
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  // A Gumroad licence key (8-8-8-8 hex, 35 characters): too short and too
  // dashed for the unprefixed patterns below (final review I2).
  /\b[0-9A-F]{8}(?:-[0-9A-F]{8}){3}\b/gi,
  // Google API keys (Gemini REST puts them in the URL: ?key=AIza...).
  /AIza[0-9A-Za-z_-]{30,}/g,
  // Any key=, token=, secret= or signature= value in a query string or text.
  /\b(key|api_key|apikey|token|access_token|secret|signature|sig|password)=([^&\s"']+)/gi,
  // Unprefixed keys: long hex (Deepgram's 40-character keys) and long base64-ish runs.
  /\b[0-9a-f]{32,}\b/gi,
  /\b[A-Za-z0-9_-]{40,}\b/g,
]

/**
 * The text cut to what scrubbing `max` characters can need: room for every
 * replacement to shrink it and still fill `max`. A word cut in half at the
 * bound is dropped whole. KEYISH's email and JWT patterns are quadratic on a
 * long run of letters (200 KB took about a minute), so nothing is swept uncut.
 */
function boundForScrub(s, max) {
  const room = Number.isFinite(max) ? Math.max(0, max) * 3 + 64 : Infinity
  if (s.length <= room) return s
  let cut = s.slice(0, room)
  const ws = cut.search(/\s\S*$/)
  if (ws > 0) cut = cut.slice(0, ws)
  return cut
}

export function scrubMessage(text, max = 300) {
  // Bounded first (boundForScrub): the server's own error reporter passes
  // thrown messages and stack frames of any length.
  let s = boundForScrub(String(text ?? ''), max)
  for (const re of KEYISH) {
    s = s.replace(re, (m, name) => (typeof name === 'string' && m.includes('=') ? `${name}=[REDACTED]` : '[REDACTED]'))
  }
  return s.length > max ? `${s.slice(0, max)}…` : s
}

// ── Error text from the desktop app (2026-12-17) ─────────────────────────────
//
// A provider or file-system error on a user's machine quotes where it happened:
// C:\Users\Zoë Müller\AppData\..., \\server\share\..., /Users/jo/Library/...,
// the address it could not reach, an email, a URL with its query string. On
// top of scrubMessage (keys, tokens, ASCII emails) these become [path] (keeping
// the file's extension: [path].json), [ip], [email] and ?[query], so the text
// says WHAT failed and not who or where. Ids (uuids, hex), versions (3.3.1),
// times (12:30:45) and ordinary words are left alone.
//
// Every pattern here is linear on any input: a string reaches this uncut from
// a 256 KB body. scrubMessage is not (a 200 KB run of letters takes about a
// minute in its email and JWT patterns), so the input is bounded first.

// A folder name may hold spaces (C:\Users\Zoë Müller\, Application Support/)
// but must END in a non-space and be followed by a separator. The last segment
// may hold spaces as a run of words that ends in a file extension, at most 16
// words, and the shortest such run wins: "…\Ann Lee Resume.pdf" is one file,
// "a.txt failed to open b.txt" stops at a.txt. Without an extension the last
// segment is one word plus every following word that starts with an uppercase
// or non-ASCII letter, which is how a name reads: "D:\Clients\Ann Lee notes"
// loses "Ann Lee" and keeps "notes". Over-scrubbing a capitalised word that
// was not a name is accepted; leaving a surname is not (controller ruling
// 2026-12-17). Never in a name: whitespace and : * ? " < > | (main.js:12:5
// keeps its line and column).
//
// The user's own folder (after Users\ or /Users/, /home/ or /Volumes/) is the
// exception: it may hold spaces and runs to the next separator, to ; , ( ) ] }
// " ' or to the end, so "cwd=C:\Users\Ann Lee; retry" loses the whole name
// and so does "/Volumes/John Smith SSD/". A few words too many after a home
// folder are scrubbed rather than a surname kept.
const WIN_CH = String.raw`[^\\\s:*?"<>|]`                  // after a backslash: may hold "/"
const FWD_CH = String.raw`[^/\\\s:*?"<>|]`                 // after a forward slash
// At most 16 words in a folder or file name: the bound keeps every pattern linear.
const words = (seg) => `${seg}(?: +${seg}){0,15}`
const ENDS = String.raw`(?=$|[\s'",;:.)\]}])`
// A following word that reads as part of a name: an uppercase or non-ASCII first letter.
const NAME_WORD = (ch) => String.raw`(?: +(?=[A-Z]|[^\x00-\x7f])${ch}+)*`
// Whole words first, as few as possible, then the word with the extension: the
// last word backtracks before another word is taken, so the shortest run wins.
// The extension holds a letter, so "…\v1 at 3.3.1" is not a file named "v1 at 3.3".
// A segment with an extension is complete: no name words are taken after it,
// so "[path].pdf (The system…" keeps its "(The".
const lastSeg = (ch) => String.raw`(?:(?:${ch}+ +){0,15}?${ch}*\.(?=[0-9]*[A-Za-z])[A-Za-z0-9]{1,8}${ENDS}|${ch}*${NAME_WORD(ch)})`
const REST_W = String.raw`(?:${words(`${WIN_CH}+`)}\\+)*${lastSeg(WIN_CH)}`
const REST_F = String.raw`(?:${words(`${FWD_CH}+`)}/+)*${lastSeg(FWD_CH)}`
// An apostrophe inside a name is kept (O'Brien); one before a space or the end closes it.
const USER_NAME = String.raw`(?:[^\\/\r\n;,()\]}"'*?<>|:]|'(?=[^\s'"\\/;,()\]}.:]))+`
const USERS = String.raw`(?:[Uu]sers|USERS)`
// A UNC host has no spaces and is followed by a backslash (\\srv\share), or is
// a dotted name on its own (\\srv.corp.local). It starts a word: "failed.\\nPlease"
// in doubly encoded JSON is an escaped newline, not a server.
const HOST = String.raw`[A-Za-z0-9][\w.$-]*`
const PATHS = [
  // C:\..., C:\\... (JSON-escaped), \\?\C:\..., \\.\C:\...
  new RegExp(String.raw`(?:\\\\[?.]\\)?\b[A-Za-z]:\\+(?:${USERS}\\+${USER_NAME}(?:[\\/]+${REST_W})?|${REST_W})`, 'g'),
  // \\server\share\..., \\\\server\\share (JSON-escaped), \\?\UNC\server\share\...
  new RegExp(String.raw`(?:(?<=^|[\s'"(\[{=,;:<>|])\\\\+(?=${HOST}\\|[A-Za-z0-9][\w$-]*(?:\.[\w$-]+)+${ENDS})|\\\\[?.]\\UNC\\(?=${HOST}\\))${REST_W}`, 'g'),
  // C:/...
  new RegExp(String.raw`\b[A-Za-z]:/+(?:${USERS}/+${USER_NAME}(?:[\\/]+${REST_F})?|${REST_F})`, 'g'),
  // /Users/... and /Volumes/... anywhere (also file:///Users/, /mnt/c/Users/);
  // /home/... unless it follows a host or word (https://app.example.com/home/feed
  // is a URL). A macOS volume is often named after its owner ("John Smith SSD").
  new RegExp(String.raw`(?:/Users|/Volumes|(?<![\w.-])/home)/+(?:${USER_NAME}(?:/+${REST_F})?)?`, 'g'),
]
const USER_FOLDER = /^(users|home|volumes|documents and settings)$/i
// A quoted path (Node quotes them: open 'C:\Users\Zoë Müller') may hold spaces in
// its last segment too: everything to the closing quote that ends the word,
// within 400 characters (a longer one is left to the patterns above).
const QUOTED_PATH = /(['"])((?:\b[A-Za-z]:[\\/]|\\\\|\/Users\/|\/Volumes\/|\/home\/)[^\r\n]{0,400}?)\1(?=$|[\s,;:.)\]}])/g

/** [path], plus the last segment's extension, unless that segment is the user's folder or a UNC server/share. */
function pathToken(match) {
  const trail = /[\s'",;.)\]}]+$/.exec(match)?.[0] ?? ''
  // A Win32 namespace prefix says nothing about the path: \\?\C:\… is C:\…,
  // \\?\UNC\srv\… is \\srv\….
  const core = match.slice(0, match.length - trail.length).replace(/^\\+[?.]\\(UNC\\)?/i, (p, unc) => (unc ? '\\\\' : ''))
  const segs = core.split(/[\\/]+/).filter(Boolean)
  const last = segs[segs.length - 1] || ''
  // A UNC server/share or a home folder is never a file: in C:\Users\john.smith
  // or \\srv\jo.smith the "extension" is part of a name.
  const minSegs = /^(?:\\\\|\/)/.test(core) ? 3 : 2
  const ext = segs.length >= minSegs && !USER_FOLDER.test(segs[segs.length - 2] || '') ? /\.([A-Za-z0-9]{1,8})$/.exec(last) : null
  return `[path]${ext ? `.${ext[1]}` : ''}${trail}`
}

// Any scheme (https, wss, file...): the query string, to the end of the URL.
// The "?" comes first, so the look back runs only where there is one.
const URL_QUERY = /\?(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*\?)[^\s#"'<>]*/gi
// A URL's user name (https://jo:secret@host): scrubMessage takes "secret@host"
// for an email and would leave "jo".
const URL_USER = /(?<=\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]+@/gi
// A relative URL's query (GET /v1/chat?user=jo): a "?" inside a word, then name=.
const BARE_QUERY = /(?<=\S)\?[\w.%[\]-]+=[^\s#"'<>]*/g
// Emails in any script, and URL-encoded (jo%40example.com). The lookbehind keeps
// it linear: a match can only start where a run of name characters starts.
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
// Four octets of 0-255, not part of a longer dotted run: 3.3.1, 10.0.22631,
// Chrome/120.0.6099.109 and v1.2.3.4 stay; "from 10.0.0.12." loses the address.
const IPV4 = new RegExp(`(?<![\\w.])${OCTET}(?:\\.${OCTET}){3}(?!\\.?\\d)`, 'g')
// Eight groups, or "::" with at least one group; an optional zone (%en0). Not
// after a word character, nor after a lone group and a colon (the middle of a
// longer colon-hex run such as a fingerprint), and not before a word
// character: 12:30:45, std::bad_alloc, core::fmt and net::ERR_X stay, while
// source:fe80::1 and ipv6:2001:db8::1 lose the address.
const H = '[0-9a-f]{1,4}'
const IPV6 = new RegExp(`(?<![\\w.]|(?<![a-z0-9])${H}:)(?:${H}(?::${H}){7}|${H}(?::${H}){0,6}::(?:${H}(?::${H}){0,6})?|::${H}(?::${H}){0,6})(?:%[\\w.-]+)?(?![\\w:]|\\.\\d)`, 'gi')
const NON_ASCII = /[^\x00-\x7f]/

/**
 * Error text from the desktop app, safe for Axiom, Sentry and PostHog: keys and
 * tokens (scrubMessage), then emails, paths, query strings and addresses.
 * Cut to `max` last, so nothing is half-matched at the cut.
 */
export function scrubDiagnosticText(text, max = 300) {
  // Bound the work (see above and boundForScrub).
  let s = boundForScrub(String(text ?? ''), max)
  // Before scrubMessage, which would take only the tail of each: a URL's user
  // name (jo:secret@host → jo:[REDACTED]) and an email with a non-ASCII letter
  // (zoë.m@x.com → zoë[REDACTED]). ASCII emails are left to scrubMessage,
  // which has always made them [REDACTED].
  s = s.replace(URL_USER, '[user]@')
  s = s.replace(EMAIL, (m) => (NON_ASCII.test(m) ? '[email]' : m))
  s = scrubMessage(s, Infinity)
  s = s.replace(URL_QUERY, '?[query]').replace(BARE_QUERY, '?[query]')
  s = s.replace(EMAIL, '[email]')
  s = s.replace(QUOTED_PATH, (m, q, path) => `${q}${pathToken(path)}${q}`)
  for (const re of PATHS) s = s.replace(re, pathToken)
  // IPv4 first: ::ffff:10.0.0.12 then keeps no part of the IPv4 address.
  s = s.replace(IPV4, '[ip]').replace(IPV6, '[ip]')
  return s.length > max ? `${s.slice(0, max)}…` : s
}
// ── end of server rules ──────────────────────────────────────────────────────

// ── App side: the fields every error event carries (plan C2) ─────────────────

/** error_message: scrubbed and at most this many characters, the cut mark included. */
export const ERROR_MESSAGE_MAX = 300

/** The one free-text field: scrubbed, then cut so the result (with "…") stays within ERROR_MESSAGE_MAX. */
export function scrubErrorMessage(text) {
  return scrubDiagnosticText(text, ERROR_MESSAGE_MAX - 1)
}

// ── What the user typed to name their own AIs (controller ruling AR12) ───────
//
// A saved endpoint's name, or the model a gateway of theirs is asked for, can be
// a company or a person. An error repeats it: the app's own display names do
// ("Custom (Acme (staging)) failed repeatedly"), and a gateway's answer can. The
// app knows the exact words, so those are taken out, never whatever happens to
// stand between brackets.

/** The app's labels for such an AI, as LLMHelper writes them: "Custom (<name>)". The label says it all without the name. */
const TYPED_LABEL = String.raw`\b(Custom(?: Provider)?|cURL Provider|LiteLLM|9Router|NVIDIA NIM)\s*\(\s*`
/** Shorter than this, a name is taken out of the labels only: "AI" or "x" is a word or a letter of any sentence. */
const TYPED_MIN = 3
/** From this length on it is also taken out of the middle of a longer word. */
const TYPED_ANYWHERE = 5

const cased = (c) => typeof c === 'string' && c.toLowerCase() !== c.toUpperCase()
/** Two neighbouring characters of one word ("la|test"). Not where a new one starts ("Acme|Cloud", "gpt|4", "acme|_prod"), nor in a script without capitals, which may set no spaces. */
const joined = (a, b) => (cased(a) && cased(b) && !(a === a.toLowerCase() && b === b.toUpperCase())) || (/^\d$/.test(a) && /^\d$/.test(b))

/**
 * How an event's texts are cleared of the names the user typed, or null when there are none.
 * `known`: what the event says anyway (its provider and model). A name that is the same word stays in the AI's own words.
 */
function typedNames(typed, known) {
  const names = [...new Set((Array.isArray(typed) ? typed : []).map((n) => (typeof n === 'string' ? n.trim() : '')).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
  if (!names.length) return null
  const anyOf = (list) => `(?:${list.map((n) => n.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|')})`
  const said = new Set((Array.isArray(known) ? known : []).filter((k) => typeof k === 'string').map((k) => k.toLowerCase()))
  const words = names.filter((n) => n.length >= TYPED_MIN && !said.has(n.toLowerCase()))
  const word = words.length ? new RegExp(anyOf(words), 'giu') : null
  const replaceWords = (s, anywhere) => s.replace(word, (m, at) => ((m.length >= anywhere || !(joined(s[at - 1], m[0]) || joined(m[m.length - 1], s[at + m.length]))) ? 'Custom' : m))
  // Several words on their own: before the scrubber, which takes capitalised words after a path and would leave the rest of the name.
  const phrases = words.filter((n) => /\s/.test(n))
  const phrase = phrases.length ? new RegExp(`(?<=^|[\\s"'\`([{<>,;:])${anyOf(phrases)}(?=$|[\\s"'\`)\\]}<>,;:.!?])`, 'giu') : null
  return {
    code: (code) => (word ? replaceWords(code, Infinity) : code),
    message: (text) => {
      let s = text.replace(new RegExp(`${TYPED_LABEL}${anyOf(names)}\\s*\\)`, 'giu'), '$1')
      if (!word || s.search(word) < 0) return s
      if (phrase) s = s.replace(phrase, 'Custom')
      // Scrubbed first: a name such as "key" or "Users" must not take away what a key or a path is known by.
      return replaceWords(scrubDiagnosticText(s, ERROR_MESSAGE_MAX * 3), TYPED_ANYWHERE)
    },
  }
}

const CODE_SHAPE = /^[A-Za-z0-9_.:-]{1,40}$/
const PROVIDER_CODE_SHAPE = /^[A-Za-z0-9_.:-]{1,60}$/

/** A property read that cannot throw (a getter on a hostile or exotic error). */
function prop(obj, key) {
  try { return obj == null ? undefined : obj[key] } catch { return undefined }
}

function httpStatusOf(v) {
  const n = typeof v === 'string' && /^\d{3}$/.test(v) ? Number(v) : v
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined
}

// Folders that hold our own code: the repo's sources in dev and tests, the
// bundles and the asar in a packaged app (no source maps ship, so a packaged
// frame names the bundle: …/app.asar/dist-electron/electron/main.js).
const OWN_SEGMENTS = new Set(['electron', 'premium', 'src', 'dist-electron', 'app.asar', 'app.asar.unpacked'])

/** A script's file name: the only kind of name error_where may carry. */
const SCRIPT_FILE = /^[\w.$-]{1,120}\.(?:[mc]?js|[mc]?ts|tsx|jsx)$/
const FRAME_LINE = /^\s+at /
const STACK_TAIL = 16_384

/**
 * The frame lines of a V8 stack: one unbroken run of indented "at " lines. The
 * header before them holds the message, whose own lines can read like frames
 * ("at C:\…\Resume.pdf:3"), so when the stack still has the message the run is
 * the one right behind it. When it does not (the message was changed after the
 * throw) the run is the one that ends the stack.
 */
function frameLines(stack, message) {
  if (typeof message === 'string' && message) {
    const at = stack.indexOf(message)
    if (at >= 0 && !stack.slice(0, at).includes('\n')) {
      const [behind, ...lines] = stack.slice(at + message.length).split('\n', 61)
      if (behind.trim() === '') {
        const end = lines.findIndex((l) => !FRAME_LINE.test(l))
        return end < 0 ? lines : lines.slice(0, end)
      }
    }
  }
  const lines = stack.slice(-STACK_TAIL).trimEnd().split('\n')
  let first = lines.length
  while (first > 0 && FRAME_LINE.test(lines[first - 1])) first--
  return lines.slice(first)
}

/**
 * `<basename>:<line>` of the first stack frame inside our code, or undefined.
 * Reads frames only, never a line of the message (frameLines), and reports
 * only a script's file name (SCRIPT_FILE).
 * Skips Node and Electron internals (node:…, electron/js2c/…), node_modules
 * (also inside app.asar) and frames with no file. V8 frames only (main
 * process and Chromium renderer): "at fn (location:line:col)" or "at location:line:col".
 * The same parse reads Windows (C:\…, \\?\…), POSIX, file:// and http:// locations.
 */
function firstOwnFrame(stack, message) {
  if (typeof stack !== 'string') return undefined
  for (const raw of frameLines(stack, message)) {
    let loc = raw.trim().slice(3)
    // "fn (location)": the location starts after the first " (" and runs to the
    // final ")". A path may hold parentheses too (C:\Program Files (x86)\…).
    const open = loc.indexOf(' (')
    if (open >= 0 && loc.endsWith(')')) loc = loc.slice(open + 2, -1)
    const m = /^(.*?):(\d+)(?::\d+)?$/.exec(loc)
    if (!m) continue
    let file = m[1]
    if (/^(node:|internal[\\/])|js2c|<anonymous>|^native$/.test(file)) continue
    file = file.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/, '')
    const segs = file.split(/[\\/]+/).filter(Boolean)
    if (!segs.length) continue
    const lower = segs.map((s) => s.toLowerCase())
    if (lower.includes('node_modules')) continue
    if (!lower.some((s) => OWN_SEGMENTS.has(s))) continue
    const base = segs[segs.length - 1]
    if (!SCRIPT_FILE.test(base)) continue
    return `${base}:${m[2]}`
  }
  return undefined
}

/**
 * The error fields of one diagnostic event, from whatever was thrown:
 *   error_type     the error's class name (TypeError, AbortError…), or typeof for a non-error
 *   error_code     err.code when it reads as a code (ENOENT, ERR_…, ECONNREFUSED)
 *   error_message  the message, scrubbed (scrubDiagnosticText), at most 300 characters
 *   error_where    <file>:<line> of the first frame inside our code, never a path
 *   http_status    the provider's HTTP status (given, or err.status / statusCode / response.status)
 *   provider_code  the provider's own error code (given, or err.error.code / type / status when a provider is named)
 * Absent fields are left out. Never throws, whatever either argument is.
 * `typed`: names the user typed for their own AIs, left out of the message and the codes (typedNames).
 *
 * @param {unknown} err
 * @param {{ provider?: unknown, httpStatus?: unknown, providerCode?: unknown, typed?: unknown, known?: unknown } | null} [opts]
 */
export function errorFields(err, opts) {
  try {
    const provider = prop(opts, 'provider')
    const httpStatus = prop(opts, 'httpStatus')
    const providerCode = prop(opts, 'providerCode')
    const names = typedNames(prop(opts, 'typed'), prop(opts, 'known'))
    const isObj = err !== null && typeof err === 'object'
    const out = {}
    if (isObj) {
      const name = prop(err, 'name')
      const cleaned = typeof name === 'string' ? name.replace(/[^A-Za-z0-9_.$]/g, '').slice(0, 60) : ''
      out.error_type = cleaned || (err instanceof Error ? 'Error' : 'object')
    } else {
      out.error_type = err === null ? 'null' : typeof err
    }
    const code = isObj ? prop(err, 'code') : undefined
    if ((typeof code === 'string' || typeof code === 'number') && CODE_SHAPE.test(String(code))) out.error_code = names ? names.code(String(code)) : String(code)
    const message = isObj ? prop(err, 'message') : (typeof err === 'string' ? err : undefined)
    out.error_message = typeof message === 'string' ? scrubErrorMessage(names ? names.message(message) : message) : ''
    const where = isObj ? firstOwnFrame(prop(err, 'stack'), message) : undefined
    if (where) out.error_where = where
    const status = httpStatusOf(httpStatus) ?? (isObj ? (httpStatusOf(prop(err, 'status')) ?? httpStatusOf(prop(err, 'statusCode')) ?? httpStatusOf(prop(prop(err, 'response'), 'status'))) : undefined)
    if (status !== undefined) out.http_status = status
    let pcode = typeof providerCode === 'string' ? providerCode : undefined
    if (pcode === undefined && provider && isObj) {
      const inner = prop(err, 'error')
      pcode = [prop(inner, 'code'), prop(inner, 'type'), prop(inner, 'status')].find((v) => typeof v === 'string' && v)
    }
    if (typeof pcode === 'string' && PROVIDER_CODE_SHAPE.test(pcode)) out.provider_code = names ? names.code(pcode) : pcode
    return out
  } catch {
    return { error_type: 'unknown', error_message: '' }
  }
}
