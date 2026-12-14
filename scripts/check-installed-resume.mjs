import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { killPlan } from './devAgentSupport.mjs';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, openSync, closeSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
export const CHECK_BOOTSTRAP_PREFIX = '"use strict";\nrequire("./chat-resume-install-check.cjs");\n';

async function main() {
  if (process.argv[2] === '--stop') {
    const root = realpathSync(process.argv[3]);
    const token = readFileSync(path.join(root, '.installation-check-token'), 'utf8').trim();
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(readFileSync(path.join(root, 'bootstrap.json'), 'utf8')).packaged, true);
    writeFileSync(path.join(root, 'quit-request'), 'quit\n');
    console.log(JSON.stringify({ state: 'graceful-quit-requested', checkRoot: root }));
    return;
  }
  if (process.platform !== 'win32') throw new Error('This installed-runtime check targets the Windows package.');
  if (!process.argv[2]) throw new Error('Usage: node scripts/check-installed-resume.mjs <staged-root> | --stop <check-root>');
  const stage = realpathSync(process.argv[2]);
  const executable = path.join(stage, 'Natively.exe');
  const archive = path.join(stage, 'resources', 'app.asar');
  const packageInfo = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
  const mainSource = asar.extractFile(archive, path.join(...packageInfo.main.split('/'))).toString('utf8');
  assert.ok(mainSource.startsWith(CHECK_BOOTSTRAP_PREFIX), 'refuse to launch without earliest profile isolation');
  const root = mkdtempSync(path.join(tmpdir(), 'natively-packaged-resume-'));
  const token = randomBytes(32).toString('hex');
  writeFileSync(path.join(root, '.installation-check-token'), token);
  // Carry OS essentials, without inheriting ambient provider API keys.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|path|pathext|comspec|temp|tmp|userprofile|homedrive|homepath|username|userdomain|computername|programfiles.*|programdata|commonprogramfiles.*|processor_.*|number_of_processors|os)$/i.test(key)));
  Object.assign(env, {
    NODE_ENV: 'production',
    APPDATA: path.join(root, 'appData'),
    LOCALAPPDATA: path.join(root, 'localAppData'),
    NATIVELY_RESUME_INSTALL_CHECK_ROOT: root,
    NATIVELY_RESUME_INSTALL_CHECK_TOKEN: token,
  });
  const stdout = openSync(path.join(root, 'stdout.log'), 'wx');
  const stderr = openSync(path.join(root, 'stderr.log'), 'wx');
  const child = spawn(executable, [
    '--force-renderer-accessibility',
    `--user-data-dir=${path.join(root, 'initialUserData')}`,
  ], { cwd: stage, env, shell: false, stdio: ['ignore', stdout, stderr] });
  closeSync(stdout);
  closeSync(stderr);
  let spawnError;
  child.once('error', (error) => { spawnError = error; });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  writeFileSync(path.join(root, 'session.json'), JSON.stringify({ executable, pid: child.pid, checkRoot: root }, null, 2));
  console.log(JSON.stringify({ state: 'starting', pid: child.pid, checkRoot: root }));
  const requestQuit = () => writeFileSync(path.join(root, 'quit-request'), 'quit\n');
  process.on('SIGINT', requestQuit);
  process.on('SIGTERM', requestQuit);
  try {
    const deadline = Date.now() + 60_000;
    while (!existsSync(path.join(root, 'ready.json'))) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Staged app exited before ready; see ${root}`);
      if (Date.now() > deadline) throw new Error(`Staged app did not become ready; see ${root}`);
      await delay(250);
    }
    const report = JSON.parse(readFileSync(path.join(root, 'ready.json'), 'utf8'));
    assert.equal(report.packaged, true);
    assert.equal(report.version, packageInfo.version);
    assert.equal(realpathSync(report.executable), realpathSync(executable));
    assert.ok(report.windows.length > 0, 'packaged app must create its real windows');
    for (const directory of Object.values(report.paths)) {
      const relative = path.relative(root, directory);
      assert.ok(relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'profile must remain isolated');
    }
    console.log(JSON.stringify({ state: 'ready', ...report, checkRoot: root }));
    const result = await exited;
    console.log(JSON.stringify({ state: 'stopped', ...result, checkRoot: root }));
    if (result.code !== 0) process.exitCode = 1;
  } catch (error) {
    requestQuit();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await Promise.race([exited, delay(5000)]);
      if (child.exitCode === null && child.signalCode === null) {
        const plan = killPlan(process.platform, child.pid);
        if (plan.kind === 'spawn') spawnSync(plan.command, plan.args, { shell: false, stdio: 'ignore' });
        else child.kill(plan.signal);
      }
    }
    throw error;
  } finally {
    process.off('SIGINT', requestQuit);
    process.off('SIGTERM', requestQuit);
  }
}

// Imports can share the prefix constant without starting a process.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
