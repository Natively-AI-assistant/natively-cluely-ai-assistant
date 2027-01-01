import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  agentBrowserCommand, agentBrowserSessionId, childExitReport, launcherPageLoaded, electronArgs, isLiveDevToolsReply, isReservedPort, killPlan, previousCdpPort, resolveDevPort, RESERVED_PORTS,
} from '../devAgentSupport.mjs';

describe('reserved ports', () => {
  test("never hands out Chrome's 9222 or Node's 9229", () => {
    // Handing either out is how an agent ends up attached to a debugger it did
    // not start — the failure this launcher exists to prevent.
    assert.equal(isReservedPort(9222), true);
    assert.equal(isReservedPort(9229), true);
    assert.equal(isReservedPort(9223), false);
    assert.equal(isReservedPort(58863), false);
  });

  test('the list is frozen, so a caller cannot widen it at runtime', () => {
    assert.throws(() => { RESERVED_PORTS.push(1234); });
  });
});

describe('killPlan — both platform branches', () => {
  test('win32 uses taskkill with the whole tree, not a signal', () => {
    // electron and vite each spawn children; SIGTERM alone leaves them running
    // on Windows, which CLAUDE.md calls out explicitly.
    const plan = killPlan('win32', 4321);
    assert.equal(plan.kind, 'spawn');
    assert.equal(plan.command, 'taskkill');
    assert.deepEqual(plan.args, ['/pid', '4321', '/T', '/F']);
  });

  test('darwin uses a signal', () => {
    assert.deepEqual(killPlan('darwin', 4321), { kind: 'signal', signal: 'SIGTERM' });
  });

  test('linux takes the POSIX branch too', () => {
    assert.equal(killPlan('linux', 99).kind, 'signal');
  });

  test('arguments stay an array, so nothing can be shell-reparsed', () => {
    const plan = killPlan('win32', 7);
    assert.ok(Array.isArray(plan.args));
    assert.ok(plan.args.every(a => typeof a === 'string'));
  });

  test('refuses a nonsense pid rather than signalling the process group', () => {
    // kill(0) and kill(-1) are the dangerous ones: 0 is "my whole group",
    // -1 is "every process I am allowed to signal".
    for (const bad of [0, -1, 1.5, NaN, undefined]) {
      assert.throws(() => killPlan('darwin', bad), /refusing to act on pid/);
    }
  });
});

describe('agentBrowserCommand — both platform branches', () => {
  // npm installs agent-browser on Windows as a .cmd shim, which spawn() cannot
  // run without a shell (ENOENT, or EINVAL when named outright). The launcher
  // then said "agent-browser not found" on a machine that had it (2026-12-22).
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const has = (...files) => (f) => files.includes(f);

  test('win32: a global npm install runs through node, past the .cmd shim', () => {
    const js = 'C:\\Users\\A B\\npm\\node_modules\\agent-browser\\bin\\agent-browser.js';
    assert.deepEqual(
      agentBrowserCommand({ platform: 'win32', env: { Path: 'C:\\Windows;"C:\\Users\\A B\\npm"' }, exists: has(js), execPath: node }),
      { command: node, args: [js] },
    );
  });

  test('win32: a project install, found through node_modules\\.bin', () => {
    const js = 'D:\\repo\\node_modules\\agent-browser\\bin\\agent-browser.js';
    assert.deepEqual(
      agentBrowserCommand({ platform: 'win32', env: { PATH: 'D:\\repo\\node_modules\\.bin' }, exists: has(js), execPath: node }),
      { command: node, args: [js] },
    );
  });

  test('win32: a real .exe on the path is run as it is', () => {
    const exe = 'C:\\tools\\agent-browser.exe';
    assert.deepEqual(agentBrowserCommand({ platform: 'win32', env: { PATH: 'C:\\tools' }, exists: has(exe), execPath: node }), { command: exe, args: [] });
  });

  test('win32: not installed, or no path at all, is null', () => {
    assert.equal(agentBrowserCommand({ platform: 'win32', env: { PATH: 'C:\\Windows;;' }, exists: () => false, execPath: node }), null);
    assert.equal(agentBrowserCommand({ platform: 'win32', env: {}, exists: () => true, execPath: node }), null);
  });

  test('darwin and linux: the plain command, as before, without touching the disk', () => {
    for (const platform of ['darwin', 'linux']) {
      const exists = () => { throw new Error('must not look'); };
      assert.deepEqual(agentBrowserCommand({ platform, env: { PATH: '/opt/homebrew/bin' }, exists, execPath: '/usr/local/bin/node' }), { command: 'agent-browser', args: [] });
    }
  });
});

describe('launcherPageLoaded', () => {
  // agent-browser attached to a launcher still at about:blank cost the page its
  // preload bridge in 6 starts of 6 (Windows, 2026-12-22): the launcher says
  // "ready" only once this is true.
  const page = (url, title) => ({ type: 'page', url, title });
  const url = 'http://127.0.0.1:52764/?window=launcher';

  test('true once the launcher document has its own title', () => {
    assert.equal(launcherPageLoaded([page('http://127.0.0.1:52764/?window=overlay', 'Natively'), page(url, 'Natively')]), true);
    assert.equal(launcherPageLoaded([page(`${url}&review=off`, 'Natively')]), true);
  });

  test('false while it is blank, still loading, or only other windows are there', () => {
    assert.equal(launcherPageLoaded([page('about:blank', ''), page('http://127.0.0.1:52764/?window=overlay', 'Natively')]), false);
    // Until the document is parsed, DevTools lists the address as the title.
    assert.equal(launcherPageLoaded([page(url, '127.0.0.1:52764/?window=launcher')]), false);
    assert.equal(launcherPageLoaded([page(url, '')]), false);
    assert.equal(launcherPageLoaded([page('http://127.0.0.1:52764/?window=launcher-x', 'Natively')]), false);
    for (const junk of [null, undefined, {}, [null], [{ type: 'page' }]]) assert.equal(launcherPageLoaded(junk), false);
  });
});

describe('agentBrowserSessionId', () => {
  test('takes the id, and nothing that is not one', () => {
    assert.equal(agentBrowserSessionId(0, 'natively-5944fe1ef522\r\n'), 'natively-5944fe1ef522');
    assert.equal(agentBrowserSessionId(0, 'a warning about the config\nnatively-5944fe1ef522\n'), 'natively-5944fe1ef522');
    for (const out of ['', 'a warning about the config', null, undefined]) assert.equal(agentBrowserSessionId(0, out), null);
    assert.equal(agentBrowserSessionId(1, 'natively-5944fe1ef522'), null);
    assert.equal(agentBrowserSessionId(null, 'natively-5944fe1ef522'), null);
  });
});

describe('resolveDevPort', () => {
  test('defaults to 5180 so every existing script is unaffected', () => {
    assert.equal(resolveDevPort(undefined), 5180);
    assert.equal(resolveDevPort(''), 5180);
  });

  test('honours a real port', () => {
    assert.equal(resolveDevPort('58864'), 58864);
  });

  test('falls back on junk instead of pointing the windows at port 0', () => {
    // The symptom of not doing this is four blank chrome-error:// windows and
    // no explanation of why.
    for (const bad of ['0', '-1', '99999', 'abc', '51.8']) {
      assert.equal(resolveDevPort(bad), 5180, `"${bad}" should fall back`);
    }
  });
});

describe('electronArgs', () => {
  test('passes --user-data-dir, so credentials are isolated from the real profile', () => {
    // app.setPath() alone ran after CredentialsManager had captured the real
    // profile's credentials.enc path: agent instances read, and could
    // overwrite, the developer's keys.
    const args = electronArgs('/repo', 51234, '/repo/.agent/userdata');
    assert.ok(args.includes('--user-data-dir=/repo/.agent/userdata'));
  });

  test('keeps the app root first and the CDP port', () => {
    const args = electronArgs('/repo', 51234, '/repo/.agent/userdata');
    assert.equal(args[0], '/repo');
    assert.ok(args.includes('--remote-debugging-port=51234'));
  });

  test('a Windows path with spaces stays ONE argument', () => {
    const dir = 'C:\\Users\\Some One\\natively\\.agent\\userdata';
    const args = electronArgs('C:\\Users\\Some One\\natively', 51234, dir);
    assert.equal(args.filter(a => a.startsWith('--user-data-dir=')).length, 1);
    assert.ok(args.includes(`--user-data-dir=${dir}`));
    assert.ok(args.every(a => typeof a === 'string'));
  });

  test('refuses to launch without a userData dir rather than use the real profile', () => {
    for (const bad of ['', undefined, null]) {
      assert.throws(() => electronArgs('/repo', 51234, bad), /own userData dir/);
    }
  });
});

describe('a second launch in the same worktree', () => {
  test('reads the previous CDP port from agent-browser.json, string or number', () => {
    assert.equal(previousCdpPort('{"cdp":"57119","session":"natively-x"}'), 57119);
    assert.equal(previousCdpPort('{"cdp":60907}'), 60907);
  });

  test('no file, bad JSON, no port or a reserved port means there is nothing to check', () => {
    for (const text of [undefined, '', '   ', '{', '{"session":"x"}', '{"cdp":"abc"}', '{"cdp":"0"}', '{"cdp":"70000"}', '{"cdp":"9222"}']) {
      assert.equal(previousCdpPort(text), null, String(text));
    }
  });

  test('only a DevTools reply counts as a live instance, not a program that reused the port', () => {
    assert.equal(isLiveDevToolsReply(200, { Browser: 'Chrome/150', webSocketDebuggerUrl: 'ws://127.0.0.1:57119/devtools/browser/abc-123' }), true);
    assert.equal(isLiveDevToolsReply(404, { webSocketDebuggerUrl: 'ws://127.0.0.1:57119/devtools/browser/abc' }), false);
    assert.equal(isLiveDevToolsReply(200, { hello: 'world' }), false);
    assert.equal(isLiveDevToolsReply(200, null), false);
    assert.equal(isLiveDevToolsReply(200, { webSocketDebuggerUrl: 'ws://10.0.0.5:57119/devtools/browser/abc' }), false);
  });
});

describe('how the app ended (childExitReport)', () => {
  test('macOS: ended from outside by a signal is reported, never as a clean exit', () => {
    // The 2026-11-02 run: the app was killed (no quit ran) and the launcher said exit 0.
    for (const signal of ['SIGKILL', 'SIGTERM']) {
      const r = childExitReport('the app', null, signal);
      assert.equal(r.exitCode, 1);
      assert.match(r.message, new RegExp(signal));
    }
  });
  test('Windows: taskkill shows up as exit code 1 and no signal, a failure', () => {
    assert.deepEqual(childExitReport('the app', 1, null), { exitCode: 1, message: '[dev:agent] the app exited (1)' });
  });
  test('both: a clean quit stays quiet; a missing code is not clean', () => {
    assert.deepEqual(childExitReport('the app', 0, null), { exitCode: 0, message: null });
    assert.equal(childExitReport('the app', null, null).exitCode, 1);
  });
});
