// 2026-12-24: Profile Intelligence kept showing the cover letter written for the previous
// company after another job description was uploaded: "Tailored letter for <new job>" over
// "Dear <old company> hiring team". The page only ever took a letter from main, never the
// answer that there is none.
//
// The real page runs here on a stand-in DOM; the test plays the main process, which keeps a
// letter per job description and has none without a résumé. The same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';

const JOBS = { alpha: { title: 'Data Engineer', company: 'Alpha Bank' }, beta: { title: 'Platform Lead', company: 'Beta Health' } };
const letter = (company) => ({ greeting: `Dear ${company} hiring team,`, body_paragraphs: [], full_text: `Dear ${company} hiring team,` });

/** The open page, with main holding `state`: { job, resume, letters, indexing }. */
async function openProfile(state) {
  const app = await loadReal(`export { ProfileIntelligenceSettings } from './src/components/ProfileIntelligenceSettings';`, { api: {
    licenseGetDetails: async () => ({ isPremium: true, plan: 'lifetime' }),
    profileGetStatus: async () => ({ hasProfile: state.resume, profileMode: false, jd_indexing_in_flight: !!state.indexing }),
    profileGetProfile: async () => ({
      identity: state.resume ? { name: 'Candidate', summary: 'Engineer.' } : null, experience: [], projects: [], education: [], skillsFlat: [],
      hasActiveJD: !!state.job, activeJD: state.job ? { requirements: [], technologies: [], ...JOBS[state.job] } : null,
      coverLetter: state.resume ? state.letters[state.job] ?? null : null, companyDossier: null, aotStatus: { companyResearch: 'done' },
    }),
    profileSelectFile: async () => ({ filePath: 'picked' }),
    profileUploadJD: async () => { state.job = 'beta'; return { success: true }; },
    profileUploadResume: async () => { state.resume = true; return { success: true }; },
    profileDeleteJD: async () => { state.job = null; return { success: true }; },
    profileDelete: async () => { state.resume = false; return { success: true }; },
    answerPolicyGet: async () => ({ v3Enabled: true }),
    getStoredCredentials: async () => ({}),
  } });
  const page = await app.mount(app.ProfileIntelligenceSettings, { onClose() {} });
  await app.settle(150);
  const clickable = (label) => app.body.querySelectorAll('div,button').filter((el) => el[Object.keys(el).find((k) => k.startsWith('__reactProps'))]?.onClick && el.textContent.trim().startsWith(label)).at(-1);
  const go = (label) => app.click(clickable(label), 200);
  return {
    app, page, go,
    press: (title) => app.click(app.body.querySelectorAll('button').find((el) => el.getAttribute('title') === title), 200),
    async letterShown() {
      await go('Cover Letter');
      const greeting = app.body.textContent.match(/Dear [^,]*,/)?.[0] ?? null;
      await go('Identity');
      return greeting;
    },
  };
}

test('another job description takes the letter of the previous one away', async () => {
  const state = { job: 'alpha', resume: true, letters: { alpha: letter('Alpha Bank') } };
  const ui = await openProfile(state);
  assert.equal(await ui.letterShown(), 'Dear Alpha Bank hiring team,');
  await ui.press('Delete job description');
  await ui.go('Upload file');
  await ui.app.settle(1000);
  assert.equal(await ui.letterShown(), null);
  await ui.page.unmount();
});

test('and shows its own, when main has one', async () => {
  const state = { job: 'alpha', resume: true, letters: { alpha: letter('Alpha Bank'), beta: letter('Beta Health') } };
  const ui = await openProfile(state);
  await ui.press('Delete job description');
  await ui.go('Upload file');
  await ui.app.settle(1000);
  assert.equal(await ui.letterShown(), 'Dear Beta Health hiring team,');
  await ui.page.unmount();
});

test('a job description that was still being read when the page opened brings its own letter', async () => {
  const state = { job: 'alpha', resume: true, letters: { alpha: letter('Alpha Bank') }, indexing: true };
  const ui = await openProfile(state);
  Object.assign(state, { job: 'beta', indexing: false });
  await ui.app.settle(1700); // the page asks every 1.5 s
  assert.equal(await ui.letterShown(), null);
  await ui.page.unmount();
});

test('the letter of the same job is still there after the résumé was replaced', async () => {
  const state = { job: 'alpha', resume: true, letters: { alpha: letter('Alpha Bank') } };
  const ui = await openProfile(state);
  await ui.press('Delete resume');
  await ui.app.click(ui.app.find('button', 'Delete'), 300);
  assert.equal(state.resume, false);
  await ui.go('Upload file');
  await ui.app.settle(1000);
  assert.equal(await ui.letterShown(), 'Dear Alpha Bank hiring team,');
  await ui.page.unmount();
});
