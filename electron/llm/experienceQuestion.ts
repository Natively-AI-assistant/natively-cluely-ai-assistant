import { relatedToolNamed } from './relatedTools';

/**
 * A heard question that asks whether the user has done, used or worked with something ("have you used Kafka?",
 * "what's your experience with Go?", "how comfortable are you with Spark?", "do you know MongoDB?").
 *
 * One pattern for both places that act on it, so they cannot drift apart: the answer prompt's experience notice
 * (prompt-composer personalCommitmentNotice) and the claim verifier's gate in the interview modes (claimVerifierKind).
 * The notice alone was not enough: live 2026-11-26 in Looking for work and Technical Interview with a résumé loaded
 * (deepseek-flash, Natively API), it reached 73 prompts and the answers still said "I haven't used X" for nearly every
 * tool the résumé does not name, and once "Yes, I've worked with Jest" with Jest nowhere in the material.
 * String work only: no platform branches, same on macOS and Windows.
 *
 * 2026-12-16: "Do you have experience with X?" and "How much experience do you have with X?" were not read (only
 * "any / much / some / your experience with"), so in the interview modes they got the general "no named tool" note
 * instead of the code's verdict. Both are read now; what they ask about is still held to the tool test below.
 */
export const EXPERIENCE_QUESTION_RE = /\bhave you (?:ever )?(?:used|run|built|worked|done|managed|led|shipped|deployed|written|dealt|handled|operated|taken|studied|completed|attended)\b|\b(?:your|any|much|some) (?:\w+ )?experience (?:with|in|using|on)\b|\bdo you have (?:[\w-]+ ){0,3}experience (?:with|in|using|on)\b|\bhow much (?:[\w-]+ )?experience (?:do you have|have you (?:got|had)) (?:with|in|using|on)\b|\bhow (?:comfortable|familiar|experienced|proficient|confident|strong) are you (?:with|in|using|at)\b|\bdo you (?:know|use)\s+(?!(?:what|how|where|who|whom|why|when|which|if|whether|about|anyone|someone|anything|anybody|somebody|that|this|it|them|him|her|me|us|each|the answer|yet|already)\b)[\w.+#-]+(?:\s[\w.+#-]+)?\s*\??\s*$|\bhow long have you (?:been|worked|done)\b|\b(?:what'?s|tell me about|what is) your (?:own )?background\b|\bwere you (?:ever )?(?:an?|in)\b|\bare you familiar with\b|\bare you (?:comfortable|experienced|proficient|confident|good|strong) (?:with|in|using|at) (?!(?:the|a|an|that|this|it|them|us|me|him|her|being|working|travel\w*|relocat\w*|remote|hybrid|on-?site|weekends?|overtime|nights?|shifts?|ambiguity|change|feedback|conflict|pressure|deadlines?|people|teams?|leading|managing|public)\b)(?![\w-]+ing\b)|\bdo you know (?:much about )?(?:the |our )?\w+ (?:space|industry|market|well)\b/i;

/**
 * Plain one-word names people use for tools, languages and services. "Do you know X?" asks about a person as often as
 * about a tool ("Do you know John?", "Do you know Maria from payments?"), and a name such as "Kafka" or "John" looks the
 * same. So under "do you know" a name counts as a tool only when it is written like one (GraphQL, AWS, Node.js, C#, K8s,
 * a vendor in front) or is one of these. "Have you used X?" needs no such check: nobody uses John.
 */
const KNOWN_TOOL_WORDS = new Set(`kafka docker kubernetes terraform jenkins redis snowflake python rust java spark airflow django flask
react angular vue svelte elasticsearch opensearch cassandra jest ansible grafana prometheus kotlin swift scala ruby rails perl php haskell
elixir erlang clojure go golang dart flutter linux unix bash powershell git jira confluence figma tableau looker excel salesforce hubspot
zendesk stripe twilio heroku vercel netlify firebase supabase postgres postgresql mysql oracle sqlite mariadb redshift bigquery databricks
hadoop hive presto trino dbt kinesis lambda fargate azure nginx tomcat kibana logstash splunk datadog sentry pagerduty helm istio envoy
consul vault nomad packer pulumi chef puppet circleci travis teamcity gitlab github bitbucket webpack vite babel rollup npm yarn pnpm
maven gradle cargo pip conda numpy pandas scipy matplotlib pytorch tensorflow keras sklearn langchain spacy nltk opencv unity unreal
blender selenium cypress playwright puppeteer mocha jasmine pytest junit postman swagger graphql grpc protobuf rabbitmq activemq zeromq
nats pulsar celery sidekiq redux mobx rxjs jquery bootstrap tailwind sass storybook nextjs nuxt gatsby remix express fastapi spring
hibernate laravel symfony dotnet blazor xamarin electron tauri matlab julia fortran cobol solidity ethereum cloudformation openshift
rancher argo argocd flux spinnaker sonarqube nexus artifactory jfrog memcached mongodb mongo dynamodb couchdb neo4j influxdb clickhouse
cockroachdb timescaledb fivetran segment amplitude mixpanel optimizely contentful strapi wordpress shopify magento drupal sharepoint
servicenow workday sap netsuite quickbooks okta auth0 keycloak cloudflare akamai fastly twilio sendgrid mailchimp slack notion asana
trello linear clickup miro canva photoshop illustrator sketch invision zeplin webflow framer bubble zapier airtable retool metabase
superset powerbi qlik alteryx informatica talend nifi beam flink storm samza hbase kudu impala druid pinot vespa solr lucene pinecone
weaviate milvus qdrant chroma faiss ollama llama mistral claude gemini openai anthropic copilot cursor vscode intellij eclipse xcode
android ios swiftui jetpack compose`.split(/\s+/).filter(Boolean));
/**
 * "How is your Python?" (2026-12-18). Asked in a job interview of a candidate whose résumé never names Python, it
 * matched none of the forms above, so the code gave no verdict and both recorded answers said "My Python is still at
 * an early stage, I'm building it up now": a level and a study plan the résumé does not hold.
 * Read only when the word after "your" is a known tool or language and ends the question (or is followed by "skills",
 * "these days" and the like): "How is your week looking?" and "How is your team set up?" are other questions.
 * NATIVELY_HOW_IS_YOUR_TOOL=0 turns this off.
 */
const HOW_IS_YOUR_EXTRA_TOOLS = ['sql', 'html', 'css', 'javascript', 'typescript', 'nosql', 'aws', 'gcp', 'vba', 'sas', 'spss', 'stata', 'latex', 'c\\+\\+', 'c#', 'node\\.js', 'power bi', 'r'];
const HOW_IS_YOUR_TOOL_RE = new RegExp(
  '\\bhow(?:\'s|\u2019s| is| are| good is| good are| strong is| strong are| solid is| rusty is| fluent is| would you rate| do you rate| would you describe) your\\s+'
  + `(?=(?:${[...KNOWN_TOOL_WORDS].join('|')}|${HOW_IS_YOUR_EXTRA_TOOLS.join('|')})(?![\\w+#.-]*\\w)\\s*(?:skills?|knowledge|level|these days|nowadays|lately|now|at the moment|currently|today)?[\\s?.!,]*(?:\\((?:follow-up to|referring to|rephrasing request):[^]*\\)\\s*)?$)`, 'i');
/** The match of an experience question: the forms in EXPERIENCE_QUESTION_RE, then "how is your <tool>?". */
/**
 * Tools whose name is also an ordinary word. "How is your Go?" is the language; "how's your cargo?" on a freight call
 * is not the Rust tool, and a wrong "not on the résumé" is enforced on the answer. In this one form such a name counts
 * only when the question writes it with a capital.
 */
const ORDINARY_WORD_TOOLS = new Set(`go swift ruby rust spark flask spring vault flux unity celery hive express remix helm envoy consul chef puppet cargo
oracle lambda sentry nomad packer stripe julia dart nexus pulsar bash git jest react vue unreal blender electron conda pip yarn maven presto argo
rancher nats tomcat babel rollup bootstrap tailwind sass storybook travis mocha jasmine postman swagger sidekiq gatsby symfony`.split(/\s+/));
/**
 * The short spoken forms (2026-12-18): "Any gRPC experience?", "gRPC experience?", "What's your Kafka experience?",
 * "Ever used Redis?", "Used Redis before?", "Have you ever touched Rust?", "Familiar with Kafka?". None matched, so in
 * a technical interview "Any gRPC experience?" (gRPC nowhere on the résumé) got neither the code's verdict nor the
 * full-record note, and both recorded answers added a claim the résumé does not hold ("I'm comfortable with
 * protobuf-style contracts", "haven't used gRPC in production").
 * As with "how is your X": only a known tool or language, ending the question, and an ordinary-word name only when
 * written with a capital. NATIVELY_SHORT_TOOL_ASK=0 turns this off.
 */
const TOOL_ALT = `(?:${[...KNOWN_TOOL_WORDS].join('|')}|${HOW_IS_YOUR_EXTRA_TOOLS.join('|')})(?![\\w+#.-]*\\w)`;
const TOOL_ENDS = '[\\s?.!,]*(?:\\((?:follow-up to|referring to|rephrasing request):[^]*\\)\\s*)?$';
const SHORT_TOOL_ASK_RE = new RegExp(
  `\\b(?:any|much|some|what(?:'s|\u2019s| is) your|do you have(?: any| much| some)?|got any)\\s+(?=${TOOL_ALT}\\s+experience\\b${TOOL_ENDS})`
  + `|(?:^|[.?!,]\\s+)(?:(?:and|so|ok(?:ay)?)[\\s,]+)?(?=${TOOL_ALT}\\s+experience\\s*\\?${TOOL_ENDS})`
  + `|(?:^|[.?!,]\\s+)(?:(?:and|so|ok(?:ay)?)[\\s,]+)?(?:ever\\s+)?used\\s+(?=${TOOL_ALT}\\s*(?:before|at all|much|professionally|in production)?${TOOL_ENDS})`
  + `|\\bhave you (?:ever\\s+)?(?:touched|tried|played with|picked up)\\s+(?=${TOOL_ALT}\\s*(?:before|at all|much|professionally|in production)?${TOOL_ENDS})`
  + `|(?:^|[.?!,]\\s+)(?:(?:and|so|ok(?:ay)?)[\\s,]+)?(?:you\\s+)?familiar with\\s+(?=${TOOL_ALT}${TOOL_ENDS})`, 'i');
function howIsYourTool(q: string): RegExpExecArray | null {
  const m = HOW_IS_YOUR_TOOL_RE.exec(q) ?? (process.env.NATIVELY_SHORT_TOOL_ASK === '0' ? null : SHORT_TOOL_ASK_RE.exec(q));
  if (!m) return null;
  const word = /^[\w+#.-]+/.exec(q.slice(m.index + m[0].length))?.[0] ?? '';
  return ORDINARY_WORD_TOOLS.has(word.toLowerCase()) && !/^[A-Z]/.test(word) ? null : m;
}
/** A previous question the resolver glued on in a bracket: "Any gRPC experience? (follow-up to: "Have you used Redis?")". */
export const RESOLVER_BRACKET_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/;
/** The question was read by one of the loose forms ("how is your X", "any X experience"), not by EXPERIENCE_QUESTION_RE. */
function usesLooseToolForm(q: string): boolean {
  if (process.env.NATIVELY_SHORT_TOOL_ASK !== '0') {
    const own = q.replace(RESOLVER_BRACKET_TAIL_RE, '');
    // Loose only when the question's OWN words are a loose form. When they hold no form at all, the match comes
    // from the bracket and is read exactly as before.
    if (own !== q && (EXPERIENCE_QUESTION_RE.exec(own) !== null || (process.env.NATIVELY_HOW_IS_YOUR_TOOL !== '0' && howIsYourTool(own) !== null))) return EXPERIENCE_QUESTION_RE.exec(own) === null;
  }
  return EXPERIENCE_QUESTION_RE.exec(q) === null;
}
function execExperience(q: string): RegExpExecArray | null {
  const loose = (text: string): RegExpExecArray | null => (process.env.NATIVELY_HOW_IS_YOUR_TOOL === '0' ? null : howIsYourTool(text));
  // The question's own words first: with a bracket glued on, the pattern used to match the PREVIOUS question inside
  // it, and the verdict was then about that question's tool (Redis, for a question about gRPC).
  if (process.env.NATIVELY_SHORT_TOOL_ASK !== '0') {
    const own = q.replace(RESOLVER_BRACKET_TAIL_RE, '');
    if (own !== q) { const m = EXPERIENCE_QUESTION_RE.exec(own) ?? loose(own) ?? loose(q); if (m) return m; }
  }
  return EXPERIENCE_QUESTION_RE.exec(q) ?? loose(q);
}

/**
 * "Have you owned a budget before?", "Have you held P and L responsibility?", "Have you presented to a board before?"
 * (2026-12-18). Asked the same way as "have you managed a budget?", with a verb EXPERIENCE_QUESTION_RE does not list.
 * Kept apart from that pattern on purpose: its match is also where the tool reading starts ("have you used X"), and
 * nobody owns, holds or presents a tool. Read only by the composer's note for a non-tool experience question in
 * Looking for work. Verbs of work only: "have you seen our website?", "have you had lunch?" are not here.
 */
const OWNERSHIP_QUESTION_RE = /\bhave you (?:ever |actually |personally )?(?:owned|held|overseen|supervised|presented|reported|hired|recruited|trained|mentored|coached|negotiated|launched|implemented|introduced|chaired|audited|taught|been (?:responsible|accountable) for|been in charge of|had (?:responsibility|ownership|accountability|oversight) (?:for|of|over))\b/i;
export function isOwnershipExperienceQuestion(question: string): boolean {
  return OWNERSHIP_QUESTION_RE.test(String(question ?? '').replace(RESOLVER_BRACKET_TAIL_RE, ''));
}

/**
 * "Have you planned weekend cover?" (2026-12-18). "Planned" is in neither list above, so the question got no note
 * about work done at all, only the general one for the user's own side ("you may say how the user generally
 * approaches it"), and the answer explained how they would plan it and never said they have not: 9 of 9 recordings.
 * A further list of verbs for a duty someone has carried out. The same words also ask about the interview itself
 * ("have you prepared any questions for us?", "have you reviewed the job description?", "have you interviewed
 * elsewhere?"): those are left out, and so is a question whose object only points back ("I sent the case study. Have
 * you reviewed it?"): what "it" is decides whether a résumé could say. NATIVELY_EXPERIENCE_DUTY_VERBS=0 turns this off.
 */
const DUTY_VERBS = 'planned|organi[sz]ed|scheduled|rostered|designed|created|set up|prepared|delivered|produced|developed|co-?ordinated|budgeted|forecast(?:ed)?|drafted|analy[sz]ed|reviewed|tested|procured|sourced|purchased|installed|maintained|processed|monitored|tracked|resolved|investigated|assessed|approved|signed off|administered|inducted|onboarded|appraised|interviewed|facilitated|hosted|pitched|invoiced|reconciled|migrated|automated|configured|documented|scoped|estimated|escalated|sold';
const DUTY_QUESTION_RE = new RegExp(`\\bhave you (?:ever |actually |personally )?(?:${DUTY_VERBS})\\b`, 'i');
/** After the verb: a word that only points back, alone or before a word that is no noun ("it before", "this in production", "one already"). */
const POINTS_BACK_OBJECT_RE = new RegExp(`\\bhave you (?:ever |actually |personally )?(?:${DUTY_VERBS})\\s+(?:(?:it|them)\\b|(?:that|this|those|these|one|any|some)(?=\\s*(?:[?.,!]|$)|\\s+(?:before|yet|already|all|too|then|now|again|yourself|personally|recently|lately|properly|fully|here|there|in|on|at|for|with|by|to|from|out|up|much|often|either|as|so|and|or|though|ever|together|alone|through|over|since|when|while|of)\\b))`, 'i');
const NOT_A_DUTY_RE = /\b(?:interviewed (?:with|at|for|here|before|anywhere)\b|for (?:us|me|today|this (?:interview|role|job|meeting|position))|with us\b|(?:our|this company['’]s) (?:[\w-]+ ){0,2}(?:products?|site|website|app|company|job|role|posting|ad|advert|description|values|process|offer|package|team|accounts?|report)|the (?:job description|job spec|posting|role description|advert|website|offer|package|contract)|elsewhere|anything\b|any (?:questions|others?)\b|your (?:notice|move|commute|start date|references?|questions|availability|diary|calendar|cv|résumé|resume|house|home|flat|car|visa|paperwork)|with your (?:current |present |old |last )?(?:employer|manager|boss|company|agency|recruiter))/i;
export function isDutyExperienceQuestion(question: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NATIVELY_EXPERIENCE_DUTY_VERBS === '0') return false;
  const q = String(question ?? '').replace(RESOLVER_BRACKET_TAIL_RE, '');
  return DUTY_QUESTION_RE.test(q) && !NOT_A_DUTY_RE.test(q) && !POINTS_BACK_OBJECT_RE.test(q);
}

export function isExperienceQuestion(question: string): boolean {
  return execExperience(String(question ?? '')) !== null;
}

/**
 * What a question is about when it is not a tool: a skill, people, a situation or the user's own past ("your
 * experience with difficult stakeholders", "have you managed people?", "have you led a team?"). Those stay out of
 * the interview-mode claim verifier, which the owner opened for "have you used X?" only (2026-11-26).
 */
const NOT_A_TOOL = new Set([
  'a', 'an', 'any', 'some', 'your', 'my', 'our', 'their', 'his', 'her', 'each', 'other', 'others', 'people', 'person', 'teams', 'team', 'leadership', 'leading', 'managing', 'management',
  'mentoring', 'mentorship', 'stakeholders', 'stakeholder', 'conflict', 'conflicts', 'clients', 'client', 'customers',
  'customer', 'users', 'deadlines', 'deadline', 'pressure', 'failure', 'feedback', 'hiring', 'interviewing',
  'difficult', 'working', 'presenting', 'communication', 'collaboration', 'ambiguity', 'remote', 'startups',
  'startup', 'agile', 'scrum', 'production', 'outages', 'incidents', 'on-call', 'oncall', 'budgets', 'vendors',
]);

/** The first word of what an experience question asks about ("kafka", "it", "people"), or '' when it is none. */
function experienceObject(q: string): { object: string; index: number } {
  const m = execExperience(q);
  if (!m) return { object: '', index: -1 };
  const after = q.slice(m.index + m[0].length).replace(/^\s*(?:with|in|on|using|anything with|something with|any)?\s*/i, '');
  // "do you know X" ends the match at the question's end: X is inside it.
  const object = (after || m[0].replace(/^.*\bdo you (?:know|use)\s+/i, '')).trim().split(/\s+/)[0]?.toLowerCase().replace(/[?.!,]+$/, '') ?? '';
  return { object, index: m.index };
}

/**
 * A "have you used X?" whose X could be a tool, a language or a platform; never a skill, people or a situation. A
 * pronoun counts as a tool: in an interview "We run Kafka here. Have you used it?" is about the tool just named.
 */
export function isToolExperienceQuestion(question: string): boolean {
  const { object } = experienceObject(String(question ?? ''));
  return object !== '' && !NOT_A_TOOL.has(object) && !asksAboutPerson(question);
}

const POINTING = new Set(['it', 'that', 'this', 'them', 'those', 'these']);
const NOT_A_NAME = new Set(['I', 'We', 'Our', 'You', 'Your', 'So', 'And', 'But', 'Okay', 'OK', 'Right', 'Great', 'Cool', 'Here', 'There', 'The', 'This', 'That', 'Have']);
/**
 * The name a "have you used it?" points back to inside the same question: "We run Kafka heavily here. Have you used
 * it?" -> { pronoun: 'it', subject: 'Kafka' }; null when the question names nothing before it (lowercase speech
 * included). Live 2026-11-27: twice, right after "Have you used Docker?", the answer to "...Kafka. Have you used it?"
 * opened "I've used Docker" and only then turned to Kafka, the earlier question's tool read as the "it".
 */
export function pronounExperienceSubject(question: string): { pronoun: string; subject: string } | null {
  const q = String(question ?? '');
  const { object, index } = experienceObject(q);
  if (!POINTING.has(object)) return null;
  let subject = '';
  for (const sentence of q.slice(0, index).split(/(?<=[.!?])\s+/)) {
    // A run of capitalised or dotted words, not the sentence's first word ("Apache Spark", "Node.js", "AWS Lambda").
    const words = sentence.split(/\s+/).map((w) => w.replace(/^[("']+|[)"',;:.!?]+$/g, ''));
    let run: string[] = [];
    for (let i = 1; i < words.length; i++) {
      const w = words[i];
      if (w && !NOT_A_NAME.has(w) && (/^[A-Z][\w.+#-]*$/.test(w) || /^[a-z][\w-]*[.+#][\w.+#]*$/.test(w))) run.push(w);
      else if (run.length) { subject = run.join(' '); run = []; }
    }
    if (run.length) subject = run.join(' ');
  }
  return subject ? { pronoun: object, subject } : null;
}

const THING_STOP = /^(?:for|with|in|on|at|to|here|there|and|or|before|at all|much|much of|day|before\?)$/i;
/**
 * The name a tool question asks about ("Have you used Jest for testing?" -> "Jest", "...AWS Lambda?" -> "AWS Lambda",
 * "We run Kafka here. Have you used it?" -> "Kafka"), or '' when it cannot be told.
 */
export function experienceThing(question: string): string {
  const q = String(question ?? '');
  const pointing = pronounExperienceSubject(q);
  if (pointing) return pointing.subject;
  const m = execExperience(q);
  if (!m) return '';
  const after = q.slice(m.index + m[0].length).replace(/^\s*(?:with|in|on|using|anything with|something with|any)?\s*/i, '');
  const text = after || m[0].replace(/^.*\bdo you (?:know|use)\s+/i, '');
  const words: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const w = raw.replace(/^[("']+|[)"',;:!?]+$/g, '').replace(/\.$/, '');
    if (!w || THING_STOP.test(w) || POINTING.has(w.toLowerCase())) break;
    if (/^(?:the|a|an|our|your)$/i.test(w) && !words.length) continue;
    words.push(w);
    if (words.length === 3 || /[.!?]$/.test(raw)) break;
  }
  return words.join(' ');
}

/** The user's own record inside an evidence block: résumé and profile items, never the transcript or a job description. */
export function recordEvidenceText(evidenceBlock: string): string {
  const out: string[] = [];
  for (const m of String(evidenceBlock ?? '').matchAll(/<evidence\b[^>]*\bsource_type="(RESUME|PROFILE_FACT)"[^>]*>([\s\S]*?)<\/evidence>/g)) out.push(m[2]);
  return out.join('\n');
}

/**
 * The material's record lines only: not the meeting's transcript ("[INTERVIEWER]: Have you used Docker?", "ME: ..."),
 * not a question, and not the answer instructions ("(This asks whether ...", whose example names Kafka, and "(Checked
 * for you: Docker is in the user's skills list ...", which names the asked tool in a sentence). Live
 * 2026-11-27 the answer's user message carries all three, so a tool the interviewer asked about read as named.
 */
export function recordText(material: string): string {
  // A composed prompt: only the résumé and profile evidence is the record. The rest of it (a job description, the
  // transcript, the section headings and rules) named "work" of its own: review 2026-11-30, a job description's
  // "Requirements: Kafka, Spark, Airflow" made Spark a skills-list tool and cut the answer's closest-work sentence,
  // and the prompt's own words ("evidence", "said", "transcript") counted as named work.
  const text = String(material ?? '');
  const src = /<evidence\b/.test(text) ? recordEvidenceText(text) : text;
  return src.split(/\n/).filter((line) => {
    const t = line.trim();
    return !/^\(?(?:This asks whether|Checked for you:)/.test(t)
      && !/^\[?(?:INTERVIEWER|ME|THEM|USER|YOU|CANDIDATE|ASSISTANT|SPEAKER[^\]:]{0,12})\]?\s*:/i.test(t)
      && !/^#+\s*Question\b/i.test(t)
      && !/\?\s*$/.test(t);
  }).join('\n');
}

const SAYS_USED_IT_RE = /^\W*(?:yes|yeah|yep|absolutely|definitely|of course)\b|\bI(?:'ve| have) (?:used|worked (?:with|on)|built (?:with|on)|run|deployed|shipped|set up|been using|written|done)\b|\bI used\b|\bI(?:'ve| have) (?:a lot of|plenty of|solid|some|good|hands-on) experience\b|\bI(?:'m| am) (?:comfortable|experienced|proficient|familiar) with\b/i;
/**
 * A line that is only a list of names ("Node.js, Express, FastAPI, Redis, Docker"), with an optional "Label:" first:
 * three or more comma-separated items, each a name of at most four words. Split on the commas and tested piece by
 * piece. This was one pattern whose separator and item both took the space, so each comma had two readings: a 23-comma
 * skills line followed by a second sentence took 1.2 s to fail, four times a turn, on the main process (review
 * 2026-11-30). The four-word limit keeps a work bullet out ("Built data pipelines with Kafka, Spark, and Airflow at
 * Acme." read as a skills list, so Kafka was "only in the skills list").
 */
const LIST_LABEL_RE = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:[\w &/+.-]{1,30}:)?(?:\*\*)?\s*/;
function isListLine(line: string): boolean {
  const text = String(line ?? '');
  if (text.length > 2000 || /[!?\n]/.test(text)) return false;
  const body = text.replace(LIST_LABEL_RE, '').replace(/\.?\s*$/, '');
  const items = body.split(',');
  if (items.length < 3) return false;
  return items.every((raw) => {
    const item = raw.trim().replace(/^and\s+/i, '');
    return item.length >= 1 && item.length <= 40 && !/\.(?!\S)/.test(item) && item.split(/\s+/).length <= 4;
  });
}
/** A list that belongs to the project above it ("**Tools:** React, Node.js, Express, MongoDB, Redis, Stripe."). */
const PROJECT_LIST_RE = /^\s*(?:[-*]\s*\**|\*\*)(?:tools|tech(?:nolog(?:y|ies))?(?: used)?|stack|tech stack|built with)\s*:/i;
/** "Devops Skills: The candidate lists the following devops skills: Docker.", "devops: Docker." (the résumé's skills summary). */
const SKILLS_SENTENCE_RE = /^\s*[^.:]{0,60}\b(?:skills?|languages|frameworks|tools|technologies|devops|databases|cloud|ml|stack|platforms|libraries)\b[^.:]{0,60}:\s*(?:[^.:]{0,80}:\s*)?[^:]*$/i;
const OPENS_NO_RE = /^\W*(?:no\b|not\b|I (?:haven'?t|have not|never|don'?t))/i;
const SAYS_USES_IT_RE = /\bI use\b|\b(?:on|in|part of) my (?:stack|toolkit)\b/i;
const GENERIC_WORK_WORDS = new Set(['real-time', 'user-facing', 'open-source', 'cross-platform', 'ai-assisted', 'well-known', 'high-performance',
  // Résumé section, role and title words: "Full Stack Engineer Intern" names no work ("Docker's on my stack").
  'summary', 'experience', 'projects', 'project', 'technologies', 'skills', 'languages', 'education', 'leadership', 'achievements',
  'awards', 'certifications', 'stack', 'full', 'engineer', 'engineering', 'intern', 'internship', 'software', 'developer', 'senior',
  'junior', 'lead', 'head', 'manager', 'executive', 'technical', 'platform', 'interview', 'meeting', 'scholar', 'exchange', 'open',
  'source', 'science', 'portfolio', 'cloud', 'frontend', 'backend', 'systems', 'product', 'products', 'tools', 'work', 'engine']);

/**
 * The draft says yes to a tool the material names only in a skills list, and ties it to a named employer, project or
 * piece of work from the material: live 2026-11-27, the résumé lists Docker once, under "Backend & Systems", and 4 of
 * 26 answers said "like the FastAPI backend I built for the kiosk". The prompt rule against it was not followed, so the
 * work is cut from the answer in code (dropUnlinkedWork). A tool a project line or a sentence names (Redis in ShopCache) is linked
 * and left alone, and so is a yes that names no work.
 */
function unlinkedWorkWords(question: string, draft: string, material: string): string[] {
  const text = String(draft ?? '');
  if (!experienceThing(question) || OPENS_NO_RE.test(text)) return [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (!sentences.some((s, i) => SAYS_USED_IT_RE.test(s) || SAYS_USES_IT_RE.test(s) || (i === 0 && /^\W*(?:yes|yeah|yep)\b/i.test(s)))) return [];
  return unlinkedWorkCandidates(question, material).filter((w) => wordRe(w).test(text.toLowerCase()));
}

const escWord = (w: string) => w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escWord(w)}(?![\\p{L}\\p{N}])`, 'u');

/**
 * The named work of the material that a yes about this question's tool must not be tied to, whatever the answer says:
 * empty unless the material names the tool only in a skills list. The answer stream is held on these words before it
 * is shown (experienceStreamGate), so the part that does not depend on the answer is its own function.
 */
export function unlinkedWorkCandidates(question: string, material: string): string[] {
  const thing = experienceThing(question);
  if (!thing) return [];
  const names = (line: string) => thing.split(/\s+/).every((w) => wordRe(w).test(line.toLowerCase()));
  const lines = recordText(material).split(/\n+/).flatMap((l) => (isListLine(l) ? [l] : l.split(/(?<=[.!?])\s+/)));
  const isList = (l: string) => (isListLine(l) || SKILLS_SENTENCE_RE.test(l)) && !PROJECT_LIST_RE.test(l);
  const withThing = lines.filter(names);
  // Linked to work somewhere (a sentence or a project's tool list), or not in the material at all: not this case.
  if (!withThing.length || !withThing.every(isList)) return [];
  // Named work: a capitalised or hyphenated word of the material's prose and headings that no skills list has.
  const listWords = new Set(lines.filter((l) => isListLine(l) || SKILLS_SENTENCE_RE.test(l)).join(' ').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? []);
  const asked = String(question ?? '').toLowerCase();
  const work = new Set<string>();
  for (const line of lines) {
    if (isListLine(line) || SKILLS_SENTENCE_RE.test(line)) continue;
    const body = line.replace(/^[\s#>*-]+/, '');
    for (const m of body.matchAll(/(?<=\s|^|[(*"'_])([\p{Lu}][\p{L}\p{N}]*(?:-[\p{L}\p{N}]+)*|[\p{Ll}]+(?:-[\p{L}\p{N}]+)+)/gu)) {
      if ((m.index ?? 0) === 0 && !/^#/.test(line.trim())) continue; // a sentence's first word
      const w = m[1].toLowerCase();
      if (w.length < 4 || listWords.has(w) || GENERIC_WORK_WORDS.has(w) || asked.includes(w) || /^(?:the|this|that|with|from|built|owned|led)$/.test(w)) continue;
      work.add(w);
    }
  }
  return [...work];
}

export function tiesListedSkillToWork(question: string, draft: string, material: string): boolean {
  return unlinkedWorkWords(question, draft, material).length > 0;
}

/** ", like the FastAPI backend I built for the kiosk", ", such as ...", ", mostly around ..." up to the next comma. */
const EXAMPLE_CLAUSE_RE = /,\s+(?:like|such as|including|e\.g\.,?|for example|mostly around|especially|notably)\s[^,.!?]*/gi;

/**
 * The draft without the named work it ties a skills-list tool to (owner 2026-11-27: the checker's rewrite kept it,
 * "Docker is in my toolkit. The closest work is the kiosk build at Brightwave"). Deterministic: an example clause
 * naming that work is cut, else a later sentence naming it is dropped; the opening sentence and everything else stay
 * word for word. Returned as it is when nothing applies or the rest would be under four words.
 */
export function dropUnlinkedWork(question: string, draft: string, material: string): string {
  // The record never names the tool: there is no skills-list yes to keep clean, and the instructed "X isn't something
  // I've used yet. ... The closest thing I've worked on is ..." must keep its closest work (review 2026-11-30).
  if (absentVerdictThing(material)) return draft;
  const words = unlinkedWorkWords(question, draft, material);
  if (!words.length) return draft;
  const text = String(draft ?? '');
  const gistAt = text.indexOf('[[GIST]]');
  const body = (gistAt >= 0 ? text.slice(0, gistAt) : text).trim();
  const tail = gistAt >= 0 ? text.slice(gistAt) : '';
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = (t: string) => words.some((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'iu').test(t));
  // Each kept sentence keeps the whitespace that came before it (a paragraph break stays one): the answer stream has
  // already shown the text before a dropped sentence exactly as written.
  let out = '';
  const pieces = body.split(/((?<=[.!?])\s+)/);
  for (let p = 0; p < pieces.length; p += 2) {
    const sentence = pieces[p];
    const before = p > 0 ? pieces[p - 1] : '';
    let keep = '';
    if (!named(sentence)) keep = sentence;
    else {
      const cut = sentence.replace(EXAMPLE_CLAUSE_RE, (clause) => (named(clause) ? '' : clause)).replace(/\s*,?\s*$/, '').replace(/([^.!?])$/, '$1.');
      if (!named(cut)) keep = cut;
      else if (p === 0) keep = sentence;
    }
    if (keep) out += (out ? before : '') + keep;
  }
  out = out.trim();
  if (out === body || out.split(/\s+/).filter(Boolean).length < 4) return draft;
  return tail ? `${out}\n${tail}` : out;
}

/**
 * What the user's record says about the tool a "have you used X?" question asks about, decided in code (2026-11-29).
 * The answer prompt used to ask the model to work this out from one long conditional notice, among some forty other
 * rules, and live it missed a part of it in 2 to 6 of 26 answers a run whatever the wording. `absent`: the record never
 * names it. `listed`: only a skills list does. `used`: a sentence or a project's tool list names it, and `where` holds
 * up to two of those lines with the heading they sit under.
 */
export type ToolRecordVerdict = { thing: string; verdict: 'absent' | 'listed' | 'used'; where: string[] };

/** A word written as a name: "Docker", "AWS", "Node.js", "C++", "gRPC", "iOS", ".NET". */
const NAME_SHAPED_RE = /^(?:\p{Lu}[\p{L}\p{N}.+#-]*|\p{Ll}+\p{Lu}[\p{L}\p{N}.+#-]*|\p{Ll}[\p{L}\p{N}-]*[.+#][\p{L}\p{N}.+#]*|\.\p{Lu}[\p{L}\p{N}]*)$/u;
/** What may follow the tool's name without changing which tool is asked about ("a lot", "recently", "as a cache"). */
const QUALIFIER_RE = /^(?:(?:a lot|a bit|a little|much|before|recently|lately|yet|at all|well|extensively|professionally|personally|yourself|hands-on|in production|in prod|at work|at scale|day to day|day-to-day|here|there|too|either|though)(?:\s+|$))*(?:(?:for|in|on|at|with|as|to|from|during|when|while|since|before|after)\b.*)?$/i;
/** After "how is your <tool>": "How are your Python skills?", "How is your Python these days?". Used only for that form (NATIVELY_HOW_IS_YOUR_TOOL), so "Have you used Docker currently?" is read as before. */
const HOW_IS_YOUR_QUALIFIER_RE = /^(?:(?:skills?|knowledge|level|these days|nowadays|lately|now|at the moment|currently|today|experience|before|at all|much|professionally|in production)(?:\s+|$))*$/i;
/** The company in front of a product's name: "AWS Lambda" is Lambda, "Apache Spark" is Spark. */
const VENDOR_WORDS = new Set(['aws', 'amazon', 'apache', 'google', 'azure', 'microsoft', 'ms', 'gcp', 'oracle', 'ibm', 'hashicorp', 'adobe', 'atlassian']);
/** Words of a tool's name that any résumé has: "Data" in "Data Studio" says nothing about it. */
const ORDINARY_NAME_PARTS = new Set(['data', 'web', 'cloud', 'server', 'service', 'services', 'studio', 'visual', 'team', 'teams', 'native',
  'test', 'testing', 'code', 'design', 'power', 'analytics', 'manager', 'management', 'suite', 'tools', 'platform', 'database', 'project', 'business', 'marketing', 'sales', 'time', 'unit', 'open']);
/** Two spellings of one tool, each side a name people say for the other. Kept to exact synonyms. */
const TOOL_ALIASES: string[][] = [
  ['k8s', 'kubernetes'], ['js', 'javascript'], ['ts', 'typescript'], ['go', 'golang'], ['postgres', 'postgresql'],
  ['mongo', 'mongodb'], ['node', 'node.js', 'nodejs'], ['react', 'react.js', 'reactjs'], ['vue', 'vue.js', 'vuejs'],
  ['next', 'next.js', 'nextjs'], ['.net', 'dotnet'], ['c#', 'csharp'], ['c++', 'cpp'], ['gcp', 'google cloud'],
  ['aws', 'amazon web services'], ['sklearn', 'scikit-learn'], ['py', 'python'],
];
const escRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = (name: string) => name.trim().split(/\s+/).map(escRe).join('\\s+');
/**
 * The record names exactly this tool. A short name ("Go", "C", "R") is matched in its own case and with no hyphen
 * beside it: "go-to-market" and "C++" do not name Go or C. A longer one ignores case and may carry a suffix
 * ("Docker-based", "Redis-backed"). Never a dotted continuation: "Node.js" is not "Node" here (the alias list is).
 */
function namedRe(name: string): RegExp {
  const short = name.replace(/[^\p{L}\p{N}]/gu, '').length < 4;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}.+#-])${phraseRe(name)}(?![\\p{L}\\p{N}+#])(?!\\.[\\p{L}\\p{N}])${short ? '(?!-)' : ''}`, short ? 'u' : 'iu');
}
/** "Scalable" is no Scala and "excellent" no Excel: ordinary words that begin like a tool (2026-12-26). */
const NO_TOOL_RE = /^(?:scalab|excell|reacti|reacted|swiftly|swiftness|springtime|springboard|express(?:ed|es|ing|ion|ly)|spark(?:ed|ing|le)|consult|slacke|linearly|flutter(?:ed|ing))/;

/** The record has something close to the name without naming it: another case, a compound, a longer or shorter word. */
function nearlyNamed(name: string, text: string): boolean {
  const lower = text.toLowerCase();
  const loose = (n: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${phraseRe(n)}(?![\\p{L}\\p{N}])`, 'iu');
  if (loose(name).test(text)) return true;
  const n = name.toLowerCase();
  for (const group of TOOL_ALIASES) {
    if (group.includes(n) && group.some((other) => other !== n && loose(other).test(text))) return true;
  }
  const words = n.split(/\s+/);
  if (words.length > 1) return lower.split(/\n+/).some((line) => words.every((w) => loose(w).test(line)));
  return lower.split(/[^\p{L}\p{N}.+#]+/u).some((raw) => {
    const t = raw.replace(/\.+$/, '');
    // A short name inside a longer one is close enough to stop a "no": SQL in PostgreSQL and SQLite, Git in GitHub,
    // CSS in TailwindCSS. Someone who lists those has used it.
    if (n.length < 4) return t !== n && (t.startsWith(n) || t.endsWith(n));
    return t.length >= 4 && t !== n && ((t.startsWith(n) && !NO_TOOL_RE.test(t)) || n.startsWith(t));
  });
}

/**
 * What the question asks about, read strictly: the run of name-shaped words after the verb ("Docker" in "Have you used
 * Docker a lot?", "AWS Lambda", "Node.js"), what follows it, and whether a "the/a/our" came first. A word not written
 * as a name ("remotely", "coding", "docker" from speech-to-text) is `lower`: it can be found in the record, never
 * declared missing from it.
 */
function askedTool(question: string): { name: string[]; lower: string; rest: string; determiner: boolean } | null {
  const q = String(question ?? '');
  const pointing = pronounExperienceSubject(q);
  if (pointing) return { name: pointing.subject.split(/\s+/), lower: '', rest: '', determiner: false };
  const m = execExperience(q);
  if (!m) return null;
  const after = q.slice(m.index + m[0].length).replace(/^\s*(?:with|in|on|using|anything with|something with|any)?\s*/i, '');
  const text = (after || m[0].replace(/^.*\bdo you (?:know|use)\s+/i, '')).split(/[?!]|\.(?=\s|$)/)[0];
  const words = text.split(/\s+/).map((raw) => raw.replace(/^[("']+|[)"',;:!?]+$/g, '').replace(/\.$/, '')).filter(Boolean);
  let i = 0;
  let determiner = false;
  if (words[i] && /^(?:the|a|an|our|your|my|this|that|these|those|any|some)$/i.test(words[i])) { determiner = true; i++; }
  if (!words[i] || POINTING.has(words[i].toLowerCase())) return null;
  const name: string[] = [];
  while (i < words.length && name.length < 3 && NAME_SHAPED_RE.test(words[i])) name.push(words[i++]);
  if (name.length) return { name, lower: '', rest: words.slice(i).join(' '), determiner };
  return { name: [], lower: words[i].toLowerCase(), rest: words.slice(i + 1).join(' '), determiner };
}

const TOOL_SHAPED_RE = /[\p{Ll}\p{N}][\p{Lu}]|[\p{N}.+#]|^\p{Lu}{2,}$|^\p{Ll}+\p{Lu}/u;

/**
 * Any word of the question, a resolver bracket included, is a known tool or language ("Python, how long have you
 * used it?", "Kubernetes, have you run it in production? (referring to: ...)", "have you worked with dbt?").
 * Known names only: a word merely written like a tool is not one ("the UK", "an IT team", "a 2m budget", "SEO").
 * A name that is also an ordinary word ("go", "express", "spring") counts only when it is capitalised.
 */
const EXTRA_TOOL_WORD_RE = new RegExp(`^(?:${HOW_IS_YOUR_EXTRA_TOOLS.filter((t) => t !== 'r' && !t.includes(' ')).join('|')})$`, 'i');
export function mentionsToolWord(question: string): boolean {
  const q = String(question ?? '');
  if (/\bpower bi\b/i.test(q)) return true;
  return (q.match(/[\p{L}\p{N}][\p{L}\p{N}.+#-]*/gu) ?? []).some((raw) => {
    const w = raw.replace(/[.-]+$/, ''); const lower = w.toLowerCase();
    if (!KNOWN_TOOL_WORDS.has(lower) && !EXTRA_TOOL_WORD_RE.test(w)) return false;
    return !ORDINARY_WORD_TOOLS.has(lower) || /^\p{Lu}/u.test(w);
  });
}

/** "Do you know Maria?", "Do you know Sarah Chen?": a name under "do you know" that is not written like a tool, nor a known one. */
export function asksAboutPerson(question: string): boolean {
  const q = String(question ?? '');
  if (!/\bd(?:o|id|oes) you know\b/i.test(q) || pronounExperienceSubject(q)) return false;
  const asked = askedTool(q);
  if (!asked || !asked.name.length) return false;
  if (asked.name.some((w) => TOOL_SHAPED_RE.test(w) || VENDOR_WORDS.has(w.toLowerCase()))) return false;
  return !asked.name.some((w) => KNOWN_TOOL_WORDS.has(w.toLowerCase()));
}

/**
 * The question asks about something written as a name ("Are you comfortable with Docker?"), not about terms, a day or
 * a way of working ("...with net-30 terms?", "...with Friday delivery?", "...with relocating?"). The one case where a
 * tool reading may take the place of the preference notice.
 */
export function asksAboutNamedTool(question: string): boolean {
  const asked = askedTool(question);
  return Boolean(asked && asked.name.length && !asked.determiner && !asked.name.some(isCalendarWord));
}

/** Where the record names the tool: in a skills list (`listed`), and the lines of work that name it (`where`). */
function locateInRecord(named: RegExp, text: string): { listed: boolean; where: string[] } {
  const plain = (line: string) => line.replace(/^[\s#>*-]+/, '').replace(/\*\*/g, '').trim();
  let heading = '';
  let listed = false;
  const where: string[] = [];
  for (const raw of text.split(/\n+/)) {
    if (/^\s*#{1,6}\s/.test(raw)) { heading = plain(raw); if (!named.test(raw)) continue; }
    const parts = isListLine(raw) ? [raw] : raw.split(/(?<=[.!?])\s+/);
    // A bare list inside a line of work ("2023 to now: Tern Logistics. Python, PostgreSQL, RabbitMQ. Built the tracking
    // API.") is that job's stack, not the skills list (2026-12-17: "Have you worked with RabbitMQ?" was told "no job
    // or project names it" and the answer left the employer out, in every recording). Read that way only when the
    // line is plainly a line of work: it opens with something that is neither a list nor a skills label, no sentence
    // before the list is a skills sentence ("Skills: Python, SQL. Also Terraform, AWS, Kafka." stays a skills list),
    // and the opening carries a year or the line also has a sentence that says what was done.
    const isSkills = (p: string) => isListLine(p) || SKILLS_SENTENCE_RE.test(p);
    const opening = parts.length > 1 && !isSkills(parts[0]) && !SKILLS_SENTENCE_RE.test(raw) ? plain(parts[0]).replace(/[.!?]+$/, '') : '';
    const saysWork = (p: string) => !isSkills(p) && plain(p).split(/\s+/).length >= 4;
    const entryOpening = opening && (/\b(?:19|20)\d{2}\b/.test(opening) || parts.slice(1).some(saysWork)) ? opening : '';
    for (const [index, part] of parts.entries()) {
      if (!named.test(part)) continue;
      if (entryOpening && index > 0 && isListLine(part) && !SKILLS_SENTENCE_RE.test(part) && !parts.slice(0, index).some((p) => SKILLS_SENTENCE_RE.test(p))) {
        const entry = `${entryOpening}: ${plain(part)}`.slice(0, 220);
        if (where.length < 2 && !where.includes(entry)) where.push(entry);
        continue;
      }
      if ((isListLine(part) || SKILLS_SENTENCE_RE.test(part)) && !PROJECT_LIST_RE.test(part)) { listed = true; continue; }
      const line = plain(part).slice(0, 220);
      const entry = heading && heading !== line ? `${heading}: ${line}` : line;
      if (where.length < 2 && !where.includes(entry)) where.push(entry);
    }
  }
  return { listed, where };
}

const CALENDAR_WORDS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february', 'march',
  'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']);
/**
 * A day, a month or a holiday, written with a capital like a name. The plural counts too (2026-12-18): "Have you worked
 * Sundays?" was read as a tool called Sundays, and the request said "Sundays is nowhere in the user's record, so they
 * have not used it. First: 'No, I haven't used Sundays.'" NATIVELY_CALENDAR_PLURAL_NOT_TOOL=0 reads only the singular.
 */
const HOLIDAY_WORDS = new Set(['christmas', 'easter', 'holiday', 'holidays', 'weekend', 'weekends']);
function isCalendarWord(word: string): boolean {
  const w = word.toLowerCase();
  if (CALENDAR_WORDS.has(w)) return true;
  if (process.env.NATIVELY_CALENDAR_PLURAL_NOT_TOOL === '0') return false;
  return HOLIDAY_WORDS.has(w) || (w.endsWith('s') && CALENDAR_WORDS.has(w.slice(0, -1)));
}

/**
 * `wholeRecord` false: the record text is only part of the résumé (a large one handed over in passages, or one cut to
 * fit), so that it does not name the tool proves nothing and `absent` is never returned.
 *
 * `absent` is the one verdict the app then enforces on the answer, so it is returned only when the code is sure
 * (review 2026-11-30: "Have you used Docker a lot?" asked about a tool named "Docker a lot", was `absent`, and a true
 * "Yes, I used Docker Compose at ..." was replaced with "I haven't used Docker a lot."). Null, and the general notice,
 * whenever it is not: a word not written as a name, a name followed by anything but a qualifier, two tools in one
 * question, or a record that has something close to the name (Postgres for PostgreSQL is found through the alias
 * list; "go-to-market" for Go, "JavaScript" for Java and "Docker Swarm" beside Docker are not answers either way).
 */
export function toolRecordVerdict(question: string, record: string, wholeRecord = true): ToolRecordVerdict | null {
  const asked = askedTool(question);
  if (!asked || !String(record ?? '').trim()) return null;
  if (asksAboutPerson(question)) return null;
  const text = recordText(record);
  if (!QUALIFIER_RE.test(asked.rest.trim()) && !(usesLooseToolForm(String(question ?? '')) && HOW_IS_YOUR_QUALIFIER_RE.test(asked.rest.trim()))) return null;
  const found = (thing: string, named: RegExp): ToolRecordVerdict | null => {
    const at = locateInRecord(named, text);
    if (at.where.length) return { thing, verdict: 'used', where: at.where };
    if (!at.listed) return null;
    // Only a skills list names it exactly, but a line of work has something close ("Docker" listed, "Dockerised
    // the API" in a job): not "no job or project names it".
    return nearlyNamed(thing, text.split(/\n+/).filter((l) => !isListLine(l) && !SKILLS_SENTENCE_RE.test(l) && !named.test(l)).join('\n'))
      ? null : { thing, verdict: 'listed', where: [] };
  };
  if (!asked.name.length) {
    // Not written as a name: found only where the record writes it as one, and not as a line's first word.
    const w = asked.lower;
    if (asked.determiner || w.length < 2 || NOT_A_TOOL.has(w) || GENERIC_WORK_WORDS.has(w)) return null;
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}.+#-])(${escRe(w)})(?![\\p{L}\\p{N}+#])(?!\\.[\\p{L}\\p{N}])`, 'iu');
    let written = '';
    for (const line of text.split(/\n+/)) {
      const body = line.replace(LIST_LABEL_RE, '').replace(/^[\s#>*-]+/, '');
      for (const m of body.matchAll(new RegExp(re.source, 'giu'))) {
        const at = (m.index ?? 0) + m[0].length - m[1].length;
        if (m[1] !== m[1].toLowerCase() && (at > 0 || isListLine(line))) { written = m[1]; break; }
      }
      if (written) break;
    }
    return written ? found(written, namedRe(written)) : null;
  }
  const full = asked.name.join(' ');
  // A day or a month is written like a name and is never a tool ("Are you good with Friday?").
  if (asked.name.some(isCalendarWord)) return null;
  const vendorless = asked.name.filter((w, i) => !(i < asked.name.length - 1 && VENDOR_WORDS.has(w.toLowerCase()))).join(' ');
  const names = [...new Set([full, vendorless])];
  for (const name of names) {
    // Without its vendor the name must be written as asked: "Lambda", not the "analytics" of "Google Analytics".
    const named = name === full ? namedRe(name) : new RegExp(namedRe(name).source, 'u');
    if (name !== full && (GENERIC_WORK_WORDS.has(name.toLowerCase()) || NOT_A_TOOL.has(name.toLowerCase()))) continue;
    const hit = locateInRecord(named, text);
    if (hit.listed || hit.where.length) return found(name, named);
  }
  // The other spelling, when it is long enough to be read without its case ("Kubernetes" for K8s, "PostgreSQL" for
  // Postgres); a short one ("Go", "JS") only stops an `absent` below.
  const aliases = TOOL_ALIASES.filter((g) => names.some((n) => g.includes(n.toLowerCase()))).flat()
    .filter((a) => !names.some((n) => n.toLowerCase() === a) && a.replace(/[^a-z0-9]/g, '').length >= 4);
  for (const alias of aliases) {
    const named = namedRe(alias);
    const hit = locateInRecord(named, text);
    if (hit.listed || hit.where.length) return found(full, named);
  }
  // A shorter name the record does have ("Docker" for "Docker Swarm", "React" for "React Native"): not sure either way.
  for (let n = asked.name.length - 1; n >= 1; n--) {
    const prefix = asked.name.slice(0, n);
    if (prefix.every((w) => VENDOR_WORDS.has(w.toLowerCase()))) continue;
    if (namedRe(prefix.join(' ')).test(text)) return null;
  }
  if (!wholeRecord || names.some((n) => nearlyNamed(n, text))) return null;
  const ordinary = (w: string) => VENDOR_WORDS.has(w) || GENERIC_WORK_WORDS.has(w) || NOT_A_TOOL.has(w) || ORDINARY_NAME_PARTS.has(w);
  if (names.some((n) => relatedToolNamed(n, text, ordinary))) return null;
  return { thing: full, verdict: 'absent', where: [] };
}

/** How the answer prompt says the record never names the tool (prompt-composer toolVerdictNotice). denyUnbackedYes reads it back. */
export const absentVerdictLead = (thing: string): string => `Checked for you: ${thing} is nowhere in the user's record above`;
const ABSENT_VERDICT_RE = /\(Checked for you: (.{1,80}?) is nowhere in the user's record above/;

/**
 * How the "no" is worded for a tool the record never names (owner 2026-11-30: one fixed "I haven't worked with X
 * directly." on every such answer read as a template). The sentence follows how the question was asked ("how
 * comfortable are you with X?" is not answered the way "have you used X?" is) and, within one way of asking, changes
 * with the tool, so three such questions in a meeting do not open alike. Picked in code and quoted to the model:
 * every one says plainly that they have not, none says "in production" or "much" (which say they have, a little), and
 * each opens in a way unbackedYesOpening reads as a no, so the stream shows it at once.
 */
const ABSENT_OPENINGS: Array<{ asked: RegExp; say: Array<(t: string) => string> }> = [
  // "How is your Python?" (2026-12-18). Its own wordings: "so not very" answers "how comfortable", not "how is".
  { asked: /\bhow(?:'s|\u2019s| is| are| good is| good are| strong is| strong are| solid is| rusty is| fluent is| would you rate| do you rate| would you describe) your\b/i,
    say: [(t) => `Honestly, I'm not hands-on with ${t}.`, (t) => `${t} isn't something I've worked with.`, (t) => `I haven't worked with ${t} myself.`, (t) => `I haven't used ${t}, to be honest.`] },
  { asked: /\bhow (?:comfortable|familiar|experienced|proficient|confident|strong) are you\b|\bare you (?:comfortable|familiar|experienced|proficient|confident)\b/i,
    say: [(t) => `Honestly, I'm not hands-on with ${t}.`, (t) => `Not hands-on, I haven't used ${t} myself.`, (t) => `I haven't used ${t} myself, so not very.`] },
  { asked: /\bexperience (?:(?:do you have|have you (?:got|had)) )?(?:with|in|using|on)\b/i,
    say: [(t) => `I don't have hands-on experience with ${t}.`, (t) => `No hands-on experience with ${t}, honestly.`, (t) => `I haven't had hands-on time with ${t}.`] },
  { asked: /\bdo you know\b/i,
    say: [(t) => `I know what ${t} is, but I haven't built with it.`, (t) => `I know of ${t}, but I haven't used it myself.`, (t) => `Only from the outside, I haven't used ${t} myself.`] },
  { asked: /\b(?:worked|working|work) (?:with|on|in)\b/i,
    say: [(t) => `No, I haven't worked with ${t}.`, (t) => `I haven't worked with ${t} myself.`, (t) => `${t} isn't something I've worked with yet.`, (t) => `Honestly, I haven't worked with ${t}.`] },
  { asked: /\b(?:run|deployed|operated|shipped)\b/i,
    say: [(t) => `No, I haven't run ${t} myself.`, (t) => `I haven't run ${t} myself.`, (t) => `${t} isn't something I've run yet.`] },
];
const ABSENT_OPENINGS_USED: Array<(t: string) => string> = [
  (t) => `No, I haven't used ${t}.`, (t) => `I haven't used ${t} myself.`, (t) => `${t} isn't something I've used yet.`, (t) => `Honestly, I haven't used ${t}.`,
];
/** How the sentence about the nearest real work starts: the same lead on every such answer read as a template too. */
const CLOSEST_LEADS = ["The closest I've done is", "The closest thing I've worked on is", "The nearest I've come is", "The closest work I've done is"];

/** A small stable number from the tool's name: the same tool always gets the same wording, different tools differ. */
function wordingIndex(thing: string, salt: number, size: number): number {
  let h = salt;
  for (const ch of thing.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) % 9973;
  return h % size;
}

/** The opening sentence for a tool the record never names, fitted to how the question was asked. */
export function absentOpening(question: string, thing: string): string {
  // The question itself, not what the interviewer said before it ("We run Kafka here. Have you used it?").
  // and not anything that follows it: the last sentence that asks, else the last sentence.
  const sentences = String(question ?? '').split(/(?<=[.!?])\s+/).filter(Boolean);
  const asked = sentences.filter((x) => execExperience(x) !== null).pop() ?? sentences.pop() ?? '';
  const pool = ABSENT_OPENINGS.find((o) => o.asked.test(asked))?.say ?? ABSENT_OPENINGS_USED;
  return pool[wordingIndex(thing, 7, pool.length)](thing);
}

/** How the sentence about the nearest real work starts for this tool. */
export function closestLead(thing: string): string {
  return CLOSEST_LEADS[wordingIndex(thing, 3, CLOSEST_LEADS.length)];
}

/** The opening the answer prompt quoted for a tool nowhere in the record, or '' when it quoted none. */
export function absentVerdictOpening(material: string): string {
  const m = /\(Checked for you: .{1,80}? is nowhere in the user's record above[^)]{0,400}?\bFirst: "([^"\n]{4,160})"/.exec(String(material ?? ''));
  return m?.[1] ?? '';
}
const OPENS_YES_RE = /^\W*(?:yes|yeah|yep|absolutely|definitely|of course)\b/i;
const NEGATES_RE = /\b(?:haven'?t|have not|hasn'?t|never|not (?:directly|yet|used|worked|hands-on|something I)|isn'?t (?:something|in my|part of my)|no (?:direct|hands-on|production))\b/i;
const FIRST_PERSON_RE = /\b(?:I|I'm|I've|I'd|I'll|my|we|we've|our)\b/;
/** A sentence about the nearest real work, however it starts (closestLead). */
const CLOSEST_SENTENCE_RE = /^\W*(?:the |my )?(?:closest|nearest)\b/i;

/**
 * The verdict the answer prompt carries under its question, read back from the prompt: the one thing that says the
 * in-code cleanups apply to this answer, and to which tool (review 2026-11-30: the cleanups and the stream gate each
 * re-read the heard question, the notice was built from the resolved one, and the three disagreed).
 */
export type VerdictNotice = { verdict: 'absent' | 'listed' | 'used'; thing: string };
const LISTED_VERDICT_RE = /\(Checked for you: (.{1,80}?) is in the user's skills list above, and no job or project there names it\./;
const USED_VERDICT_RE = /\(Checked for you: the user's record above names (.{1,80}?) here: "/;
export function verdictNoticeOf(material: string): VerdictNotice | null {
  const text = String(material ?? '');
  const absent = ABSENT_VERDICT_RE.exec(text)?.[1];
  if (absent) return { verdict: 'absent', thing: absent };
  const listed = LISTED_VERDICT_RE.exec(text)?.[1];
  if (listed) return { verdict: 'listed', thing: listed };
  const used = USED_VERDICT_RE.exec(text)?.[1];
  return used ? { verdict: 'used', thing: used } : null;
}
/** The question the cleanups read the tool from: the notice's tool, not the heard wording. */
export const verdictQuestion = (notice: VerdictNotice): string => `Have you used ${notice.thing}?`;

/** The tool the answer prompt said is nowhere in the record, or '' when it said no such thing. */
export function absentVerdictThing(material: string): string {
  return ABSENT_VERDICT_RE.exec(String(material ?? ''))?.[1] ?? '';
}

export const opensWithNo = (text: string): boolean => OPENS_NO_RE.test(String(text ?? ''));

function unbackedYesRules(thing: string) {
  const names = (s: string) => thing.split(/\s+/).every((w) => wordRe(w).test(s.toLowerCase()));
  // The yes has to be about the asked tool, with the tool (or, in the opening sentence, "it") as what was used:
  // "I've used Docker a lot. Kafka itself I haven't run." and "Cassandra is a different world from the SQL work I've
  // done" are not one. Measured on 1,369 live answers from the earlier runs: this fired on none that did not say it.
  const t = thing.split(/\s+/).map(escWord).join('\\s+');
  const obj = (i: number) => (i === 0 ? `(?:${t}|it|that|them)` : `(?:${t})`);
  const says = (i: number) => new RegExp(
    `\\bI(?:'ve| have)? (?:also |mostly |mainly )?(?:used?|worked (?:with|on|in)|built (?:with|on|in)|run|ran|deployed (?:to|on|with)|shipped (?:with|on)|set up|been using|written|wrote)(?: [\\w-]+){0,2}? ${obj(i)}(?![\\p{L}\\p{N}])`
    + `|\\bI(?:'m| am) (?:very |quite |pretty |fairly )?(?:comfortable|experienced|proficient|familiar|fluent) (?:with|in) ${obj(i)}(?![\\p{L}\\p{N}])`
    + `|\\b(?:I(?:'ve| have) |my )(?:[\\w-]+ ){0,3}experience (?:with|in) ${obj(i)}(?![\\p{L}\\p{N}])`, 'iu');
  // A "never" or "not" after the claim does not take it back: "I've used GraphQL for years and never had a problem
  // with it" is a yes (review 2026-11-30). One before it does: "I haven't run it in production, though I've used it ...".
  const claims = (s: string, i: number) => {
    if (i === 0 && OPENS_YES_RE.test(s)) return true;
    const said = says(i).exec(s);
    if (!said) return false;
    const negated = NEGATES_RE.exec(s);
    return !negated || negated.index > said.index;
  };
  // After a made-up yes the sentences around it describe the made-up use, so only two kinds stay: what the tool is
  // ("It's a ...", "Jest is a ...") and the closest real work ("The closest I've done is ...").
  const defines = new RegExp(`^\\W*(?:it(?:'s| is)|${t}(?:'s| is)) `, 'iu');
  const kept = (s: string, i: number) => !claims(s, i) && !/\?\s*$/.test(s)
    && ((defines.test(s) && !FIRST_PERSON_RE.test(s)) || (CLOSEST_SENTENCE_RE.test(s) && !names(s)));
  return { claims, kept };
}

/**
 * How an answer opens when the answer prompt said the tool is nowhere in the record: `none` when it said no such
 * thing, `no` when the opening sentence says they have not and claims nothing (denyUnbackedYes then leaves the answer
 * alone), `yes` when the opening sentence claims it, `neither` otherwise (a later sentence may still claim it). The answer stream decides
 * from this what it may show before the answer has finished (experienceStreamGate).
 */
export function unbackedYesOpening(text: string, material: string): 'none' | 'no' | 'yes' | 'neither' {
  const thing = absentVerdictThing(material);
  if (!thing) return 'none';
  const body = String(text ?? '').trim();
  const first = body.split(/(?<=[.!?])\s+/)[0] ?? '';
  const claims = unbackedYesRules(thing).claims(first, 0);
  if (OPENS_NO_RE.test(body) || (NEGATES_RE.test(first) && !claims)) return 'no';
  return claims ? 'yes' : 'neither';
}

/**
 * The answer said yes about a tool the answer prompt had just been told is nowhere in the record: the yes is replaced
 * in code with the "no" the prompt quoted for that question (absentOpening), keeping only the sentences that say what it is and the closest
 * real work. No model call (owner's decision 2026-11-29: the right answer without a second pass,
 * which is why the claim verifier no longer runs here). Live on the code-decided prompt it did not happen in 39
 * answers; before it, "I've worked with GraphQL on the client side, wiring React frontends to it" did, and another
 * model may do it more. Only when the prompt carried that verdict: with no verdict, or a "listed" or "used" one, the
 * answer is returned as it is. The [[GIST]] line summarised the yes and goes with it.
 */
export function denyUnbackedYes(answer: string, material: string): string {
  const thing = absentVerdictThing(material);
  if (!thing) return answer;
  const text = String(answer ?? '');
  const gistAt = text.indexOf('[[GIST]]');
  const body = (gistAt >= 0 ? text.slice(0, gistAt) : text).trim();
  // An opening that says they have not ("I haven't...", "Honestly, I haven't worked with it") is the answer asked for:
  // left alone whatever follows, which also lets the stream show it at once (unbackedYesOpening).
  if (!body || unbackedYesOpening(body, material) === 'no') return answer;
  // With a code block: only the prose before it is read, and the block goes with a made-up yes (it shows the made-up
  // use). It used to be left whole, so the stream showed the "no" and the final text put the yes back (review 2026-11-30).
  const fenceAt = body.indexOf('```');
  const sentences = (fenceAt >= 0 ? body.slice(0, fenceAt) : body).trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  const { claims, kept } = unbackedYesRules(thing);
  if (!sentences.some(claims)) return answer;
  return [absentVerdictOpening(material) || `I haven't worked with ${thing} directly.`, ...sentences.filter(kept)].join(' ');
}
