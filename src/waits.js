import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { stateDir } from './paths.js';

const KEEP_AFTER_RESET_MS = 7 * 86_400_000;

const waitsDir = () => join(stateDir(), 'waits');
const waitPath = (terminalId) => join(waitsDir(), `${createHash('sha1').update(String(terminalId)).digest('hex')}.json`);

export function saveWait(pane, wait) {
  const path = waitPath(pane.terminal_id);
  const body = JSON.stringify({
    terminalId: pane.terminal_id, sessionId: pane.agent_session?.value || null, cwd: pane.cwd || null, wait,
  });
  try {
    if (readFileSync(path, 'utf8') === body) return;
  } catch {}
  mkdirSync(waitsDir(), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, body, { mode: 0o600 });
  renameSync(`${path}.${process.pid}.tmp`, path);
}

export function removeWait(terminalId) {
  try {
    unlinkSync(waitPath(terminalId));
  } catch {}
}

export function takeWait(pane, panes, now = Date.now()) {
  let files = [];
  try {
    files = readdirSync(waitsDir()).filter((f) => f.endsWith('.json'));
  } catch {}
  const open = new Set(panes.map((p) => p.terminal_id));
  const session = pane.agent_session?.value;
  const saved = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(readFileSync(join(waitsDir(), f), 'utf8'));
      if (!(rec.wait.waitUntil + KEEP_AFTER_RESET_MS > now)) removeWait(rec.terminalId);
      else saved.push(rec);
    } catch {}
  }
  const orphans = saved.filter((r) => !open.has(r.terminalId));
  const found = saved.find((r) => r.terminalId === pane.terminal_id)
    || orphans.find((r) => session && r.sessionId === session)
    || orphans.find((r) => (!session || !r.sessionId) && r.cwd && r.cwd === pane.cwd);
  if (!found) return null;
  if (found.terminalId !== pane.terminal_id) {
    saveWait(pane, found.wait);
    removeWait(found.terminalId);
  }
  return found.wait;
}
