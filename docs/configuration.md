# Configuration

Configuration is optional. Create `claude-auto-retry.json` in herdr's config directory (find it with `herdr plugin config-dir claude-auto-retry`). Every key has a default, and an invalid value falls back to it. This file is yours and survives plugin upgrades, so it is the right place to adjust behavior.

Running monitors re-read this file every poll, so edits take effect on their own within a few seconds. No restart is needed.

The plugin attaches to every Claude pane herdr reports (except panes whose cwd is under `HERDR_PLUGIN_ROOT`) and reads the last `readLines` lines of each on every poll. That text is held only for the check; the one thing persisted from it is the matched limit line, truncated, in the log.

## Options

| Key | Default | Meaning |
|---|---|---|
| `maxRetries` | `5` | Recovery nudges for a subscription/usage limit before a long cooldown. |
| `pollIntervalSeconds` | `5` | How often a monitor checks its pane. |
| `marginSeconds` | `60` | Extra wait added after a parsed reset time. |
| `fallbackWaitHours` | `5` | Wait used when a reset time cannot be parsed. |
| `handleTransient` | `true` | Also recover sessions left idle by a transient server error. |
| `transientWaitSeconds` | `60` | First wait before the first transient nudge (the backoff base). |
| `transientMaxWaitSeconds` | `300` | Cap on the transient exponential backoff (nudges continue until the error clears). |
| `handleStuckWorking` | `true` | Take over a pane herdr reports as `working` but that is actually stalled. herdr's `working` is a title-spinner heuristic that can be stale after a connection drop; set this `false` to trust herdr's state absolutely. |
| `stuckWorkingMinutes` | `5` | How long a `working` pane must show the same transient error as its latest output, with no new output, before it is treated as stalled. A genuinely working pane produces new output well within this window, so it never qualifies. |
| `retryMessage` | `"Continue where you left off."` | Text typed to resume Claude. Keep it free of detector words (`limit`, `rate`, `overloaded`, ...); it is echoed into the input line, so a trigger word makes the monitor match its own nudge. |
| `customPatterns` | `[]` | Extra regexes treated as a usage/subscription limit (waited out). See below. |
| `customTransientPatterns` | `[]` | Extra regexes treated as a transient server error (short backoff). See below. |
| `readSource` | `"detection"` | herdr read source: `recent`, `recent-unwrapped`, `visible`, or `detection`. |
| `readLines` | `40` | Lines read per check. |
| `dismissMenu` | `true` | Close the usage-limit menu (`What do you want to do?`) with one Escape before resuming. Escape is sent for no other dialog and never without a menu. With `false`, an open menu stops the resume. |
| `menuDismissDelayMs` | `300` | Pause after Escape. |
| `submitDelayMs` | `400` | Pause between typing the message and pressing Enter. |
| `eligibleStates` | `["idle","blocked","done"]` | Pane states the plugin may send to. `working` is never allowed (it is stripped in validation); a working pane can still arm a wait when a reset limit is its latest output. |
| `notifyCommand` | `[]` | Command (argv array, no shell) run on usage-limit events: `limit`, `resumed`, `cleared`. It receives `CLAUDE_AUTO_RETRY_EVENT`, `_PANE`, `_MESSAGE`, `_RESUME_AT` (ISO time) and `_ATTEMPT` (`0` for an early resume) in its environment. Output is ignored. |
| `earlyProbeCommand` | `[]` | Command (argv array, no shell) that checks whether the account works again before the reset time. See below. |
| `earlyProbeMinutes` | `0` | Minutes between probes while waiting out a usage limit. `0` turns probing off. |
| `earlyProbeTimeoutSeconds` | `120` | A probe still running after this long is killed, along with its process group (at most `3600`). |
| `engagedLabel` | `"retry engaged"` | Label reported on a pane while it waits out a limit. See below for showing it. |

## Resuming before the reset

An account can start working again long before the reset time on the screen. Set both `earlyProbeCommand` and `earlyProbeMinutes` to check for that:

```json
{
  "earlyProbeCommand": ["/usr/local/bin/my-probe"],
  "earlyProbeMinutes": 30
}
```

- Exit `0` means the account works, so the pane is resumed right away. Anything else means not yet. Write the command so that only a real answer from the model exits `0`, and test the same model the session uses, because some limits are per model.
- It runs in the background, with stdin closed, output ignored and every `HERDR_*` variable removed. Never more than one runs at a time. Use absolute paths.
- If the command runs `claude`, turn hooks off for that call (`--safe-mode`). A session hook that reports to a multiplexer could otherwise mistake the probe for the session in the pane.
- If a probe passes but the pane still shows the limit after the resume, the monitor keeps waiting for the original reset, and probes again one interval later. This does not count towards `maxRetries`. The same goes for a resume that was held back (see below).
- With probing on, an open limit menu (`What do you want to do?`) is also dismissed at the reset time. With probing off, a pane that herdr reports as `blocked` is left alone until the menu is closed.

With or without a probe, a session that you resume yourself is noticed once Claude writes something new after the limit, and reported as `cleared` after six checks in a row. An API error does not count as something new. A limit that is merely hidden, by a dialog, `/model` or a local command, does not count.

The wait is saved in the plugin's state directory, so a restarted monitor picks it up. After a reboot it follows the Claude session to its new terminal.

## When a resume is held back

Before typing, the input box must be empty. Before Enter, the pane is read again, and Enter is pressed only if herdr does not report it as blocked, no dialog is open and the box holds exactly `retryMessage`. Otherwise nothing is submitted:

- Text you are writing is left alone.
- Text the plugin typed itself is removed again when that is safe.
- The log says why (`not resuming yet` or `Enter withheld`), no `resumed` event is sent, and nothing counts towards `maxRetries`. The next try is a minute later after the reset, one interval later for a probe, and after the backoff for a server error.

## Showing the engaged label

The label is reported to herdr as a pane token named `retry` (token support is covered by this plugin's herdr `>= 0.7.5` floor). Tokens are only
drawn where you ask for them, so add `$retry` to an agent row in your `~/.config/herdr/config.toml`:

```toml
[ui.sidebar.agents]
rows = [["state_icon", "workspace", "tab"], ["agent", "$retry"]]
```

The token carries a TTL, so it disappears on its own if a monitor dies.

## Adjusting detection when Claude's wording changes

These patterns run against live screen text on every poll, so keep them simple: a regex with nested quantifiers can hang a monitor on hostile screen content.

Claude Code's on-screen wording is not a stable API. It will change, and a phrasing the plugin looks for can stop matching, so detection quietly stops firing. You do not need to edit code or wait for a release to fix that. Add the new phrasing to one of two config lists, each an array of case-insensitive regular-expression strings:

- `customPatterns` - matched as a usage/subscription limit, which the plugin waits out.
- `customTransientPatterns` - matched as a transient server error, which the plugin retries with short backoff.

```json
{
  "customPatterns": ["you.?ve used up your", "monthly cap reached"],
  "customTransientPatterns": ["service is busy", "temporarily unavailable"]
}
```

To check whether a candidate pattern classifies a pane's current footer, pipe the footer through the detector from the plugin directory. It prints `reset`, `transient`, or `null`:

```bash
herdr pane read <pane-id> --source detection --lines 25 \
  | node --input-type=module -e '
      import { classifyLimit } from "./src/patterns.js";
      let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () =>
        console.log(classifyLimit(t, 15, ["your limit regex"], ["your transient regex"])));'
```

The running monitors load the new patterns on their own within a few seconds.
