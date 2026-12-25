// "Have you worked with LLMs?" was answered "No, I haven't worked with LLMs." for a résumé with "Built
// an LLM-powered support assistant" (2026-12-25). The verdict "absent" replaces a true yes, so it may
// only be given when the record says neither the name, nor another spelling, nor what implies it.
//
// Text only: the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/llm/experienceQuestion.js');
const { toolRecordVerdict } = require(dist);
const RESUME = `Priya Nair
Senior Software Engineer
## Experience
Backend Engineer, Finlytics, 2021 - present
- Built RESTful services in Node.js that serve 40,000 requests a day.
- Built an LLM-powered support assistant with retrieval over 12,000 articles.
- Moved reporting from PowerBI to a custom dashboard.
- Designed the ETL pipeline that loads 3 TB a week into SQL Server.
- Stored documents in S3 and events in DynamoDB.
Junior Developer, Karta, 2018 - 2021
- Edited product pictures in Photoshop and videos in Premiere Pro.
- Ran unit tests with JUnit, tracked work in Jira.
## Skills
TypeScript, React, Django, Tailwind CSS, MongoDB, Postgres, k8s, Terraform`;
const verdict = (tool, record = RESUME) => toolRecordVerdict(`Have you worked with ${tool}?`, record, true)?.verdict ?? 'not sure';

describe('no false "I haven\'t"', () => {
  for (const tool of ['LLMs', 'ETLs', 'REST APIs', 'Power BI', 'Adobe Photoshop', 'Adobe Premiere', 'MS SQL Server', 'Mongo DB', 'Dynamo DB', 'Atlassian Jira', 'HashiCorp Terraform',
    'AWS', 'NoSQL', 'T-SQL', 'Large Language Models', 'JavaScript', 'Python', 'Java', 'HTML', 'JUnit 5', 'Docker']) {
    test(tool, () => assert.notEqual(verdict(tool), 'absent'));
  }
  test('SQL for Postgres alone', () => assert.notEqual(verdict('SQL', '## Skills\nPostgres, Go'), 'absent'));
});

describe('a tool the record says nothing of is still absent', () => {
  for (const tool of ['Kafka', 'Salesforce', 'GraphQL', 'Apache Spark', 'Google Data Studio', 'Visual Studio', 'Azure', 'Ruby', 'PHP', 'Tableau', 'Selenium', 'Snowflake']) {
    test(tool, () => assert.equal(verdict(tool), 'absent'));
  }
  test('and a named one is found as before', () => {
    assert.equal(verdict('Photoshop'), 'used');
    assert.equal(verdict('Terraform'), 'listed');
  });
});
