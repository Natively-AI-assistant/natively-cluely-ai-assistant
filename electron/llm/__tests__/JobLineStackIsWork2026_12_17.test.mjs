// A bare list of tools inside a line of work is that job's stack (2026-12-17).
//
// "- 2023 to now: Tern Logistics. Python (FastAPI), PostgreSQL, RabbitMQ. Built the shipment tracking API." The list
// sentence was read as a skills list, so "Have you worked with RabbitMQ?" was told "RabbitMQ is in the user's skills
// list above, and no job or project there names it ... Name no employer", and the answer left Tern out in every
// recording of a scripted interview. It is now read as work at that job, and the notice quotes the line.
//
// A real skills list stays one: a "Skills:" line, a list under a skills heading, a second list after a skills sentence.
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/JobLineStackIsWork2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { toolRecordVerdict } = await load('llm/experienceQuestion.js');
const { toolVerdictNotice } = await load('context-intelligence/generation/prompt-composer.js');

const RESUME = '# Elif Demir, backend engineer, 5 years\n- 2023 to now: Tern Logistics. Python (FastAPI), PostgreSQL, RabbitMQ. Built the shipment tracking API: 1,200 requests a second at peak.\n'
  + '- 2020 to 2023: Mossbank. Django monolith. Wrote the nightly billing export job (2 million rows).\n- Skills: Python, SQL, Docker, AWS (ECS, RDS, S3), Terraform (basic).\n- BSc Computer Engineering, 2020.\n';

describe('a list of tools inside a line of work', () => {
  test('is work at that job, quoted with the line it belongs to', () => {
    const v = toolRecordVerdict('Have you worked with RabbitMQ?', RESUME);
    assert.equal(v?.verdict, 'used');
    assert.deepEqual(v.where, ['2023 to now: Tern Logistics: Python (FastAPI), PostgreSQL, RabbitMQ.']);
    assert.equal(toolRecordVerdict('Have you used PostgreSQL?', RESUME)?.verdict, 'used');
  });
  test('the notice under the question names the work, no longer "no job or project names it"', () => {
    const notice = toolVerdictNotice('Have you worked with RabbitMQ?', 'technical-interview', true, RESUME);
    assert.match(notice, /the user's record above names RabbitMQ here: "2023 to now: Tern Logistics: Python \(FastAPI\), PostgreSQL, RabbitMQ\."/);
    assert.doesNotMatch(notice, /no job or project there names it/);
  });
  test('a line without a year counts when it also says what was done', () => {
    const v = toolRecordVerdict('Have you used Kafka?', 'Acme, platform team. Go, Kafka, Redis. Built the order pipeline for the warehouse.');
    assert.equal(v?.verdict, 'used');
  });
});

describe('a skills list stays a skills list', () => {
  test('the "Skills:" line of the same résumé, and a tool the résumé does not name', () => {
    assert.equal(toolRecordVerdict('Have you used Docker?', RESUME)?.verdict, 'listed');
    assert.equal(toolRecordVerdict('Have you used Kubernetes in production?', RESUME)?.verdict, 'absent');
  });
  test('a list under a skills heading', () => {
    assert.equal(toolRecordVerdict('Have you used Kafka?', '# Sam Lee\n## Skills\nPython, SQL, Docker, Kafka, Redis.\n## Experience\n### Acme, Backend Engineer (2021 to now)\n- Built the order service in Go.\n')?.verdict, 'listed');
  });
  test('a second list after a skills sentence on one line', () => {
    assert.equal(toolRecordVerdict('Have you used Kafka?', 'Sam Lee. Backend engineer. Skills: Python, SQL, Docker. Also Terraform, AWS, Kafka.\nAcme (2021 to now). Built the order service.')?.verdict, 'listed');
  });
  test('two labelled lists on one line', () => {
    assert.equal(toolRecordVerdict('Have you used Redis?', 'Languages: Python, Go, Rust. Databases: PostgreSQL, Redis, MongoDB.\n')?.verdict, 'listed');
  });
  test('a name and a title in front of a list, with nothing that says what was done', () => {
    assert.equal(toolRecordVerdict('Have you used Redis?', 'Sam Lee. Python, Go, Redis.')?.verdict, 'listed');
  });
});
