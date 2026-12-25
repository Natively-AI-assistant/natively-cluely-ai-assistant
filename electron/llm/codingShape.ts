// electron/llm/codingShape.ts
//
// WHAT a coding turn asked for, decided in code (2026-09-29).
//
// A coding turn used to get one answer shape whatever was asked: the six
// sections of CODING_CONTRACT. "write the code for odd even", "what's the
// complexity of this?" and "fix this" all came back as Approach / Technique /
// Code / Dry Run / Complexity / Interviewer Follow-up Points, and the
// post-stream repair rebuilt any answer that dared to be shorter. The shape
// returned here selects the matching contract in codingContract.ts, and the
// validator checks the answer against the SAME shape, so the prompt and the
// repair can never disagree about what the answer should contain.
//
// Deterministic and dependency-free. It only classifies a turn the caller has
// ALREADY decided is a coding turn (routed coding type, a follow-up promoted to
// coding, a screenshot promotion); it never makes a turn a coding turn.

import type { CodingShape } from './codingContract';

// Code inside the question must not vote: "explain this code: ... return fib(n)"
// is an explain ask, whatever words the code contains.
const stripCode = (q: string): string =>
  q.replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/, ' ').replace(/`[^`\n]*`/g, ' ');

// An explicit ask for the whole interview template.
const FULL_RE = /\b(?:full|complete|entire|whole)\s+(?:interview\s+)?(?:walk-?through|write-?up|answer\s+format|breakdown|template|treatment)\b|\ball\s+(?:the\s+|six\s+|6\s+)?sections\b|\b(?:six|6)[- ]section\b|\bfollow-?up\s+points\b|\bwith\s+(?:a\s+)?dry\s*run\s+and\s+(?:the\s+)?(?:complexity|follow-?ups?)\b/i;

// Asking for something to be PRODUCED. "code" counts only as a verb or as the
// object of give/show/write ("give me the code"), never as the noun in "explain
// this code" / "what's the complexity of this code".
const WRITE_RE = /\b(?:write|implement|program|code\s+(?:it|this|that|up|for|to|a|an|the)\b|give\s+(?:me\s+)?(?:the\s+)?code|show\s+(?:me\s+)?(?:the\s+)?code|(?:the\s+)?code\s+for)\b/i;
const SOLVE_RE = /\b(?:solve|solution\s+(?:for|to)|leetcode|hackerrank|codeforces)\b/i;

const DEBUG_RE = /\bwhat(?:'s|\s+is)\s+wrong\b|\b(?:debug|bug|buggy|fix|broken|hangs?|hanging|infinite\s+loop|stack\s*overflow|off[- ]by[- ]one|wrong\s+(?:output|answer|result)|(?:does\s*n[o']?t|doesn'?t|isn'?t|not)\s+(?:work|working|compile|run|pass)|fails?|failing|throws?|exception|crash(?:es|ing)?|error)\b/i;
const DRY_RUN_RE = /\bdry[- ]?run\b|\btrace\b|\bstep\s+through\b|\bwalk\s+(?:me\s+)?through\s+(?:the\s+|its\s+)?execution\b|\bwhat\s+(?:does|would|will)\s+(?:this|it|the\s+(?:code|function))\s+(?:return|output|print)\s+(?:for|on|with|given)\b/i;
const COMPLEXITY_RE = /\bcomplexit(?:y|ies)\b|\bbig[- ]?o\b|\bhow\s+(?:fast|efficient|slow)\s+is\b|\bruntime\s+of\b/i;
const BRUTE_RE = /\bbrute[- ]?force\b|\bnaive\s+(?:approach|solution|way|version)\b/i;
const OPTIMIZE_RE = /\boptimi[sz](?:e|ed|ing|ation)\b|\bmore\s+efficient\b|\bfaster\b|\bspeed\s+(?:it|this)\s+up\b|\bimprove\s+(?:it|this|that|the\s+(?:code|solution|complexity))\b|\bbetter\s+(?:approach|solution|complexity|way)\b|\breduce\s+(?:the\s+)?(?:time|space|complexity|runtime)\b|\bcan\s+(?:you|we|i)\s+do\s+better\b/i;
const WALKTHROUGH_RE = /\bwalk-?\s*(?:me\s+|us\s+)?through\b|\btalk\s+(?:me\s+|us\s+)?through\b|\bexplain\s+(?:your|the|this|my)\s+(?:solution|answer)\b|\bhow\s+would\s+(?:you|i)\s+explain\b/i;
const EXPLAIN_RE = /\bexplain\b|\bwhat\s+(?:does|is)\s+(?:this|that|the|my)\s+(?:code|function|snippet|program|line|loop)\b|\bhow\s+does\s+(?:this|that|the|my)\s+(?:code|function|snippet|program|loop)?\s*work\b|\bwhat\s+is\s+(?:this|that)\s+doing\b|\bunderstand\s+(?:this|the)\s+code\b/i;
const EXPLAIN_IDEA_RE = /\bexplain\s+(?:the\s+|your\s+)?(?:approach|idea|intuition|logic|algorithm|strategy)\b/i;
const APPROACH_RE = /\b(?:what|which)\s+(?:approach|data\s+structures?|algorithms?|technique|pattern|strategy|method)\b|\bapproach\s+(?:should|would|do|can)\b|\bhow\s+(?:would|should|do|can|could)\s+(?:you|i|we)\s+(?:approach|tackle|think\s+about|start)\b|\bhint\b|\bintuition\b|\bkey\s+(?:idea|insight)\b|\bwhere\s+(?:do|should)\s+i\s+start\b|\bhigh[- ]level\s+(?:idea|approach|plan)\b/i;

// A TASK THAT NAMES AN ERROR OR A COMPLEXITY (2026-12-24). "Write a function that
// throws an error when a key is missing" got the debug contract, and "Merge two
// sorted lists with linear time complexity" the complexity one ("no code, no
// approach"): the word was part of the task, not what was asked. So before such a
// word picks the shape, the question is read for a task of its own: new code to
// write, or a problem to solve. Both lists are narrow on purpose. A question they
// do not know keeps the shape it had.
//
// The clauses of a question, without the words a spoken sentence starts with.
const clausesOf = (text: string): string[] => text.split(/[.?!:;\n]+/)
  .map((c) => c.trim().replace(/^(?:["'“(]|(?:ok(?:ay)?|alright|right|so|now|next|well|and|um+|uh+|hey|please|just|also)\b[\s,]*)+/i, ''));

const NEW_CODE_RE = new RegExp(
  // "can you", "I need you to", "your task is to"
  String.raw`^(?:(?:can|could|would|will)\s+you\s+(?:(?:please|just|also|quickly)\s+)*|i(?:'d|\s+would)?\s+(?:want|need|like)\s+(?:you\s+)?to\s+|we\s+(?:want|need)\s+you\s+to\s+|you\s+(?:need|have)\s+to\s+|your\s+(?:task|job|goal)\s+is\s+to\s+|let'?s\s+)?`
  + String.raw`(?:implement\s+(?!(?:[\w'-]+\s+){0,2}(?:process|policy|plan|strategy|procedure)\b)\w`
  // The thing to write must be code, not text about it ("write an email about the error").
  + String.raw`|(?:write|code|program)\s+(?:(?!(?:about|for|to|of|that|which|with|on|in|from|and|or|if|when)\b)[\w+#./'-]+\s+){0,6}?(?:code(?!\s+review)|functions?|methods?|class(?:es)?|programs?|scripts?|snippet|algorithm|component|hook|module|endpoint|route|middleware|controller|handler|api|service|parser|validator|serializer|logger|helper|utility|wrapper|decorator|limiter|cache|query|trigger|regex|tests?(?!\s+(?:plan|report|strategy)))\b`
  // The same objects AnswerPlanner's CODING_PATTERNS ask of these verbs.
  + String.raw`|(?:create|build|make|generate)\s+(?:(?!(?:about|for|to|of|that|which|with|on|in|from|and|or|if|when)\b)[\w+#./'-]+\s+){0,6}?(?:component|hook|endpoint|route|middleware|controller|api|sdk|cli|script|utility|util|helper|parser|serializer|validator|logger|function|class|method|query|form|dashboard|scraper|crawler)\b`
  + String.raw`|(?:give|show)\s+me\s+(?:(?:the|some)\s+)?(?:\w+\s+)?code\s+(?:for|to)\b)`, 'i');

// What a problem never is about: these objects ARE the narrow ask ("find the
// complexity", "check if there is an error", "find out why").
const NARROW_OBJECT = String.raw`(?:(?:out\s+)?(?:why|what|where|how)\b|(?:the\s+)?(?:total\s+)?number\s+of\s+(?:operations|steps|comparisons|iterations)\b|(?:[\w'-]+\s+){0,3}(?:complexit|run-?\s?time\b|big[- ]?o\b|error\b|exception\b|issue\b|mistake\b|problem\b|cause\b|reason\b|stack\s+trace\b|way\b))`;
const TASK_VERB = String.raw`(?:find|return|reverse|merge|sort|detect|determine|count|compute|calculate|remove|delete|rotate|search|convert|print|design|group|insert|evaluate|maximi[sz]e|minimi[sz]e|flatten|clone|copy|serialize|invert|traverse|partition|move|split|decode|encode|parse|swap|get|output|construct|multiply|rearrange|simulate|solve)`;
// "a list", "two arrays", "the longest …", "duplicates": something new. "Sort the
// array first, what is the complexity?" describes a solution and stays out.
const NEW_OBJECT = String.raw`(?:an?|two|three|k|n|\d+|all|every|each|(?:the\s+)?(?:longest|shortest|largest|smallest|biggest|highest|lowest|maximum|minimum|max|min|median|middle|k-?th|nth|\d+(?:st|nd|rd|th)|first|second|last|next|closest|nearest|missing|duplicates?|repeated|top|most|least|number|sum|product|majority|unique|intersection|union|common|overlapping|sorted|linked|binary|length|index|indices|anagrams|intervals|parenthes[ei]s|permutations|combinations|subsets|pairs|palindromes|words|numbers|elements))\b`;
const ASK_TO = String.raw`(?:how\s+to|(?:can|could|would|will|do|should)\s+(?:you|we|i)(?:\s+(?:please|just|also|efficiently))*|(?:you|we|i)(?:'d|\s+would)?\s+(?:want|need|have|like)\s+(?:you\s+)?to|(?:asked|way|approach|algorithm|(?:task|job|goal|problem)\s+is)\s+to|let'?s)`;
const PROBLEM_RE = new RegExp(String.raw`(?:^|\b${ASK_TO}\s+)(?:${TASK_VERB}\s+(?!${NARROW_OBJECT})${NEW_OBJECT}`
  + String.raw`|(?:check|determine|detect|decide|verify|return|find\s+out|tell\s+me)\s+(?:if|whether)\s+(?!${NARROW_OBJECT})(?:there(?:'s|\s+is|\s+are)\s+)?(?:an?|two|any|the\s+(?:given\s+)?(?:string|array|list|linked|tree|graph|number|matrix|word|sentence|binary|integer))\b)`, 'i');
// "Given an array of integers, ...": the data is on the table, so the task may
// also say "sort it" or "return the indices".
const GIVEN_RE = new RegExp(String.raw`\bgiven\s+(?!(?:[\w'-]+\s+){0,3}(?:code|function|method|class|program|script|snippet|query|service|api|loop|algorithm|error|exception)\b)(?:an?|two|three|n|k|\d+|the\s+(?:root|head|array|string|list|matrix|integer|binary|linked|sorted)|integers?|strings?|arrays?|numbers?|words)\b`, 'i');
const GIVEN_TASK_RE = new RegExp(String.raw`^(?:${ASK_TO}\s+)?${TASK_VERB}\s+(?!${NARROW_OBJECT}|(?:this|the|your|my)\s+(?:code|function|solution|algorithm)\b)\w`, 'i');

/** The text states a problem to solve, and does so before `word` (what it says about its errors or complexity). */
function statesProblem(text: string, word: RegExp): boolean {
  let given = false;
  for (const clause of clausesOf(text)) {
    const problem = PROBLEM_RE.exec(clause);
    const at = clause.search(word);
    if (problem && (at < 0 || problem.index < at)) return true;
    given = given || GIVEN_RE.test(clause);
    if (given && clause.split(',').some((part) => GIVEN_TASK_RE.test(clausesOf(part)[0]))) return true;
  }
  return false;
}

// Error words that can be part of a task. Any other word of DEBUG_RE ("fix",
// "bug", "doesn't work", "hangs") is about code that exists, and so is one of
// these with an owner: "my code throws", "why does it fail", "I'm getting an error".
const TASK_ERROR_RE = /\b(?:infinite\s+loop|stack\s*overflow|broken|fails?|throws?|exception|crash(?:es|ing)?|error)\b/i;
const FAILS = String.raw`(?:fails|throws|crash(?:es|ing)|is\s+broken|(?:gives?|gets?|has|hits|returns|raises|shows|causes|goes|runs|says)\b[^.?!\n]{0,30}\b(?:error|exception|infinite\s+loop|stack\s*overflow))\b`;
const COMPLAINT_RE = new RegExp([
  String.raw`\bwhy\b[^.?!\n]{0,80}${TASK_ERROR_RE.source}`,
  String.raw`\b(?:my|mine|our)\b(?:(?!\b(?:that|which|if|when|and|or|so|to)\b)[^.?!\n]){0,60}?\b${FAILS}`,
  // Not "your product fails the quality check": that is how a known problem starts.
  String.raw`\b(?:this|(?:this|your)\s+(?:[\w+#'-]+\s+){0,2}(?:code|function|method|class|solution|program|script|query|loop|test))\s+(?:\w+\s+)?${FAILS}`,
  String.raw`\b(?:i|we)(?:'m|'re|\s+am|\s+are)?\s+(?:(?:keep|still|always)\s+)?(?:get|getting|got|see|seeing|hit|hitting|have)\b[^.?!\n]{0,40}\b(?:error|exception|crash|infinite\s+loop|stack\s*overflow)\b`,
  String.raw`\b(?:error|exception)\s+(?:(?:on|at)\s+line|in\s+(?:my|our|your|this|the\s+(?:code|function|solution|program)))\b`,
  // "Uploads fail about 5% of the time and I do not know why"
  String.raw`\b(?:fails?|crash(?:es)?)\b[^.?!\n]{0,60}\b(?:(?:don't|do\s+not)\s+(?:know|see|understand)|no\s+idea)\s+why\b`,
  // "Write me the corrected code, it throws a TypeError": there is code already.
  String.raw`\b(?:corrected|fixed|repaired)\s+(?:[\w+#'-]+\s+){0,2}(?:version|code|function|method|class|solution|query|script|program)\b`,
  // "Write the function again without the exception"; not "... and tries again three times".
  String.raw`\b(?:write|implement|code|do|solve)\s+(?:it|this|that|(?:the|this|that|my|your)\s+(?:[\w+#'-]+\s+){0,2}(?:code|function|method|class|solution|query|script|program|test))\s+(?:again|once\s+more)\b`,
].join('|'), 'i');

// "Reverse a linked list, it crashes on the last node", "Throws on the second
// pop.": what the code does is told, with "it" or without a subject. Crashing,
// failing or looping forever is never what a task wants; throwing may be ("it
// throws an exception when the stack is empty"), and then it says when.
const TOLD = String.raw`(?:(?<!\b(?:if|when|whenever|once|until|unless|after|before|while|where|whether|that|as|case)\s)\bit\s+|(?:^|[,:(]|\bbut\b|\band\b)\s*(?=[tcfgrhisk]))(?:(?:still|just|always|now|then|sometimes|only|also|often)\s+)?`;
const IT_BREAKS_RE = new RegExp(String.raw`${TOLD}(?:crashes|keeps\s+(?:crashing|failing|breaking)|fails(?!\s+fast)|is\s+broken|(?:(?:goes|runs|gets|falls)\s+(?:(?:stuck\s+)?in(?:\s?to)?\s+)?|(?:has|hits|causes|gives)\s+)?(?:an?\s+)?(?:infinite\s+loop|stack\s*overflow)(?=\s*$|\s+(?:on|at|for|with|in|when|if|after|error)\b))`, 'i');
const IT_THROWS_RE = new RegExp(String.raw`${TOLD}(?:(?:throws|raises)\s+(?:on|at|for)\s+the\b|(?:throws|raises|hits|gets)\b[^.?!\n]{0,40}\b(?:\w*error|\w*exception)\b)|\bit\s+(?:(?:still|just|always|now|then|sometimes)\s+)?(?:returns|gives|shows|says|causes|prints)\b[^.?!\n]{0,40}\b(?:error|exception)\b|\bthe\s+(?:code|program|solution|output|query|script|build)\s+(?:\w+\s+)?${FAILS}|(?:^|,\s*)(?:an?\s+)?\w+(?:error|exception)\b`, 'i');
const SAYS_WHEN_RE = /\b(?:if|when|whenever|unless|should|must|shall|(?:has|have|needs?)\s+to|in\s+case|invalid|bad|missing|negative|unknown|unsupported|illegal|duplicate)\b/i;
// A sentence after the task that tells of a failure, whatever its subject: "One test fails", "The get
// method crashes when the cache is empty", "Runtime error". Read as part of the task, the user got new
// code and no word about the fault (2026-12-25).
const FAILS_AFTER_RE = new RegExp([
  String.raw`\b(?:crash(?:es|ed|ing)(?!\s+into)|\w+s\s+crash(?=\s*$|\s+(?:it|this|the)\b)|(?:\w+s|two|three)\s+fail\b(?!\s+(?:fast|if|when|on))|fails(?!\s+fast)|(?:is|are|keeps?)\s+(?:still\s+)?failing|(?:goes|ends?(?:\s+up)?|runs|gets|stuck)\s+(?:\w+\s+)?in(?:to)?\s+an\s+infinite\s+loop|(?:causes?|hits?|gets?|has)\s+an?\s+(?:infinite\s+loop|stack\s*overflow))\b`,
  String.raw`^\s*(?:(?:now|still|there's|there\s+is|an?|the)\s+)*(?:(?:compil\w+|syntax|run-?time|segmentation|fault|time|limit|exceeded|index|type|key|value|memory|recursion)\s+){0,3}(?:error|exception|infinite\s+loop)\b(?=\s*$|:|\s+(?:on|at|in|near|when|for)\b)`,
  String.raw`\b(?:shows?|gives?|says?|reports?)\s+(?:an?\s+)?(?:run-?time|compil\w+|syntax)\s+error\b`,
  // "Put throws an error", "The console shows an error"; not "Popping an empty stack throws an error", which says when it should.
  String.raw`^\s*(?:the\s+)?[\w.()]+\s+(?:throws?|raises?|shows?|gives?)\s+(?:an?\s+|some\s+)?(?:errors?|exceptions?)\s*$`,
].join('|'), 'i');
/** Before the failing word: then it says when it should fail, or what to do about it. */
const WANTED_RE = /\b(?:if|when|whenever|once|until|unless|after|before|while|where|whether|that|which|who|as|in\s+case|should|must|shall|will|would|can|could|may|might|to|let|not|never|without|or|report|print|return|log|show)\b/i;
/**
 * "A withdrawal fails if the balance is too low", "Every tenth request fails", "A server crashes from
 * time to time", "Pop fails and returns null": what the code has to do or to live with. Not "Two equal
 * numbers fail.", "A 3x2 matrix crashes" or "Put fails after 16 entries": those tell what went wrong.
 */
const RULE_RE = new RegExp([
  String.raw`^\s*(?:(?:each|every)\s+(?:[\w'-]+\s+){1,4}fails?\b|(?:an?|any|one|two|three|some)\s+(?:[\w'-]+\s+){1,4}fails?\b(?!\s*$))`,
  // Machines and things on a board crash by the rules of the task, input crashes the code.
  String.raw`^\s*(?:(?:an?|any|each|every|one|two|three|some)\s+(?:[\w'-]+\s+){0,4}?(?:servers?|nodes?|leaders?|replicas?|machines?|hosts?|workers?|process(?:es)?|services?|instances?)|(?:[\w'-]+\s+){0,4}?(?:robots?|cars?|vehicles?|planes?|drones?|snakes?|asteroids?|leader))\s+crash(?:es)?\b`,
  String.raw`\bfails?\s+(?:if|unless|once|whenever|with\s+a\s+probability|about\s+\d|after\s+(?:\w+\s+){1,3}(?:attempts?|tries|retries|failures?|errors?|milliseconds?|ms|seconds?|minutes?|hours?|days?)\b|after\s+\w+\s+(?:wrong|failed|bad|invalid|incorrect)\s+\w+|on\s+an?\s+(?:empty|full|unknown|invalid|missing|duplicate)\b(?=[\w\s]*$))`,
  // "Nodes fail randomly"; "The upload fails randomly" is a report.
  String.raw`^(?!\s*the\b)[^\n]*\bfails?\s+(?:silently|randomly)\b`,
  String.raw`\b(?:fails?|crash(?:es)?)\b[^\n]{0,60}\band\s+(?:(?:it\s+)?returns?\s+(?:false|null|none|nil|undefined|-1|0|an?\s)|[^\n]{0,30}\b(?:must|should|(?:has|have)\s+to|(?:is|are)\s+(?:retried|restarted|chosen|elected|replaced))\b)`,
].join('|'), 'i');
/** Tests, errors and the code itself have no rules: "A test fails after the last change", "The query fails on an empty table", "The function fails on an empty list". */
const CHECKED_RE = /\b(?:tests?|cases?|examples?|asserts?|assertions?|errors?|exceptions?|builds?|(?:sub-?)?quer(?:y|ies)|parsing|code|version|solution|program|script|functions?|methods?|class|constructor|algorithm|loop|recursion|parser|regex|pattern|component|hook|handler|endpoint|api|merge\s+step|it)\b[^.]{0,30}\b(?:fails?|crash(?:es)?)\b/i;
function tellsOfAFailure(text: string): boolean {
  const said = text.split(/[.?!;\n]+/);
  const task = said.findIndex((sentence) => { const ask = clausesOf(sentence)[0] ?? ''; return NEW_CODE_RE.test(ask) || PROBLEM_RE.test(ask); });
  return task >= 0 && said.slice(task + 1).some((sentence) => { const at = sentence.search(FAILS_AFTER_RE); return at >= 0 && !WANTED_RE.test(sentence.slice(0, at)) && !(RULE_RE.test(sentence) && !CHECKED_RE.test(sentence)); });
}
const complains = (text: string): boolean => COMPLAINT_RE.test(text) || tellsOfAFailure(text)
  || text.split(/[.?!;\n]+/).some((said) => IT_BREAKS_RE.test(said.trim()) || (IT_THROWS_RE.test(said.trim()) && !SAYS_WHEN_RE.test(said)));

/** An error word that belongs to the task ("... and throw an error on a missing key"), not to code that misbehaves. */
const errorIsPartOfTheTask = (text: string): boolean =>
  !DEBUG_RE.test(text.replace(new RegExp(TASK_ERROR_RE.source, 'gi'), ' ')) && !complains(text);

/**
 * The question asks for NEW code ("write a function that ...", "implement a ...")
 * and its error words, if any, describe that code. AnswerPlanner asks too, so a
 * write task is not planned as a debugging question.
 */
export function asksForNewCode(question: string | null | undefined): boolean {
  const q = stripCode(String(question ?? '')).trim();
  return clausesOf(q).some((c) => NEW_CODE_RE.test(c)) && errorIsPartOfTheTask(q);
}

const isDebugAsk = (text: string): boolean => DEBUG_RE.test(text)
  && !(errorIsPartOfTheTask(text) && (asksForNewCode(text) || statesProblem(text, TASK_ERROR_RE)));

// "Insert an element into a heap, what's the complexity?": a textbook operation is
// named, nothing is to be solved, and the complexity is all that is asked.
const STRUCTURE = String.raw`(?:(?:an?|the|two|some|any)\s+)?(?:(?:sorted|unsorted|balanced|unbalanced|singly|doubly|linked|binary|search|min|max|hash|dynamic|large|n\s+by\s+n)[\s-]+)*(?:hash\s*-?(?:maps?|tables?|sets?)|maps?|dictionar(?:y|ies)|dicts?|sets?|heaps?|(?:priority\s+)?queues?|arrays?|arraylists?|lists?|bsts?|trees?|tries?|stacks?|deques?|graphs?|matri(?:x|ces)|strings?|vectors?)(?:\s+(?:of|with)\s+(?:n|size\s+n)(?:\s+(?:elements|nodes|items|numbers|entries))?)?`;
const ELEMENT = String.raw`(?:(?:an?|the|one|any|new|given|specific|last|first|single)\s+)*(?:element|node|item|value|key|entry|number|integer|record)s?`;
const NAMED_ALGORITHM = String.raw`(?:with|using|by|via)\s+(?:an?\s+)?(?:(?:merge|quick|heap|bubble|insertion|selection|radix|counting|bucket|tim|shell)[\s-]?sort|bfs|dfs|(?:breadth|depth)[\s-]first(?:\s+search)?|(?:binary|linear)\s+search|recursion)`;
const TEXTBOOK_OPERATION_RE = new RegExp(String.raw`^(?:(?:say|suppose|imagine|let'?s\s+say|you|we|i|want|need|have|to|can|could|would|how\s+(?:fast|quickly)|then|and)\s+)*(?:`
  + String.raw`(?:insert|add|push|append|put|enqueue|delete|remove|pop|dequeue|search|find|look\s+up|get|access|read|fetch|update)\s+(?:for\s+)?${ELEMENT}(?:\s+(?:at|to|from|in|into|of|on|by|the|head|tail|front|back|end|middle|beginning|start|top|index))*(?:\s+${STRUCTURE})?`
  + String.raw`|(?:traverse|iterate\s+over|loop\s+(?:over|through)|copy|concatenate|compare|multiply)\s+${STRUCTURE}(?:\s+${NAMED_ALGORITHM})?`
  + String.raw`|(?:sort|search)\s+${STRUCTURE}\s+${NAMED_ALGORITHM}|given\s+${STRUCTURE})$`, 'i');
const COMPLEXITY_QUESTION_RE = /^(?:(?:and|so|then)\s+)?(?:(?:what(?:'s|\s+is|\s+are|\s+would\s+be)?|tell\s+me|give\s+me)\s+)?(?:(?:the|its|time|space|and|worst|best|average|case|worst-case|best-case|average-case|overall|run-?time)\s+)*(?:complexit(?:y|ies)|big[- ]?o)(?:\s+(?:please|then|of\s+(?:that|this|it)))?$/i;

/** Nothing but a textbook operation (or a structure) and, at the end, the question for its complexity. */
function asksOnlyForTheComplexity(text: string): boolean {
  const said = clausesOf(text.replace(/,/g, '\n')).filter(Boolean);
  return said.length > 1 && COMPLEXITY_QUESTION_RE.test(said[said.length - 1])
    && said.slice(0, -1).every((part) => TEXTBOOK_OPERATION_RE.test(part));
}

// A live follow-up carries the problem it is about (codingFollowup.ts,
// withActiveCodingProblem). The ask and that problem are read apart, so "what's
// the complexity?" stays that ask whatever the problem says.
const PROBLEM_NOTE_RE = / \(follow-up to the coding problem[\s\S]*$/;

/**
 * The question's own words ask for something coding-shaped (code, a solution,
 * a fix, the complexity, a dry run, an explanation, the approach, ...).
 * detectCodingShape cannot say this: its `solve` is also the default for a
 * question that matched nothing ("what would you change?").
 */
export function namesCodingShape(question: string | null | undefined): boolean {
  const q = stripCode(String(question ?? '')).trim();
  if (!q) return false;
  return [FULL_RE, DEBUG_RE, WRITE_RE, SOLVE_RE, DRY_RUN_RE, COMPLEXITY_RE, BRUTE_RE,
    OPTIMIZE_RE, EXPLAIN_IDEA_RE, WALKTHROUGH_RE, EXPLAIN_RE, APPROACH_RE].some((re) => re.test(q));
}

/**
 * The shape a coding turn asked for. `null`/empty question (a blind press, a
 * screenshot with no words) is a request to solve what is in front of the user.
 *
 * Order matters and is tested: an explicit full ask wins; debugging wins over
 * everything that merely mentions the code, unless the error word is part of a
 * task; a question that asks for something to be WRITTEN or SOLVED, or that
 * states a problem, is a solution even when it also names the complexity or a
 * dry run ("solve two sum and give me the time complexity"); the narrow asks
 * follow; the safe default is `solve` (approach + code + complexity), the shape
 * that still contains everything a coding answer normally needs.
 */
export function detectCodingShape(question: string | null | undefined): CodingShape {
  const q = stripCode(String(question ?? '')).trim();
  if (!q) return 'solve';
  if (FULL_RE.test(q)) return 'full';
  const noteAt = q.search(PROBLEM_NOTE_RE);
  const parts = noteAt < 0 ? [q] : [q.slice(0, noteAt), q.slice(noteAt)];
  if (parts.some(isDebugAsk)) return 'debug';

  const writes = WRITE_RE.test(q);
  const solves = SOLVE_RE.test(q);
  if (writes || solves) {
    if (OPTIMIZE_RE.test(q)) return 'optimize';
    // "Write" names a piece of code; "solve" names a problem to be worked.
    return solves ? 'solve' : 'code';
  }

  if (DRY_RUN_RE.test(q)) return 'dry_run';
  if (parts.some((p) => COMPLEXITY_RE.test(p) && (asksOnlyForTheComplexity(p) || (!statesProblem(p, COMPLEXITY_RE) && !asksForNewCode(p))))) return 'complexity';
  if (COMPLEXITY_RE.test(parts[0])) return 'solve';
  if (BRUTE_RE.test(q)) return 'brute_force';
  if (OPTIMIZE_RE.test(q)) return 'optimize';
  if (EXPLAIN_IDEA_RE.test(q)) return 'approach';
  if (WALKTHROUGH_RE.test(q)) return 'walkthrough';
  if (EXPLAIN_RE.test(q)) return 'explain';
  if (APPROACH_RE.test(q)) return 'approach';
  return 'solve';
}

/** A shape that asks for ONE narrow thing rather than a solution. */
export const NARROW_CODING_SHAPES: ReadonlySet<CodingShape> = new Set<CodingShape>([
  'approach', 'brute_force', 'complexity', 'dry_run', 'explain', 'walkthrough',
]);
