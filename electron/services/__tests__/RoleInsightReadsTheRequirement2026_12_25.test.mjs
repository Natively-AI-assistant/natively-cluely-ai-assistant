// electron/services/__tests__/RoleInsightReadsTheRequirement2026_12_25.test.mjs
//
// Role Insight compares a job description with the user's résumé, and live answers
// about the fit are told to stay with what it found. It said wrong things about people:
//   1. "Bachelor's or Master's degree" was read as a Master's: with a Bachelor's it stood
//      under Missing. "must be 18" named a Bachelor's ("B.E."), "Bachelors" named none.
//   2. A recorded "PMP" never matched "PMP certification required": only names of more
//      than three letters counted.
//   3. "8+ years of React" was 100 % covered by a two-month internship.
//   4. "The ideal candidate must have…" was taken for a mere wish, and not counted.
//   5. "Remote, must be located in the United States" put no limit on somebody in Pune.
//   6. With Docker and Kubernetes on the résumé, Docker was "not a direct match for
//      Kubernetes", quoting the very line that names both.
//   7. One résumé date not written "2019-01" made the whole experience "NaN years".
// The rules that repaired this were read again by a second reviewer, who found usual wordings that
// they broke: "5+ years of engineering, with strong Python skills" as years of Python, "a great plus"
// as a requirement, a CKAD as a CKA, "Master Informatik" as no Master's, "a high degree of care" as
// a degree, "remote, any time zone" as tied to a place. Those lines are in the tables below too.
// The real engine with a stand-in model that only lists the requirements. No network,
// nothing that depends on the operating system.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(ROOT, 'dist-electron/premium/electron/knowledge', p);
const skip = !fs.existsSync(dist('roleInsight/RoleInsightEngine.js')) && 'premium module not built';
const load = (p) => require(dist(p));
const quiet = {};
before(() => { for (const k of ['log', 'warn']) { quiet[k] = console[k]; console[k] = () => {}; } });
after(() => { Object.assign(console, quiet); });

const RESUME = {
  identity: { name: 'A B', location: 'Pune, India' },
  skills: ['React', 'Python', 'Docker'],
  experience: [
    { company: 'Acme', role: 'Intern', start_date: '2026-06', end_date: '2026-08', bullets: ['Built a small React page for the internal wiki.'] },
    { company: 'Beta', role: 'Engineer', start_date: '2017', end_date: '2023', bullets: ['Wrote billing services in Python.', 'Deployed services with Docker and Kubernetes.'] },
  ],
  education: [{ degree: "Bachelor's", field: 'Computer Science', institution: 'Pune University' }],
  certifications: [{ name: 'PMP', issuer: 'PMI' }], projects: [], achievements: [], leadership: [],
};

/** What Role Insight says about one line of a job description. */
async function judge(quote, category, { resume = {}, nodes = [], ...item } = {}) {
  const { RoleInsightEngine } = load('roleInsight/RoleInsightEngine.js');
  const engine = new RoleInsightEngine({
    db: new Proxy({}, { get: () => () => undefined }),
    getResumeDoc: () => ({ raw_text: 'x', structured_data: { ...RESUME, ...resume } }),
    getJdDoc: () => ({ raw_text: `# Role\n\n## Requirements\n- ${quote}`, structured_data: { title: 'Role', company: 'Co' } }),
    getNodes: () => nodes, embedFn: null, getSearchProvider: () => null,
    generateContentFn: async ([{ text }]) => (/structured requirement list/.test(text)
      ? JSON.stringify([{ quote, normalized: quote, category, additional_quotes: [], mandatory: true, hard_gate: false, central: false, confidence: 0.9, ...item }])
      : '[]'),
  });
  const report = await engine.run({});
  const { status, explanation } = report.assessments[0];
  return { status, explanation, priority: report.requirements[0].priority };
}

test('the degree a line asks for is the lowest one that satisfies it', { skip }, () => {
  const { requiredDegree } = load('roleInsight/degrees.js');
  const read = (text) => { const d = requiredDegree(text); return d && `${d.label || 'any'}${d.withExperience ? ' with years' : ''}`; };
  for (const [text, want] of [
    ["Bachelor's or Master's degree in Computer Science", "bachelor's"], ['BS/MS in Computer Science', "bachelor's"], ['BE or BTech, 60% and above', "bachelor's"],
    ["Bachelor's degree required (PhD welcome)", "bachelor's"], ["Bachelor's required; MBA a plus", "bachelor's"], ["Minimum of a Bachelor's degree; preferably a Master's", "bachelor's"],
    ["Bachelor's and Master's degree in Engineering", "master's"], ["Bachelor's, Master's, and PhD candidates welcome to apply", "bachelor's"], ["Doctorate preferred, Master's required", "master's"],
    ["Master's degree, or Bachelor's degree with 5+ years of experience", "bachelor's with years"], ["Bachelor's or Master's degree and 3+ years of experience", "bachelor's"],
    ["Degree in Computer Science required, Master's preferred", 'any'], ['University degree', 'any'], ['MBA from a top school preferred', "master's"],
    ['High school diploma; must be 18 or older', 'high school'], ['MUST BE 18 OR OLDER', null], ['Proficiency in MS Office', null], ['Certified Scrum Master', null], ['Sales Associate experience', null],
    ['Master Informatik erforderlich', "master's"], ['Master en informatique requis', "master's"], ['Master 2 en finance', "master's"], ['Master Computer Science required', "master's"], ['Master Data Science', "master's"], ['Master Data Management experience', null], ['Master Services Agreement drafting', null],
    ['A high degree of attention to detail is required', null], ['High degree of autonomy', null], ['No degree required', null], ['No college degree required, experience counts', null], ["No Bachelor's degree needed", null], ['Work with graduate students', null], ['Experience with 360 degree feedback', null], ['Recent graduates welcome', null], ['Graduate of a coding bootcamp', null],
    ['Degree or equivalent practical experience required', 'any'], ['College graduate', 'any'], ['Degree of Bachelor of Science', "bachelor's"], ["Master's degree is a great plus!", "master's"],
    ['Licenciatura en Informática', "bachelor's"], ["Bachelor’s degree in CS", "bachelor's"], ['Bachelors degree required', "bachelor's"],
  ]) assert.equal(read(text), want, text);
});

test('the degree on a résumé is recognised as people write it', { skip }, () => {
  const { heldDegree } = load('roleInsight/degrees.js');
  for (const [degree, want] of [
    ['Bachelors of Technology', "bachelor's"], ['B. Tech', "bachelor's"], ['btech', "bachelor's"], ['be', "bachelor's"], ['BSc (Hons)', "bachelor's"], ['B.Com', "bachelor's"],
    ['Masters', "master's"], ['ms', "master's"], ['ME', "master's"], ['MCA', "master's"], ['Integrated M.Tech', "master's"], ['Doctor of Philosophy', 'doctorate'], ['Associate', "associate's"], ['Diploma', 'diploma'],
    ['Master Informatique', "master's"], ['Master en informatique', "master's"], ['Master 2 Finance', "master's"], ['Master, Computer Science', "master's"], ['Máster en Ingeniería', "master's"], ['Master Electrician', undefined],
    ['Diplom-Informatiker', undefined], ['Certificate', undefined],
  ]) assert.equal(heldDegree([{ degree, field: '' }]).best?.label, want, degree);
});

test('a degree the user has is not Missing, and one the résumé names in another way is quoted', { skip }, async () => {
  const either = await judge("Bachelor's or Master's degree in Computer Science", 'education');
  assert.equal(either.status, 'proven');
  assert.equal(either.explanation, "Your bachelor's degree meets the stated bachelor's requirement.");
  const higher = await judge("Master's degree in Computer Science required", 'education');
  assert.notEqual(higher.status, 'proven');
  assert.match(higher.explanation, /states a master's degree; your profile records a bachelor's degree\./);
  const foreign = await judge("Bachelor's degree required", 'education', { resume: { education: [{ degree: 'Diplom-Informatiker', field: '', institution: 'TU' }] } });
  assert.notEqual(foreign.status, 'proven');
  assert.match(foreign.explanation, /your profile records "Diplom-Informatiker"/);
  const none = await judge("Associate's degree required", 'education', { resume: { education: [] } });
  assert.match(none.explanation, /requires an associate's degree; no degree is recorded/);
});

test('a certificate counts by its short name, its long name or its initials, and only the right one', { skip }, async () => {
  const { matchingCertification } = load('roleInsight/certifications.js');
  for (const [asked, held, want] of [
    ['PMP certification required', 'PMP', true], ['PMP certification required', 'Project Management Professional', true],
    ['CPA required', 'Certified Public Accountant', true], ['CISSP, CISM or CEH', 'CISM', true], ['AWS certification required', 'AWS Certified Solutions Architect – Associate', true], ['CKA or CKAD', 'Certified Kubernetes Administrator', true],
    ['Azure certification', 'AWS Certified Developer', false], ['AWS Certified Solutions Architect – Professional', 'AWS Certified Solutions Architect – Associate', false],
    ['Professional certification required', 'Project Management Professional', false], ['Relevant certifications', 'PMP', false], ['Google Analytics certification', 'Google Data Analytics Certificate', false],
    // Another certificate of the same family, or a course in the same field.
    ['Certified Kubernetes Administrator (CKA) required', 'Certified Kubernetes Application Developer (CKAD)', false], ['CKA certification required', 'Certified Kubernetes Application Developer', false], ['Certified Kubernetes Application Developer (CKAD) required', 'CKA', false],
    ['Certified Scrum Professional (CSP) required', 'Certified Scrum Product Owner (CSPO)', false], ['Project Management Professional (PMP) certification required', 'Certificate in Project Management', false], ['Certified Information Security Manager (CISM) required', 'Certificate in Information Security', false],
    ['CompTIA Cybersecurity Analyst (CySA+) required', 'Cybersecurity Certificate', false],
    // An earlier stage of the same one; a later stage includes it.
    ['ITIL Expert certification required', 'ITIL Foundation', false], ['PRINCE2 Practitioner required', 'PRINCE2 Foundation', false], ['CFA charter required', 'CFA Level 1', false],
    ['AWS Certified Solutions Architect Associate required', 'AWS Certified Solutions Architect', true], ['Microsoft Certified: Azure Administrator Associate (AZ-104)', 'Azure Administrator', true],
    ['Certification Voltaire', 'Certificat Voltaire', true],
    // Not right, but as in 3.3.3: a finer rule that knew these was worse in many others (certifications.ts).
    ['Project Management Professional certification', 'PMP', false],
    ['ITIL certification required', 'ITIL 4 Foundation', false],
    ['CISSP and CISM required', 'CISSP', true],
    ['Six Sigma Black Belt certification', 'Six Sigma', true], ['Oracle Certified Java Programmer required', 'Java', true], ['CFA Level 2 required', 'CFA Level 1', true], ['PRINCE2 Foundation required', 'PRINCE2 Practitioner', false],
    ['Scrum Master certification required', 'Certified ScrumMaster (CSM)', false], ['Data Science certification required', 'Professional Certificate in Data Science', false],
  ]) assert.equal(Boolean(matchingCertification(asked, [{ name: held }])), want, `${asked} / ${held}`);
  assert.equal((await judge('PMP certification required', 'certification')).status, 'proven');
});

test('years a line asks for are compared with the time the résumé gives', { skip }, async () => {
  const { yearsAsked } = load('roleInsight/RequirementAssessor.js');
  for (const [text, want] of [['8+ years of React', 8], ['3-5 years of Java', 3], ['five+ years of SQL', 5], ['published in the last 5 years', null], ['must be 18 years old', null], ['2+ years of Go and 5+ years of Java', null], ['4-year degree', null]]) assert.equal(yearsAsked(text)?.years ?? null, want, text);
  const short = await judge('8+ years of experience with React', 'experience');
  assert.equal(short.status, 'transferable');
  assert.equal(short.explanation, 'Your résumé names React in roles that add up to about 3 months; the role asks for 8 years.');
  // "2017" to "2023", written as years only.
  assert.equal((await judge('5+ years of Python', 'technical_skill')).status, 'proven');
  assert.equal((await judge('Experience with Python', 'technical_skill')).status, 'proven');
  // The user's own confirmation outweighs what the dates add up to.
  const confirmed = [{ id: 7, source_type: 'resume', category: 'experience', title: 'React', text_content: 'I have built React apps for nine years, mostly as a freelancer.', tags: ['user_confirmed', 'role_insight'] }];
  assert.equal((await judge('8+ years of experience with React', 'experience', { nodes: confirmed })).status, 'proven');
});

test('years count against a skill only when the line gives them to that skill', { skip }, async () => {
  const { yearsAsked, skillsOfTheYears } = load('roleInsight/RequirementAssessor.js');
  const known = ['python', 'java', 'react', 'aws', 'docker', 'kubernetes', 'typescript', 'sql'];
  for (const [text, want] of [
    ['5+ years of software engineering experience, with strong Python skills', ''], ['5+ years of experience in software engineering, including experience with Kubernetes', ''], ['8+ years of software engineering experience and good knowledge of AWS', ''],
    ['7+ years of experience as a software engineer; experience with Python', ''], ['10+ years of experience as a Software Engineer with Python and AWS', ''], ['5+ years of experience and strong proficiency in Python', ''], ['5+ years of experience in software engineering (Python, SQL)', ''],
    ['Strong Python skills and 5+ years of industry experience', ''],
    ['5+ years of Python', 'python'], ['5+ years of professional experience with Python', 'python'], ['8 years React', 'react'], ['Python (5+ years)', 'python'], ['Python: at least 5 years', 'python'], ['Kubernetes experience, 3+ years', 'kubernetes'], ['5+ years of hands-on backend development in Java', 'java'],
    ['5+ years of experience with Python and SQL', 'python and sql'], ['5+ years of Python or Java', 'python or java'], ['5+ years of Python/Java', 'python or java'], ['3+ years with Docker, Kubernetes, or AWS', 'docker or kubernetes or aws'], ['5+ years of experience with Python, Java and SQL', 'python and java and sql'], ['5+ years of experience with Java, Python', 'java or python'],
    ['5+ years of Python, strong AWS knowledge', 'python'],
  ]) { const { skills, any } = skillsOfTheYears(text, yearsAsked(text), known); assert.equal(skills.join(any ? ' or ' : ' and '), want, text); }

  assert.deepEqual(skillsOfTheYears('5+ years of Python or Elixir', yearsAsked('5+ years of Python or Elixir'), ['python'], ['python', 'elixir']), { skills: ['python', 'elixir'], any: true });
  assert.deepEqual(skillsOfTheYears('5+ years of Python and services', yearsAsked('5+ years of Python and services'), ['python'], ['python', 'services']), { skills: ['python'], any: false });

  const resume = {
    skills_flat: ['Python', 'Java', 'AWS'], experience: [
      { company: 'Acme', role: 'Senior Software Engineer', start_date: '2023-01', end_date: '2026-12', bullets: ['Built payment services in Python on AWS'] },
      { company: 'Beta', role: 'Software Engineer', start_date: '2013-01', end_date: '2022-12', bullets: ['Built backend services in Java', 'Software engineering for finance'] },
    ],
  };
  assert.equal((await judge('8+ years of software engineering experience, with strong Python skills', 'experience', { resume })).status, 'proven');
  assert.equal((await judge('8+ years of experience with Python or Java', 'experience', { resume })).status, 'proven', 'ten years of one of them are enough');
  assert.equal((await judge('8+ years of experience with Python or Java', 'experience', { resume: { ...resume, skills_flat: ['Python'] } })).status, 'proven', 'also when the skills list leaves it out');
  assert.equal((await judge('8+ years of experience with Python and Java', 'experience', { resume })).explanation, 'Your résumé names Python in roles that add up to about 4 years; the role asks for 8 years.');
});

test('what a line requires and what it only wishes for are told apart', { skip }, async () => {
  const { inferMandatory, inferPreferred, inferCategory } = load('roleInsight/RequirementExtractor.js');
  for (const [text, mandatory] of [
    ['The ideal candidate must have 5 years of Kubernetes', true], ['Python plus SQL required', true], ["Bachelor's degree required, Master's preferred", true], ['Must have Java; Kotlin is a bonus', true],
    ['Experience with Go is a plus', false], ['Plus: Rust', false], ['Go preferred, but not required', false], ['Ideally you know Rust', false], ['AWS certification is desirable but not essential', false],
    ['Experience with Kubernetes is a great plus!', false], ['German is a real plus for the team', false], ['A certification is an added plus in this role', false], ['Plus points for open source work', false], ['Plus if you know Rust', false], ['Experience with Kafka - plus!', false],
    ["Kubernetes is preferred, but isn't required", false], ['Kubernetes preferred, never mandatory', false], ['Kubernetes preferred. None of it is required', false],
  ]) assert.deepEqual([inferMandatory(text), inferPreferred(text)], [mandatory, !mandatory], text);
  assert.notEqual((await judge('The ideal candidate must have 5 years of Terraform', 'technical_skill')).priority, 'preferred');
  assert.equal(inferCategory('Certified Scrum Master'), 'certification');
  assert.notEqual(inferCategory('Proficiency in MS Office'), 'education');
});

test('a remote job that is tied to a place is not open from everywhere', { skip }, async () => {
  assert.notEqual((await judge('Remote, must be located in the United States', 'location')).status, 'proven');
  assert.notEqual((await judge('Remote (EU only)', 'location')).status, 'proven');
  for (const open of ['Fully remote position', 'Fully remote, any time zone', 'We are fully remote across all time zones', '100% remote, our team is based in 14 countries', 'Fully remote company, founded and based in Berlin']) assert.equal((await judge(open, 'location')).status, 'proven', open);
  for (const tied of ['Remote in Canada', 'Fully remote within Europe', 'Fully remote; we need someone based in Germany', 'Remote, US time zone']) assert.notEqual((await judge(tied, 'location')).status, 'proven', tied);
});

test('a skill the résumé names is not called a mere relative of another one', { skip }, async () => {
  const { explanation } = await judge('Kubernetes services written in Go', 'technical_skill');
  assert.doesNotMatch(explanation, /not a direct match for Kubernetes/);
  const related = await judge('Kubernetes services written in Go', 'technical_skill', { resume: { experience: [{ company: 'Beta', role: 'Engineer', start_date: '2019-01', end_date: '2023-01', bullets: ['Deployed services with Docker.'] }] } });
  assert.match(related.explanation, /not a direct match for Kubernetes/, 'without Kubernetes, Docker is still named as related');
});

test('a résumé date is read however it is written, and one odd date does not spoil the total', { skip }, () => {
  const { resumeMonth, resumePeriod } = require(path.join(ROOT, 'dist-electron/electron/utils/resumeDates.js'));
  const at = (y, m) => y * 12 + m - 1;
  for (const [raw, want] of [
    ['2019-03', at(2019, 3)], ['2019-03-15', at(2019, 3)], ['2019/3', at(2019, 3)], ['03/2019', at(2019, 3)], ['15.03.2019', at(2019, 3)], ['12/25/2019', at(2019, 12)], ['Mar 2019', at(2019, 3)], ['March 2019', at(2019, 3)], ['2019', at(2019, 1)], ['Summer 2019', at(2019, 1)],
    ['Present', null], ['', null], [null, null], ['soon', null], ['2019-13', null], ['0019-03', null],
  ]) assert.equal(resumeMonth(raw), want, String(raw));
  const now = new Date(2026, 11, 25);
  for (const end of [null, '', 'Present', 'current', 'Heute', 'till date']) assert.deepEqual(resumePeriod('2024-12', end, now), { from: at(2024, 12), to: at(2026, 12) }, String(end));
  assert.equal(resumePeriod('soon', null, now), null);
  assert.equal(resumePeriod('2020-01', 'soon', now), null, 'an end that cannot be read is not today');

  const { calculateDurationMonths } = load('DocumentChunker.js');
  assert.equal(calculateDurationMonths('2019-01', '2021-01'), 24, 'as before');
  assert.equal(calculateDurationMonths('2019', '2021'), 24);
  assert.equal(calculateDurationMonths('Jan 2019', '03/2021'), 26);
  assert.equal(calculateDurationMonths('unknown', null), 0);
  assert.equal(calculateDurationMonths('2021-01', '2019-01'), 0);
});
