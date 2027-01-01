// electron/llm/relatedTools.ts
//
// "Have you worked with LLMs?" was answered "No, I haven't worked with LLMs." for a résumé that says
// "Built an LLM-powered support assistant" (2026-12-25). The verdict "nowhere in the record" is
// enforced on the answer, so it must not be given while the record names the tool in another
// spelling ("LLM", "RESTful", "PowerBI", "Photoshop" for "Adobe Photoshop") or something that cannot
// be used without it ("Postgres" and SQL, "React" and JavaScript, "S3" and AWS).

/** What the record may say instead of the name asked about. Reading one of these only stops the "no". */
const IMPLIED_BY: Array<[RegExp, RegExp]> = [
  [/^(?:aws|amazon|amazon web services)$/, /\b(?:s3|ec2|lambda|dynamodb|cloudformation|fargate|redshift|kinesis|sagemaker|cloudwatch|sqs|sns|rds|ecs|eks|athena|bedrock|aurora)\b/],
  [/^(?:gcp|google cloud(?: platform)?)$/, /\b(?:bigquery|gke|firestore|cloud run|cloud functions|pub\/sub|vertex ai|dataflow)\b/],
  [/^(?:t-|ms |ansi )?sql$|^sql /, /\b(?:postgres\w*|oracle|bigquery|redshift|snowflake|mariadb|aurora|dbt|databases?)\b/],
  [/^nosql\b/, /\b(?:mongo\w*|dynamodb|cassandra|couch\w*|redis|firestore|firebase|hbase|neo4j)\b/],
  [/^(?:javascript|java script|js|ecmascript|es6)$/, /\b(?:typescript|react|angular|vue|svelte|node|nodejs|nextjs|next\.js|nuxt|expressjs|express\.js|jquery|electron|redux)\b/],
  [/^(?:html5?|css3?)$/, /\b(?:front-?end|web (?:pages?|sites?|apps?)|websites?|react|angular|vue|svelte|tailwind|bootstrap|sass|scss|wordpress|landing pages?)\b/],
  [/^python(?: ?\d[\d.]*)?$/, /\b(?:django|flask|fastapi|pandas|numpy|scipy|pytorch|tensorflow|scikit-learn|sklearn|pyspark|jupyter|pytest)\b/],
  [/^java(?: ?\d+)?$/, /\b(?:spring|hibernate|junit|maven|gradle|jvm|jee|j2ee|tomcat|quarkus)\b/],
  [/^ruby$/, /\brails\b/],
  [/^php$/, /\b(?:laravel|symfony|wordpress|drupal|magento)\b/],
  [/^(?:c#|csharp|c sharp|\.net|dotnet)$/, /(?:\basp\.net|\.net\b|\bdotnet|\bblazor|\bc#|\bunity\b|\bwpf\b|\bentity framework)/],
  [/^linux$|^unix$/, /\b(?:linux|unix|ubuntu|debian|centos|red ?hat|rhel|fedora|bash|shell scripts?)\b/],
  [/^(?:docker|containers?)$/, /\b(?:kubernetes|k8s|helm|containers?|containeri[sz]\w*|docker\w*)\b/],
  [/^ci[ /-]?cd$/, /\b(?:jenkins|github actions|gitlab|circleci|travis|teamcity|argo\w*|azure devops|continuous (?:integration|delivery|deployment)|(?:build|release|deployment) pipelines?)\b/],
  [/^(?:llms?|large language models?|gen ?ai|generative ai)$/, /\b(?:llms?|gpt[\w.-]*|chatgpt|openai|anthropic|claude|gemini|llama|mistral|langchain|language models?|generative|prompt engineering|rag)\b/],
  [/^rest(?:ful)?(?: (?:apis?|services?))?$/, /\brestful\b|\brest[ -](?:apis?|services?|endpoints?|interfaces?)\b/],
  [/^rag$/, /\b(?:retrieval|vector (?:search|database|store)s?|embeddings?|pinecone|weaviate|qdrant)\b/],
  [/^(?:agile|scrum|kanban)$/, /\b(?:agile|scrum|kanban|sprints?|stand-?ups?|jira)\b/],
  [/^etls?$/, /\b(?:data pipelines?|airflow|fivetran|dbt|informatica|talend|data (?:warehouse|integration))\b/],
  [/^(?:ms |microsoft )?(?:office|excel)(?: 365)?$/, /\b(?:excel|spreadsheets?|pivot tables?|vlookup|microsoft office|ms office|office 365|google sheets)\b/],
];

const compact = (text: string): string => text.replace(/[\s.\-/]+/g, '');
const singular = (word: string): string => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

/** The same name with what is written onto it: "PostgreSQL", "AngularJS", "SpringBoot", "Unity3D". */
const ENDING_RE = /^(?:s|js|ts|sql|ql|db|api|boot|native|v?\d[\d.]*d?)$/;
/** "Reactivation" is no React, "scalable" no Scala; a name of seven letters or more starts no other word. */
const isToolWord = (token: string, name: string): boolean =>
  singular(token) === singular(name) || (token.startsWith(name) && (name.length >= 7 || ENDING_RE.test(token.slice(name.length))));
/** "Experience in design" is no InDesign, "worked as an analyst" no Asana. */
const SMALL_WORD_RE = /^(?:.|an?|as|at|be|by|do|if|in|is|it|my|no|of|on|or|so|to|up|us|we|and|for|the|our)$/;

/** The name written apart or together: "Power BI" and "PowerBI", "Github-Actions" and "GitHub Actions". Whole words
 *  only: with all spaces taken out, "opportunity" held Unity and "as an analyst" Asana (2026-12-26). */
function writtenApart(joined: string, wordsAsked: number, line: string): boolean {
  const tokens = line.split(/[^\p{L}\p{N}+#]+/u).filter(Boolean);
  return tokens.some((first, i) => {
    let run = first;
    if (isToolWord(run, joined)) return true;
    if (SMALL_WORD_RE.test(first)) return false;
    for (let n = 1; n <= Math.max(1, wordsAsked) && i + n < tokens.length; n++) {
      run += tokens[i + n];
      if (run === joined) return true;
      if (run.length >= joined.length) return false;
    }
    return false;
  });
}

/** `ordinary` says which words of a longer name mean nothing alone: a company's, or "Data", "Server", "Web". */
export function relatedToolNamed(name: string, record: string, ordinary: (word: string) => boolean): boolean {
  const asked = name.toLowerCase().trim();
  const text = record.toLowerCase();
  const words = asked.split(/\s+/);
  const tokens = text.split(/[^\p{L}\p{N}+#]+/u).filter(Boolean);
  if (words.length === 1 && tokens.some((t) => singular(t) === singular(asked))) return true;
  const joined = compact(asked);
  if (joined.length >= 5 && text.split('\n').some((line) => writtenApart(joined, words.length, line))) return true;
  if (words.length > 1 && words.some((w) => w.length >= 4 && w !== 'rest' && !ordinary(w) && tokens.some((t) => isToolWord(t, singular(w))))) return true;
  return IMPLIED_BY.some(([tool, sign]) => tool.test(asked) && sign.test(text));
}
