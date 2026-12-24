// electron/services/localRepos/secrets.ts
//
// Takes keys and passwords out of a line of code before it can be put in a
// prompt. Files that exist to hold them are never read (search.ts); this is for
// the one that was committed among ordinary code. It would rather hide a
// harmless value than show a real one, and it cannot know every shape a secret
// takes: what is allowed to read the code is still the user's choice.

const HIDDEN = '[hidden]';

/** Values that are a key by the look of them. */
const KEY_RE = new RegExp([
  /\bsk-[\w-]{16,}/, /\b(?:[sr]k|pk)_(?:live|test)_\w{8,}/, /\b(?:gsk|hf|npm|pplx|whsec)[-_](?=\w*\d)\w{16,}/, /\bgh[a-z]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_\w{20,}/, /\bglpat-[\w-]{16,}/, /\bSG\.[\w-]{16,}\.[\w-]{16,}/, /\bshp[a-z]{2}_[a-f\d]{20,}/, /\bhvs\.[\w-]{20,}/, /\bxox[a-z]-[\w-]{10,}/, /\bhooks\.slack\.com\/services\/[\w/]+/, /\b\d{8,10}:[\w-]{30,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, /\bAIza[\w-]{30,}/, /\bya29\.[\w-]{20,}/, /\beyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]*)?/,
  /\bBearer\s+[\w.~+/-]{16,}=*/, /\bBasic\s+(?=[\w+/]*[\d=])[\w+/]{8,}=*/,
  // The body of a PEM key or a certificate, and other long encoded data; not a long path.
  /(?=[a-z\d+/]*[A-Z])(?=[A-Z\d+/]*[a-z])(?=[A-Za-z+/]*\d)[A-Za-z\d+/]{60,}={0,2}/,
].map((re) => re.source).join('|'), 'g');

const KEY_OF = 'api|access|private|encrypt(?:ion)?|sign(?:ing)?|jwt|auth|hmac|aes|master|shared|session|cookie|account|license|webhook';
/** Whose "…Pass" is a password and not a word ("bypass"). */
const PASS_OF = 'db|database|sql|mysql|pg|postgres|mongo|redis|smtp|imap|mail|email|user|admin|root|login|auth|basic|proxy|ftp|ssh|ldap|broker|rabbit|kafka|app|service|server|client';
/** From the start of the whole name: trying it from every part of a long one would be slow. */
const NAME = String.raw`(?<![\w.-])(?:[\w.-]{0,100}?(?:passw(?:or)?d|passphrase|pwd|secret|token(?!iz)|(?:${KEY_OF})[_-]?key|credential|authorization)[\w.-]{0,40}|(?:[\w.-]{0,100}(?:[_.-]|${PASS_OF}))?pass\b)`;
/** What can stand between the name and its value: a type, C#'s "{ get; set; }", the second attribute of an XML tag. */
const BETWEEN = String.raw`["'\`\])]*(?:\s*\{[^}]{0,30}\})?(?:\s*:?\s*&?[A-Za-z][\w<>?.]{0,30})?`;
const BY = String.raw`\s*(?::=|=>|={1,3}|\|\||\?\?|\?:|[:,(])\s*`;
/** []byte("…"), Buffer.from("…"), new Key("…"), b"…", N'…', default="…" */
const WRAPPED = String.raw`(?:default\s*=\s*)?(?:(?:\[\]byte|(?:new\s+)?[\w.]{1,40})\s*\(\s*)?[bnru@$]{0,2}`;
/** Not the name in getEnv("JWT_SECRET", "…") or hset("tokens", "password", "…"): there the next one is the value. With a digit in it the
 *  second of them is a value that looks like a name. */
const VALUE = String.raw`(["'\`])(?!\$\{|\{\{|(?<=\(\s*["'\`])${NAME}\3\s*,|(?![^"'\`]*\d)${NAME}\3\s*,\s*(?:"[^"]*"|'[^']*'|\`[^\`]*\`)\s*[,)])((?:(?!\3)[^\\]|\\.){4,})\3`;
/** password = "…", apiKey: String = "…", env.SECRET || "…", get("DB_PASSWORD", "…"), setToken("…"), storePassword "…" */
const QUOTED_RE = new RegExp(`(${NAME}${BETWEEN}((?:${BY}|\\s+)${WRAPPED}))${VALUE}`, 'gi');
/** The name at the end of one line and its value at the start of the next, as formatters break a long one. */
const NAME_ABOVE_RE = new RegExp(`${NAME}${BETWEEN}${BY}(?:[\\w.\\[\\]]{1,40}\\()?$`, 'i');
const VALUE_BELOW_RE = new RegExp(`^(()\\s*${WRAPPED})${VALUE}`, 'i');
/** What is used when a variable is not set, after the call that has its name: getenv("DB_PASSWORD") ?: "…", or "…",
 *  .orElse("…"), { "…" }; and the same at the start of the next line. */
const ANY_VALUE = String.raw`(["'\`])(?:(?!\3)[^\\]|\\.){4,}\3`;
const DEFAULT_AFTER_RE = new RegExp(`((["'\`])${NAME}\\2\\s*(?:\\)[^"'\`;]{0,40}?|\\][^"'\`;,]{0,40}?))${ANY_VALUE}`, 'gi');
const NAMED_LAST_RE = new RegExp(`(["'\`])${NAME}\\1\\s*[)\\]]+\\s*$`, 'i');
const DEFAULT_BELOW_RE = new RegExp(`^(()\\s*(?:\\?:|\\|\\||\\?\\?|or\\b|\\.\\w+\\()[^"'\`;]{0,20}?)${ANY_VALUE}`, 'i');
/** …&password=…, …;Password=…; and "host=… password=…" inside a connection string, <password>…</password>, <entry key="password">…, and ${db.password:…} */
const INSIDE_RE = new RegExp(`([;&?]\\s*${NAME}\\s*=\\s*|["'\`](?:[^"'\`]*\\s)?${NAME}=|<${NAME}>|\\b(?:key|name)=["']${NAME}["'][^>]{0,40}>|\\$\\{${NAME}:)([^;&"'\`\\s<}]{4,})`, 'gi');
/** password: hunter2 and ENV PASSWORD=hunter2, where a value needs no quotes. In code the same shape is a type or a variable. */
const BARE_RE = new RegExp(`(\\b(?:ENV|ARG)\\s+${NAME}[\\s=]\\s*|${NAME}\\s*[:=]\\s*)(?!(?:true|false|null|\\d+\\s*[a-z]{0,2})\\s*(?:#.*)?$)([^\\s"'\`$\\{<\\[|>~][^\\s"'\`]{3,})`, 'gi');
const CONFIG_FILE_RE = /\.(?:ya?ml|properties|toml|ini|conf|cfg|env|sh|bat|cmd|ps1|tfvars|md|txt|rst|adoc)$|(?:^|\/)(?:Dockerfile|Makefile)[^/]*$|(?:^|\/)[^./]+$/i;
/** What comes after the sign of a comment is prose in any file. */
const COMMENT_RE = /^\s*\*(?!\/)|(?:^|\s)(?:\/{2}|\/\*|#|--|<!--)/;
/** The same with nothing but digits in it, which after "token" or "secret" is as often a limit or a time. */
const DIGITS_RE = /((?<![\w.-])[\w.-]{0,100}passw(?:or)?d["']?\s*[:=]\s*["']?)\d{4,}(?=["'\s]|$)/gi;
/** postgres://user:password@host, redis://:password@host, user:password@tcp(host), curl -u user:password */
const LOGIN_RE = /(\b[a-z][a-z0-9+.-]{0,20}:\/\/|\s(?:-u|--user)\s+["']?|["'`](?=[^\s"'`]*@(?:tcp|unix)\())[^\s/@"'`:]*:[^\s/@"'`]+(@|(?=["'\s]|$))/gi;
/** CREATE USER app IDENTIFIED BY '…', mysql -u root -p…, docker login -p …, Authorization: Token … */
const COMMAND_LOGIN_RE = /(\bidentified\s+by\s+["']?|\b(?:mysql\w*|docker\s+login|sshpass)\b.*?\s-p\s*|\bauthorization["']?\s*[:=]\s*["']?[a-z]+\s+(?=[^\s"';]{12}))[^\s"';]+/gi;
/** A value that only names another one: get("DB_PASSWORD"), t("settings.password", "Password"). */
const A_CONSTANT_RE = /^[A-Z][A-Z\d_]*$/;
const A_NAME_RE = new RegExp(`^${NAME}$`, 'i');

/** "- name: DB_PASSWORD" with the "value: …" under it, as Kubernetes and container tasks have them, and Terraform's
 *  variable "db_password" { … default = "…". */
const VALUE_OF_NAMED_RE = /^(\s*["']?value["']?\s*[:=]\s*).*/;
const NAMED_ABOVE_RE = new RegExp(`\\bname["']?\\s*[:=]\\s*["']?${NAME}["']?,?\\s*$`, 'i');
const DEFAULT_RE = /^(\s*default\s*=\s*).*/;
const VARIABLE_ABOVE_RE = new RegExp(`\\bvariable\\s+["']${NAME}["']\\s*\\{[^}]*$`, 'i');

/** Everything below looks for one of these first: most lines have none. */
const HINT_RE = /pass|pwd|secret|token|key|credential|authorization/i;

/** `above`: the lines just before this one, when they are known. */
export function withoutSecrets(line: string, file: string, above: readonly string[] = []): string {
  // A long run of spaces says nothing, and would make the patterns below slow.
  line = line.replace(/[^\S\n]{60,}/g, ' '.repeat(60));
  const last = above.at(-1) ?? '';
  if (VALUE_OF_NAMED_RE.test(line) && NAMED_ABOVE_RE.test(last)) return line.replace(VALUE_OF_NAMED_RE, `$1${HIDDEN}`);
  if (DEFAULT_RE.test(line) && VARIABLE_ABOVE_RE.test(above.join('\n'))) return line.replace(DEFAULT_RE, `$1${HIDDEN}`);
  if (HINT_RE.test(last) && NAME_ABOVE_RE.test(last)) line = line.replace(VALUE_BELOW_RE, `$1$3${HIDDEN}$3`);
  if (HINT_RE.test(last) && NAMED_LAST_RE.test(last)) line = line.replace(DEFAULT_BELOW_RE, `$1$3${HIDDEN}$3`);
  const clean = line.replace(LOGIN_RE, `$1${HIDDEN}$2`).replace(COMMAND_LOGIN_RE, `$1${HIDDEN}`).replace(KEY_RE, HIDDEN);
  if (!HINT_RE.test(clean)) return clean;
  const quiet = clean.replace(QUOTED_RE, (whole, before: string, by: string, quote: string, value: string) => (
    /[,(]/.test(by) && !/\d/.test(value) && (A_CONSTANT_RE.test(value) || A_NAME_RE.test(value)) ? whole : `${before}${quote}${HIDDEN}${quote}`))
    .replace(DEFAULT_AFTER_RE, `$1$3${HIDDEN}$3`).replace(INSIDE_RE, `$1${HIDDEN}`);
  const prose = CONFIG_FILE_RE.test(file) ? 0 : quiet.search(COMMENT_RE);
  return prose < 0 ? quiet : quiet.slice(0, prose) + quiet.slice(prose).replace(BARE_RE, `$1${HIDDEN}`).replace(DIGITS_RE, `$1${HIDDEN}`);
}
