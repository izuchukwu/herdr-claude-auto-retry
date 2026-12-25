// Before a reset is due: noticing a session that resumed by itself, and probing for an account that recovered early.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createMonitorState, processOneTick } from '../src/monitor-core.js';
import { DEFAULT_CONFIG, loadConfig } from '../src/config.js';
import { isAlive } from '../src/registry.js';
import { RESUMED_SCREEN, WEEKLY_LIMIT_IDLE, WEEKLY_LIMIT_LINE, WEEKLY_LIMIT_MENU } from './fixtures/screens.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const POLL = 5 * SEC;
const T0 = Date.parse('2026-12-23T12:55:00Z');
const RESET = Date.parse('2026-12-28T04:01:00Z'); // Dec 27, 8pm in Los Angeles, plus the margin
const PLAIN = { ...DEFAULT_CONFIG, retryMessage: 'continue' };
const PROBING = { ...PLAIN, earlyProbeCommand: ['probe'], earlyProbeMinutes: 30 };

function fakeProbe() {
  const p = {
    starts: [], _running: false, _passed: false, clock: 0,
    start: () => {
      if (p._running) return false;
      p._running = true;
      p._passed = false;
      p.starts.push(p.clock);
      return true;
    },
    finish: (ok) => { p._running = false; p._passed = ok; },
    takePass: () => { const had = p._passed; p._passed = false; return had; },
  };
  return p;
}

function pane({ text = WEEKLY_LIMIT_MENU, status = 'blocked', claude = true } = {}) {
  const a = {
    text, status, claude, sentAt: [], clock: 0, probe: fakeProbe(), onRecover: () => {},
    exists: () => true,
    eligible: () => ['idle', 'blocked', 'done'].includes(a.status),
    blocked: () => a.status === 'blocked',
    isClaude: async () => a.claude,
    read: async () => a.text,
    recover: async () => { a.sentAt.push(a.clock); a.onRecover(); },
  };
  return a;
}

function driver(a, config, state = createMonitorState()) {
  let now = T0 - POLL;
  const d = {
    state,
    now: () => now,
    tick: async () => {
      now += POLL;
      a.clock = now;
      a.probe.clock = now;
      return processOneTick(state, a, config, now);
    },
    run: async (ms) => {
      const seen = [];
      for (let t = 0; t < ms; t += POLL) seen.push(await d.tick());
      return seen;
    },
  };
  return d;
}

test('the weekly limit and its menu arm a wait to the dated reset', async () => {
  const a = pane();
  const d = driver(a, PLAIN);
  assert.equal(await d.tick(), 'waiting');
  assert.equal(d.state.lastKind, 'reset');
  assert.equal(d.state.waitUntil, RESET);
  assert.ok(d.state.lastRateLimitMessage.includes('resets Dec 27, 8pm'));
});

// ------------------------------------------------------------ manual resume

test('a session resumed by hand days before the reset is reported as continued', async () => {
  const a = pane();
  const d = driver(a, PLAIN);
  await d.run(HOUR);
  a.text = RESUMED_SCREEN;
  a.status = 'working';
  const seen = await d.run(MIN);
  assert.equal(seen.filter((r) => r === 'user-continued').length, 1);
  assert.equal(seen.indexOf('user-continued'), 5, 'on the sixth clean poll, not the first');
  assert.equal(d.state.status, 'monitoring');
  assert.equal(a.sentAt.length, 0);
});

test('one clean, blank or failed read never clears the wait', async () => {
  const a = pane();
  const d = driver(a, PLAIN);
  await d.tick();
  for (const glitch of [RESUMED_SCREEN, '', '   \n ', null]) {
    a.text = glitch;
    a.status = 'idle';
    assert.equal(await d.tick(), 'waiting');
    a.text = WEEKLY_LIMIT_IDLE;
    assert.equal(await d.tick(), 'waiting');
  }
  a.text = null;
  assert.ok((await d.run(10 * MIN)).every((r) => r === 'waiting'), 'an unreadable pane never clears');
  a.text = RESUMED_SCREEN;
  await d.run(5 * POLL);
  a.text = null;
  await d.tick();
  a.text = RESUMED_SCREEN;
  assert.ok((await d.run(5 * POLL)).every((r) => r === 'waiting'), 'the clean polls must be consecutive');
  assert.equal(await d.tick(), 'user-continued');
});

test('a session still on the limit, its menu, a prompt or the auto-continue banner is not cleared', async () => {
  const prompt = `${RESUMED_SCREEN}\n  Do you want to proceed?\n  1. Yes\n  2. No`;
  const menuOnly = WEEKLY_LIMIT_MENU.replace(WEEKLY_LIMIT_LINE, '');
  const banner = '❯ next item\n\nUsage limit reached · continuing automatically at 8pm · esc to cancel';
  for (const [text, status] of [
    [WEEKLY_LIMIT_IDLE, 'idle'], [WEEKLY_LIMIT_IDLE, 'working'], [WEEKLY_LIMIT_MENU, 'blocked'],
    [WEEKLY_LIMIT_MENU, 'idle'], [menuOnly, 'idle'], [prompt, 'blocked'], [banner, 'idle'],
  ]) {
    const a = pane();
    const d = driver(a, PLAIN);
    await d.tick();
    a.text = text;
    a.status = status;
    assert.ok((await d.run(5 * MIN)).every((r) => r === 'waiting'), `${status}: ${text.slice(-60)}`);
    assert.equal(d.state.waitUntil, RESET);
    assert.equal(a.sentAt.length, 0);
  }
});

test('menu wording in older scrollback does not hold a resumed session', async () => {
  const a = pane();
  const d = driver(a, PLAIN);
  await d.tick();
  a.text = `What do you want to do?\n  3. Upgrade your plan\n${RESUMED_SCREEN}`;
  a.status = 'idle';
  assert.ok((await d.run(MIN)).includes('user-continued'));
});

// -------------------------------------------------------------- early probe

test('with no probe configured nothing is probed and nothing is typed before the reset', async () => {
  for (const off of [PLAIN, { ...PROBING, earlyProbeMinutes: 0 }, { ...PROBING, earlyProbeCommand: [] }]) {
    const a = pane();
    const d = driver(a, off);
    await d.run(3 * HOUR);
    assert.equal(a.probe.starts.length, 0);
    assert.equal(a.sentAt.length, 0);
  }
});

test('a failing probe repeats every interval and types nothing', async () => {
  const a = pane();
  const d = driver(a, PROBING);
  for (let i = 0; i < (2 * HOUR + MIN) / POLL; i++) {
    assert.equal(await d.tick(), 'waiting');
    if (a.probe._running) a.probe.finish(false);
  }
  assert.deepEqual(a.probe.starts.map((t) => (t - T0) / MIN), [30, 60, 90, 120]);
  assert.equal(a.sentAt.length, 0);
  assert.equal(d.state.waitUntil, RESET);
});

test('a passing probe resumes through the menu, and the clean screen then clears the wait', async () => {
  const a = pane();
  const d = driver(a, PROBING);
  await d.run(30 * MIN + POLL);
  assert.equal(a.probe.starts.length, 1);
  assert.equal(await d.tick(), 'waiting', 'a running probe never holds a tick');
  a.probe.finish(true);
  a.onRecover = () => { a.text = RESUMED_SCREEN; a.status = 'working'; };
  assert.equal(await d.tick(), 'early-resume');
  assert.equal(a.sentAt.length, 1);
  assert.equal((await d.run(MIN)).filter((r) => r === 'user-continued').length, 1);
  assert.equal(d.state.status, 'monitoring');
});

test('a probe that passes while the session stays limited falls back to the original reset', async () => {
  const a = pane({ text: WEEKLY_LIMIT_IDLE, status: 'idle' });
  const d = driver(a, { ...PROBING, maxRetries: 2 });
  await d.tick();
  d.state.lastRateLimitMessage = null; // main.js clears it once announced
  const results = [];
  for (let i = 0; i < (3 * HOUR) / POLL; i++) {
    results.push(await d.tick());
    assert.equal(d.state.lastRateLimitMessage, null, 'the limit is never announced again');
    if (a.probe._running) a.probe.finish(true);
  }
  assert.ok(results.every((r) => r === 'waiting' || r === 'early-resume'));
  assert.ok(a.sentAt.length >= 4 && a.sentAt.length <= 6, `${a.sentAt.length} sends in 3h`);
  for (let i = 1; i < a.sentAt.length; i++) assert.ok(a.sentAt[i] - a.sentAt[i - 1] >= 30 * MIN, 'one send per interval');
  assert.equal(d.state.waitUntil, RESET, 'the original reset still stands');
  assert.equal(d.state.attempts, 0, 'maxRetries is untouched');
  assert.equal(d.state.status, 'waiting');
});

test('a probe slower than its interval is never overlapped', async () => {
  const a = pane();
  const d = driver(a, PROBING);
  await d.run(2 * HOUR);
  assert.equal(a.probe.starts.length, 1);
  a.probe.finish(true);
  assert.equal(await d.tick(), 'early-resume', 'and a late pass still counts');
});

test('a pass is not typed into a working pane, a prompt, a blank read or a non-Claude pane', async () => {
  for (const change of [
    { status: 'working' }, { text: WEEKLY_LIMIT_IDLE, status: 'blocked' }, { text: null }, { claude: false },
  ]) {
    const a = pane();
    const d = driver(a, PROBING);
    await d.run(30 * MIN + POLL);
    a.probe.finish(true);
    Object.assign(a, change);
    assert.equal(await d.tick(), 'waiting', JSON.stringify(change));
    assert.equal(a.sentAt.length, 0);
  }
});

test('an early resume just before the reset keeps the usual gap before the next send', async () => {
  const a = pane({ text: WEEKLY_LIMIT_IDLE, status: 'idle' });
  const d = driver(a, PROBING);
  await d.run(30 * MIN + POLL);
  d.state.waitUntil = d.now() + 2 * POLL;
  a.probe.finish(true);
  assert.equal(await d.tick(), 'early-resume');
  const seen = await d.run(30 * SEC);
  assert.equal(seen.at(-1), 'retried', 'the normal retry follows');
  assert.equal(a.sentAt[1] - a.sentAt[0], 30 * SEC);
});

test('at the reset, the limit menu is resumed when probing is on and left alone when it is off', async () => {
  for (const [config, sends] of [[PROBING, 1], [PLAIN, 0]]) {
    const a = pane();
    const d = driver(a, config);
    await d.tick();
    d.state.waitUntil = d.now() + POLL;
    assert.equal(await d.tick(), sends ? 'retried' : 'waiting');
    assert.equal(a.sentAt.length, sends);
  }
});

test('probing goes on after the retries at the reset are used up', async () => {
  const a = pane({ text: WEEKLY_LIMIT_IDLE, status: 'idle' });
  const d = driver(a, { ...PROBING, maxRetries: 1 });
  await d.tick();
  d.state.waitUntil = d.now() + POLL;
  assert.ok((await d.run(5 * MIN)).includes('max-retries'));
  await d.run(30 * MIN);
  assert.equal(a.probe.starts.length, 1);
  a.probe.finish(true);
  assert.ok((await d.run(2 * POLL)).includes('early-resume'));
});

test('a transient wait is never probed', async () => {
  const a = pane({ text: '⏺ API Error: 529 Overloaded', status: 'idle' });
  const d = driver(a, { ...PROBING, transientWaitSeconds: 7200, transientMaxWaitSeconds: 7200 });
  await d.run(HOUR);
  assert.equal(d.state.lastKind, 'transient');
  assert.equal(a.probe.starts.length, 0);
});

// ------------------------------------------------------------------- config

test('the probe is off by default and invalid settings fall back', () => {
  assert.deepEqual(DEFAULT_CONFIG.earlyProbeCommand, []);
  assert.equal(DEFAULT_CONFIG.earlyProbeMinutes, 0);
  const dir = mkdtempSync(join(tmpdir(), 'car-probe-cfg-'));
  const load = (cfg) => {
    const f = join(dir, 'c.json');
    writeFileSync(f, JSON.stringify(cfg));
    const { earlyProbeCommand, earlyProbeMinutes, earlyProbeTimeoutSeconds } = loadConfig(f);
    return [earlyProbeCommand, earlyProbeMinutes, earlyProbeTimeoutSeconds];
  };
  assert.deepEqual(load({ earlyProbeCommand: ['/bin/x', 'y'], earlyProbeMinutes: 30, earlyProbeTimeoutSeconds: 90 }), [['/bin/x', 'y'], 30, 90]);
  assert.deepEqual(load({ earlyProbeCommand: 'rm -rf /', earlyProbeMinutes: -1, earlyProbeTimeoutSeconds: 0 }), [[], 0, 120]);
  assert.deepEqual(load({ earlyProbeCommand: [1], earlyProbeMinutes: '30', earlyProbeTimeoutSeconds: 1e9 }), [[], 0, 3600]);
});

// ------------------------------------------------------------ real processes

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v || Date.now() > end) return v;
    await sleep(50);
  }
}

function script(body) {
  const file = join(mkdtempSync(join(tmpdir(), 'car-probe-')), 'probe.sh');
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

async function runProbe(command, timeoutSeconds = 20) {
  const { createProbe } = await import('../src/probe.js');
  const logs = [];
  const log = (m) => logs.push(m);
  const probe = createProbe({ info: log, warn: log });
  const config = { earlyProbeCommand: command, earlyProbeMinutes: 1, earlyProbeTimeoutSeconds: timeoutSeconds };
  assert.equal(probe.start(config), true);
  return { probe, logs, config };
}

test('only exit 0 passes, and a pass is handed over once', async () => {
  const ok = await runProbe([script('exit 0')]);
  await waitFor(() => !ok.probe.running());
  assert.equal(ok.probe.takePass(), true);
  assert.equal(ok.probe.takePass(), false);
  for (const command of [[script('exit 3')], [script('kill -9 $$')], [join(tmpdir(), 'no-such-probe')]]) {
    const bad = await runProbe(command);
    await waitFor(() => !bad.probe.running());
    assert.equal(bad.probe.running(), false);
    assert.equal(bad.probe.takePass(), false);
    assert.match(bad.logs[0], /not yet/);
  }
});

test('a hung probe is killed with everything it started, and is never overlapped', async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'car-probe-pid-')), 'pid');
  const { probe, logs, config } = await runProbe([script(`trap '' TERM\nsleep 300 &\necho $! > ${pidFile}\nwait\nexit 0`)], 1);
  assert.equal(probe.running(), true, 'start returns at once');
  assert.equal(probe.start(config), false, 'no second probe while one runs');
  await waitFor(() => !probe.running());
  assert.equal(probe.running(), false);
  assert.equal(probe.takePass(), false);
  assert.match(logs[0], /timed out/);
  const inner = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(await waitFor(() => !isAlive(inner)), 'the inner process is gone too');
});

test('a probe gets a closed stdin and none of the pane identity in HERDR_ variables', async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'car-probe-env-')), 'env');
  process.env.HERDR_PANE_ID = 'w1:p1';
  try {
    const { probe } = await runProbe([script(`cat; env > ${out}.tmp; mv ${out}.tmp ${out}`)]);
    await waitFor(() => !probe.running());
    assert.equal(probe.takePass(), true, 'reading stdin does not hang');
  } finally {
    delete process.env.HERDR_PANE_ID;
  }
  const env = readFileSync(out, 'utf8');
  assert.match(env, /^PATH=/m);
  assert.doesNotMatch(env, /^HERDR_/m);
});

// The real entrypoint against fake-herdr, with a limit days away.
const here = dirname(fileURLToPath(import.meta.url));
const MAIN = join(dirname(here), 'bin', 'main.js');

function setup(config, screen) {
  const root = mkdtempSync(join(tmpdir(), 'car-early-e2e-'));
  const dirs = { state: join(root, 'state'), config: join(root, 'config') };
  for (const d of Object.values(dirs)) mkdirSync(d);
  const files = { pane: join(root, 'pane.json'), sends: join(root, 'sends.log'), events: join(root, 'events.log') };
  writeFileSync(files.sends, '');
  writeFileSync(files.events, '');
  const notify = script(`echo "$CLAUDE_AUTO_RETRY_EVENT:$CLAUDE_AUTO_RETRY_ATTEMPT" >> ${files.events}`);
  writeFileSync(join(dirs.config, 'claude-auto-retry.json'), JSON.stringify({
    pollIntervalSeconds: 1, menuDismissDelayMs: 0, submitDelayMs: 0, retryMessage: 'continue', notifyCommand: [notify], ...config,
  }));
  const setScreen = (s) => writeFileSync(files.pane, JSON.stringify({
    panes: [{ pane_id: 'w1:p1', terminal_id: 't1', agent: 'claude', agent_status: s.status, cwd: '/x/proj' }], screen: s,
  }));
  setScreen(screen);
  const proc = spawn(process.execPath, [MAIN, 'monitor', 't1', 'w1:p1'], {
    stdio: 'ignore',
    env: {
      ...process.env, HERDR_BIN_PATH: join(here, 'fixtures', 'fake-herdr.js'), HERDR_PLUGIN_ROOT: dirname(here),
      HERDR_PLUGIN_STATE_DIR: dirs.state, HERDR_PLUGIN_CONFIG_DIR: dirs.config,
      FAKE_HERDR_STATE: files.pane, FAKE_HERDR_SENDS: files.sends,
    },
  });
  const lines = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean);
  return {
    root, proc, setScreen,
    screen: () => JSON.parse(readFileSync(files.pane, 'utf8')).screen,
    events: () => lines(files.events),
    typed: () => lines(files.sends).map((l) => JSON.parse(l)).filter((c) => c[0] === 'send-text'),
    record: () => {
      const dir = join(dirs.state, 'monitors');
      const f = existsSync(dir) && readdirSync(dir).find((n) => n.endsWith('.json'));
      return f ? JSON.parse(readFileSync(join(dir, f), 'utf8')) : null;
    },
  };
}

const LIMITED = {
  status: 'blocked', vim: false, mode: 'insert', input: '', submitted: [],
  transcript: ["⏺ You've hit your weekly limit · resets in 90 hours · out of usage credits", '', 'What do you want to do?', '  1. Stop and wait for limit to reset'],
};
const RESUMED = { ...LIMITED, status: 'working', transcript: ['⏺ Picking up at the next item.'] };

test('monitor: a manual resume days before the reset emits cleared, and the limit once', async () => {
  const t = setup({}, LIMITED);
  try {
    assert.ok(await waitFor(() => t.events().includes('limit:')));
    t.setScreen(RESUMED);
    assert.ok(await waitFor(() => t.events().includes('cleared:'), 40_000));
    assert.deepEqual(t.events(), ['limit:', 'cleared:']);
    assert.equal(t.typed().length, 0);
  } finally {
    t.proc.kill('SIGTERM');
  }
});

test('monitor: a slow probe leaves the record fresh, then its pass resumes the session', async () => {
  const flag = join(mkdtempSync(join(tmpdir(), 'car-probe-flag-')), 'go');
  const slow = script(`echo started > ${flag}.started\nwhile [ ! -f ${flag} ]; do sleep 0.1; done`);
  const t = setup({ earlyProbeCommand: [slow], earlyProbeMinutes: 0.02, earlyProbeTimeoutSeconds: 60 }, LIMITED);
  try {
    assert.ok(await waitFor(() => existsSync(`${flag}.started`)), 'the probe started');
    const before = t.record().updatedAtMs;
    assert.ok(await waitFor(() => t.record().updatedAtMs >= before + 2000), 'ticks go on refreshing the record');
    assert.equal(t.typed().length, 0);
    writeFileSync(flag, '');
    assert.ok(await waitFor(() => t.screen().submitted.length > 0));
    assert.deepEqual(t.screen().submitted, ['continue']);
    assert.ok(await waitFor(() => t.events().includes('resumed:0')));
    t.setScreen(RESUMED);
    assert.ok(await waitFor(() => t.events().includes('cleared:'), 40_000));
    assert.equal(t.events().filter((e) => e === 'limit:').length, 1);
  } finally {
    t.proc.kill('SIGTERM');
  }
});

test('monitor: stopping it takes a running probe with it', async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'car-probe-stop-')), 'pid');
  const t = setup({ earlyProbeCommand: [script(`echo $$ > ${pidFile}\nexec sleep 300`)], earlyProbeMinutes: 0.02 }, LIMITED);
  let pid = 0;
  try {
    assert.ok(await waitFor(() => existsSync(pidFile) && (pid = Number(readFileSync(pidFile, 'utf8')))));
  } finally {
    t.proc.kill('SIGTERM');
  }
  assert.ok(await waitFor(() => !isAlive(pid)));
});
