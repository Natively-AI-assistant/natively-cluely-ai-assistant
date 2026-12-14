import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatResumeAttachment } from '../chatResumeAttachment.ts';

const first = { fileName: '简历.docx', content: 'Existing resume facts.' };
const second = { fileName: 'Updated resume.pdf', content: 'Replacement resume facts.' };
const selected = (attachment) => ({ success: true, attachment });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup() {
  const changes = [];
  const resume = createChatResumeAttachment((state) => changes.push(state));
  return { resume, changes };
}

test('cancelling upload leaves no attachment or error', async () => {
  const { resume } = setup();
  await resume.select(async () => ({ success: false, cancelled: true }));
  assert.deepEqual(resume.getSnapshot(), { attachment: null, loading: false, error: null });
});

test('replacement cancellation preserves the prior resume and loading is observable', async () => {
  const { resume } = setup();
  await resume.select(async () => selected(first));
  const pending = deferred();
  const picking = resume.select(() => pending.promise);
  assert.equal(resume.getSnapshot().loading, true);
  assert.deepEqual(resume.getSnapshot().attachment, first);
  pending.resolve({ success: false, cancelled: true });
  await picking;
  assert.deepEqual(resume.getSnapshot(), { attachment: first, loading: false, error: null });
});

test('failed replacement retains the prior resume and identifies that retention for the UI', async () => {
  const { resume } = setup();
  await resume.select(async () => selected(first));
  await resume.select(async () => ({ success: false, error: 'PDF has no extractable text.' }));
  assert.deepEqual(resume.getSnapshot(), {
    attachment: first,
    loading: false,
    error: { message: 'PDF has no extractable text.', previousRetained: true },
  });
});

test('failed initial upload has no prior resume, and retry clears its error', async () => {
  const { resume } = setup();
  await resume.select(async () => ({ success: false, error: 'Unsupported file.' }));
  assert.equal(resume.getSnapshot().attachment, null);
  assert.equal(resume.getSnapshot().error.previousRetained, false);
  const pending = deferred();
  const picking = resume.select(() => pending.promise);
  assert.equal(resume.getSnapshot().error, null);
  pending.resolve(selected(first));
  await picking;
  assert.deepEqual(resume.getSnapshot(), { attachment: first, loading: false, error: null });
});

test('picker exceptions preserve prior attachment without exposing exception text', async () => {
  const { resume } = setup();
  await resume.select(async () => selected(first));
  await resume.select(async () => { throw new Error('PRIVATE DOCUMENT TEXT'); });
  assert.deepEqual(resume.getSnapshot(), {
    attachment: first,
    loading: false,
    error: { previousRetained: true },
  });
  assert.equal(JSON.stringify(resume.getSnapshot().error).includes('PRIVATE'), false);
});

test('send snapshot retains exact text while replacement and remove affect only future requests', async () => {
  const { resume } = setup();
  const attachment = { ...first, content: 'x'.repeat(200_000) };
  await resume.select(async () => selected(attachment));
  const referenceForInFlightSubmit = resume.getSnapshot().attachment?.content;
  // The caller cannot mutate the owned attachment through the picker result.
  attachment.content = 'external mutation';
  assert.equal(resume.getSnapshot().attachment.content, referenceForInFlightSubmit);
  await resume.select(async () => selected(second));
  assert.equal(resume.getSnapshot().attachment.content, second.content);
  assert.equal(referenceForInFlightSubmit, 'x'.repeat(200_000));
  resume.clear();
  assert.equal(resume.getSnapshot().attachment?.content, undefined);
  assert.equal(referenceForInFlightSubmit, 'x'.repeat(200_000));
});

test('clear invalidates pending success, cancellation, failure, and rejection after reset or removal', async () => {
  for (const outcome of ['success', 'cancel', 'failure', 'reject']) {
    const { resume, changes } = setup();
    await resume.select(async () => selected(first));
    const pending = deferred();
    const picking = resume.select(() => pending.promise);
    resume.clear();
    const changeCount = changes.length;
    if (outcome === 'reject') pending.reject(new Error('old picker'));
    else pending.resolve(outcome === 'success' ? selected(second) : {
      success: false,
      cancelled: outcome === 'cancel',
      error: 'old error',
    });
    await picking;
    assert.deepEqual(resume.getSnapshot(), { attachment: null, loading: false, error: null });
    assert.equal(changes.length, changeCount, outcome);
  }
});

test('old picker cannot replace a resume chosen after reset', async () => {
  const { resume } = setup();
  const old = deferred();
  const oldPicking = resume.select(() => old.promise);
  resume.clear();
  await resume.select(async () => selected(second));
  old.resolve(selected(first));
  await oldPicking;
  assert.deepEqual(resume.getSnapshot().attachment, second);
});

test('unmount disposal discards late picker results without publishing state', async () => {
  for (const rejects of [false, true]) {
    const { resume, changes } = setup();
    const pending = deferred();
    const picking = resume.select(() => pending.promise);
    resume.dispose();
    const changeCount = changes.length;
    if (rejects) pending.reject(new Error('late rejection'));
    else pending.resolve(selected(first));
    await picking;
    assert.equal(changes.length, changeCount);
    assert.equal(resume.getSnapshot().attachment, null);
  }
});

test('effect cleanup and setup replay allows a new picker with old completion discarded', async () => {
  const { resume } = setup();
  const old = deferred();
  const oldPicking = resume.select(() => old.promise);
  resume.dispose();
  await resume.select(async () => selected(second));
  old.resolve(selected(first));
  await oldPicking;
  assert.deepEqual(resume.getSnapshot().attachment, second);
});

test('repeated upload clicks do not open concurrent pickers', async () => {
  const { resume } = setup();
  const pending = deferred();
  const picking = resume.select(() => pending.promise);
  let extraCalls = 0;
  await resume.select(async () => { extraCalls += 1; return selected(second); });
  assert.equal(extraCalls, 0);
  pending.resolve(selected(first));
  await picking;
  assert.deepEqual(resume.getSnapshot().attachment, first);
});
