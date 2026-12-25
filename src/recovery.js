import { stripAnsi, isLimitMenu } from './patterns.js';
import { isClaudeAgent } from './herdr.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PROMPT_LINE = /^\s*❯\s?/u;
const RULE_LINE = /^\s*─{3,}/u;
const BOX_CHARS = /[─━│┃╭╮╰╯┌┐└┘┄┈]/gu;
const DIALOG_FOOTER = /\benter to (?:confirm|select|set)\b|\besc to (?:cancel|close|exit|go back)\b/i;
const LOOK_LINES = 40;
const LOOK_TIMEOUT_MS = 3000;
const MENU_CLOSE_LOOKS = 10;

function collapse(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

export function readInputLine(screen) {
  if (typeof screen !== 'string') return null;
  const lines = stripAnsi(screen).split('\n');
  const top = lines.findLastIndex((l) => PROMPT_LINE.test(l));
  if (top < 1 || !RULE_LINE.test(lines[top - 1])) return null;
  const end = lines.findIndex((l, i) => i > top && RULE_LINE.test(l));
  if (end === -1 || lines.slice(end + 1).some((l) => DIALOG_FOOTER.test(l))) return null;
  const rest = lines.slice(top + 1, end).map((l) => l.replace(BOX_CHARS, ''));
  return collapse([lines[top].replace(PROMPT_LINE, ''), ...rest].join(' '));
}

async function look(herdr, paneId) {
  try {
    const pane = await herdr.paneGet(paneId, { timeoutMs: LOOK_TIMEOUT_MS });
    if (!isClaudeAgent(pane)) return { why: 'the pane could not be read' };
    const screen = await herdr.paneRead(paneId, { source: 'detection', lines: LOOK_LINES, timeoutMs: LOOK_TIMEOUT_MS });
    if (typeof screen !== 'string' || !screen.trim()) return { why: 'the screen could not be read' };
    const line = readInputLine(screen);
    if (line === null) return { why: 'a dialog is open or there is no input box', menu: isLimitMenu(screen) };
    if (pane.agent_status === 'blocked') return { why: 'herdr reports the pane as blocked', settling: true };
    return { line };
  } catch (err) {
    return { why: `the pane could not be read (${err.message})` };
  }
}

export async function recover(herdr, paneId, config, { typed = { left: false }, log = null } = {}) {
  const message = collapse(config.retryMessage);
  const eaten = collapse(String(config.retryMessage).trim().slice(1));
  const isOurs = (line) => !!line && (line === message || line === eaten);
  const type = async () => {
    typed.left = true;
    await herdr.sendText(paneId, config.retryMessage);
    await delay(config.submitDelayMs);
    return look(herdr, paneId);
  };
  const wipe = async () => {
    await herdr.sendKeys(paneId, 'ctrl+u');
    await delay(config.menuDismissDelayMs);
    return look(herdr, paneId);
  };

  let at = await look(herdr, paneId);
  if (at.menu && config.dismissMenu) {
    await herdr.sendKeys(paneId, 'esc');
    for (let i = 0; i < MENU_CLOSE_LOOKS && (i === 0 || at.menu || at.settling); i++) {
      await delay(config.menuDismissDelayMs);
      at = await look(herdr, paneId);
    }
  }
  if (typed.left && isOurs(at.line)) at = await wipe();
  if (at.line !== '') {
    log?.(`not resuming yet: ${at.why || 'the input line holds a draft'}`);
    return false;
  }

  at = await type();
  if (at.line && at.line === eaten) {
    at = await wipe();
    if (at.line === '') at = await type();
    if (at.line === message) log?.('input repaired (vim normal mode ate the first character)');
  }
  if (at.line === message) {
    const res = await herdr.sendKeys(paneId, 'enter');
    if (!res?.code) {
      typed.left = false;
      return true;
    }
    at = { why: `herdr could not send it (exit ${res.code})` };
  }

  log?.(`Enter withheld: ${at.why || 'the input line does not hold exactly the retry message'}`);
  await delay(config.submitDelayMs);
  if (isOurs((await look(herdr, paneId)).line)) typed.left = (await wipe()).line !== '';
  return false;
}
