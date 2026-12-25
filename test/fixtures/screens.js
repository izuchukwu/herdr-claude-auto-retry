// Captured screens, with only the session name changed. The agent bullet is "●" on Linux and
// "⏺" on macOS, the box's border carries the session name, and herdr reports both dialogs as `blocked`.
const NAMED_RULE = `${'─'.repeat(48)} my-session ─`;
const RULE = '─'.repeat(60);
export const WEEKLY_LIMIT_LINE = "  ⎿  You've hit your weekly limit · resets Dec 27, 8pm (America/Los_Angeles) · out of usage credits";
const LIMIT = ['● Done with the last step.', '', '❯ next item', WEEKLY_LIMIT_LINE, '     You have a limit reset to use by Dec 24: clau.de/reset', ''];
const BOX = [
  NAMED_RULE, '❯', RULE,
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)                                 ✔ Update installed · /restart to apply',
  '                                                                                new task? /clear to save 173.3k tokens',
];
const MENU = [
  '❯ /rate-limit-options', '', RULE,
  '  What do you want to do?', '',
  '  ❯ 1. Stop and wait for limit to reset',
  '    2. Wait here, then continue automatically at Dec 27, 8pm',
  '    3. Add funds to continue with usage credits', '',
  '  enter to confirm · esc to cancel', NAMED_RULE,
];
const MODEL = [
  '❯ /model claude-opus-5-6', NAMED_RULE, '', RULE,
  '  Switch model?', '  Your next response will be slower and use more tokens', '',
  '  This conversation is cached for the current model. Switching to Opus 5.6 means the full history gets re-read.', '',
  '  ❯ 1. Yes, switch to Opus 5.6', '    2. No, go back', '',
  '  enter to confirm · esc to cancel',
];
const RESUMED = ['● Back up on Opus 5.6 and Claude Code 2.1.358, and carrying on.', '', '✻ Churned for 4s · done 3:42 AM', ''];
export const afterLimit = (...lines) => [...LIMIT, ...lines, '', ...BOX].join('\n');
export const withoutLimit = (...lines) => [...lines, '', ...BOX].join('\n');
export const WEEKLY_LIMIT_IDLE = [...LIMIT, ...BOX].join('\n');
export const WEEKLY_LIMIT_MENU = [...LIMIT, ...MENU].join('\n');
export const MODEL_DIALOG = [...LIMIT, ...MODEL].join('\n');
export const RESUMED_SCREEN = afterLimit('❯ continue', '', ...RESUMED);

// The same screen in a terminal `width` columns wide: text wraps at words with a hanging indent,
// rules span the width, and the read window keeps the last `rows` lines.
export function rewrap(screen, width, rows = 40) {
  const out = [];
  for (const line of screen.split('\n')) {
    if (/^─{3,}/.test(line)) {
      const name = line.replace(/^─+/, '');
      out.push('─'.repeat(width - name.length) + name);
      continue;
    }
    const lead = line.match(/^\s*(?:[●⏺⎿❯]\s+)?(?:\d\.\s+)?/)[0].slice(0, 12);
    let row = lead;
    for (const word of line.slice(lead.length).trim().split(/\s+/)) {
      if (row.length > lead.length && `${row.trimEnd()} ${word}`.length > width) {
        out.push(row.trimEnd());
        row = ' '.repeat(lead.length);
      }
      row += `${word} `;
    }
    out.push(row.trimEnd());
  }
  return out.slice(-rows).join('\n');
}

// A real rate-limited pane: the error is the newest output; everything below is chrome.
export function limitScreen(counter) {
  return [
    '⏺ Bash(git push origin main)',
    '  ⎿  main -> main',
    '',
    "⏺ You've hit your session limit · resets 8:50pm (Asia/Omsk)",
    '',
    `✻ Cooking… (${counter}m 14s · ↓ 8.1k tokens)`,
    '─────────────────────────────────────────',
    '❯',
    '─────────────────────────────────────────',
    `  proj git:(main) | Opus 5 (1M context) | ctx: ${counter}%`,
    `  5h: 30% (resets in ${counter}m) | 7d: 29% (resets in 5d8h)`,
    '  -- INSERT -- ⏵⏵ bypass permissions on (shift+tab to cycle)',
  ].join('\n');
}
