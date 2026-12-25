import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recover, readInputLine } from '../src/recovery.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MODEL_DIALOG, WEEKLY_LIMIT_IDLE, WEEKLY_LIMIT_MENU } from './fixtures/screens.js';

const MSG = 'Continue where you left off.';
const CFG = { ...DEFAULT_CONFIG, menuDismissDelayMs: 0, submitDelayMs: 0, retryMessage: MSG };
const boxed = (input) => WEEKLY_LIMIT_IDLE.replace(/^❯$/m, `❯\u00a0${input}`.trimEnd());

// A pane that reacts to keys. `dialog` replaces the input box while set.
function tui({ dialog = null, input = '', status = null, vim = false, onKey = () => {}, onType = () => {}, enterCode = 0 } = {}) {
  const t = {
    dialog, input, status, vim, calls: [], confirmed: 0, submitted: [], looks: 0, readFails: false,
    paneGet: async () => { t.looks++; return { agent: 'claude', agent_status: t.status || (t.dialog ? 'blocked' : 'idle') }; },
    paneRead: async () => (t.readFails ? null : t.dialog || boxed(t.input)),
    sendText: async (_, text) => {
      t.calls.push('type');
      if (!t.dialog) t.input += t.vim ? text.slice(1) : text;
      t.vim = false;
      onType(t);
      return { code: 0 };
    },
    sendKeys: async (_, key) => {
      t.calls.push(key);
      if (key === 'esc') t.dialog = null;
      if (key === 'ctrl+u' && !t.dialog) t.input = '';
      if (key === 'enter' && !enterCode) {
        if (t.dialog) t.confirmed++;
        else { t.submitted.push(t.input); t.input = ''; }
      }
      onKey(t, key);
      return { code: key === 'enter' ? enterCode : 0 };
    },
  };
  return t;
}

async function run(t, config = CFG, typed = { left: false }) {
  const logs = [];
  const sent = await recover(t, 'w1:p1', config, { typed, log: (m) => logs.push(m) });
  assert.equal(sent, t.submitted.length > 0, 'the result says whether Enter was sent');
  assert.equal(t.confirmed, 0, 'Enter never reaches a dialog');
  return { sent, logs, typed };
}

test('an empty input box gets the message and Enter, with no Escape', async () => {
  const t = tui();
  await run(t);
  assert.deepEqual(t.calls, ['type', 'enter']);
  assert.deepEqual(t.submitted, [MSG]);
});

test('the limit menu is dismissed first', async () => {
  const t = tui({ dialog: WEEKLY_LIMIT_MENU });
  await run(t);
  assert.deepEqual(t.calls, ['esc', 'type', 'enter']);
});

test('a pane status that lags behind the closed menu is waited for', async () => {
  const t = tui({ dialog: WEEKLY_LIMIT_MENU, onKey: (x, key) => { if (key === 'esc') { x.status = 'blocked'; x.looks = 0; } } });
  const get = t.paneGet;
  t.paneGet = async () => { if (t.looks >= 3) t.status = 'idle'; return get(); };
  assert.equal((await run(t)).sent, true);
});

test('nothing is typed when Escape fails, a different dialog follows, or the menu may not be dismissed', async () => {
  const stuck = tui({ dialog: WEEKLY_LIMIT_MENU, onKey: (x) => { x.dialog = WEEKLY_LIMIT_MENU; } });
  await run(stuck);
  assert.deepEqual(stuck.calls, ['esc'], 'Escape is pressed once');
  const other = tui({ dialog: WEEKLY_LIMIT_MENU, onKey: (x) => { x.dialog = MODEL_DIALOG; } });
  await run(other);
  assert.deepEqual(other.calls, ['esc']);
  const kept = tui({ dialog: WEEKLY_LIMIT_MENU });
  await run(kept, { ...CFG, dismissMenu: false });
  assert.deepEqual(kept.calls, []);
});

test('any other dialog gets no key at all, whatever herdr reports and whatever the config says', async () => {
  for (const status of ['blocked', 'idle', 'done']) {
    for (const extra of [{}, { dismissMenu: false }, { verifyInput: false }]) {
      const t = tui({ dialog: MODEL_DIALOG, status });
      await run(t, { ...CFG, ...extra });
      assert.deepEqual(t.calls, []);
    }
  }
});

test('an unreadable or blocked pane, or one that is no longer Claude, gets no key', async () => {
  for (const change of [
    { readFails: true }, { status: 'blocked' }, { paneGet: async () => null }, { paneGet: async () => ({ agent: 'codex', agent_status: 'idle' }) },
    { paneRead: async () => { throw new Error('boom'); } }, { paneRead: async () => '  \n' }, { paneRead: async () => 'no input box' },
  ]) {
    const t = Object.assign(tui(), change);
    await run(t);
    assert.deepEqual(t.calls, [], JSON.stringify(Object.keys(change)));
  }
});

test('Enter is withheld when a dialog, a block or a failed read lands after typing', async () => {
  for (const onType of [
    (x) => { x.dialog = MODEL_DIALOG; }, (x) => { x.dialog = WEEKLY_LIMIT_MENU; }, (x) => { x.status = 'blocked'; }, (x) => { x.readFails = true; },
  ]) {
    const t = tui({ onType });
    const { logs } = await run(t);
    assert.deepEqual(t.calls, ['type'], 'and no key is sent into it either');
    assert.match(logs[0], /Enter withheld/);
  }
});

test('a human draft is never typed over, submitted or cleared', async () => {
  for (const input of ['please do NOT', MSG, `please do NOT ${MSG}`]) {
    const t = tui({ input });
    await run(t);
    assert.deepEqual(t.calls, []);
    assert.equal(t.input, input);
  }
  const during = tui({ onType: (x) => { x.input = `no ${x.input}`; } });
  await run(during);
  assert.deepEqual(during.calls, ['type']);
  assert.equal(during.input, `no ${MSG}`, 'mixed text is left alone');
});

test('text left behind by a withheld Enter is removed, and only that text', async () => {
  let failing = 1;
  const t = tui();
  const read = t.paneRead;
  t.paneRead = async () => (t.input && failing-- > 0 ? null : read());
  const { typed } = await run(t);
  assert.deepEqual(t.calls, ['type', 'ctrl+u']);
  assert.equal(t.input, '');
  assert.equal(typed.left, false);

  const later = tui({ onType: (x) => { x.dialog = MODEL_DIALOG; x.input = MSG; } });
  const first = await run(later);
  assert.equal(first.typed.left, true, 'it could not be removed under a dialog');
  later.dialog = null;
  later.calls.length = 0;
  const get = later.sendText;
  later.sendText = async (...a) => { await get(...a); later.dialog = null; later.input = MSG; return { code: 0 }; };
  await run(later, CFG, first.typed);
  assert.deepEqual(later.calls, ['ctrl+u', 'type', 'enter'], 'so the next attempt removes it first');
  assert.deepEqual(later.submitted, [MSG]);
});

test('vim normal mode: the eaten first character is repaired once, then held to the same check', async () => {
  const t = tui({ dialog: WEEKLY_LIMIT_MENU, vim: true });
  const { logs } = await run(t);
  assert.deepEqual(t.calls, ['esc', 'type', 'ctrl+u', 'type', 'enter']);
  assert.match(logs[0], /repaired/);

  const again = tui({ onType: (x) => { x.vim = true; }, vim: true });
  await run(again);
  assert.ok(!again.calls.includes('enter'), 'still mangled: no Enter');

  let count = 0;
  const dialog = tui({ vim: true, onType: (x) => { if (++count === 2) x.dialog = MODEL_DIALOG; } });
  await run(dialog);
  assert.ok(!dialog.calls.includes('enter'), 'a dialog during the repair: no Enter');
});

test('a failed Enter is not reported as sent', async () => {
  const t = tui({ enterCode: 1 });
  const { logs } = await run(t);
  assert.match(logs[0], /could not send/);
  assert.equal(t.input, '');
});

test('the input line needs a real box: a rule above, a rule below, and no dialog footer', () => {
  assert.equal(readInputLine(WEEKLY_LIMIT_IDLE), '');
  assert.equal(readInputLine(boxed('continue')), 'continue');
  assert.equal(readInputLine(WEEKLY_LIMIT_MENU), null);
  assert.equal(readInputLine(MODEL_DIALOG), null);
  assert.equal(readInputLine('❯ continue'), null);
  assert.equal(readInputLine('─────\n❯ continue'), null);
  assert.equal(readInputLine('⏺ no box here\n─────'), null);
  assert.equal(readInputLine('─────\n❯ continue\n─────\n  Esc to cancel'), null);
  assert.equal(readInputLine('─────\n❯ \x1b[1mcontinue\x1b[0m\n  please\n\n  now\n─── session ─\n───────'), 'continue please now');
  assert.equal(readInputLine(null), null);
});
