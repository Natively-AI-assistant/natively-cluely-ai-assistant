// electron/services/__tests__/PreparedFromTheRightResume2026_12_24.test.mjs
//
// Review 2026-12-24. When a job description is loaded, the app prepares an
// introduction, scripts, a gap analysis and practice questions from the résumé.
//   1. They were stored under the JOB. A new résumé left them standing: "tell me
//      about yourself" was answered with the OLD résumé's introduction, for good.
//      Deleting the résumé left its content on disk.
//   2. Of two jobs uploaded one after the other, a slower first one could still
//      write its results over the second one's.
//   3. One failed model call stored a stock sentence as the introduction. One that
//      3.3.3 stored is written again after the update (2026-12-25).
//   4. Behind a provider that never answers, a job upload never came back and
//      every later one queued up behind it.
//   5. A salary offer heard in one meeting was "their latest offer" in the next.
//   6. A cover letter or script being written while another job was uploaded was
//      stored, and shown, as the new job's (2026-12-25).
//   7. After the update from 3.3.3 the introduction of a résumé replaced there
//      was still read out, until the next upload (2026-12-25).
// A real in-memory database, a stand-in model, no network. Nothing here depends
// on the operating system.

import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(ROOT, 'dist-electron/premium/electron/knowledge', p);
const skip = !fs.existsSync(dist('KnowledgeOrchestrator.js')) && 'premium module not built';
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-prepared-'));
const quiet = {};
let Database, KnowledgeDatabaseManager, KnowledgeOrchestrator;

before(() => {
  if (skip) return;
  for (const k of ['log', 'warn', 'error']) { quiet[k] = console[k]; console[k] = () => {}; }
  Database = require('better-sqlite3');
  ({ KnowledgeDatabaseManager } = require(dist('KnowledgeDatabaseManager.js')));
  ({ KnowledgeOrchestrator } = require(dist('KnowledgeOrchestrator.js')));
});
after(() => { Object.assign(console, quiet); fs.rmSync(DIR, { recursive: true, force: true }); });

const file = (name, text) => { const p = path.join(DIR, name); fs.writeFileSync(p, `${text}\n${'More about the work and what it takes, in plain words. '.repeat(6)}`); return p; };
const person = (name, company, role) => ({
  identity: { name, email: 'x@example.com', phone: '', location: 'Lisbon', linkedin: '', github: '', website: '', summary: role },
  skills: { languages: ['Python'], frameworks: [], cloud: [], databases: [], tools: [], concepts: [], soft: [], other: [] },
  experience: [{ company, role, start_date: '2019-01', end_date: null, bullets: [`Built the main service at ${company}.`] }],
  education: [], projects: [], achievements: [], certifications: [], leadership: [],
});
const job = (company) => ({
  title: 'Platform Engineer', company, location: 'Berlin, Germany', description_summary: 'Run the platform', level: 'senior', employment_type: 'full_time',
  min_years_experience: 5, compensation_hint: '', requirements: [`5 years of ${LANG[company]}`], nice_to_haves: [], responsibilities: ['Run the platform'], technologies: [LANG[company]], keywords: ['platform'],
});
const LANG = { Acme: 'Fortran', Nordwind: 'Cobol' };
const ANNA = file('anna.txt', 'Anna Kovacs\nEngineer at OldBank since 2019');
const BEN = file('ben.txt', 'Ben Ortiz\nEngineer at NewLab since 2019');
const ACME = file('acme.txt', 'Platform Engineer at Acme');
const NORD = file('nord.txt', 'Platform Engineer at Nordwind');

/** The app's knowledge engine on an empty database, with a model that can be told to wait, fail or stay silent. */
function engine(sql = new Database(':memory:')) {
  const db = new KnowledgeDatabaseManager(sql);
  const o = new KnowledgeOrchestrator(db);
  const calls = [];
  const m = { calls, before: async () => {}, target: 200000 };
  o.setGenerateContentFn(async (contents) => {
    const t = contents.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('\n');
    const who = /Ben Ortiz|NewLab/.test(t) ? 'Ben' : /Anna Kovacs|OldBank/.test(t) ? 'Anna' : '';
    const at = /Nordwind|Cobol/i.test(t) ? 'Nordwind' : /Acme|Fortran/i.test(t) ? 'Acme' : '';
    const kind = /spoken interview self-introduction/.test(t) ? 'intro'
      : /cover letter/i.test(t) ? 'letter'
      : /company dossier/.test(t) ? 'research'
      : /"min_years_experience"/.test(t) ? 'job'
      : /"identity"/.test(t) ? 'resume'
      : /opening_line/.test(t) ? 'script'
      : /pivot_script/.test(t) ? 'gaps' : 'other';
    calls.push(`${kind}:${who || at}`);
    await m.before(kind, who, at);
    if (kind === 'intro') return `I'm ${who}, for ${at}.`;
    if (kind === 'letter') return JSON.stringify({ greeting: 'Dear team,', opening_hook: `${who} writes.`, body_paragraphs: ['x'], closing: 'Regards', signature: [who] });
    if (kind === 'research') return JSON.stringify({ company: at, core_values: [], salary_estimates: [] });
    if (kind === 'job') return JSON.stringify(job(at));
    if (kind === 'resume') return JSON.stringify(who === 'Ben' ? person('Ben Ortiz', 'NewLab', 'ML engineer') : person('Anna Kovacs', 'OldBank', 'Payments engineer'));
    if (kind === 'script') return JSON.stringify({ opening_line: `${who} asks ${at}`, justification: 'x', counter_offer_fallback: 'x' });
    if (kind === 'gaps') return JSON.stringify([{ index: 0, pivot_script: `${who} at ${at}`, transferable_skills: [] }]);
    return '[]';
  });
  o.setEmbedFn(async () => [1, 0, 0, 0]);
  const rows = () => sql.prepare('SELECT document_id, result_type, result_json FROM aot_results ORDER BY result_type').all();
  const settled = async (want = () => o.getAOTPipeline().getStatus().starMapping === 'done') => { for (let i = 0; i < 400 && !want(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(want(), 'the preparation ended'); };
  return { o, db, sql, m, calls, rows, settled };
}
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { wait, open }; };

test('a new résumé: nothing prepared from the old one is left, and the job is prepared again from the new one', { skip }, async () => {
  const { o, db, m, calls, rows, settled } = engine();
  await o.ingestDocument(ANNA, 'resume');
  await o.ingestDocument(ACME, 'job_description');
  await settled();
  assert.equal(db.getIntro(o.activeJD.id), "I'm Anna, for Acme.");
  assert.match((await o.generateCoverLetterOnDemand()).full_text, /Anna writes/);

  const held = gate();
  m.before = async (kind) => { if (kind === 'intro') await held.wait; };
  calls.length = 0;
  assert.deepEqual(await o.ingestDocument(BEN, 'resume'), { success: true }, 'the upload does not wait for the preparation');
  assert.ok(!JSON.stringify(rows()).includes('Anna'), 'nothing of the old résumé is stored any more');
  assert.equal(db.getIntro(o.activeJD.id), null);
  assert.equal(o.getCoverLetter(), null);
  assert.equal(o.getGapAnalysis()?.gaps?.some((g) => /Anna/.test(g.pivot_script)) ?? false, false);

  held.open();
  await settled();
  assert.equal(db.getIntro(o.activeJD.id), "I'm Ben, for Acme.");
  assert.match(o.getNegotiationScript().opening_line, /Ben asks Acme/);
  assert.match(o.getGapAnalysis().gaps[0].pivot_script, /Ben at Acme/);
  assert.ok(!calls.some((c) => c.startsWith('research')), 'the company is not researched again');
  assert.equal(o.getAOTPipeline().getCachedDossier()?.company, 'Acme');

  o.setKnowledgeMode(true);
  const r = await o.processQuestion('Tell me about yourself');
  assert.equal(r.introResponse, "I'm Ben, for Acme.");
});

// Ollama works on one request at a time and gives each up after two minutes, the waiting included. The salary
// estimate of a new résumé ran beside the preparation of the job: at 65 s an answer only one step was left.
test('a new résumé on a local model: one request at a time, the salary estimate last, and only for a résumé still in use', { skip }, async () => {
  const { o, db, m, calls } = engine();
  await o.ingestDocument(ANNA, 'resume'); await o.ingestDocument(ACME, 'job_description');
  await new Promise((r) => setTimeout(r, 60));
  o.setOneCallAtATimeFn(() => true);
  let open = 0, most = 0; const model = o.generateContentFn;
  o.setGenerateContentFn(async (contents) => { most = Math.max(most, ++open); try { await new Promise((r) => setTimeout(r, 5)); return await model(contents); } finally { open--; } });
  let estimates = 0; const estimate = o._estimateAndPersistSalary.bind(o);
  o._estimateAndPersistSalary = (...a) => { estimates++; assert.ok(calls.some((c) => c === 'script:Ben'), 'after the preparation'); return estimate(...a); };
  calls.length = 0;
  assert.deepEqual(await o.ingestDocument(BEN, 'resume'), { success: true });
  for (let i = 0; i < 400 && !estimates; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(estimates, 1); assert.equal(most, 1, 'never two requests at once');

  // Replaced again before the preparation ended: the first one's salary is not asked for any more.
  estimates = 0; const held = gate(); m.before = async (kind, who) => { if (kind === 'intro' && who === 'Anna') { held.reached = true; await held.wait; } };
  await o.ingestDocument(ANNA, 'resume'); for (let i = 0; i < 400 && !held.reached; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(held.reached, 'the preparation is under way'); m.before = async () => {};
  const asked = []; o._estimateAndPersistSalary = async (resume) => { asked.push(resume.identity.name); return null; };
  // It ends while the new one is stored but not in use yet: its embeddings and stories are still being made.
  const stored = gate(); o.setEmbedFn(async () => { await stored.wait; return [1, 0, 0, 0]; });
  const names = () => [db.getDocumentByType('resume')?.structured_data?.identity?.name, o.activeResume?.structured_data?.identity?.name];
  const again = o.ingestDocument(BEN, 'resume');
  for (let i = 0; i < 400 && names()[0] !== 'Ben Ortiz'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(names(), ['Ben Ortiz', 'Anna Kovacs']);
  held.open(); await new Promise((r) => setTimeout(r, 80)); assert.deepEqual(asked, [], 'not for the one just replaced');
  stored.open(); await again;
  for (let i = 0; i < 400 && !asked.length; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(asked, ['Ben Ortiz']);
});

// The amount in memory was given out for whoever's résumé was in use, and after a failed try saved under the new name.
test('a new résumé: the salary estimate of the old one is not given out, nor stored under the new name', { skip }, async () => {
  const { o, db } = engine(); const model = o.generateContentFn; let fails = false;
  o.setGenerateContentFn(async (contents) => { const t = contents.map((c) => c?.text ?? c).join('\n'); if (!/fair market salary range/.test(t)) return model(contents); if (fails) throw new Error('no answer'); return JSON.stringify({ role: 'Engineer', location: 'Lisbon', min: /Anna/.test(t) ? 111 : 222, max: 333, currency: 'EUR', confidence: 'medium' }); });
  const wait = async (want) => { for (let i = 0; i < 400 && !want(); i++) await new Promise((r) => setTimeout(r, 5)); };
  await o.ingestDocument(ANNA, 'resume'); await wait(() => o.getResumeSalaryEstimate()); assert.equal(o.getResumeSalaryEstimate().min, 111);
  fails = true; await o.ingestDocument(BEN, 'resume'); await new Promise((r) => setTimeout(r, 60));
  assert.equal(o.getResumeSalaryEstimate(), null, 'nothing rather than the amount of someone else');
  fails = false; const ben = o.activeResume.structured_data;
  assert.equal((await o._estimateAndPersistSalary(ben, 7, o.generateContentFn)).min, 222); assert.equal(o.getResumeSalaryEstimate().min, 222); assert.equal(db.getSalaryEstimate().estimate.min, 222);
});

// Kept on disk since 2026-08-02, but a live answer looked only in memory: after a restart an answer beside a job
// had no amount, and one without a job asked the model again and waited for it (2026-12-27).
const salaryModel = (o, asked) => { const model = o.generateContentFn; o.setGenerateContentFn(async (contents) => { const t = contents.map((c) => c?.text ?? c).join('\n'); if (!/fair market salary range/.test(t)) return model(contents); return asked(t); }); };
const amount = (min) => JSON.stringify({ role: 'Engineer', location: 'Lisbon', min, max: 333000, currency: 'EUR', confidence: 'medium', justification_factors: ['x'] });
const until = async (want) => { for (let i = 0; i < 400 && !want(); i++) await new Promise((r) => setTimeout(r, 5)); };
for (const withJob of [true, false]) test(`after a restart a live salary answer uses the stored estimate at once, ${withJob ? 'with' : 'without'} a job`, { skip }, async () => {
  const sql = new Database(':memory:'); const one = engine(sql); salaryModel(one.o, () => amount(111000));
  await one.o.ingestDocument(ANNA, 'resume'); await until(() => one.db.getSalaryEstimate()); if (withJob) await one.o.ingestDocument(ACME, 'job_description');
  const { o } = engine(sql); let asked = 0; salaryModel(o, () => { asked++; return amount(999000); }); o.setKnowledgeMode(true);
  const r = await o.processQuestion('What salary are you expecting?');
  const range = /Range: EUR (.+) - (.+) per year/.exec(r?.contextBlock ?? '');   // 111,000 or 1,11,000 or 111.000, as this computer writes it
  assert.deepEqual(range?.slice(1).map((x) => x.replace(/\D/g, '')), ['111000', '333000']); assert.equal(asked, 0);
});

test('a deleted résumé takes its salary estimate along, also one still being made', { skip }, async () => {
  const { o, db } = engine(); const held = gate(); let wait = false; salaryModel(o, async () => { if (wait) { held.reached = true; await held.wait; } return amount(111000); });
  await o.ingestDocument(ANNA, 'resume'); await until(() => db.getSalaryEstimate()); assert.ok(db.getSalaryEstimate());
  o.deleteDocumentsByType('resume'); assert.equal(db.getSalaryEstimate(), null);
  wait = true; await o.ingestDocument(BEN, 'resume'); await until(() => held.reached); o.deleteDocumentsByType('resume');
  held.open(); await new Promise((r) => setTimeout(r, 40)); assert.equal(db.getSalaryEstimate(), null);
});

test('the same person and job in another city gets an estimate of its own; one 3.3.3 stored is still used', { skip }, async () => {
  const { o, db } = engine(); let n = 0; salaryModel(o, () => amount(++n * 1000));
  await o.ingestDocument(ANNA, 'resume'); await until(() => db.getSalaryEstimate());
  const anna = o.activeResume.structured_data; const oslo = { ...anna, identity: { ...anna.identity, location: 'Oslo' } };
  assert.equal((await o._estimateAndPersistSalary(oslo, 7, o.generateContentFn)).min, 2000);
  assert.equal(db.getSalaryEstimate().estimate.min, 1000, 'stored only for the résumé that is stored');
  o.salaryEngine.clearCache(); db.saveSalaryEstimate('Anna Kovacs|Payments engineer|OldBank', JSON.parse(amount(77000)));
  assert.equal(o.getResumeSalaryEstimate().min, 77000);
  // That one belongs to the city of the résumé it was made from: the next upload does not inherit it.
  const model = o.generateContentFn; let fails = true;
  o.setGenerateContentFn(async (c) => { const t = c.map((x) => x?.text ?? x).join('\n'); if (/fair market salary range/.test(t) && fails) throw new Error('no answer'); const r = await model(c); return /"location":"Lisbon"/.test(r) ? r.replace('"location":"Lisbon"', '"location":"Oslo"') : r; });
  o.salaryEngine.clearCache(); assert.deepEqual(await o.ingestDocument(ANNA, 'resume'), { success: true }); assert.equal(o.activeResume.structured_data.identity.location, 'Oslo');
  assert.equal(o.getResumeSalaryEstimate(), null); assert.equal(db.getSalaryEstimate(), null);
});

test('a slow model on this device is given time for the estimate; a live answer does not wait longer than before', { skip }, async () => {
  const { o, db } = engine(); await o.ingestDocument(ACME, 'job_description'); o.setOneCallAtATimeFn(() => true);
  let asked = 0; const held = gate(); salaryModel(o, async () => { asked++; await held.wait; return amount(111000); });
  const turns = async (want = () => false) => { for (let i = 0; i < 300 && !want(); i++) await new Promise((r) => setImmediate(r)); };
  mock.timers.enable({ apis: ['setTimeout'] });   // before the long limit starts, or its real clock keeps this process open
  try {
    void o.ingestDocument(ANNA, 'resume'); for (let i = 0; i < 40 && !asked; i++) { await turns(() => asked); mock.timers.tick(1000); } assert.equal(asked, 1);
    let live; void o._estimateAndPersistSalary(o.activeResume.structured_data, 7, o.generateContentFn).then((r) => { live = r; });
    await turns(); mock.timers.tick(62_000); await turns(); assert.equal(live, null, 'the live answer goes on without it');
    mock.timers.tick(60_000); await turns(); assert.equal(asked, 1, 'the one request is still the first');
    held.open(); await turns(); assert.equal(db.getSalaryEstimate()?.estimate.min, 111000);
  } finally { mock.timers.reset(); }
});

test('a new résumé with a cloud provider: the salary estimate does not wait for the preparation', { skip }, async () => {
  const { o, m } = engine(); await o.ingestDocument(ANNA, 'resume'); await o.ingestDocument(ACME, 'job_description');
  const held = gate(); m.before = async (kind) => { if (kind === 'intro') await held.wait; };
  let estimates = 0; o._estimateAndPersistSalary = async () => { estimates++; return null; };
  await o.ingestDocument(BEN, 'resume'); assert.equal(estimates, 1); held.open();
});

test('an introduction 3.3.3 left from a replaced or deleted résumé is not read out after the update', { skip }, async () => {
  for (const left of ['replaced', 'deleted', 'stock', 'current']) {
    const first = engine();
    await first.o.ingestDocument(ANNA, 'resume');
    await first.o.ingestDocument(ACME, 'job_description');
    await first.settled();
    await first.o.generateCoverLetterOnDemand();
    // What 3.3.3 did with another résumé: the document is swapped, what was prepared stays.
    const { sql } = first;
    const at = (table, where, time) => sql.prepare(`UPDATE ${table} SET created_at = ? WHERE ${where}`).run(time);
    at('aot_results', '1 = 1', '2026-12-01 10:00:05');
    at('knowledge_documents', "type = 'resume'", '2026-12-01 10:00:00');
    if (left === 'replaced' || left === 'deleted') sql.prepare("DELETE FROM knowledge_documents WHERE type = 'resume'").run();
    // The plain sentence of generateCandidateIntro, as 3.3.3 stored it after a failed call.
    if (left === 'stock') sql.prepare("UPDATE aot_results SET result_json = ? WHERE result_type = 'intro'").run(JSON.stringify("I'm Anna — I'm currently working as a Payments engineer at OldBank, and I've been in this space for a few years now."));
    if (left === 'replaced') {
      sql.prepare("INSERT INTO knowledge_documents (type, source_uri, structured_data, created_at) VALUES ('resume', ?, ?, '2026-12-10 09:00:00')").run(BEN, JSON.stringify(person('Ben Ortiz', 'NewLab', 'ML engineer')));
    }
    const before = first.rows().map((r) => r.result_type);

    const packs = [];
    const next = engine(sql);                                       // the first start of this version
    next.o._generateProfileOkfPack = (kind) => packs.push(kind);
    await new Promise((r) => setImmediate(r));
    assert.equal(next.db.getIntro(next.o.activeJD.id), left === 'current' ? "I'm Anna, for Acme." : null, left);
    assert.deepEqual(next.rows().map((r) => r.result_type), before.filter((t) => left === 'current' || t !== 'intro'), 'what the user can see stays');
    assert.deepEqual(packs, left === 'current' ? [] : ['jd'], 'its card goes from the job\'s pack too');
    if (left === 'deleted') continue;
    next.o.setKnowledgeMode(true);
    next.calls.length = 0;
    const r = await next.o.processQuestion('Tell me about yourself');
    assert.equal(r.introResponse, left === 'replaced' ? "I'm Ben, for Acme." : "I'm Anna, for Acme.");
  }
});

test('a résumé uploaded after the job gets its preparation too', { skip }, async () => {
  const { o, db, settled } = engine();
  await o.ingestDocument(ACME, 'job_description');
  assert.equal(db.getIntro(o.activeJD.id), null);
  await o.ingestDocument(BEN, 'resume');
  await settled();
  assert.equal(db.getIntro(o.activeJD.id), "I'm Ben, for Acme.");
});

test('a deleted résumé leaves nothing behind, also not from a preparation that was still running', { skip }, async () => {
  const { o, m, rows, settled } = engine();
  await o.ingestDocument(ANNA, 'resume');
  await o.ingestDocument(ACME, 'job_description');
  await settled();
  const packs = [];
  o._generateProfileOkfPack = (kind) => packs.push(kind);
  o.deleteDocumentsByType('resume');
  assert.deepEqual(rows(), []);
  assert.equal(o.getGapAnalysis(), null);
  assert.equal(o.getNegotiationScript(), null);
  assert.equal(o.getNegotiationTracker().getState().userTarget, null);
  assert.deepEqual(packs, ['jd'], 'the job\'s own pack is written again without the cards from the résumé');

  const held = gate();
  m.before = async (kind) => { if (kind === 'intro' || kind === 'script') await held.wait; };
  await o.ingestDocument(BEN, 'resume');
  o.deleteDocumentsByType('resume');
  held.open();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(rows(), []);
  assert.equal(o.getNegotiationScript(), null);
});

test('two jobs, the first one slower: its results do not land on the second', { skip }, async () => {
  const { o, sql, m } = engine();
  await o.ingestDocument(ANNA, 'resume');
  const pipeline = o.getAOTPipeline();
  const slow = gate();
  m.before = async (kind, who, at) => { if (at === 'Acme' && kind !== 'job') await slow.wait; };
  const resume = o.activeResume;
  const doc = (company) => ({ id: o.db.saveDocument({ type: 'job_description', source_uri: company, structured_data: job(company) }), structured_data: job(company) });
  const acme = doc('Acme');
  const first = pipeline.runForJD(acme, resume);
  await new Promise((r) => setTimeout(r, 20));
  pipeline.reset();
  const nord = doc('Nordwind');
  await pipeline.runForJD(nord, resume);
  slow.open();
  await first;
  assert.equal(pipeline.getCachedDossier().company, 'Nordwind');
  assert.match(pipeline.getCachedGapAnalysis().gaps[0].pivot_script, /Nordwind/);
  assert.match(pipeline.getCachedNegotiationScript().opening_line, /Nordwind/);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM aot_results WHERE document_id = ?').get(acme.id).n, 0);
  assert.equal(pipeline.getStatus().companyResearch, 'done');
});

test('a cover letter and a script being written when the job or résumé changes are not taken for the new one', { skip }, async () => {
  for (const change of [
    (o) => o.ingestDocument(NORD, 'job_description'),
    (o) => o.ingestDocument(BEN, 'resume'),
    (o) => { o.deleteDocumentsByType('resume'); },
    (o) => { o.deleteDocumentsByType('job_description'); },
  ]) {
    const { o, db, m, rows, settled } = engine();
    await o.ingestDocument(ANNA, 'resume');
    await o.ingestDocument(ACME, 'job_description');
    await settled();
    const slow = gate();
    // Only the two texts asked for here wait, not what is prepared for the new documents.
    let asked = 0;
    m.before = async (kind) => { if ((kind === 'letter' || kind === 'script') && asked < 2) { asked++; await slow.wait; } };
    const both = [o.generateCoverLetterOnDemand(), o.generateNegotiationScriptOnDemand()];
    const ended = Promise.allSettled(both);
    while (asked < 2) await new Promise((r) => setTimeout(r, 5));
    await change(o);
    if (o.activeResume && o.activeJD) await settled();
    const stored = JSON.stringify(rows());
    slow.open();
    for (const r of await ended) assert.match(String(r.reason), /changed while this was being written/);
    assert.equal(JSON.stringify(rows()), stored, 'nothing is stored for them');
    assert.equal(o.getCoverLetter(), null);
    assert.equal(o.getNegotiationTracker().getState().userTarget, null);
  }
  // Nothing changed: stored as before.
  const { o, settled } = engine();
  await o.ingestDocument(ANNA, 'resume');
  await o.ingestDocument(ACME, 'job_description');
  await settled();
  assert.match((await o.generateCoverLetterOnDemand()).full_text, /Anna writes/);
  assert.match(o.getCoverLetter().full_text, /Anna writes/);
  assert.match((await o.generateNegotiationScriptOnDemand()).opening_line, /Anna asks Acme/);
});

test('a claim confirmed for one résumé is not saved to the one that replaced it meanwhile', { skip }, async () => {
  const { o, db } = engine();
  await o.ingestDocument(ANNA, 'resume');
  const claims = () => db.getAllNodes().filter((n) => n.tags.includes('user_confirmed')).map((n) => n.text_content);
  assert.equal(await o._appendUserConfirmedEvidence('Anna ran Kafka for two years.', 'Kafka'), true);
  assert.deepEqual(claims(), ['Anna ran Kafka for two years.']);
  const slow = gate();
  o.setEmbedFn(async (text) => { if (/Rust/.test(text)) await slow.wait; return [1, 0, 0, 0]; });
  const saving = o._appendUserConfirmedEvidence('Anna wrote Rust services.', 'Rust');
  o.deleteDocumentsByType('resume');
  await o.ingestDocument(BEN, 'resume');
  slow.open();
  assert.equal(await saving, false);
  assert.deepEqual(claims(), []);
});

test('a résumé replaced while the company is still being researched waits for that research and uses it', { skip }, async () => {
  const { o, db, m, calls, settled } = engine();
  await o.ingestDocument(ANNA, 'resume');
  const slow = gate();
  m.before = async (kind) => { if (kind === 'research') await slow.wait; };
  const upload = o.ingestDocument(ACME, 'job_description');
  while (!calls.some((c) => c.startsWith('research'))) await new Promise((r) => setTimeout(r, 5));
  await o.ingestDocument(BEN, 'resume');
  const asked = calls.length;
  slow.open();
  assert.deepEqual(await upload, { success: true });
  await settled();
  assert.equal(db.getIntro(o.activeJD.id), "I'm Ben, for Acme.");
  assert.equal(calls.filter((c) => c.startsWith('research')).length, 1);
  // Since 2026-12-26 the introduction is written while the company is looked up: Anna's was asked for before Ben came.
  assert.ok(!calls.slice(asked).some((c) => c.endsWith(':Anna')), 'nothing more is asked for the résumé that is gone');
  assert.equal(o.getAOTPipeline().getCachedDossier().company, 'Acme');
});

test('an introduction the model did not write is not stored; it is asked for again when needed', { skip }, async () => {
  const { o, db, m, settled } = engine();
  m.before = async (kind) => { if (kind === 'intro') throw new Error('503'); };
  await o.ingestDocument(BEN, 'resume');
  await o.ingestDocument(ACME, 'job_description');
  await settled();
  assert.equal(db.getIntro(o.activeJD.id), null);
  o.setKnowledgeMode(true);
  assert.match((await o.processQuestion('Tell me about yourself')).introResponse, /^I'm Ben — I'm currently working as a ML engineer at NewLab/, 'the plain sentence still helps out');
  m.before = async () => {};
  assert.equal((await o.processQuestion('Tell me about yourself')).introResponse, "I'm Ben, for Acme.");
});

test('a provider that never answers: the job upload comes back after two minutes, and the next upload is taken', { skip }, async () => {
  const { o, m } = engine();
  m.before = (kind, who, at) => (kind === 'research' && at === 'Acme' ? new Promise(() => {}) : Promise.resolve());
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let done = null;
    const spin = async (until, turns = Infinity) => { const end = performance.now() + 5000; for (let i = 0; i < turns && performance.now() < end && !until(); i++) await new Promise((r) => setImmediate(r)); };
    void o.ingestDocument(ACME, 'job_description').then((r) => { done = r; });
    await spin(() => o.getAOTPipeline().getStatus().companyResearch === 'running');
    mock.timers.tick(119_000);
    await spin(() => done);
    assert.equal(done, null);
    assert.equal(o.activeJD.structured_data.company, 'Acme', 'the job is usable meanwhile');
    mock.timers.tick(2_000);
    await spin(() => done);
    assert.deepEqual(done, { success: true });
    let next = null;
    void o.ingestDocument(NORD, 'job_description').then((r) => { next = r; });
    await spin(() => next);
    assert.deepEqual(next, { success: true });
    assert.equal(o.activeJD.structured_data.company, 'Nordwind');
    mock.timers.tick(16 * 60_000);   // past BACKGROUND_LLM_TIMEOUT_MS
    await spin(() => false, 2000);
    assert.equal(o.getAOTPipeline().getStatus().companyResearch, 'done', 'the old one giving up does not mark the new one as failed');
  } finally { mock.timers.reset(); }
});

test('salary offers stay with their meeting; the target stays with the job', { skip }, async () => {
  const { o } = engine();
  const state = () => o.getNegotiationTracker().getState();
  o.beginMeeting('meeting-1');
  o.getNegotiationTracker().setUserTarget(180000);
  for (const t of ['We can offer 150k base for this role.', 'That is our final offer, the budget is fixed.', 'Let us talk about kubernetes latency and sharding.']) o.feedInterviewerUtterance(t);
  assert.equal(state().offers.latestRecruiterAmount, 150000);
  assert.ok(o.depthScorer.getScore() !== 0.5);

  o.beginMeeting('meeting-1');
  assert.equal(state().offers.latestRecruiterAmount, 150000, 'the same meeting, resumed');

  o.beginMeeting('meeting-2');
  assert.equal(state().offers.latestRecruiterAmount, null);
  assert.equal(state().phase, 'INACTIVE');
  assert.equal(state().userTarget, 180000);
  assert.equal(o.depthScorer.getScore(), 0.5);

  o.feedInterviewerUtterance('We can offer 90k.');
  o.beginMeeting(null);
  assert.equal(state().offers.latestRecruiterAmount, null, 'a meeting without an id is a new one');

  o.feedInterviewerUtterance('We can offer 90k.');
  await o.ingestDocument(NORD, 'job_description');
  assert.equal(state().offers.latestRecruiterAmount, null, 'another job');
  assert.equal(state().userTarget, null);

  const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  assert.match(main, /liveMeetingId = this\.intelligenceManager\.beginLiveMeeting\([\s\S]{0,400}this\.knowledgeOrchestrator\?\.beginMeeting\?\.\(liveMeetingId\)/);
});

test('company research keeps for 24 hours in every time zone', { skip }, () => {
  const { db, sql } = engine();
  const zone = process.env.TZ;
  db.saveDossier('acme', { company: 'Acme' }, []);
  const age = (hours) => sql.prepare('UPDATE company_dossiers SET last_checked = ?').run(new Date(Date.now() - hours * 3_600_000).toISOString().slice(0, 19).replace('T', ' '));
  try {
    for (const tz of ['Asia/Kolkata', 'America/Los_Angeles', 'UTC']) {
      process.env.TZ = tz;
      age(23);
      assert.equal(db.isDossierStale('acme'), false, `23 hours, ${tz}`);
      age(25);
      assert.equal(db.isDossierStale('acme'), true, `25 hours, ${tz}`);
    }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});
