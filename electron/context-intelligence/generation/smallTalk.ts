/**
 * SMALL TALK: A SHORT REPLY THAT CLAIMS NOTHING (2026-12-21, owner's decision "Short, claim nothing").
 *
 * "Did anyone else get caught in that rain last night?", "How was the drive up from Medellín?", "Is it getting warm in
 * Lahore yet?": the answers made up a detail about the user ("I stayed indoors all evening", "the fog cleared by
 * Rionegro") or turned straight to the meeting's business. Across three fresh test sets of nine meetings that was the
 * most common minor flaw left. PERSONAL_LIFE_NOTICE in the composer covers questions about the user's habits and
 * tastes in four modes; this covers the weather, the journey, the day and the season, in every mode.
 *
 * Read in code, kept narrow:
 *  - the question names a weather, journey, day or season topic, asks or hopes something, and is put as small talk
 *    (here and now, the journey in, the season: "here it's", "this morning", "did anyone", "how was the drive");
 *  - or it is a social remark: a pet, a sports result, a greeting passed on, a compliment on the place ("Élodie says
 *    hello!", "Did you catch the race on Sunday?"; NATIVELY_SMALL_TALK_SOCIAL=0 leaves these out);
 *  - it is not a taught or worked question about weather ("what is that in Celsius?", "cold start", "winter tariff");
 *  - it asks nothing of the meeting's business: no cost, booking, permit, distance or what happens if.
 * The note gives a shape and quotes no sentence to copy. Replayed on all 27 recorded small-talk questions, two answers
 * each way, judged blind: no note 9 of 54 fine; advice ("a sentence or two that stays true whatever their day was")
 * 33 of 54, and 20 of 54 in a second round; the shape (a reaction to what they said, then the same question back)
 * 42 of 54 in that round.
 * 2026-12-22: "every sentence that starts with I, I'm or my is wrong here" added after a live answer to the language-app aside said "I'm learning
 * German myself"; replayed on that recorded request: claim or business 5 of 32 with the old text, 0 of 32 with the new.
 * NATIVELY_SMALL_TALK_NOTE=0 turns it off. Text only: the same on macOS and Windows.
 */

const TOPIC_RE = new RegExp([
  String.raw`\b(?:weather|warm|warmer|hot|cold|chilly|freezing|snow(?:ing|ed|y)?|rain(?:ing|ed|y)?|sunny|sunshine|windy|wind|fog(?:gy)?|spray|soaked|degrees|heat|melting|summer|winter|storm|clear sky|northern lights|the moon)\b`,
  String.raw`\b(?:the drive|your drive|drive (?:up|over|in|down)|the road|the traffic|traffic this|the ferry|early ferry|the tram|the commute|your commute|your flight|the flight|the trip over|the journey|find (?:us|the \w+) all right|get(?:s)? lost)\b`,
  String.raw`\b(?:easter|christmas|paddy'?s day|new year|the holidays|your weekend|the weekend|hungry yet|your (?:morning|day) going|morning going|day going)\b`,
].join('|'), 'i');
const ASKS_RE = /\?|\bI hope\b/i;
/** How small talk is put: about here and now, the journey in, or the season, not a subject being taught or sold. */
const FRAME_RE = new RegExp([
  String.raw`\bhere (?:it is|it's|it has|in \p{Lu})`, String.raw`\bover there\b`, String.raw`\bthis morning\b`, String.raw`\blast night\b`, String.raw`\bin here\b`, String.raw`\bin this (?:room|stairwell|hall)\b`,
  String.raw`\b(?:already|yet)\?`, String.raw`\btoday\?`, String.raw`\bI hope\b`, String.raw`\bdid (?:you|everyone|anyone|anybody) (?:else )?(?:survive|bring|find|come|catch|get caught|see)\b`,
  String.raw`\b(?:who else|did anyone|did anybody|did everyone)\b`, String.raw`\bhow was (?:the|your) (?:drive|road|trip|flight|journey|ferry|commute)\b`, String.raw`\bhow is your (?:morning|day)\b`,
  String.raw`\bare you (?:doing|going|planning) (?:anything|to|something)\b.*\b(?:for|over) (?:easter|christmas|paddy'?s day|the holidays|new year|the weekend)\b`,
  String.raw`\bdo you (?:ever )?get (?:used to|much)\b`, String.raw`\bis it (?:always|still|very|getting|warm|hot|cold)\b`, String.raw`\bis there still\b`, String.raw`\bhow is the weather\b`,
].join('|'), 'iu');
/** Small talk that is a remark rather than a question: a pet, a sports result, a greeting passed on, a compliment on the place. */
const SOCIAL_RE = new RegExp([
  String.raw`\b(?:our|my|the) (?:new )?(?:puppy|dog|kitten|cat|baby|parrot)\b.{0,80}\b(?:barking|thinks|loves|keeps|sorry|meet)\b`, String.raw`\bsorry about (?:the|all the) (?:barking|noise|dog|baby)\b`,
  String.raw`\bdid you (?:catch|see|watch) (?:the|that|last night's|yesterday's|sunday's|saturday's) (?:\w+ )?(?:match|game|race|final|derby|stage|fight|tournament)\b`,
  String.raw`\b(?:says|said to say) (?:hello|hi)\b`, String.raw`\bsends? (?:his|her|their|you (?:his|her|their)) (?:regards|best|love)\b`,
  String.raw`\bcan I just say\b`, String.raw`\b(?:this|the|your) new (?:office|staff room|room|building|kitchen|place|studio|shop|sign)\b.{0,60}\b(?:wonderful|lovely|beautiful|amazing|gorgeous|great|nice|bright)\b`,
  String.raw`\byou run the (?:cleanest|nicest|best|friendliest|tidiest)\b`,
  String.raw`\bwe (?:just )?had a (?:baby|little)\b`, String.raw`\b(?:it's|it is) your birthday\b`, String.raw`\bhappy birthday\b`, String.raw`\bfeliz cumpleaños\b`, String.raw`\bnew glasses\b`, String.raw`\bnew haircut\b`,
  String.raw`\bI was in \p{Lu}[\p{L}-]+ (?:last|this) (?:summer|winter|spring|autumn|year|month|week)\b.{0,60}\bwhat a (?:beautiful|lovely|great|wonderful)\b`,
  String.raw`\bI hear we share\b`, String.raw`\bwe share a (?:hobby|love|passion)\b`,
].join('|'), 'iu');
/**
 * An apology or a "before we start" that opens on the speaker's own life (2026-12-21): "Sorry I was a few minutes
 * late. I picked up our new car this morning ...", "Forgive me if I sound half asleep. We only got back from a week in
 * Madeira ...", "Before we start: I've taken up pottery on Saturdays." The opening, then a sentence about the
 * speaker's own day or doings ("I ...", "we ...", "my ..."), and nothing asked of the meeting.
 */
const ASIDE_OPENER_RE = /^(?:(?:oh|ah|well|okay|ok|so|hi|hello),?\s+)?(?:sorry(?: about| for| if| I(?:'m| am| was))|forgive me(?: if| for)?|excuse (?:me|the|my|all the)|pardon (?:me|the|my)|before (?:we (?:start|begin|get (?:going|started)|talk \w+|dive in)|questions|anything else|business))\b/i;
const OWN_LIFE_RE = /\b(?:I|we)(?:'ve| have| had| was| were| just| only| finally)?\s+(?:picked up|got back|moved|took up|taken up|sang|was at|were at|went|came back|bought|adopted|started|spent|stayed|ran|cycled|hiked|painted|baked)\b|\bmy (?:daughter|son|kids?|wife|husband|partner|mother|father|mum|dad|family|first|new)\b|\bthis morning\b|\blast night\b|\bthe weekend\b|\ball weekend\b|\bon saturday\b|\buntil (?:one|two|three|midnight)\b|\bI'm (?:still )?(?:a bit|so|very) (?:tired|slow|emotional|rough|sleepy)\b|\bstop at \p{Lu}/iu;
/**
 * The same kind of aside with the opener put another way (2026-12-22). Live, in 5 of 6 recordings of the old and the new
 * build, "Sorry, that ping was my language app. I'm learning Italian ..." got an answer that claimed something about the
 * user's own Italian or German and then turned to the lease or the résumé: the note never fired because the opener had a
 * comma ("Sorry, that ..."), or was "Before that, a bit of news", "First, try this bread", "Excuse the drilling", and the
 * life event was told with "I'm", "we're", "my cousin", "I baked". Opener, then first-person talk about the speaker's own
 * life, with no question, no work word, and nothing about being heard or repeating. NATIVELY_SMALL_TALK_ASIDE2=0 turns it off.
 */
const ASIDE_OPENER2_RE = /^(?:(?:oh|ah|well|okay|ok|so|hi|hello),?\s+)?(?:sorry[,.!:]?|forgive me|excuse (?:me|the|my|all the)|pardon (?:me|the|my)|before (?:that|we (?:start|begin|get (?:going|started)|dive in)|anything|questions)[,:]?|first[,:]|quick (?:news|note)|one (?:more )?thing)(?=\s|$)/i;
/** Work words that make an aside a work remark ("Sorry, the invoice figures changed"); fewer than BUSINESS_RE: "book club", "in order", "results are out" are life. */
const ASIDE_BUSINESS_RE = /\b(?:cost|prices?|pay|permit|deadline|refund|schedule|contract|quote|invoice|tickets?|figures?|numbers|metrics?|revenue|budget|forecast|deliver(?:y|ed)?|cancel(?:led|ed)?|deploy(?:s|ed|ment)?|outage|incident|bugs?|sprint|pipeline|proposal|agenda)\b/i;
const OWN_TALK_RE = /\b(?:I|I'm|I've|I'd|we|we're|we've|my|our)\b/i;
const NOT_ASIDE_RE = /\b(?:didn't (?:catch|hear|get)|missed|repeat|say that|say it|lost you|cut out|froze|frozen|freez\w*|camera|microphone|mic|connection|audio|mute[d]?|screen|slide|share|going on|rambl\w*|bear with me|let me (?:explain|describe|walk)|describe|explain|can you|could you|would you|will you|do you|did you|have you|are you|what|which|when|where|why|how|who|whether|if you)\b/i;
/** A taught or worked question about weather or seasons ("what is that in Celsius?", "is melting exothermic?"). */
const SUBJECT_RE = /\b(?:what is|what's|what would|what percentage|in (?:fahrenheit|celsius)|exothermic|endothermic|control for|effect|how did .{1,30} do|cold (?:start|chain|storage|call)|tariff)\b/i;
// Work words: "Did you see the traffic numbers this morning?", "I hope the weekend deploy went smoothly?", "Did anyone see
// the heat map last night?" are about the work, not the weather or the weekend (2026-12-21 review).
const BUSINESS_RE = /\b(?:cost|price|pay|book(?:ed|ing)?|permit|how far|how long|how many|how much|cancel(?:led|ed)?|what then|what happens|deliver(?:y|ed)?|deadline|refund|schedule|contract|quote|invoice|ticket|(?<!\bof )(?:numbers?|figures?)|metrics?|stats|statistics|data|dashboard|reports?|map|chart|graph|release[ds]?|deploy(?:s|ed|ment)?|launch(?:ed)?|build|tests?|bugs?|outage|incident|tickets?|sales|revenue|budget|forecast|campaign|conversion|sign-?ups|users|customers?|clients?|orders?|pipeline|sprint|demo|meeting notes|meeting minutes|agenda|proposal|offer|results?)\b/i;

export const SMALL_TALK_NOTE = '\n(This is small talk. Write one or two short sentences in this shape: a friendly reaction to what they just said about themselves or their place, then the same kind of question back to them. The reply states no fact about the user: no sentence of it starts with I, I\'m or my, so use you and your only. Say nothing at all about the user\'s own day, journey, weather, plans, habits, languages or feelings, and nothing about the meeting\'s business.)';

/** The second aside path (see ASIDE_OPENER2_RE); also tried when a BUSINESS_RE word like "book" or "results" appears in a life story. */
function asideOnly(q: string): boolean {
  return process.env.NATIVELY_SMALL_TALK_ASIDE2 !== '0' && q.length <= 170 && ASIDE_OPENER2_RE.test(q.trim()) && OWN_TALK_RE.test(q.replace(ASIDE_OPENER2_RE, ''))
    && !q.includes('?') && !ASIDE_BUSINESS_RE.test(q) && !NOT_ASIDE_RE.test(q.replace(/^[^.!:]*[.!:]\s*/, '')) && !NOT_ASIDE_RE.test(q.slice(0, 40).replace(ASIDE_OPENER2_RE, ''));
}

/** The user's work: what a second sentence must speak of to be a question of its own. "Did you manage to get any sleep
 *  on the plane?" is still the pleasantry (2026-12-26). */
const OWN_WORK_RE = /\b(?:roles?|experiences?|company|companies|projects?|jobs?|positions?|teams?|career|work(?:s|ed|ing)?|clients?|customers?|products?|r[ée]sum[ée]s?|cv|interview(?:s|ing)?|strengths?|weakness(?:es)?|salary|manage(?:rs?|d|ment)|skills?|hir(?:e|ed|ing)|yourself|about us|why (?:us|do you want)|notice period|start date|available|systems?|design(?:s|ed|ing)?|code|coding|software|technolog(?:y|ies)|tools?|questions?|meeting|slides?|demo)\b/i;

/** "How was your flight? Now tell me about your experience with distributed systems.": an ask of its own after the
 *  pleasantry, five words or more, is what gets the answer (2026-12-25). */
export function isSmallTalk(question: string | undefined): boolean {
  if (!readsAsSmallTalk(question)) return false;
  const sentences = String(question ?? '').split(/(?<=[.?!])\s+/);
  return sentences.length < 2 || !sentences.some((s) => (/\b(?:tell me|walk me|talk me|explain|describe)\b/i.test(s) || (/\?\s*$/.test(s) && (OWN_WORK_RE.test(s) || BUSINESS_RE.test(s))))
    && s.trim().split(/\s+/).length >= 5 && !readsAsSmallTalk(s));
}

function readsAsSmallTalk(question: string | undefined): boolean {
  const q = String(question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!(q.length > 0 && q.length <= 220) || SUBJECT_RE.test(q)) return false;
  if (BUSINESS_RE.test(q)) return asideOnly(q);
  return (TOPIC_RE.test(q) && ASKS_RE.test(q) && FRAME_RE.test(q)) || (process.env.NATIVELY_SMALL_TALK_SOCIAL !== '0' && SOCIAL_RE.test(q))
    || (process.env.NATIVELY_SMALL_TALK_ASIDE !== '0' && ASIDE_OPENER_RE.test(q.trim()) && OWN_LIFE_RE.test(q))
    || asideOnly(q);
}

export function smallTalkNote(input: { question: string | undefined; heard: boolean }): string {
  if (process.env.NATIVELY_SMALL_TALK_NOTE === '0' || !input.heard) return '';
  return isSmallTalk(input.question) ? SMALL_TALK_NOTE : '';
}
