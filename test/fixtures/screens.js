// The shape seen with a weekly limit days from its reset: the limit is the newest output and
// Claude Code has opened its options menu over the prompt box. herdr reports this as `blocked`.
export const WEEKLY_LIMIT_LINE = "  ⎿  You've hit your weekly limit · resets Dec 27, 8pm (America/Los_Angeles) · out of usage credits";
const RULE = '─'.repeat(60);
export const WEEKLY_LIMIT_IDLE = [
  '⏺ Done with the last step.', '',
  '❯ next item', WEEKLY_LIMIT_LINE, '',
  '✻ Worked for 2s', '',
  RULE, '❯', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');
export const WEEKLY_LIMIT_MENU = [
  '⏺ Done with the last step.', '',
  '❯ next item', WEEKLY_LIMIT_LINE, '',
  '✻ Worked for 2s', '',
  RULE,
  '  What do you want to do?', '',
  '  ❯ 1. Stop and wait for limit to reset',
  '    2. Add funds to continue with usage credits',
  '    3. Upgrade your plan', '',
  '  Enter to confirm · Esc to cancel',
].join('\n');
export const RESUMED_SCREEN = [
  '❯ next item', WEEKLY_LIMIT_LINE, '',
  '❯ continue', '',
  '⏺ Picking up at the next item.', '',
  RULE, '❯', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');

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
