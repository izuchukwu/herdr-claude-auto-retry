import { spawn } from 'node:child_process';

export function earlyProbeEnabled(config) {
  return Array.isArray(config.earlyProbeCommand) && config.earlyProbeCommand.length > 0 && config.earlyProbeMinutes > 0;
}

export function probeEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('HERDR_')));
}

export function createProbe(logger) {
  let child = null;
  let timer = null;
  let passed = false;

  function killGroup() {
    if (!child || !child.pid) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }

  function start(config) {
    if (child) return false;
    passed = false;
    const [file, ...args] = config.earlyProbeCommand;
    let timedOut = false;
    let proc;
    const settle = (ok, why) => {
      if (child !== proc) return;
      clearTimeout(timer);
      child = null;
      passed = ok;
      logger?.info(ok ? 'early probe passed' : `early probe: not yet (${why})`);
    };
    try {
      proc = spawn(file, args, { stdio: 'ignore', detached: true, env: probeEnv() });
    } catch (err) {
      logger?.warn(`early probe could not start: ${err.message}`);
      return true;
    }
    child = proc;
    proc.on('error', (err) => settle(false, err.message));
    proc.on('exit', (code, signal) => settle(code === 0 && !timedOut, timedOut ? 'timed out' : signal || `exit ${code}`));
    timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, config.earlyProbeTimeoutSeconds * 1000);
    return true;
  }

  function takePass() {
    const had = passed;
    passed = false;
    return had;
  }

  return { start, takePass, cancel: killGroup, running: () => child !== null };
}
