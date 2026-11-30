// "Have you used X?" in Looking for work and Technical Interview: the code says "not on the résumé" only when it is
// sure, and the cleanups read one verdict (review of PR #827, 2026-11-30).
//
// `absent` is the one verdict the app enforces on the answer (a yes is replaced with a "no"), so a wrong one puts a
// false "no" on screen. The review found it wrong for a name with a trailing word ("Have you used Docker a lot?" asked
// about a tool called "Docker a lot"), for anything that is not a tool ("Have you worked remotely?"), for another
// spelling (Postgres / PostgreSQL), and for a résumé only partly in the prompt. It also found the stream gate, the
// final cleanup and the notice each reading a different question, a list pattern that took seconds on a long skills
// line, and prompts changed in modes the change was not for. Each has a case here.
// String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ExperienceVerdictSure2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const eq = require(path.join(DIST, 'llm/experienceQuestion.js'));
const gateMod = require(path.join(DIST, 'llm/experienceStreamGate.js'));
const cv = require(path.join(DIST, 'llm/claimVerifier.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));
const { PROFILE_WHOLE_SECTION } = require(path.join(DIST, 'context-intelligence/retrieval/profile-retrieval-port.js'));
const { TRIMMED_EVIDENCE_MARKER } = require(path.join(DIST, 'context-intelligence/generation/context-packer.js'));

// A made-up person and made-up employers.
const RESUME = `# Sam Okafor

## Experience

### Full Stack Engineer Intern — Brightwave Robotics
- Owned product engineering for an AI Self-Service Kiosk for retail stores.
- Built a Python/FastAPI backend to process voice and touch inputs with sub-100ms latency.
- Deployed services with Docker Compose on a PostgreSQL database, and ran Kafka consumers for the event stream.

### Software Engineer Intern — Orbitly AI
- Engineered a real-time pixel-streaming pipeline on AWS EC2.
- Improved React/Node.js workflows for the customer dashboard.
- Led the go-to-market launch review and helped the team go live in March.

## Projects

### ShopCache – High-Performance E-Commerce Engine
- Built a scalable e-commerce backend with Redis caching.
- **Tools:** React, Node.js, Express, MongoDB, Redis, Stripe.

## Technologies

### Backend & Systems
Node.js, Express, FastAPI, REST APIs, WebSockets, Redis, MongoDB, SQLite, TailwindCSS, Postman

### AI & Cloud
Local RAG, Vector Embeddings, LLM APIs, AWS EC2, Git/GitHub`;

const verdict = (q, record = RESUME, whole = true) => eq.toolRecordVerdict(q, record, whole);

describe('a word after the name does not become part of the name', () => {
  for (const [q, thing, kind] of [
    ['Have you used Docker a lot?', 'Docker', 'used'],
    ['Have you used Kafka recently?', 'Kafka', 'used'],
    ['Do you know Python well?', 'Python', 'used'],
    ['Have you used Redis as a cache?', 'Redis', 'used'],
    ['Have you used MongoDB in production?', 'MongoDB', 'used'],
    ['Do you know Postman well?', 'Postman', 'listed'],
    ['Have you used Terraform a lot?', 'Terraform', 'absent'],
    ['Have you used Jenkins recently?', 'Jenkins', 'absent'],
  ]) {
    test(q, () => {
      const v = verdict(q);
      assert.equal(v?.verdict, kind, JSON.stringify(v));
      assert.equal(v.thing, thing);
    });
  }
});

describe('no verdict when the code cannot be sure what is asked', () => {
  for (const q of [
    'Have you worked remotely?', 'How long have you been coding?', 'Were you a manager?', 'Have you studied computer science?',
    'Are you comfortable with 120k?', 'Do you know the stack?', 'How comfortable are you with our platform?',
    // Two tools in one question, and a product next to one the résumé names.
    'Have you used Kafka or RabbitMQ?', 'Have you used Docker Swarm?', 'Have you used React Native?',
    // Speech-to-text wrote a name the résumé does not have in lower case: it may be a tool or a common word.
    'have you used terraform?', 'have you used cassandra?',
  ]) {
    test(q, () => assert.equal(verdict(q), null));
  }
  test('and then no notice, so the general one stands and nothing is enforced', () => {
    for (const q of ['Have you worked remotely?', 'Have you used Kafka or RabbitMQ?', 'have you used terraform?']) {
      assert.equal(composer.toolVerdictNotice(q, 'technical-interview', true, RESUME), '', q);
    }
  });
  test('a lower-case name the résumé does write as a name is still found', () => {
    assert.deepEqual([verdict('have you used docker?')?.verdict, verdict('have you used docker?')?.thing], ['used', 'Docker']);
    assert.equal(verdict('have you used postman?')?.verdict, 'listed');
  });
});

describe('another spelling, or something close, is never "not on the résumé"', () => {
  test('exact synonyms are found: Postgres, Mongo, React.js, Node', () => {
    for (const q of ['Have you used Postgres?', 'Have you used Mongo?', 'Have you used React.js?', 'Have you used Node?']) {
      assert.equal(verdict(q)?.verdict, 'used', q);
    }
    assert.equal(verdict('Have you used K8s?', `${RESUME}\n- Ran the kiosk fleet on Kubernetes.`)?.verdict, 'used');
  });
  test('close but not the same gives no verdict: Go / go-to-market, Tailwind / TailwindCSS, Java / JavaScript, C / C++', () => {
    assert.equal(verdict('Have you used Go?'), null);
    assert.equal(verdict('How familiar are you with Go?'), null);
    assert.equal(verdict('Have you used Tailwind?'), null);
    assert.equal(verdict('Have you used Java?', `${RESUME}\nJavaScript, TypeScript, HTML`), null);
    assert.equal(verdict('Have you used C?', `${RESUME}\nC++, Rust, Zig`), null);
    assert.equal(verdict('Have you used Kubernetes?', `${RESUME}\nK8s, Helm, Argo`), null);
  });
  test('a short name inside a longer one the résumé has: SQL with PostgreSQL and SQLite, Git with Git/GitHub, CSS with TailwindCSS', () => {
    assert.equal(verdict('Are you good at SQL?'), null);
    assert.equal(verdict('How strong are you in SQL?'), null);
    assert.equal(verdict('Do you know CSS?'), null);
    assert.equal(verdict('Have you used Git?', RESUME.replace('Git/GitHub', 'GitHub Actions')), null);
    // Still a plain "no" for a short name nothing in the résumé is close to.
    assert.equal(verdict('Have you used PHP?')?.verdict, 'absent');
  });
  test('a day or a month is not a tool', () => {
    assert.equal(verdict('Are you good with Friday?'), null);
    assert.equal(verdict('Do you know March?'), null);
  });
  test('a vendor in front of the name is not the tool: AWS Lambda with AWS EC2 on the résumé', () => {
    assert.deepEqual(verdict('We use AWS Lambda for everything. Have you worked with it?'), { thing: 'AWS Lambda', verdict: 'absent', where: [] });
    assert.equal(verdict('So we moved to Apache Spark last year. Have you used that?')?.verdict, 'absent');
    assert.equal(verdict('Have you used Apache Kafka?')?.verdict, 'used');
    // "analytics" in a line of work is not Google Analytics, and does not make it used; nor is it surely absent.
    assert.equal(verdict('Have you used Google Analytics?', `${RESUME}\n- Built the analytics dashboard.`), null);
  });
  test('a work bullet with commas is work, not a skills list', () => {
    const v = verdict('Have you used Airflow?', `${RESUME}\n- Built data pipelines with Kafka, Spark, and Airflow at Acme.`);
    assert.equal(v?.verdict, 'used');
    assert.match(v.where[0], /Built data pipelines/);
  });
  test('only part of the résumé in the prompt: found tools still are, a missing one is not declared missing', () => {
    assert.equal(verdict('Have you used Terraform?', RESUME, false), null);
    assert.equal(verdict('Have you used Redis?', RESUME, false)?.verdict, 'used');
    assert.equal(composer.toolVerdictNotice('Have you used Terraform?', 'technical-interview', true, RESUME, '', false), '');
  });
});

test('a long skills line followed by a sentence is read in milliseconds, not seconds', () => {
  const line = `Skills: ${Array.from({ length: 40 }, (_, i) => `Tool${i}`).join(', ')}, etc. Strong communicator.`;
  const t = Date.now();
  for (let i = 0; i < 20; i++) {
    eq.toolRecordVerdict('Have you used Kafka?', line);
    eq.unlinkedWorkCandidates('Have you used Tool3?', line);
  }
  assert.ok(Date.now() - t < 500, `${Date.now() - t} ms`);
});

// ── the real prompt ─────────────────────────────────────────────────────────────────────────────────────────────────
const item = (id, sourceType, content, extra = {}) => ({
  evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'],
  isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], ...extra,
});
const JD = 'Senior Backend Engineer at Finlytic.\nRequirements: Kafka, Spark, Airflow, Kubernetes\nYou will own the Payments Ledger service.';
const TRANSCRIPT = '[INTERVIEWER]: Thanks for joining.\n[ME]: Happy to be here. That said, I mostly build backend services.';
function compose(q, modeId, { whole = true, resume = RESUME } = {}) {
  const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
  const evidence = [
    ...(whole ? [item('r0', 'RESUME', resume, { documentTitle: 'resume.pdf', section: PROFILE_WHOLE_SECTION })]
      : resume.split(/\n(?=## )/).map((c, i) => item(`r${i}`, 'RESUME', c, { documentTitle: 'resume.pdf' }))),
    item('j9', 'JOB_DESCRIPTION', JD), item('t8', 'MEETING_TRANSCRIPT', TRANSCRIPT),
  ];
  return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence, attachedSourceCount: 0, profileSourceCount: 1, heardQuestion: true }).user;
}

describe('with the prompt the app really builds (résumé, job description and transcript in it)', () => {
  test('the whole-document section name is the retrieval port\'s', () => assert.equal(composer.WHOLE_DOCUMENT_SECTION, PROFILE_WHOLE_SECTION));

  test('"not on the résumé" is said only when the whole résumé is in the prompt', () => {
    assert.deepEqual(eq.verdictNoticeOf(compose('Have you used Terraform?', 'technical-interview')), { verdict: 'absent', thing: 'Terraform' });
    assert.equal(eq.verdictNoticeOf(compose('Have you used Terraform?', 'technical-interview', { whole: false })), null);
    assert.equal(eq.verdictNoticeOf(compose('Have you used Redis?', 'technical-interview', { whole: false }))?.verdict, 'used');
    const cut = RESUME.replace('Git/GitHub', `Git/GitHub\n${TRIMMED_EVIDENCE_MARKER}`);
    assert.equal(eq.verdictNoticeOf(compose('Have you used Terraform?', 'technical-interview', { resume: cut })), null);
  });

  test('a tool the job description lists is not a skills-list tool of the user\'s: the instructed answer is left whole', () => {
    const material = compose('Have you used Spark?', 'looking-for-work');
    const notice = eq.verdictNoticeOf(material);
    assert.equal(notice?.verdict, 'absent');
    const answer = `${eq.absentVerdictOpening(material)} It's an engine for processing large datasets in parallel. ${eq.closestLead('Spark')} the real-time pixel-streaming pipeline on AWS EC2 at Orbitly.`;
    assert.equal(gateMod.cleanExperienceAnswer('', answer, material), answer);
    assert.equal(eq.dropUnlinkedWork(eq.verdictQuestion(notice), answer, material), answer);
  });

  test('the prompt\'s own words are not "named work": a skills-list yes keeps "That said, ..."', () => {
    const material = compose('Do you know Postman?', 'looking-for-work');
    assert.equal(eq.verdictNoticeOf(material)?.verdict, 'listed');
    const work = eq.unlinkedWorkCandidates('Have you used Postman?', material);
    for (const w of ['evidence', 'said', 'resume', 'transcript', 'finlytic', 'ledger', 'requirements']) assert.ok(!work.includes(w), `${w} in ${work.join(',')}`);
    assert.ok(work.includes('brightwave') && work.includes('shopcache'), work.join(','));
    const answer = 'Yes, I use Postman for checking APIs. That said, I mostly reach for it when a service is new. It keeps the first tests short.';
    assert.equal(gateMod.cleanExperienceAnswer('', answer, material), answer);
    const tied = 'Yes, I use Postman. I used it to test the kiosk backend at Brightwave.';
    assert.equal(gateMod.cleanExperienceAnswer('', tied, material), 'Yes, I use Postman.');
  });

  test('the gate and the final cleanup read the prompt, not the heard wording: fillers in the question change nothing', () => {
    const material = compose('Have you used GraphQL?', 'technical-interview');
    const opening = eq.absentVerdictOpening(material);
    for (const heard of ['Have you um used GraphQL?', 'So have you basically used GraphQL?', 'Have you used GraphQL?', '']) {
      const gate = new gateMod.ExperienceStreamGate('technical-interview', heard, material);
      assert.equal(gate.active, true, heard);
      let shown = '';
      for (const word of "Yes, I've used GraphQL on the client side. It's a query language for APIs.".split(/(?<= )/)) shown += gate.push(word);
      assert.doesNotMatch(shown, /Yes|client side/, heard);
      shown += gate.flush();
      assert.equal(shown, `${opening} It's a query language for APIs.`, heard);
    }
  });

  test('no verdict under the question: no gate, no cleanup, nothing held back', () => {
    for (const [q, mode] of [
      ['Have you worked remotely?', 'technical-interview'], ['How long have you been coding?', 'looking-for-work'],
      ['Tell me about your background in backend work.', 'technical-interview'], ['Have you used Kafka?', 'general'],
      ['Have you used Kafka?', 'sales'],
    ]) {
      const material = compose(q, mode);
      assert.equal(mode === 'general' || mode === 'sales' ? gateMod.experienceCleanupNotice(mode, material) : eq.verdictNoticeOf(material), null, q);
      const gate = new gateMod.ExperienceStreamGate(mode, q, material);
      assert.equal(gate.active, false, q);
      assert.equal(gate.push('- First point\n'), '- First point\n');
      const a = "About six years. I'm a quick learner and moved from intern to owning the kiosk backend in eight months.";
      assert.equal(gateMod.cleanExperienceAnswer(q, a, material), a);
    }
  });
});

describe('the stream never shows a made-up yes and then puts it back', () => {
  const material = `${RESUME}\n# Question\nDo you know GraphQL?${composer.toolVerdictNotice('Do you know GraphQL?', 'technical-interview', true, RESUME)}`;
  const opening = eq.absentVerdictOpening(material);
  const stream = (answer, chunks) => {
    const gate = new gateMod.ExperienceStreamGate('technical-interview', '', material);
    const seen = [];
    let shown = '';
    for (const c of chunks) { shown += gate.push(c); seen.push(shown); }
    shown += gate.flush();
    return { seen, shown };
  };
  test('a code block after the yes: the code\'s "no" stays, nothing from the block is shown, and the final text agrees', () => {
    const answer = "Yes, I've used GraphQL on the client side. It's a query language for APIs. Here's a query:\n```graphql\nquery { user { id } }\n```";
    const final = gateMod.cleanExperienceAnswer('', answer, material);
    assert.equal(final, `${opening} It's a query language for APIs.`);
    for (const chunks of [answer.split(''), answer.split(/(?<= )/), [answer]]) {
      const { seen, shown } = stream(answer, chunks);
      for (const s of seen) { assert.ok(final.startsWith(s), s); assert.doesNotMatch(s, /Yes|graphql\n|query \{/); }
      assert.equal(shown, final);
    }
  });
  test('a very long sentence after the yes: held to the end, never a tail of raw text', () => {
    const answer = `Yes, I've used GraphQL a lot. It's a query language for APIs. ${'and then some more words '.repeat(40)}end.`;
    const final = gateMod.cleanExperienceAnswer('', answer, material);
    const { seen, shown } = stream(answer, answer.split(/(?<= )/));
    for (const s of seen) assert.ok(final.startsWith(s), s);
    assert.equal(shown, final);
  });
  test('a "never" or "not" after the claim does not make it a no', () => {
    for (const first of [
      "I've used GraphQL for years and never had a problem with it.", "I've worked with GraphQL on the client side, though not directly on the server.",
      "I've used GraphQL in two projects and haven't looked back.",
    ]) {
      assert.equal(eq.unbackedYesOpening(`${first} It's a query language.`, material), 'yes', first);
      const { seen, shown } = stream('', `${first} It's a query language for APIs.`.split(/(?<= )/));
      for (const s of seen) assert.doesNotMatch(s, /I've (?:used|worked)/, s);
      assert.equal(shown, `${opening} It's a query language for APIs.`);
    }
    // Said before the claim, it is a no and the answer is the model's own.
    for (const first of ["I haven't used GraphQL myself.", "I haven't run GraphQL in production, though I've read a lot about it.", "No, GraphQL is not something I've used."]) {
      assert.equal(eq.unbackedYesOpening(`${first} It's a query language.`, material), 'no', first);
    }
  });
  test('an honest answer with a code block or a list still passes through as it comes', () => {
    for (const answer of [`${opening} It's a query language:\n\`\`\`graphql\nquery { a }\n\`\`\`\nThat is all.`, `${opening} Two things about it:\n- one endpoint\n- typed schema`]) {
      const { seen, shown } = stream(answer, answer.split(/(?<= )/));
      for (const s of seen) assert.ok(answer.startsWith(s), s);
      assert.equal(shown, answer);
    }
  });
});

test('a dropped sentence leaves the paragraph breaks of the rest as they were', () => {
  const material = `${RESUME}\n# Question\nDo you know Postman?${composer.toolVerdictNotice('Do you know Postman?', 'technical-interview', true, RESUME)}`;
  const answer = 'Yes, I use Postman.\n\nI use it to check APIs before wiring them up.\n\nI used it on the kiosk backend at Brightwave.';
  const final = gateMod.cleanExperienceAnswer('', answer, material);
  assert.equal(final, 'Yes, I use Postman.\n\nI use it to check APIs before wiring them up.');
  const gate = new gateMod.ExperienceStreamGate('technical-interview', '', material);
  let shown = '';
  for (const c of answer.split(/(?<=\s)/)) { shown += gate.push(c); assert.ok(final.startsWith(shown), shown); }
  assert.equal(shown + gate.flush(), final);
});

describe('what changes outside the two interview modes', () => {
  const notice = (q, mode) => composer.personalCommitmentNotice(q, mode, true, false, true, false);
  test('a preference stays a preference: the tool reading overrides it only in the two interview modes', () => {
    for (const [q, mode] of [['Are you comfortable with net-30 terms?', 'sales'], ['Are you comfortable with Friday delivery?', 'general'], ['Are you comfortable with Docker?', 'general']]) {
      assert.match(notice(q, mode), /own preference, commitment or reason/, `${mode}: ${q}`);
    }
    assert.doesNotMatch(notice('Are you comfortable with Docker?', 'technical-interview'), /own preference, commitment or reason/);
  });
  test('and there only for something written as a name: terms, a day and a way of working stay a preference', () => {
    for (const mode of ['looking-for-work', 'technical-interview']) {
      for (const q of ['Are you comfortable with net-30 terms?', 'Are you comfortable with Friday delivery?', 'Are you comfortable with relocating?', 'Are you comfortable with the salary range?', 'Are you comfortable with 120k?']) {
        assert.match(notice(q, mode), /own preference, commitment or reason/, `${mode}: ${q}`);
      }
      for (const q of ['Are you comfortable with Docker?', 'Are you comfortable with AWS Lambda?', 'Are you comfortable with Node.js?']) {
        assert.match(notice(q, mode), /asks whether the user has done something/, `${mode}: ${q}`);
      }
    }
  });
  test('Sales and the other modes keep the question pattern they had', () => {
    for (const mode of ['sales', 'recruiting', 'team-meet', 'lecture']) {
      for (const q of ['How familiar are you with our product?', 'Do you know Maria?', "What's your experience with Go?", 'How comfortable are you with Kafka?']) {
        assert.equal(notice(q, mode), '', `${mode}: ${q}`);
      }
    }
  });
  test('General reads the wider pattern, as measured there, and names the "it"', () => {
    for (const q of ['Do you know MongoDB?', 'How comfortable are you with Kafka?', "What's your experience with AWS Lambda?"]) {
      assert.match(notice(q, 'general'), /asks whether the user has done something/, q);
    }
    assert.match(notice('We moved to Snowflake last year. Have you used it?', 'general'), /Here "it" is Snowflake/);
    assert.doesNotMatch(notice('We moved to Snowflake last year. Have you used it?', 'sales'), /Here "it" is/);
  });
});

test('General: a deferral about what someone else did is kept; one about the speaker\'s own record still goes', () => {
  const edit = (text) => `DRAFT REPLY:\n${text}`;
  const third = cv.acceptVerifiedAnswer({
    original: 'Legal signed off last week, so we are clear to send it.', material: 'notes', question: 'When did legal sign off?',
    edited: edit("I'll confirm the sign-off date with legal and come back to you."),
  });
  assert.equal(third.reason, 'edited');
  assert.match(third.text, /come back to you/);
  const own = cv.acceptVerifiedAnswer({
    original: 'I have used Docker for packaging services for about two years.', material: 'resume', question: 'Have you used Docker?',
    edited: edit("I'll confirm that and come back to you."),
  });
  assert.equal(own.reason, 'deferral_introduced');
});
