
import { createHash } from 'node:crypto';
import { stripAnsi, classifyLimit, findRateLimitMessage, agentErrorBlock, limitInLatestBlock, latestOutputBlock, isLimitMenu, isAutoContinuing, limitOnScreen } from './patterns.js';
import { parseResetTime, calculateWaitMs } from './time-parser.js';
import { earlyProbeEnabled } from './probe.js';
import { readInputLine } from './recovery.js';

export const CLEAR_POLLS = 6;
const RESEND_GAP_MS = 30_000;

export function createMonitorState(carried) {
  const state = {
    status: 'monitoring', waitUntil: 0, attempts: 0,
    lastRateLimitMessage: null, lastKind: null, lastStuck: false,
    nudges: 0, frozenMs: 0, stuckSig: null, lastTickAt: 0,
    armSig: null, clearPolls: 0, lastProbeAt: 0, lastSentAt: 0,
    seen: [], resumeSeen: false,
  };
  if (!carried || typeof carried !== 'object') return state;
  if (Number.isFinite(carried.nudges) && carried.nudges >= 0) state.nudges = Math.floor(carried.nudges);
  if (carried.lastKind === 'reset' || carried.lastKind === 'transient') state.lastKind = carried.lastKind;
  state.lastStuck = carried.lastStuck === true;
  if (Number.isFinite(carried.frozenMs) && carried.frozenMs > 0 && typeof carried.stuckSig === 'string') {
    state.frozenMs = carried.frozenMs;
    state.stuckSig = carried.stuckSig;
  }
  return state;
}

export function carriedState(state) {
  return {
    nudges: state.nudges,
    lastKind: state.lastKind,
    lastStuck: state.lastStuck,
    frozenMs: state.frozenMs,
    stuckSig: state.stuckSig,
  };
}

function clearStuck(state) {
  state.frozenMs = 0;
  state.stuckSig = null;
}

function transientBackoffMs(attempts, config) {
  const base = (config.transientWaitSeconds || 60) * 1000;
  const cap = (config.transientMaxWaitSeconds || 300) * 1000;
  return Math.min(base * 2 ** attempts, cap);
}

function stuckWorkingEligible(state, stripped, screenKind, config, now, watching) {
  const step = Math.max(1, config.pollIntervalSeconds || 5) * 2000;
  const elapsed = state.lastTickAt > 0 ? Math.min(Math.max(0, now - state.lastTickAt), step) : 0;
  state.lastTickAt = now;

  if (!watching || config.handleStuckWorking === false || screenKind !== 'transient') {
    clearStuck(state);
    return false;
  }
  const block = agentErrorBlock(stripped);
  if (block == null) {
    clearStuck(state);
    return false;
  }
  const sig = createHash('sha1').update(block).digest('hex');
  if (state.stuckSig !== sig) {
    state.stuckSig = sig;
    state.frozenMs = 0;
  } else {
    state.frozenMs += elapsed;
  }
  return state.frozenMs >= (config.stuckWorkingMinutes || 5) * 60_000;
}

function endEpisode(state) {
  state.status = 'monitoring';
  state.attempts = 0;
  state.nudges = 0;
  state.lastStuck = false;
  state.clearPolls = 0;
  state.resumeSeen = false;
  clearStuck(state);
  return 'user-continued';
}

const digest = (line) => createHash('sha1').update(line).digest('hex').slice(0, 12);

export function savedWait(state) {
  if (state.status !== 'waiting' || state.lastKind !== 'reset') return null;
  return { waitUntil: state.waitUntil, seen: state.seen, resumeSeen: state.resumeSeen };
}

export function restoreWait(state, wait, now = Date.now()) {
  if (!wait || !Number.isFinite(wait.waitUntil)) return;
  state.status = 'waiting';
  state.lastKind = 'reset';
  state.waitUntil = wait.waitUntil;
  state.seen = Array.isArray(wait.seen) ? wait.seen : [];
  state.resumeSeen = wait.resumeSeen === true;
  state.lastProbeAt = now;
}

function noteResume(state, limit) {
  if (limit.shown && limit.after.length === 0) {
    state.seen = limit.before.map(digest);
    state.resumeSeen = false;
  } else if (limit.after.length > 0 && (limit.shown || !state.seen.includes(digest(limit.after.at(-1))))) {
    state.resumeSeen = true;
  }
}

async function tickBeforeReset(state, adapter, config, now) {
  const blocked = !!(adapter.blocked && adapter.blocked());
  const text = await adapter.read();
  const stripped = text == null ? '' : stripAnsi(text);
  if (stripped.trim() === '') {
    state.clearPolls = 0;
    return 'waiting';
  }

  const limit = limitOnScreen(stripped, config.customPatterns);
  const menu = isLimitMenu(stripped);
  const held = isAutoContinuing(stripped);
  noteResume(state, limit);
  if (state.resumeSeen && !blocked && !menu && !held) {
    state.clearPolls++;
    return state.clearPolls >= CLEAR_POLLS ? endEpisode(state) : 'waiting';
  }
  state.clearPolls = 0;

  if (!adapter.probe || !earlyProbeEnabled(config)) return 'waiting';
  const passed = adapter.probe.takePass();
  if (held || (blocked && !menu)) return 'waiting';
  const limitGone = !limit.shown && !menu && readInputLine(stripped) !== null;
  if (!limitGone && !((limit.shown || menu) && adapter.eligible())) return 'waiting';
  if (passed) {
    if (limitGone) return endEpisode(state);
    if (now - state.lastSentAt < RESEND_GAP_MS || !(await adapter.isClaude())) return 'waiting';
    state.lastProbeAt = now;
    if ((await adapter.recover()) === false) return 'withheld';
    state.lastSentAt = now;
    state.waitUntil = Math.max(state.waitUntil, now + RESEND_GAP_MS);
    return 'early-resume';
  }
  if (now - state.lastProbeAt >= config.earlyProbeMinutes * 60_000 && adapter.probe.start(config)) state.lastProbeAt = now;
  return 'waiting';
}

export async function processOneTick(state, adapter, config, now = Date.now()) {
  if (!adapter.exists()) return 'exit';

  if (state.status === 'waiting' && now < state.waitUntil) {
    return state.lastKind === 'reset' ? tickBeforeReset(state, adapter, config, now) : 'waiting';
  }

  const stoppedEligible = adapter.eligible();
  const blocked = !!(adapter.blocked && adapter.blocked());
  if (stoppedEligible) state.lastStuck = false;
  const text = await adapter.read();
  const stripped = text == null ? null : stripAnsi(text);
  const readable = stripped != null && stripped.trim() !== '';
  let screenKind = readable ? classifyLimit(stripped, config.customPatterns, config.customTransientPatterns) : null;
  if (readable && screenKind === null && state.status === 'waiting' && state.lastKind === 'reset') {
    const limit = limitOnScreen(stripped, config.customPatterns);
    if (limit.shown && limit.after.length === 0) screenKind = 'reset';
  }
  const stuck = readable && !blocked && stuckWorkingEligible(state, stripped, screenKind, config, now, !stoppedEligible);
  const viaStuck = !stoppedEligible && stuck;
  const inStuckEpisode = !stoppedEligible && state.status === 'waiting' && state.lastStuck;
  const actionable = screenKind === 'reset' || (screenKind === 'transient' && config.handleTransient !== false && !blocked);
  const armCandidate = state.status !== 'waiting' && !stoppedEligible && screenKind === 'reset'
    && limitInLatestBlock(stripped, config.customPatterns);
  const armSig = armCandidate ? createHash('sha1').update(latestOutputBlock(stripped) || '').digest('hex') : null;
  const armReset = armCandidate && state.armSig != null && state.armSig === armSig;
  state.armSig = armSig;
  const eligible = stoppedEligible || viaStuck || armReset || (state.status === 'waiting' && state.lastKind === 'reset' && screenKind === 'reset');
  const kind = eligible || inStuckEpisode ? screenKind : null;
  const limited = eligible && actionable;

  const kindSwitch = state.status === 'waiting' && state.lastKind === 'transient' && screenKind === 'reset' && limited;
  if (state.status === 'waiting' && !kindSwitch) {
    if (!readable) return 'waiting';

    const limitMenu = blocked && screenKind === 'reset' && earlyProbeEnabled(config) && isLimitMenu(stripped);
    if (blocked && screenKind !== null && !limitMenu) return 'waiting';
    const resumed = !actionable || (!stoppedEligible && !inStuckEpisode && screenKind !== 'reset');
    if (resumed) return endEpisode(state);

    if (!(await adapter.isClaude())) {
      state.waitUntil = now + (config.pollIntervalSeconds || 5) * 1000 * 6;
      return 'skipped-not-claude';
    }

    if (!limited) return 'waiting';

    if (screenKind === 'reset' && !stoppedEligible) {
      state.waitUntil = now + (config.pollIntervalSeconds || 5) * 1000 * 6;
      return 'waiting';
    }

    if (viaStuck) state.lastStuck = true;
    if (screenKind === 'transient') {
      state.waitUntil = now + transientBackoffMs(state.nudges + 1, config);
      clearStuck(state);
      if ((await adapter.recover()) === false) return 'withheld';
      state.nudges++;
      return 'retried';
    }

    if (state.attempts >= config.maxRetries) {
      state.waitUntil = now + (config.pollIntervalSeconds || 5) * 1000 * 12;
      return 'max-retries';
    }
    state.waitUntil = now + 2 * RESEND_GAP_MS;
    clearStuck(state);
    if ((await adapter.recover()) === false) return 'withheld';
    state.attempts++;
    state.waitUntil = now + RESEND_GAP_MS;
    state.lastSentAt = now;
    return 'retried';
  }

  if (limited) {
    const message = findRateLimitMessage(stripped);
    state.lastRateLimitMessage = message;
    state.lastKind = kind;
    state.lastStuck = viaStuck;
    if (kind === 'transient') {
      state.waitUntil = now + (config.transientWaitSeconds || 60) * 1000;
    } else {
      const parsed = message ? parseResetTime(message) : null;
      state.waitUntil = now + calculateWaitMs(parsed, config.marginSeconds, config.fallbackWaitHours, new Date(now));
    }
    state.status = 'waiting';
    state.clearPolls = 0;
    state.lastProbeAt = now;
    state.seen = [];
    noteResume(state, limitOnScreen(stripped, config.customPatterns));
    state.resumeSeen = false;
    return 'waiting';
  }

  if (readable) { state.attempts = 0; state.nudges = 0; }
  return 'monitoring';
}
