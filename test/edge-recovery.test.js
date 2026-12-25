import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readInputLine } from '../src/recovery.js';
import { loadConfig, DEFAULT_CONFIG } from '../src/config.js';

const RULE = '─────';
const box = (...lines) => [RULE, ...lines, RULE].join('\n');

// ---- readInputLine ----

test('readInputLine trims trailing spaces after the echoed text', () => {
  const screen = box('❯ hello world   ');
  assert.equal(readInputLine(screen), 'hello world');
});

test('readInputLine returns empty string for a bare marker with no text', () => {
  assert.equal(readInputLine(box('❯')), '');
  assert.equal(readInputLine(box('❯ ')), '');
});

test('readInputLine joins a message wrapped across two lines with extra indentation', () => {
  const screen = box('❯ Continue where you', '    left off.');
  assert.equal(readInputLine(screen), 'Continue where you left off.');
});

test('readInputLine joins a message wrapped across three lines with varying indentation', () => {
  const screen = box('❯ Please continue', '  where you left', '      off today.');
  assert.equal(readInputLine(screen), 'Please continue where you left off today.');
});

test('a wrapped continuation line that itself starts with a box character still contributes its text', () => {
  const screen = box('❯ Continue where you', '│ left off.');
  assert.equal(readInputLine(screen), 'Continue where you left off.');
});

test('readInputLine strips combined bold and colour ANSI codes around the marker', () => {
  const screen = box('\x1b[1m\x1b[36m❯\x1b[0m hello');
  assert.equal(readInputLine(screen), 'hello');
});

test('only the bottom-most prompt line counts when an earlier one also has text', () => {
  const screen = `❯ stale earlier text\nsome output\n${box('❯')}`;
  assert.equal(readInputLine(screen), '');
});

test('readInputLine handles Windows CRLF line endings', () => {
  const screen = box('❯ hello world').replaceAll('\n', '\r\n');
  assert.equal(readInputLine(screen), 'hello world');
});

test('readInputLine returns null for a screen with only status lines', () => {
  const screen = ['  repo | Opus 5', '  -- INSERT -- bypass permissions on', '─────'].join('\n');
  assert.equal(readInputLine(screen), null);
});

// ---- loadConfig ----

function withConfigFile(obj, fn) {
  const path = join(tmpdir(), `edge-recovery-cfg-${randomUUID()}.json`);
  writeFileSync(path, JSON.stringify(obj));
  try {
    return fn(path);
  } finally {
    unlinkSync(path);
  }
}

test('loadConfig falls back to the default retryMessage when it is only whitespace', () => {
  withConfigFile({ retryMessage: '   ' }, (path) => {
    const cfg = loadConfig(path);
    assert.equal(cfg.retryMessage, DEFAULT_CONFIG.retryMessage);
  });
});

test('loadConfig falls back to the default retryMessage when it is not a string', () => {
  withConfigFile({ retryMessage: 12345 }, (path) => {
    const cfg = loadConfig(path);
    assert.equal(cfg.retryMessage, DEFAULT_CONFIG.retryMessage);
  });
});

test('loadConfig preserves an extremely long retryMessage', () => {
  const long = 'x'.repeat(20000);
  withConfigFile({ retryMessage: long }, (path) => {
    const cfg = loadConfig(path);
    assert.equal(cfg.retryMessage, long);
    assert.equal(cfg.retryMessage.length, 20000);
  });
});
