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
  /(?=[a-z\d+/]*[A-Z])(?=[A-Z\d+/]*[a-z])(?=(?:[A-Za-z+/]*\d){3})[A-Za-z\d+/]{60,}={0,2}/,
].map((re) => re.source).join('|'), 'g');

const KEY_OF = 'api|access|private|encrypt(?:ion)?|sign(?:ing)?|jwt|auth|hmac|aes|master|shared|session|cookie|account|license|webhook';
/** Whose "…Pass" is a password and not a word ("bypass"). */
const PASS_OF = 'db|database|sql|mysql|pg|postgres|mongo|redis|smtp|imap|mail|email|user|admin|root|login|auth|basic|proxy|ftp|ssh|ldap|broker|rabbit|kafka|app|service|server|client';
/** From the start of the whole name: trying it from every part of a long one would be slow. */
const NAME = String.raw`(?<![\w.-])(?:[\w.-]{0,100}?(?:passw(?:or)?d|passphrase|pwd|secret|token(?!iz)|(?:${KEY_OF})[_-]?key|credential|authorization)[\w.-]{0,40}|(?:[\w.-]{0,100}(?:[_.-]|${PASS_OF}))?pass(?:[_.-]?(?:prod|dev|test|stag|main|master|default)\w{0,10}|\d{1,3})?\b)`;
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
const BARE_RE = new RegExp(`(\\b(?:ENV|ARG)\\s+${NAME}[\\s=]\\s*|${NAME}\\s*[:=]\\s*)(?!(?:true|false|null)\\s*(?:#.*)?$)([^\\s"'\`$\\{<\\[|>~][^\\s"'\`]{3,})`, 'gi');
const CONFIG_FILE_RE = /\.(?:ya?ml|properties|toml|ini|conf|cfg|env|sh|bat|cmd|ps1|tfvars|md|txt|rst|adoc)$|(?:^|\/)(?:Dockerfile|Makefile)[^/]*$|(?:^|\/)[^./]+$/i;
/** What comes after the sign of a comment is prose in any file. */
const COMMENT_RE = /^\s*\*(?!\/)|(?:^|\s)(?:\/{2}|\/\*|#|--|<!--)/;
/** access-token-ttl: 15m, max_tokens: 4096, tokenProducer.send("order_status_history"): a whole word after the one that looked like a
 *  secret says that an amount or the name of a table follows. Everything else is hidden. */
const AN_AMOUNT = new Set(('ttl life lifetime expiry expires expiration expire expiring time timeout before length size limit count validity valid duration age per port budget '
  + 'capacity rate interval delay seconds sec minutes min hours days ms max id version number attempts retries').split(' '));
const A_TABLE = new Set('topic topics table queue producer event events stream channel exchange collection'.split(' '));
const A_SECRET_RE = /^(?:pass(?:w(?:or)?d|phrase)?|pwd|secrets?|token|credentials?|authorization|keys?|apikey)$/;
const AMOUNT_RE = /^(?:\d+\s*(?:[a-z]{0,2}|min|sec|hours?|days?)|PT?\d[\dDHMS.]*)$/;
const WORDS_RE = /^[a-z]+(?:_[a-z]+)+$/;
function isHarmless(name: string, value: string): boolean {
  const isAmount = AMOUNT_RE.test(value);
  if (!isAmount && !WORDS_RE.test(value)) return false;
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
  const at = words.findLastIndex((word) => A_SECRET_RE.test(word));
  const after = words.slice(at + 1), before = words[at - 1] ?? '';
  return isAmount ? after.some((word) => AN_AMOUNT.has(word)) || /^max$|^min$/.test(before) || (at < 0 && words.includes('tokens')) || (words[at] === 'pass' && /^(?:low|high|band|first|second|last)$/.test(before))
    // "password-reset: password_reset_events" only says its own name again.
    : after.some((word) => A_TABLE.has(word)) || (after.length > 0 && value.startsWith(`${words.join('_')}_`));
}
/** postgres://user:password@host, redis://:password@host, user:password@tcp(host), and postgres://user:password with the host added later;
 *  not http://host:8080 */
const LOGIN_RE = /(\b[a-z][a-z0-9+.-]{0,20}:\/\/|["'`](?=[^\s"'`]*@(?:tcp|unix)\())(?:[^\s/@"'`:]*:[^\s/@"'`]+(?=@)|[^\s/@"'`:]+:(?!\d+(?!\w)|port\b)[^\s/@"'`{}$]+(?=["'`\s]|$))/gi;
/** curl -u user:password; not an address or a path */
const USER_RE = /(\s(?:-u|--user)\s+["']?)(?![a-z][a-z0-9+.:-]*:\/\/)[^\s/@"'`:]*:(?!\/)[^\s"'`]+/gi;
/** new UsernamePasswordCredentials("user", "…"), and {"name": "DB_PASSWORD", "value": "…"} in one line */
const SECOND_RE = new RegExp(`(\\busernamepassword\\w*\\s*\\(\\s*[^,()]{1,200},\\s*["']|\\bname["']?\\s*[:=]\\s*["']?${NAME}["']?\\s*,\\s*["']?value["']?\\s*[:=]\\s*["']?)[^\\s"',}]{4,}`, 'gi');
/** _auth=… of a package registry and "auth": "…" of a container registry, and no type or class: private _auth: Auth0Service */
const AUTH_RE = /(["']_?auth["']\s*[:=]\s*["'](?=[^\s"']*[\d=])|\b_auth\s*[:=]\s*["']?(?=[^\s"']*[\d=])(?=[^\s"']*=|[^\s"']{20}))[a-z\d+/=]{12,}(?![\w(.;])/gi;
/** "the demo password is abc123" in a sentence; not a column, password varchar(255), and not how it is kept */
const SAID_RE = /(\b(?:password|passphrase|(?:demo|test|default|admin|user|login|root)\s+pass)(?:\s+(?:is|-))?\s+["'`]?)(?!\w+\(\d|(?:base64|md5|sha|argon2|bcrypt|scrypt|pbkdf2|oauth|utf))(?=[^\s"'`]*\d)(?=[^\s"'`]*[a-z])[^\s"'`]{5,}/gi;
/** "pass Hunter2Secret" but not "pass int64 ids" */
const SAID_SHORT_RE = /(\bpass(?:\s+(?:is|-))?\s+["'`]?)(?=[^\s"'`]*\d)(?=[^\s"'`]*[A-Z])(?=[^\s"'`]*[a-z])[^\s"'`]{8,}/g;
/** CREATE USER app IDENTIFIED BY '…', Authorization: Token … */
const COMMAND_LOGIN_RE = /(\bidentified\s+by\s+["']?|\bauthorization["']?\s*[:=]\s*["']?[a-z]+\s+(?=[^\s"';]{12}))[^\s"';]+/gi;
/** A value that only names another one: get("DB_PASSWORD"), t("settings.password", "Password"). */
const A_CONSTANT_RE = /^[A-Z][A-Z\d_]*$/;
const A_NAME_RE = new RegExp(`^${NAME}$`, 'i');

/** "- name: DB_PASSWORD" with the "value: …" under it, as Kubernetes and container tasks have them, and Terraform's
 *  variable "db_password" { … default = "…". */
const VALUE_OF_NAMED_RE = /^(\s*["']?value["']?\s*[:=]\s*).*/;
const NAMED_ABOVE_RE = new RegExp(`\\bname["']?\\s*[:=]\\s*["']?${NAME}["']?,?\\s*(?:#.*)?$`, 'i');
/** "value: >-": it stands on the line below. */
const VALUE_BELOW_NAMED_RE = /^\s*value:\s*[|>][+-]?\s*$/;
const DEFAULT_RE = /^(\s*default\s*=\s*).*/;
const VARIABLE_ABOVE_RE = new RegExp(`\\bvariable\\s+["']${NAME}["']\\s*\\{[^}]*$`, 'i');

/** The password in an option of a command: mysql -P 3306 -u root -p…, docker login -p '…', redis-cli -a …, ["mysqladmin", "-p…"]. The case of
 *  the option counts, as -P is the port of mysql and the password of sqlcmd, and that of the command does not. */
const anyCase = (names: string): string => names.replace(/(\\.)|[a-z]/g, (one, escaped?: string) => escaped ?? `[${one}${one.toUpperCase()}]`);
const IN_ONE_COMMAND = `(?:"[^"]*"|'[^']*'|[^"'|;&]){0,500}?`;
/** -p "$DB_PASSWORD", -p ${password}, -p%s and -p ${{ secrets.TOKEN }} say only where it comes from. */
const A_REFERENCE = '(?:\\$\\$?[A-Z][A-Z\\d_]*|\\$[{(][\\w.]+[)}]|\\{\\w+\\}|%[sv]|\\$?\\{\\{[^}]*\\}\\})(?![^\\s"\'`;|)\\]\\\\])';
/** docker run --name mysql -p 3306:3306 */
const PORTS = '(?:[\\d.]+|localhost|\\$[\\w{(][\\w})]*)(?:-\\d+)?(?::[\\d.-]+)*:\\d{2,5}(?:-\\d+)?(?:/\\w+)?(?![^\\s"\'`;,)\\]])';
const OPTION_RES = [
  ['mysql\\w*|sshpass|docker(?:\\.exe)?["\']?[\\s,[]+["\']?login', '(?:[^\\v]{0,500}?|[^|;&]{0,2000}?)', 'p'],
  ['(?:mariadb(?:-\\w+)?|mongo(?:sh|dump|restore|export|import|(?=[^|;&]*\\s-u))|rabbitmqadmin|(?:podman|registry|acr|az|oc|cf)["\']?[\\s,]+["\']?login)(?=(?:\\.exe)?["\']?[\\s,])', IN_ONE_COMMAND, 'p'],
  ['(?:redis|valkey|keydb)-(?:cli|benchmark)', IN_ONE_COMMAND, 'a(?!\\w)'], ['(?:sqlcmd|bcp)(?=(?:\\.exe)?["\']?[\\s,])', IN_ONE_COMMAND, 'P'], ['ldap(?:search|add|modify|delete|passwd|whoami)', IN_ONE_COMMAND, 'w'],
].map(([names, between, option]) => new RegExp(`(\\b(?:${anyCase(names)})(?:${between}(?:\\s|\\v\\s*["'])|(?:\\.exe)?["']\\s*,${between}["'])-${option}(?:`
  // In quotes, unless that is the end of a text: "mysql -p" + password, "mysql -p", { stdio }, and the name in { "password": … }.
  + `(?:=|\\s+|["']\\s*[,+]\\s*)?(?<open>\\\\*["'])(?![-\\s+.;,)}\\]{]|${A_REFERENCE}|${PORTS}|[^"']*["']\\s*[:=])`
  + `|(?:=|\\v\\s*-\\s+|,\\s+(?=[^-\\s"',\\]][^\\s"',\\]]*\\s*[,\\]])|\\s+(?![-<>|&]|${PORTS}))?(?![,)\\]\`.](?:[\\s,.;:)\\]]|$)|</|\\\\*["']|${A_REFERENCE})))`
  + `(?:(?:(?!\\k<open>)(?:\\\\.|[^\\v]))+|(?:\\$\\{[^}]*\\}|\\$\\([^)]*\\)|\\\\.|&\\w+;|[^\\s"';])+)`, 'g'));
/** Such a command can go on below, after a "\" or with one argument in each line. */
const GOES_ON_RE = /[\\^`,+[({]\s*$/, ONE_ARGUMENT_RE = /^\s*-\s+\S+\s*$/;
function withoutOptions(line: string, above: readonly string[]): string {
  const goesOn = (one: string) => GOES_ON_RE.test(one) || (ONE_ARGUMENT_RE.test(one) && ONE_ARGUMENT_RE.test(line));
  const command = [...above.slice(above.findLastIndex((one) => !goesOn(one)) + 1), line].join('\v');
  return OPTION_RES.reduce((text, option) => text.replace(option, `$1${HIDDEN}`), command).split('\v').at(-1)!;
}

/** Everything below looks for one of these first: most lines have none. */
const HINT_RE = /pass|pwd|secret|token|key|credential|authorization/i;
const nameIn = (before: string): string => /[\w.-]+(?=[^\w.-]*$)/.exec(before)?.[0] ?? '';

/** `above`: the lines just before this one, when they are known. */
export function withoutSecrets(line: string, file: string, above: readonly string[] = []): string {
  // A long run of spaces says nothing, and would make the patterns below slow.
  line = line.replace(/[^\S\n]{60,}/g, ' '.repeat(60));
  const last = above.at(-1) ?? '';
  const [named = '', before = ''] = above.filter((one) => !/^\s*#/.test(one)).slice(-2).reverse();
  if (VALUE_OF_NAMED_RE.test(line) && NAMED_ABOVE_RE.test(named)) return line.replace(VALUE_OF_NAMED_RE, `$1${HIDDEN}`);
  if (VALUE_BELOW_NAMED_RE.test(named) && NAMED_ABOVE_RE.test(before)) return line.replace(/\S.*/, HIDDEN);
  if (DEFAULT_RE.test(line) && VARIABLE_ABOVE_RE.test(above.join('\n'))) return line.replace(DEFAULT_RE, `$1${HIDDEN}`);
  if (HINT_RE.test(last) && NAME_ABOVE_RE.test(last)) line = line.replace(VALUE_BELOW_RE, `$1$3${HIDDEN}$3`);
  if (HINT_RE.test(last) && NAMED_LAST_RE.test(last)) line = line.replace(DEFAULT_BELOW_RE, `$1$3${HIDDEN}$3`);
  const clean = line.replace(LOGIN_RE, `$1${HIDDEN}`).replace(USER_RE, `$1${HIDDEN}`).replace(COMMAND_LOGIN_RE, `$1${HIDDEN}`).replace(AUTH_RE, `$1${HIDDEN}`).replace(KEY_RE, HIDDEN);
  if (!HINT_RE.test(clean)) return withoutOptions(clean, above);
  const quiet = clean.replace(SECOND_RE, `$1${HIDDEN}`).replace(SAID_RE, `$1${HIDDEN}`).replace(SAID_SHORT_RE, `$1${HIDDEN}`).replace(QUOTED_RE, (whole, before: string, by: string, quote: string, value: string) => (
    value === HIDDEN || value === 'value' || isHarmless(/^[\w.-]+/.exec(before)?.[0] ?? '', value)
      || (/[,(]/.test(by) && !/\d/.test(value) && (A_CONSTANT_RE.test(value) || A_NAME_RE.test(value))) ? whole : `${before}${quote}${HIDDEN}${quote}`))
    .replace(DEFAULT_AFTER_RE, `$1$3${HIDDEN}$3`).replace(INSIDE_RE, (whole, before: string, value: string) => (isHarmless(nameIn(before), value) ? whole : `${before}${HIDDEN}`));
  const prose = CONFIG_FILE_RE.test(file) ? 0 : quiet.search(COMMENT_RE);
  return withoutOptions(prose < 0 ? quiet : quiet.slice(0, prose) + quiet.slice(prose).replace(BARE_RE, (whole, before: string, value: string) => (value.startsWith(HIDDEN) || isHarmless(nameIn(before), value) ? whole : `${before}${HIDDEN}`)), above);
}

/** insert into users (login, password) values (…): the column is named far from its values, and the rows can go on for many lines. */
const INSERT_RE = /\binsert\s+into\s+[^\s();]{1,150}\s*\(([^()]{1,4000})\)/gi;
const SECRET_COLUMN_RE = /(?:^|(?<!(?:first|second|last|low|high|lease|page|next|cursor|fencing))_)(?:pass(?:w(?:or)?d|phrase)?|pwd|secret|token|credentials?|api_?key)(?!_(?:id|no|num|number|index|type|count|at|until|ttl|expir\w*|name|symbol|changed|required|through|question|reset|updated|created)|[a-z])/;
const hasSecretColumn = (columns: string): boolean => columns.split(',').some((column) => SECRET_COLUMN_RE.test(column.replace(/\W/g, '').replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase()));
/** What a line of such an insert can begin with below its columns: a row, a part of one, a comment, nothing. */
const ROW_RE = /^\s*(?:$|[(),'"+\d]|--|\/\*|\*|#|(?:null|true|false|now|current_\w+|default|lower|upper)\b|n')/i;
const ROWS_START_RE = /^\s*["'+]?\s*(?:values|select)\b/i;

/** The same for the texts in the rows of an insert, all of them, as nobody counts the columns here. Asked once for a whole file. */
export function withoutInsertedSecrets(text: string): string {
  const lines = text.split('\n');
  /** The lines with such rows, and where in each they begin. */
  const rows = new Map<number, number>();
  let n = 0, start = 0;
  for (const { index, 0: head, 1: columns } of text.matchAll(INSERT_RE)) {
    const end = index + head.length;
    while (start + lines[n].length < end) start += lines[n++].length + 1;
    if (!hasSecretColumn(columns)) continue;
    if (!rows.has(n)) rows.set(n, end - start);
    const rest = lines[n].slice(end - start);
    // An insert that is one text of a list or a map ends with its quotes, unless the text goes on: "…" +
    const quote = /["'`](?=\s*$)/.exec(text.slice(Math.max(0, index - 20), index))?.[0];
    if (quote && rest.includes(quote) && !/\+\s*$/.test(rest)) continue;
    let begun = /[(]/.test(rest);
    for (let i = n + 1; i < lines.length && rows.get(i) === undefined && !/;\s*(?:--.*)?\r?$/.test(lines[i - 1]); i++) {
      if (!ROW_RE.test(lines[i]) && (begun || !ROWS_START_RE.test(lines[i]))) break;
      begun ||= /^[^#*-]*\(/.test(lines[i]);
      rows.set(i, 0);
    }
  }
  // From the first quote to the last, whatever stands in between. A single one belongs to the code around the insert.
  return rows.size ? lines.map((line, i) => { const from = rows.get(i) ?? line.length; return line.slice(0, from) + line.slice(from).replace(/(["']).*(["'])/, `$1${HIDDEN}$2`); }).join('\n') : text;
}
