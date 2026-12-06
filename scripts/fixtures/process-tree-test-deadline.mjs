import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { debuglog } from 'node:util';

const debug = debuglog('aif-tree');

// Each observer owns its journal and TEMP. The journal is independent of TAP
// buffering, including when a hung child never gets to print its result.
function treeProbe(name) {
  const workerStart = process.hrtime();
  const started = performance.now();
  const journal = process.env.AIF_TREE_CASE === name && process.env.AIF_TREE_JOURNAL;
  const fault = journal && process.env.AIF_TREE_FAULT;
  let keepAlive;
  function mark(event, details = {}) {
    if (journal) appendFileSync(journal, JSON.stringify({ event, name, ms: performance.now() - started, ...details }) + '\n');
  }
  mark('start', { workerPid: process.pid, workerStart });
  return {
    mark,
    started,
    fault,
    withhold(stage, promise) {
      if (stage !== fault) return promise;
      mark('injected', { stage });
      keepAlive = setInterval(() => {}, 60_000);
      return Promise.resolve(promise).then(() => new Promise(() => {}));
    },
    finish() {
      clearInterval(keepAlive);
      mark('finished');
    }
  };
}

function journalEvents(file) {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.pop(); // A simultaneous append may not have finished its final line.
  return lines.map(line => JSON.parse(line));
}

// node --test spawns a worker for the file. Observe that PID independently
// of the runner's TAP streams. hrtime uses the same monotonic clock on this host.
async function observeWorkerExit(journal, name, runner, signal) {
  let start;
  while (!start) {
    [start] = journalEvents(journal);
    if (start) break;
    assert.ok(runner.exitCode === null && runner.signalCode === null, name + ': runner exited before worker start');
    await delay(20, undefined, { signal });
  }
  assert.equal(start.event, 'start');
  assert.equal(start.name, name);
  assert.ok(Number.isSafeInteger(start.workerPid) && start.workerPid > 0);
  for (;;) {
    try {
      process.kill(start.workerPid, 0);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      const [seconds, nanoseconds] = process.hrtime(start.workerStart);
      return seconds * 1000 + nanoseconds / 1e6;
    }
    await delay(20, undefined, { signal });
  }
}

export async function withTreeDeadline(name, budget, prefix, exercise) {
  const probe = treeProbe(name);
  const end = probe.started + budget;
  const cleanupBudget = 8_000;
  const workEnd = end - cleanupBudget;
  const controller = new AbortController();
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {}); // The readiness and post-timeout probes inspect the stream.
  });
  let directory, operation, cancel;
  let phase = 'setup';

  async function before(deadline, action) {
    let timer;
    const expired = () => new Error(name + ': ' + phase + ' deadline (' + budget + 'ms total)');
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw expired();
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(expired()), Math.ceil(remaining));
      });
      const value = await Promise.race([action(), timeout]);
      // On Windows a synchronous tree kill can delay delivery of the timer.
      if (performance.now() >= deadline) throw expired();
      return value;
    } finally {
      clearTimeout(timer);
    }
  }
  function confirmation(stage, deadline, value) {
    phase = stage;
    const cutoff = probe.fault === stage ? Math.min(deadline, performance.now() + 750) : deadline;
    return before(cutoff, () => probe.withhold(stage, value));
  }
  let failure;
  try {
    directory = mkdtempSync(path.join(os.tmpdir(), prefix));
    await before(workEnd, () => exercise({
      directory, server, signal: controller.signal,
      track(promise, stop) {
        operation = promise;
        cancel = stop;
        operation.catch(() => {}); // Observe late settlement even when a readiness check fails.
        return promise;
      },
      ready(pids) {
        probe.mark('ready', { pids });
        phase = 'result';
      },
      result: () => confirmation('result', workEnd, operation)
    }));
    probe.mark('exercise-passed');
  } catch (error) {
    failure = error;
  }
  phase = 'cleanup';
  const cleanupEnd = Math.min(end, performance.now() + cleanupBudget);
  try {
    // Initiate releases before waiting for any acknowledgment. A stuck executor
    // must not keep the listener or its accepted sockets alive.
    controller.abort();
    for (const socket of sockets) socket.destroy();
    const closed = new Promise((resolve, reject) => server.close(error => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    }));
    const stopped = Promise.resolve().then(() => cancel?.()).then(() => operation);
    const removed = directory && rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const releases = Promise.allSettled([closed, stopped, removed]).then(results => {
      const failures = results.filter(r => r.status === 'rejected').map(r => r.reason);
      if (failures.length) throw new AggregateError(failures, failures.map(e => e.message).join('; '));
    });
    releases.catch(() => {}); // The absolute cutoff may already have expired.
    await confirmation('cleanup', cleanupEnd, releases);
  } catch (error) {
    if (!failure) failure = error;
    else failure = new AggregateError([failure, error], failure.message + '; cleanup: ' + error.message);
  } finally {
    probe.finish();
  }
  if (failure) throw failure;
}

export async function observeTreeFault(file, name, stage, budget) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aif-tree-observer-'));
  const journal = path.join(root, 'events');
  const env = { TEMP: root, TMP: root, TMPDIR: root, AIF_TREE_CASE: name, AIF_TREE_FAULT: stage, AIF_TREE_JOURNAL: journal };
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|windir|comspec|pathext)$/i.test(key)) env[key] = value;
  }
  // Inheriting NODE_TEST_CONTEXT makes nested node --test skip the test file.
  let child, watchdog;
  try {
    child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=' + name, fileURLToPath(file)],
      { env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    // The test enforces its own work and cleanup deadlines. Allow startup and
    // TAP delivery before the observer intervenes in a hung child.
    const observerBudget = budget + 15_000;
    debug('[FIX] observing %s (%s), outer limit %dms', name, stage, observerBudget);
    const limit = new Promise((_, reject) => {
      watchdog = setTimeout(() => {
        try {
          const events = journalEvents(journal);
          reject(new Error(name + ': observer timeout waiting for ' + stage + '; events: ' + events.map(e => e.event).join(', ')));
        } catch (error) { reject(error); }
      }, observerBudget);
    });
    const monitor = new AbortController();
    let result, workerExitMs;
    try {
      [result, workerExitMs] = await Promise.race([
        Promise.all([closed, observeWorkerExit(journal, name, child, monitor.signal)]),
        limit
      ]);
    } finally {
      monitor.abort();
      clearTimeout(watchdog);
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          spawnSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'],
            { windowsHide: true, timeout: 5000 });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
        child.stdout.destroy();
        child.stderr.destroy();
      }
    }
    const events = journalEvents(journal);
    assert.ok(events.every(e => e.name === name));
    const expected = stage === 'cleanup'
      ? ['start', 'ready', 'exercise-passed', 'injected', 'finished']
      : ['start', 'ready', 'injected', 'finished'];
    assert.deepEqual(events.map(e => e.event), expected, output);
    const ready = events[1];
    const [injected, finished] = events.slice(-2);
    assert.equal(injected.stage, stage);
    assert.ok(finished.ms <= budget, 'test body exceeded ' + budget + 'ms: ' + finished.ms);
    assert.ok(workerExitMs <= budget, name + ': worker exit not confirmed within ' + budget + 'ms (observed ' + workerExitMs + 'ms)');
    assert.equal(result.signal, null, output);
    assert.equal(result.code, 1, output);
    const failedCases = Array.from(output.matchAll(/^\s*not ok \d+ - ([^\r\n]+)\r?$/gm), match => match[1]);
    assert.ok(failedCases.includes(name), output);
    assert.ok(output.includes(name + ': ' + stage + ' deadline'), output);
    assert.deepEqual(await readdir(root), ['events'], 'child left a temporary fixture');
    for (const pid of ready.pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    debug('[FIX] confirmed %s deadline in %s (body %dms, worker exit %dms)', stage, name, finished.ms, workerExitMs);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
