// context-dedup.test.mjs - tests for the optional session read dedup service
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  CONTEXT_DEDUP_SCHEMA_VERSION,
  createLedger,
  defaultContextDedupPolicy,
  hashContent,
  isProtectedReadPath,
  loadLedger,
  main,
  purgeSession,
  recordRead,
  resolveContextDedupPolicy,
  resolveLedgerPath,
  resolveSessionId,
  readContextDedupPolicy,
  runSqzCompression,
  saveLedger,
  summarizeSession
} from './context-dedup.mjs';

const ENABLED_CONFIG = `aifhub:
  artifactProtocol: openspec
  contextDedup:
    enabled: true
    minBytes: 64
`;

let rootDir;

function body(marker, size = 400) {
  return `${marker}\n${'context line for dedup tests\n'.repeat(size)}`;
}

async function writeProjectFile(relativePath, content) {
  const absolute = path.join(rootDir, relativePath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content, 'utf8');
  return absolute;
}

async function enabledPolicy(overrides = '') {
  await writeProjectFile(path.join('.ai-factory', 'config.yaml'), `${ENABLED_CONFIG}${overrides}`);
  return readContextDedupPolicy({ rootDir });
}

function collect() {
  const chunks = [];
  return { write: (value) => chunks.push(value), text: () => chunks.join('') };
}

beforeEach(async () => {
  rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-context-dedup-'));
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

describe('context dedup policy', () => {
  it('is disabled by default and keeps built-in protected patterns', () => {
    const policy = defaultContextDedupPolicy();

    assert.equal(policy.mode, 'off');
    assert.equal(policy.enabled, false);
    assert.equal(policy.minBytes, 2048);
    assert.ok(policy.protectedPatterns.includes('openspec/specs/**'));
  });

  it('reads aifhub.contextDedup from config yaml and appends extra protected patterns', () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    enabled: true
    minBytes: 128
    protectedPatterns: [docs/frozen/**]
`);

    assert.equal(policy.enabled, true);
    assert.equal(policy.mode, 'aifhub');
    assert.equal(policy.minBytes, 128);
    assert.ok(policy.protectedPatterns.includes('docs/frozen/**'));
    assert.ok(policy.protectedPatterns.includes('**/coverage.json'));
    assert.deepEqual(policy.diagnostics, []);
  });

  it('resolves explicit modes and preserves legacy boolean compatibility', () => {
    const off = resolveContextDedupPolicy('aifhub:\n  contextDedup:\n    mode: "off"\n');
    const aifhub = resolveContextDedupPolicy('aifhub:\n  contextDedup:\n    mode: aifhub\n');
    const sqz = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    sqz:
      command: tools/sqz.exe
`);
    const legacyOn = resolveContextDedupPolicy('aifhub:\n  contextDedup:\n    enabled: true\n');
    const legacyOff = resolveContextDedupPolicy('aifhub:\n  contextDedup:\n    enabled: false\n');

    assert.deepEqual([off.mode, off.enabled], ['off', false]);
    assert.deepEqual([aifhub.mode, aifhub.enabled], ['aifhub', true]);
    assert.deepEqual([sqz.mode, sqz.enabled, sqz.sqz.command], ['sqz', true, 'tools/sqz.exe']);
    assert.ok(sqz.diagnostics.some((entry) => entry.code === 'context-dedup-sqz-external-tool'));
    assert.deepEqual([legacyOn.mode, legacyOn.enabled], ['aifhub', true]);
    assert.deepEqual([legacyOff.mode, legacyOff.enabled], ['off', false]);
  });

  it('lets explicit mode override conflicting legacy enabled and rejects invalid modes', () => {
    const conflict = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: "off"
    enabled: true
`);
    const invalid = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: automatic
    enabled: true
`);

    assert.deepEqual([conflict.mode, conflict.enabled], ['off', false]);
    assert.ok(conflict.diagnostics.some((entry) => entry.code === 'context-dedup-mode-conflict'));
    assert.deepEqual([invalid.mode, invalid.enabled], ['aifhub', true]);
    assert.ok(invalid.diagnostics.some((entry) => entry.code === 'context-dedup-malformed-value'));
  });

  it('accepts block-list patterns and inline comments but rejects partial integers', () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    enabled: true # explicit opt-in
    minBytes: 12junk
    maxEntries: 1.5
    protectedPatterns:
      - docs/frozen/** # project policy
      - "docs/quoted/**"
`);

    assert.equal(policy.enabled, true);
    assert.equal(policy.minBytes, 2048);
    assert.equal(policy.maxEntries, 500);
    assert.ok(policy.protectedPatterns.includes('docs/frozen/**'));
    assert.ok(policy.protectedPatterns.includes('docs/quoted/**'));
    assert.equal(policy.diagnostics.filter((entry) => entry.code === 'context-dedup-malformed-value').length, 2);
  });

  it('derives protected paths and ledger state from configured project paths', () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  artifactProtocol: openspec
  contextDedup:
    enabled: true
paths:
  plans: project-spec/changes
  specs: project-spec/specs
  qa: runtime/qa
  generated_rules: runtime/rules
  state: runtime/state
`);

    for (const protectedPath of [
      'project-spec/changes/demo/proposal.md',
      'project-spec/specs/demo/spec.md',
      'runtime/qa/demo/aif-gate-result.json',
      'runtime/rules/trace.md',
      'runtime/state/demo/trace.json'
    ]) {
      assert.equal(isProtectedReadPath(protectedPath, policy), true, protectedPath);
    }
    assert.equal(policy.stateDir, 'runtime/state/context-dedup');
  });

  it('protects legacy specs by default when ai-factory paths are omitted', () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  artifactProtocol: ai-factory
  contextDedup:
    enabled: true
`);

    assert.equal(isProtectedReadPath('.ai-factory/plans/demo.md', policy), true);
    assert.equal(isProtectedReadPath('.ai-factory/specs/auth/spec.md', policy), true);
  });

  it('keeps context dedup disabled without emitting unrelated full-config warnings', () => {
    const policy = resolveContextDedupPolicy(`language:
  ui: ru
aifhub:
  artifactProtocol: openspec
paths:
  state: runtime/state
`);

    assert.equal(policy.enabled, false);
    assert.deepEqual(policy.diagnostics, []);
  });

  it('protects tool-selected canonical paths even when dormant path settings remain', () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  tools:
    openspec: false
  artifactProtocol: openspec
  contextDedup:
    enabled: true
paths:
  plans: openspec/changes
  specs: openspec/specs
`);
    for (const target of ['.ai-factory/plans/demo.md', '.ai-factory/specs/auth/spec.md', 'openspec/specs/auth/spec.md']) {
      assert.equal(isProtectedReadPath(target, policy), true, target);
    }
  });

  it('falls back to defaults with diagnostics for malformed and unknown keys', () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    enabled: sometimes
    minBytes: many
    surprise: 1
`);

    assert.equal(policy.enabled, false);
    assert.equal(policy.minBytes, 2048);
    assert.deepEqual(
      policy.diagnostics.map((entry) => entry.code).sort(),
      ['context-dedup-malformed-value', 'context-dedup-malformed-value', 'context-dedup-unknown-key']
    );
  });

  it('ignores prototype-polluting config keys', () => {
    const policy = resolveContextDedupPolicy(`__proto__:
  polluted: true
aifhub:
  contextDedup:
    enabled: true
`);

    assert.equal(policy.enabled, true);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
  });

  it('treats protected validation artifacts as never deduplicated', () => {
    const policy = defaultContextDedupPolicy();

    for (const protectedPath of [
      'openspec/specs/auth/spec.md',
      '.ai-factory/rules/generated/openspec-rules-trace-add-oauth.md',
      '.ai-factory/qa/add-oauth/aif-gate-result.json',
      '.ai-factory/state/add-oauth/coverage.json',
      '.ai-factory/state/add-oauth/done-readiness.json',
      'coverage.json',
      'done-readiness.json',
      'aif-gate-result.json'
    ]) {
      assert.equal(isProtectedReadPath(protectedPath, policy), true, protectedPath);
    }

    assert.equal(isProtectedReadPath('src/auth/session.ts', policy), false);
  });
});

describe('recordRead decisions', () => {
  const source = 'original π\r\n' + 'sample '.repeat(15);
  const failures = [
    ['missing executable', null, 'unavailable'],
    ['nonzero exit', "process.stdout.write('short'); process.exitCode = 7;", 'unavailable'],
    ['stdout over budget', "process.stdout.write('a'.repeat(65));", 'output-limit'],
    ['stderr over budget', "process.stdout.write('ok'); process.stderr.write('b'.repeat(65));", 'output-limit'],
    ['combined output over budget', "process.stdout.write('a'.repeat(32)); process.stderr.write('b'.repeat(33));", 'output-limit'],
    ['malformed stdout', 'process.stdout.write(Buffer.from([0xc3, 0x28]));', 'invalid-output'],
    ['incomplete final character', 'process.stdout.write(Buffer.from([0x61, 0xe2, 0x82]));', 'invalid-output'],
    ['stateful reference', "process.stdout.write('§ref:12345678§');", 'stateful-output'],
    ['stateful delta', "process.stdout.write('§delta:12345678§\\r\\npatch');", 'stateful-output'],
    ['unrecognized reference header', "process.stdout.write('§ref:unknown§');", 'stateful-output'],
    ['no byte savings', 'process.stdout.write("x".repeat(' + Buffer.byteLength(source) + '));', null]
  ];
  for (const [label, worker, warning] of failures) {
    it('SQZ process contract: ' + label + ' returns the original with zero savings', async () => {
      await writeProjectFile('notes.txt', source);
      if (worker) await writeProjectFile('compress', worker);
      const command = worker ? process.execPath : path.join(rootDir, 'absent-tool');
      const policy = resolveContextDedupPolicy({ mode: 'sqz', minBytes: 1, sqz: { command } });
      const options = { rootDir, sessionId: 'probe', policy };
      const result = await recordRead({ ...options, filePath: 'notes.txt', sqzMaxOutputBytes: warning ? 64 : 512 });
      const bytes = Buffer.byteLength(source);
      assert.equal(result.content, source);
      assert.equal(result.decision, 'full');
      assert.equal(result.savedBytes, 0);
      assert.deepEqual(result.warnings.map(w => w.code), warning ? ['context-dedup-sqz-' + warning] : []);
      const stats = await summarizeSession(options);
      assert.deepEqual([stats.reads, stats.dedupHits, stats.observedBytes, stats.servedBytes, stats.savedBytes], [1, 0, bytes, bytes, 0]);
    });
  }

  it('SQZ process contract: fixed argv and exact byte budget preserve valid UTF-8 including a BOM', async () => {
    const compact = '\uFEFFfact=15\uFFFD';
    await writeProjectFile('compress', [
      "if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['--no-cache'])) process.exit(9);",
      "process.stderr.write('12');",
      'process.stdout.write(' + JSON.stringify(compact) + ');'
    ].join('\n'));
    const reply = await runSqzCompression({ command: process.execPath, cwd: rootDir, content: source,
      maxOutputBytes: Buffer.byteLength(compact) + 2 });
    assert.deepEqual(reply, { ok: true, code: 'ok', stdout: compact });
  });

  it('SQZ process contract: timeout stops the owned descendant and leaves the neighbouring process usable', async () => {
    let peer, descendantClosed, peerError;
    let ready = '';
    const server = createServer(socket => {
      peer = socket;
      descendantClosed = new Promise(done => socket.once('close', done));
      socket.on('error', error => { peerError = error.code; });
      socket.on('data', chunk => { ready += chunk; });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const control = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
      cwd: rootDir, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    const controlClosed = once(control, 'close');
    let controlOutput = '';
    control.stdout.on('data', chunk => { controlOutput += chunk; });
    // Only the descendant holds this connection. Ending the peer also releases a failed fixture.
    await writeProjectFile('descendant.cjs', [
      "const socket = require('node:net').connect(" + server.address().port + ", '127.0.0.1');",
      "socket.on('connect', () => socket.write('ready'));",
      "socket.on('error', () => {});",
      "setTimeout(() => socket.destroy(), 20000).unref();"
    ].join('\n'));
    await writeProjectFile('compress',
      "require('node:child_process').spawn(process.execPath, ['descendant.cjs'], {stdio:'ignore', windowsHide:true});");
    let deadline;
    try {
      await writeProjectFile('notes.txt', source);
      const policy = resolveContextDedupPolicy({ mode: 'sqz', minBytes: 1, sqz: { command: process.execPath } });
      const options = { rootDir, policy, sessionId: 'tree' };
      const result = await recordRead({ ...options, filePath: 'notes.txt', sqzTimeoutMs: 3500 });
      assert.equal(ready, 'ready', 'descendant must have started');
      assert.equal(result.content, source);
      assert.equal(result.savedBytes, 0);
      assert.deepEqual(result.warnings.map(w => w.code), ['context-dedup-sqz-timeout']);
      const stats = await summarizeSession(options);
      assert.deepEqual([stats.dedupHits, stats.observedBytes, stats.servedBytes, stats.savedBytes],
        [0, Buffer.byteLength(source), Buffer.byteLength(source), 0]);
      await Promise.race([descendantClosed, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('owned descendant still connected')), 2000);
      })]);
      // Windows may deliver a connection reset before close when the owner is terminated.
      assert.ok(peerError === undefined || peerError === 'ECONNRESET');
      control.stdin.end('still usable');
      const [exitCode] = await controlClosed;
      assert.equal(exitCode, 0);
      assert.equal(controlOutput, 'still usable');
    } finally {
      clearTimeout(deadline);
      peer?.end();
      server.close();
      control.stdin.end();
      await Promise.all([descendantClosed, controlClosed]);
    }
  });

  it('protects ordinary trace names under the default or configured state root', async () => {
    const original = Buffer.from('Проверка\r\n' + 'neutral trace '.repeat(30));
    let starts = 0;
    for (const state of ['.ai-factory/state', 'custom/state']) {
      const config = 'aifhub:\n  contextDedup:\n    mode: sqz\n    minBytes: 1\n';
      await writeProjectFile('.ai-factory/config.yaml', state === 'custom/state' ? config + 'paths:\n  state: custom/state\n' : config);
      const filePath = state + '/demo/trace.json';
      await writeProjectFile(filePath, original);
      const result = await recordRead({ rootDir, filePath, sessionId: 'protected-state',
        sqzRunner: async () => { starts++; return { ok: true, stdout: 'compact' }; } });
      assert.equal(result.decision, 'protected');
      assert.ok(Buffer.from(result.content).equals(original));
    }
    assert.equal(starts, 0);
  });

  it('isolates the SQZ child from caller history and removes source text from failure diagnostics', async () => {
    const marker = randomUUID();
    const content = body(marker, 20);
    const callerHome = path.join(rootDir, 'fixture-home');
    const history = await writeProjectFile('fixture-home/history.jsonl', '{"event":"initial"}\n');
    await writeProjectFile('notes.txt', content);
    // The child only reports the invocation contract. It never opens a user profile.
    await writeProjectFile('compress', [
      "const fs = require('node:fs'), path = require('node:path');",
      "const input = fs.readFileSync(0, 'utf8');",
      "const localHome = path.relative(process.cwd(), process.env.SQZ_HOME);",
      "const isolated = !!localHome && !localHome.startsWith('..') && !path.isAbsolute(localHome);",
      "fs.writeFileSync('child.json', JSON.stringify({ isolated, args: process.argv.slice(2),",
      "  sameHome: process.env.HOME === process.env.SQZ_HOME, received: Buffer.byteLength(input) }));",
      "process.stderr.write(input); process.exitCode = 1;"
    ].join('\n'));
    const policy = resolveContextDedupPolicy({ mode: 'sqz', minBytes: 1, sqz: { command: process.execPath } });
    const options = { rootDir, policy, filePath: 'notes.txt', sessionId: 'child-fixture',
      env: { ...process.env, HOME: callerHome, SQZ_HOME: callerHome, USERPROFILE: callerHome } };
    const response = await recordRead(options);
    assert.ok(response.content === content);
    assert.ok(response.warnings.length > 0);
    const invocation = JSON.parse(await readFile(path.join(rootDir, 'child.json'), 'utf8'));
    assert.deepEqual(invocation, { isolated: true, args: ['--no-cache'], sameHome: true, received: Buffer.byteLength(content) });
    assert.equal(await readFile(history, 'utf8'), '{"event":"initial"}\n');
    assert.deepEqual(await readdir(callerHome), ['history.jsonl']);
    const summary = await summarizeSession(options);
    const ledger = await readFile(resolveLedgerPath(options.sessionId, options), 'utf8');
    assert.ok(![ledger, JSON.stringify(response.warnings), JSON.stringify(summary)].some(text => text.includes(marker)));
  });

  it('returns full content on the first read and deduplicates the identical second read', async () => {
    const policy = await enabledPolicy();
    const content = body('session');
    const contentBytes = Buffer.byteLength(content, 'utf8');
    await writeProjectFile('src/session.ts', content);

    const first = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    assert.equal(first.decision, 'full');
    assert.equal(first.content, content);
    assert.equal(first.savedBytes, 0);

    const second = await recordRead({ replayAvailable: true, filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    assert.equal(second.decision, 'deduplicated');
    assert.equal(second.content, null);
    assert.equal(second.readCount, 2);
    const replayBytes = Buffer.byteLength(second.replay.text, 'utf8');
    assert.equal(second.replayBytes, replayBytes);
    assert.equal(second.savedBytes, contentBytes - replayBytes);
    assert.equal(second.estimatedSavedTokens, Math.ceil((contentBytes - replayBytes) / 4));
    assert.match(second.replay.text, /already provided in this session/);
    assert.match(second.replay.text, new RegExp(hashContent(content).slice(0, 23)));
    assert.match(second.replay.text, /force=true/);
    assert.ok(replayBytes <= 220, `replay must stay compact; received ${replayBytes} bytes`);
  });

  it('returns the original on unconfirmed repeats, revised files and unreadable SQZ ledgers', async () => {
    const policy = resolveContextDedupPolicy({ mode: 'sqz', minBytes: 1 });
    const opts = { rootDir, policy, sessionId: 'visible', filePath: 'notes.md' };
    let calls = 0;
    opts.sqzRunner = async () => { calls++; return { ok: true, stdout: 'brief' }; };
    const original = body('first');
    assert.equal((await recordRead({ ...opts, content: original })).content, 'brief');
    for (const proof of [undefined, false, 'true']) {
      assert.equal((await recordRead({ ...opts, replayAvailable: proof, content: original })).content, original);
    }
    const revised = body('second');
    assert.equal((await recordRead({ ...opts, content: revised, replayAvailable: true })).content, revised);
    await writeFile(resolveLedgerPath(opts.sessionId, opts), '{');
    const recovered = await recordRead({ ...opts, content: revised });
    assert.equal(recovered.content, revised);
    assert.equal(recovered.savedBytes, 0);
    assert.ok(recovered.warnings.some(w => w.code === 'context-dedup-ledger-unreadable'));
    assert.equal(calls, 1);
    assert.equal((await recordRead({ ...opts, content: revised, replayAvailable: true })).decision, 'deduplicated');
  });

  it('bounds SQZ input in UTF-8 bytes before starting a runner', async () => {
    const opts = { rootDir, sessionId: 'bounds', policy: resolveContextDedupPolicy({ mode: 'sqz', minBytes: 1 }) };
    const atLimit = 'é'.repeat(512 * 1024);
    let calls = 0;
    const sqzRunner = async () => { calls++; return { ok: true, stdout: 'brief' }; };
    assert.equal((await recordRead({ ...opts, filePath: 'fit.txt', content: atLimit, sqzRunner })).content, 'brief');
    const content = atLimit + 'x';
    const skipped = await recordRead({ ...opts, filePath: 'large.txt', content, sqzRunner });
    assert.equal(skipped.content, content);
    assert.equal(skipped.savedBytes, 0);
    assert.equal(skipped.warnings[0].code, 'context-dedup-sqz-input-limit');
    assert.equal(calls, 1);
    const result = await runSqzCompression({ content, spawnFn() { calls++; } });
    assert.equal(result.code, 'input-limit');
    assert.equal(calls, 1);
  });

  it('serves full content when a replay would not reduce the model-visible payload', async () => {
    const policy = await enabledPolicy();
    const content = 'small-but-above-configured-threshold'.repeat(3);
    await writeProjectFile('src/small.txt', content);

    const first = await recordRead({ filePath: 'src/small.txt', content, rootDir, policy, sessionId: 'small' });
    const second = await recordRead({ replayAvailable: true, filePath: 'src/small.txt', content, rootDir, policy, sessionId: 'small' });
    const summary = await summarizeSession({ rootDir, policy, sessionId: 'small' });

    assert.equal(first.decision, 'full');
    assert.equal(second.decision, 'full');
    assert.equal(second.content, content);
    assert.match(second.reason, /would not reduce the model-visible payload/);
    assert.equal(second.savedBytes, 0);
    assert.equal(summary.dedupHits, 0);
    assert.equal(summary.savedBytes, 0);
    assert.equal(summary.servedBytes, summary.observedBytes);
  });

  it('serves full content again when the digest changes', async () => {
    const policy = await enabledPolicy();
    const first = body('v1');
    const changed = body('v2');
    await writeProjectFile('src/session.ts', first);

    await recordRead({ filePath: 'src/session.ts', content: first, rootDir, policy, sessionId: 's1' });
    const result = await recordRead({ filePath: 'src/session.ts', content: changed, rootDir, policy, sessionId: 's1' });

    assert.equal(result.decision, 'changed');
    assert.equal(result.content, changed);
    assert.equal(result.previousDigest, hashContent(first));

    const { ledger } = await loadLedger({ rootDir, sessionId: 's1' });
    assert.equal(ledger.entries['src/session.ts'].revisions, 2);
  });

  it('repairs persisted token estimates after a non-deduplicated read', async () => {
    const policy = await enabledPolicy();
    const first = body('estimate-v1');
    const changed = body('estimate-v2');
    await writeProjectFile('src/session.ts', first);

    await recordRead({ filePath: 'src/session.ts', content: first, rootDir, policy, sessionId: 'estimate' });
    await recordRead({ replayAvailable: true, filePath: 'src/session.ts', content: first, rootDir, policy, sessionId: 'estimate' });

    const ledgerPath = resolveLedgerPath('estimate', { rootDir, policy });
    const persisted = JSON.parse(await readFile(ledgerPath, 'utf8'));
    assert.ok(persisted.totals.savedBytes > 0);
    persisted.totals.estimatedSavedTokens = 0;
    await writeFile(ledgerPath, JSON.stringify(persisted), 'utf8');

    await recordRead({ filePath: 'src/session.ts', content: changed, rootDir, policy, sessionId: 'estimate' });
    const { ledger } = await loadLedger({ rootDir, policy, sessionId: 'estimate' });
    assert.equal(ledger.totals.estimatedSavedTokens, Math.ceil(ledger.totals.savedBytes / 4));
  });

  it('never deduplicates protected artifacts', async () => {
    const policy = await enabledPolicy();
    const content = body('spec');

    const first = await recordRead({ filePath: 'openspec/specs/auth/spec.md', content, rootDir, policy, sessionId: 's1' });
    const second = await recordRead({ filePath: 'openspec/specs/auth/spec.md', content, rootDir, policy, sessionId: 's1' });

    assert.equal(first.decision, 'protected');
    assert.equal(second.decision, 'protected');
    assert.equal(second.content, content);
  });

  it('canonicalizes aliases before protected matching and ledger keying', async () => {
    const policy = await enabledPolicy();
    const content = body('spec-alias');
    await writeProjectFile('openspec/specs/auth/spec.md', content);

    for (const alias of [
      './openspec/specs/auth/spec.md',
      'docs/../openspec/specs/auth/spec.md',
      'OPENSPEC/SPECS/AUTH/SPEC.MD'
    ]) {
      const result = await recordRead({ filePath: alias, content, rootDir, policy, sessionId: 'aliases' });
      assert.equal(result.decision, 'protected', alias);
    }
  });

  it('rejects symlink escapes and treats in-root symlink aliases as their canonical target', async (t) => {
    const policy = await enabledPolicy();
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-context-outside-'));
    const outsideFile = path.join(outsideDir, 'outside.md');
    await writeFile(outsideFile, body('outside'), 'utf8');
    await writeProjectFile('openspec/specs/auth/spec.md', body('linked-spec'));

    try {
      try {
        const linkType = process.platform === 'win32' ? 'junction' : 'dir';
        await symlink(outsideDir, path.join(rootDir, 'outside-link'), linkType);
        await symlink(
          path.join(rootDir, 'openspec', 'specs'),
          path.join(rootDir, 'spec-link'),
          linkType
        );
      } catch (error) {
        if (error?.code === 'EPERM') {
          t.skip('Windows symlink creation is unavailable without Developer Mode.');
          return;
        }
        throw error;
      }

      await assert.rejects(
        recordRead({ filePath: 'outside-link/outside.md', rootDir, policy, sessionId: 'links' }),
        /must stay inside the project root/
      );
      await assert.rejects(
        recordRead({
          filePath: 'outside-link/missing.md',
          content: body('missing-outside'),
          rootDir,
          policy,
          sessionId: 'links'
        }),
        /must stay inside the project root/
      );
      const linked = await recordRead({ filePath: 'spec-link/auth/spec.md', rootDir, policy, sessionId: 'links' });
      assert.equal(linked.decision, 'protected');
      assert.equal(linked.path, 'openspec/specs/auth/spec.md');
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects a dedup state directory symlinked outside the project before writing', async () => {
    const policy = await enabledPolicy();
    const outsideState = await mkdtemp(path.join(os.tmpdir(), 'aifhub-context-state-outside-'));
    const statePath = path.join(rootDir, '.ai-factory', 'state');

    try {
      await symlink(outsideState, statePath, process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(
        recordRead({ filePath: 'src/session.ts', content: body('state-escape'), rootDir, policy, sessionId: 'state' }),
        /must stay inside the project root/
      );
      assert.deepEqual(await readdir(outsideState), []);
    } finally {
      await rm(outsideState, { recursive: true, force: true });
    }
  });

  it('never writes or purges through a lock-directory symlink outside the project', async (t) => {
    const policy = await enabledPolicy();
    const outsideLocks = await mkdtemp(path.join(os.tmpdir(), 'aifhub-context-locks-outside-'));
    const stateRoot = path.join(rootDir, '.ai-factory', 'state');
    const lockPath = path.join(stateRoot, '.context-dedup-locks');

    try {
      await mkdir(stateRoot, { recursive: true });
      try {
        await symlink(outsideLocks, lockPath, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        if (error?.code === 'EPERM') {
          t.skip('Windows symlink creation is unavailable without Developer Mode.');
          return;
        }
        throw error;
      }

      const result = await recordRead({
        filePath: 'src/session.ts',
        content: body('lock-escape'),
        rootDir,
        policy,
        sessionId: 'lock-escape'
      });
      assert.equal(result.decision, 'full');
      assert.ok(result.warnings.some((warning) => warning.code === 'context-dedup-ledger-unwritable'));
      await assert.rejects(
        purgeSession({ rootDir, policy, all: true }),
        /must stay inside the project root/
      );
      assert.deepEqual(await readdir(outsideLocks), []);
    } finally {
      await rm(outsideLocks, { recursive: true, force: true });
    }
  });

  it('skips content below the minBytes threshold', async () => {
    const policy = await enabledPolicy();
    const content = 'tiny';

    const result = await recordRead({ filePath: 'src/tiny.ts', content, rootDir, policy, sessionId: 's1' });

    assert.equal(result.decision, 'below-threshold');
    assert.equal(result.content, content);
  });

  it('serves full content when the service is disabled', async () => {
    const content = body('disabled');
    const policy = await readContextDedupPolicy({ rootDir });

    const first = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    const second = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });

    assert.equal(first.decision, 'disabled');
    assert.equal(second.decision, 'disabled');
    assert.equal(second.content, content);
  });

  it('forces a full read when force is requested', async () => {
    const policy = await enabledPolicy();
    const content = body('forced');

    await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    const forced = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1', force: true });

    assert.equal(forced.decision, 'changed');
    assert.equal(forced.content, content);
  });

  it('keeps sessions isolated', async () => {
    const policy = await enabledPolicy();
    const content = body('isolated');

    await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    const other = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's2' });

    assert.equal(other.decision, 'full');
  });

  it('reads content from disk when it is not provided', async () => {
    const policy = await enabledPolicy();
    const content = body('from-disk');
    await writeProjectFile('src/session.ts', content);

    const result = await recordRead({ filePath: 'src/session.ts', rootDir, policy, sessionId: 's1' });

    assert.equal(result.decision, 'full');
    assert.equal(result.content, content);
  });

  it('uses stateless SQZ compression plus the AIFHub session ledger for exact repeats', async () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    minBytes: 64
`);
    const content = body('sqz');
    const inputBytes = Buffer.byteLength(content, 'utf8');
    const calls = [];
    const output = 'compact sqz payload\n';
    const sqzRunner = async (options) => {
      calls.push(options);
      return { ok: true, stdout: output };
    };
    await writeProjectFile('src/session.ts', content);

    const first = await recordRead({
      filePath: 'src/session.ts',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-session',
      sqzRunner
    });
    const second = await recordRead({
      replayAvailable: true,
      filePath: 'src/session.ts',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-session',
      sqzRunner
    });
    const summary = await summarizeSession({ rootDir, policy, sessionId: 'sqz-session' });

    assert.equal(first.decision, 'compressed');
    assert.equal(first.content, output);
    assert.equal(second.decision, 'deduplicated');
    assert.equal(second.providerOutcome, 'reference');
    assert.equal(second.content, null);
    assert.match(second.replay.text, /self-contained payload/);
    assert.doesNotMatch(second.replay.text, /was already provided in this session/);
    assert.equal(summary.mode, 'sqz');
    assert.equal(summary.reads, 2);
    assert.equal(summary.dedupHits, 1);
    assert.equal(summary.observedBytes, inputBytes * 2);
    assert.equal(summary.observedBytes, summary.servedBytes + summary.savedBytes);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'sqz');
    assert.match(calls[0].homeDir, /context-dedup.+sqz$/);
  });

  it('decodes SQZ stdout when a UTF-8 character crosses chunk boundaries', async () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    const expected = 'compact кириллица payload\n';
    const encoded = Buffer.from(expected, 'utf8');
    const splitAt = encoded.indexOf(Buffer.from('и', 'utf8')) + 1;

    const resultPromise = runSqzCompression({
      content: body('utf8'),
      cwd: rootDir,
      spawnFn: () => {
        queueMicrotask(() => {
          child.stdout.write(encoded.subarray(0, splitAt));
          child.stdout.end(encoded.subarray(splitAt));
          child.emit('close', 0);
        });
        return child;
      }
    });

    const result = await resultPromise;
    assert.equal(result.ok, true);
    assert.equal(result.stdout, expected);
    assert.doesNotMatch(result.stdout, /\uFFFD/);
  });


  it('never derives the SQZ child SystemRoot or taskkill executable from project-controlled environment', { skip: process.platform !== 'win32' }, async () => {
    const projectSystemRoot = path.join(rootDir, 'windows');
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.pid = 43210;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {
      queueMicrotask(() => child.emit('close', null));
    };

    let spawnEnv;
    let taskkillCommand = null;
    const result = await runSqzCompression({
      content: 'trigger timeout',
      cwd: rootDir,
      timeoutMs: 10,
      env: { SystemRoot: projectSystemRoot, PATH: 'safe' },
      spawnFn(_command, _args, spawnOptions) {
        spawnEnv = spawnOptions.env;
        return child;
      },
      execFileImpl(command, _args, _options, callback) {
        taskkillCommand = command;
        queueMicrotask(() => {
          callback(null, '', '');
          child.emit('close', null);
        });
      }
    });

    assert.equal(result.code, 'timeout');
    assert.notEqual(spawnEnv?.SystemRoot, projectSystemRoot, 'the SQZ child must not inherit a project-controlled SystemRoot');
    assert.ok(taskkillCommand, 'Windows timeout cleanup must use an injectable bounded taskkill path in this regression');
    assert.equal(taskkillCommand.split(path.sep).join('/').toLowerCase().endsWith('/system32/taskkill.exe'), true);
    assert.ok(!taskkillCommand.toLowerCase().startsWith(rootDir.toLowerCase()), 'taskkill must not resolve inside the project');
  });

  it('does not hold the project gate while SQZ runs in another session', async () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    minBytes: 64
`);
    let notifyFirstStarted;
    let releaseFirst;
    const firstStarted = new Promise((resolve) => {
      notifyFirstStarted = resolve;
    });
    const firstBarrier = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const firstPromise = recordRead({
      filePath: 'src/first.ts',
      content: body('first-session'),
      rootDir,
      policy,
      sessionId: 'first-session',
      sqzRunner: async () => {
        notifyFirstStarted();
        await firstBarrier;
        return { ok: true, stdout: 'first compact\n' };
      }
    });
    await firstStarted;

    const secondPromise = recordRead({
      filePath: 'src/second.ts',
      content: body('second-session'),
      rootDir,
      policy,
      sessionId: 'second-session',
      sqzRunner: async () => ({ ok: true, stdout: 'second compact\n' })
    });
    let timeout;
    try {
      const second = await Promise.race([
        secondPromise,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('cross-session SQZ read was blocked by the project gate')), 1000);
        })
      ]);
      assert.equal(second.decision, 'compressed');
    } finally {
      clearTimeout(timeout);
      releaseFirst();
      await Promise.allSettled([firstPromise, secondPromise]);
    }
  });

  it('passes only an allowlisted isolated environment to an injected SQZ runner', async () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    minBytes: 64
`);
    const content = body('sqz-env');
    let runnerEnv;

    await recordRead({
      filePath: 'src/session.ts',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-env-session',
      env: {
        Path: 'C:\\safe-bin',
        SystemRoot: 'C:\\Windows',
        TEMP: 'C:\\safe-temp',
        LANG: 'en_US.UTF-8',
        AWS_ACCESS_KEY_ID: 'must-not-reach-sqz',
        OPENAI_KEY: 'must-not-reach-sqz',
        DATABASE_URL: 'postgres://must-not-reach-sqz',
        CUSTOM_PRIVATE_VALUE: 'must-not-reach-sqz'
      },
      sqzRunner: async (options) => {
        runnerEnv = options.env;
        return { ok: true, stdout: 'compact\n' };
      }
    });

    assert.equal(runnerEnv.Path, 'C:\\safe-bin');
    assert.equal(runnerEnv.SystemRoot, 'C:\\Windows');
    assert.equal(runnerEnv.TEMP, 'C:\\safe-temp');
    assert.equal(runnerEnv.LANG, 'en_US.UTF-8');
    assert.equal(runnerEnv.AWS_ACCESS_KEY_ID, undefined);
    assert.equal(runnerEnv.OPENAI_KEY, undefined);
    assert.equal(runnerEnv.DATABASE_URL, undefined);
    assert.equal(runnerEnv.CUSTOM_PRIVATE_VALUE, undefined);
    assert.match(runnerEnv.HOME, /context-dedup.+sqz$/);
    assert.equal(runnerEnv.USERPROFILE, runnerEnv.HOME);
    assert.equal(runnerEnv.SQZ_HOME, runnerEnv.HOME);
    assert.equal(runnerEnv.XDG_CACHE_HOME, path.join(runnerEnv.HOME, 'cache'));
  });

  it('fails open if SQZ returns a state-dependent reference or delta', async () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    minBytes: 64
`);
    const content = body('sqz-stateful');
    for (const [index, stdout] of ['§ref:12345678§\n', '§delta:12345678§\npatch'].entries()) {
      const result = await recordRead({
        filePath: 'src/session.ts',
        content,
        rootDir,
        policy,
        sessionId: `sqz-stateful-${index}`,
        sqzRunner: async () => ({ ok: true, stdout })
      });

      assert.equal(result.decision, 'full');
      assert.equal(result.content, content);
      assert.ok(result.warnings.some((warning) => warning.code === 'context-dedup-sqz-stateful-output'));
    }
  });

  it('fails open when SQZ is unavailable and never exposes provider stderr', async () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    minBytes: 64
`);
    const content = body('sqz-failure');
    await writeProjectFile('src/session.ts', content);

    const result = await recordRead({
      filePath: 'src/session.ts',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-failure',
      sqzRunner: async () => ({
        ok: false,
        code: 'spawn-error',
        stderr: 'OPENAI_API_KEY=must-not-leak C:\\private\\sqz.exe'
      })
    });

    assert.equal(result.decision, 'full');
    assert.equal(result.content, content);
    assert.equal(result.savedBytes, 0);
    assert.ok(result.warnings.some((warning) => warning.code === 'context-dedup-sqz-unavailable'));
    assert.doesNotMatch(JSON.stringify(result), /must-not-leak|C:\\\\private/);
  });

  it('bypasses SQZ for protected, forced and non-beneficial reads', async () => {
    const policy = resolveContextDedupPolicy(`aifhub:
  contextDedup:
    mode: sqz
    minBytes: 64
`);
    const content = body('sqz-bypass');
    let calls = 0;
    const sqzRunner = async () => {
      calls += 1;
      return { ok: true, stdout: `${content}larger` };
    };

    const protectedRead = await recordRead({
      filePath: 'openspec/specs/auth/spec.md',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-bypass',
      sqzRunner
    });
    const forcedRead = await recordRead({
      filePath: 'src/session.ts',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-forced',
      force: true,
      sqzRunner
    });
    const unprofitable = await recordRead({
      filePath: 'src/session.ts',
      content,
      rootDir,
      policy,
      sessionId: 'sqz-bypass',
      sqzRunner
    });

    assert.equal(protectedRead.decision, 'protected');
    assert.equal(forcedRead.decision, 'full');
    assert.equal(unprofitable.decision, 'full');
    assert.equal(unprofitable.content, content);
    assert.equal(unprofitable.savedBytes, 0);
    assert.equal(calls, 1);
  });

  it('evicts the oldest entries beyond maxEntries', async () => {
    const policy = { ...(await enabledPolicy()), maxEntries: 2 };

    for (const name of ['a', 'b', 'c']) {
      await recordRead({ filePath: `src/${name}.ts`, content: body(name), rootDir, policy, sessionId: 's1' });
    }

    const { ledger } = await loadLedger({ rootDir, sessionId: 's1' });
    assert.deepEqual(Object.keys(ledger.entries).sort(), ['src/b.ts', 'src/c.ts']);
  });

  it('uses the path as a deterministic tie-breaker for equally old entries', async () => {
    const policy = { ...(await enabledPolicy()), maxEntries: 2 };
    const ledger = createLedger('s1');
    const tiedAt = '2026-01-01T00:00:00.000Z';

    for (const name of ['z', 'a']) {
      const content = body(name);
      ledger.entries[`src/${name}.ts`] = {
        digest: hashContent(content),
        bytes: Buffer.byteLength(content, 'utf8'),
        firstSeenAt: tiedAt,
        lastSeenAt: tiedAt,
        readCount: 1,
        revisions: 1
      };
    }
    await saveLedger(ledger, { rootDir, policy });

    await recordRead({ filePath: 'src/c.ts', content: body('c'), rootDir, policy, sessionId: 's1' });

    const { ledger: reloaded } = await loadLedger({ rootDir, policy, sessionId: 's1' });
    assert.deepEqual(Object.keys(reloaded.entries).sort(), ['src/c.ts', 'src/z.ts']);
  });

  it('rejects paths that escape the project root', async () => {
    const policy = await enabledPolicy();

    for (const filePath of ['../outside.txt', '../../etc/passwd', path.join(os.tmpdir(), 'outside.txt')]) {
      await assert.rejects(
        recordRead({ filePath, content: body('escape'), rootDir, policy, sessionId: 's1' }),
        /must stay inside the project root/
      );
    }
  });

  it('keeps serving content when maxEntries leaves no room for the current read', async () => {
    const policy = { ...(await enabledPolicy()), maxEntries: 0 };
    const content = body('no-room');

    const result = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });

    assert.equal(result.decision, 'full');
    assert.equal(result.content, content);

    const repeated = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    assert.equal(repeated.decision, 'full');
    const { ledger } = await loadLedger({ rootDir, policy, sessionId: 's1' });
    assert.deepEqual(Object.keys(ledger.entries), []);
  });

  it('resets an unreadable ledger with a warning instead of throwing', async () => {
    const policy = await enabledPolicy();
    const ledgerPath = resolveLedgerPath('s1', { rootDir });
    await mkdir(path.dirname(ledgerPath), { recursive: true });
    await writeFile(ledgerPath, 'not json', 'utf8');

    const result = await recordRead({ filePath: 'src/session.ts', content: body('reset'), rootDir, policy, sessionId: 's1' });

    assert.equal(result.decision, 'full');
    assert.equal(result.warnings[0].code, 'context-dedup-ledger-unreadable');
  });

  it('resets an incompatible ledger with null totals instead of crashing', async () => {
    const policy = await enabledPolicy();
    const ledgerPath = resolveLedgerPath('s1', { rootDir, policy });
    await mkdir(path.dirname(ledgerPath), { recursive: true });
    await writeFile(
      ledgerPath,
      JSON.stringify({ schemaVersion: CONTEXT_DEDUP_SCHEMA_VERSION, sessionId: 's1', entries: {}, totals: null }),
      'utf8'
    );

    const result = await recordRead({ filePath: 'src/session.ts', content: body('reset-null'), rootDir, policy, sessionId: 's1' });
    assert.equal(result.decision, 'full');
    assert.ok(result.warnings.some((warning) => warning.code === 'context-dedup-ledger-unreadable'));
  });
});

describe('session summary and purge', () => {
  it('summarizes saved bytes and estimated tokens', async () => {
    const policy = await enabledPolicy();
    const content = body('summary');

    await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });
    const repeated = await recordRead({ replayAvailable: true, filePath: 'src/session.ts', content, rootDir, policy, sessionId: 's1' });

    const summary = await summarizeSession({ rootDir, sessionId: 's1' });
    const bytes = Buffer.byteLength(content, 'utf8');
    const replayBytes = Buffer.byteLength(repeated.replay.text, 'utf8');
    const savedBytes = bytes - replayBytes;

    assert.equal(summary.reads, 2);
    assert.equal(summary.dedupHits, 1);
    assert.equal(summary.observedBytes, bytes * 2);
    assert.equal(summary.servedBytes, bytes + replayBytes);
    assert.equal(summary.savedBytes, savedBytes);
    assert.equal(summary.estimatedSavedTokens, Math.ceil(savedBytes / 4));
    assert.equal(summary.savedPercent, Number(((savedBytes / (bytes * 2)) * 100).toFixed(2)));
  });

  it('uses total input bytes for saved percent after changed revisions', async () => {
    const policy = await enabledPolicy();
    const first = body('summary-v1');
    const changed = body('summary-v2');

    await recordRead({ filePath: 'src/session.ts', content: first, rootDir, policy, sessionId: 's1' });
    const repeated = await recordRead({ replayAvailable: true, filePath: 'src/session.ts', content: first, rootDir, policy, sessionId: 's1' });
    await recordRead({ filePath: 'src/session.ts', content: changed, rootDir, policy, sessionId: 's1' });

    const summary = await summarizeSession({ rootDir, policy, sessionId: 's1' });
    const totalInputBytes = Buffer.byteLength(first, 'utf8') * 2 + Buffer.byteLength(changed, 'utf8');
    const savedBytes = Buffer.byteLength(first, 'utf8') - Buffer.byteLength(repeated.replay.text, 'utf8');
    assert.equal(summary.savedPercent, Number(((savedBytes / totalInputBytes) * 100).toFixed(2)));
  });

  it('emits content-free opt-in fix metrics for profitable and rejected replays', async () => {
    const policy = await enabledPolicy();
    const logs = [];
    const logger = (message) => logs.push(message);
    const large = body('private-content-marker');
    const tiny = 'tiny';

    await recordRead({
      filePath: 'src/large.ts',
      content: large,
      rootDir,
      policy,
      sessionId: 'debug',
      logFix: true,
      logger
    });
    await recordRead({
      replayAvailable: true,
      filePath: 'src/large.ts',
      content: large,
      rootDir,
      policy,
      sessionId: 'debug',
      logFix: true,
      logger
    });
    const zeroThresholdPolicy = { ...policy, minBytes: 0 };
    await recordRead({
      filePath: 'src/tiny.ts',
      content: tiny,
      rootDir,
      policy: zeroThresholdPolicy,
      sessionId: 'debug',
      logFix: true,
      logger
    });
    await recordRead({
      replayAvailable: true,
      filePath: 'src/tiny.ts',
      content: tiny,
      rootDir,
      policy: zeroThresholdPolicy,
      sessionId: 'debug',
      logFix: true,
      logger
    });

    const profitable = logs.find((line) => line.includes('read-deduplicated'));
    const rejected = logs.find((line) => line.includes('replay-not-beneficial'));
    assert.match(profitable, /"inputBytes":\d+,"outputBytes":\d+,"savedBytes":\d+/);
    assert.match(rejected, /"candidateReplayBytes":\d+,"savedBytes":0/);
    assert.doesNotMatch(logs.join('\n'), /private-content-marker/);
  });

  it('purges one session and every session', async () => {
    const policy = await enabledPolicy();
    await recordRead({ filePath: 'src/session.ts', content: body('purge'), rootDir, policy, sessionId: 's1' });
    await recordRead({ filePath: 'src/session.ts', content: body('purge'), rootDir, policy, sessionId: 's2' });

    await purgeSession({ rootDir, sessionId: 's1' });
    await assert.rejects(stat(path.dirname(resolveLedgerPath('s1', { rootDir }))));
    await stat(path.dirname(resolveLedgerPath('s2', { rootDir })));

    await purgeSession({ rootDir, all: true });
    await assert.rejects(stat(path.join(rootDir, '.ai-factory', 'state', 'context-dedup')));
  });

  it('retries transient directory removal failures before reporting purge success', async () => {
    const policy = await enabledPolicy();
    await recordRead({
      filePath: 'src/session.ts',
      content: body('purge-transient-enotempty'),
      rootDir,
      policy,
      sessionId: 'retry'
    });
    let removeAttempts = 0;
    const logs = [];
    const removeFn = async (target, removeOptions) => {
      removeAttempts += 1;
      if (removeAttempts < 3) {
        const error = new Error('synthetic transient directory removal failure');
        error.code = 'ENOTEMPTY';
        throw error;
      }
      return rm(target, removeOptions);
    };

    const result = await purgeSession({
      rootDir,
      policy,
      sessionId: 'retry',
      removeFn,
      logFix: true,
      logger: (message) => logs.push(message)
    });

    assert.equal(removeAttempts, 3);
    assert.equal(result.all, false);
    assert.match(logs.join('\n'), /\[FIX\] purge-retry/);
    assert.match(logs.join('\n'), /\[FIX\] purge-success/);
    await assert.rejects(stat(path.dirname(resolveLedgerPath('retry', { rootDir, policy }))));
  });

  it('does not retry non-transient directory removal failures', async () => {
    const policy = await enabledPolicy();
    await recordRead({
      filePath: 'src/session.ts',
      content: body('purge-non-transient'),
      rootDir,
      policy,
      sessionId: 'fail-fast'
    });
    let removeAttempts = 0;
    const logs = [];
    const removeFn = async () => {
      removeAttempts += 1;
      const error = new Error('synthetic non-transient directory removal failure');
      error.code = 'EACCES';
      throw error;
    };

    await assert.rejects(
      purgeSession({
        rootDir,
        policy,
        sessionId: 'fail-fast',
        removeFn,
        logFix: true,
        logger: (message) => logs.push(message)
      }),
      (error) => error?.code === 'EACCES'
    );

    assert.equal(removeAttempts, 1);
    assert.match(logs.join('\n'), /\[FIX\] purge-error/);
  });

  it('waits for an in-flight ledger transaction before purging the session', async () => {
    const policy = await enabledPolicy();
    let releaseSave;
    let notifySaveStarted;
    const saveStarted = new Promise((resolve) => {
      notifySaveStarted = resolve;
    });
    const saveBarrier = new Promise((resolve) => {
      releaseSave = resolve;
    });
    const saveLedgerFn = async (ledger, options) => {
      notifySaveStarted();
      await saveBarrier;
      return saveLedger(ledger, options);
    };

    const readPromise = recordRead({
      filePath: 'src/session.ts',
      content: body('purge-race'),
      rootDir,
      policy,
      sessionId: 'race',
      saveLedgerFn
    });
    await saveStarted;

    let purgeSettled = false;
    const purgePromise = purgeSession({ rootDir, policy, sessionId: 'race' }).then((result) => {
      purgeSettled = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(purgeSettled, false);

    releaseSave();
    await readPromise;
    await purgePromise;
    await assert.rejects(stat(resolveLedgerPath('race', { rootDir, policy })));
  });

  it('waits for in-flight session locks before purging all dedup state', async () => {
    const policy = await enabledPolicy();
    let releaseSave;
    let notifySaveStarted;
    const saveStarted = new Promise((resolve) => {
      notifySaveStarted = resolve;
    });
    const saveBarrier = new Promise((resolve) => {
      releaseSave = resolve;
    });
    const readPromise = recordRead({
      filePath: 'src/session.ts',
      content: body('purge-all-race'),
      rootDir,
      policy,
      sessionId: 'race-all',
      saveLedgerFn: async (ledger, options) => {
        notifySaveStarted();
        await saveBarrier;
        return saveLedger(ledger, options);
      }
    });
    await saveStarted;

    let purgeSettled = false;
    const purgePromise = purgeSession({ rootDir, policy, all: true }).then((result) => {
      purgeSettled = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(purgeSettled, false);

    releaseSave();
    await readPromise;
    await purgePromise;
    await assert.rejects(stat(path.join(rootDir, '.ai-factory', 'state', 'context-dedup')));
  });

  it('keeps traversal session ids inside the dedup state directory', async () => {
    const policy = await enabledPolicy();
    const stateDir = path.join(rootDir, '.ai-factory', 'state');
    await writeProjectFile(path.join('.ai-factory', 'state', 'current.yaml'), 'change: demo\n');

    for (const sessionId of ['..', '.', '../../escape']) {
      const result = await recordRead({ filePath: 'src/session.ts', content: body('traversal'), rootDir, policy, sessionId });
      assert.equal(result.decision, 'full');

      await purgeSession({ rootDir, sessionId });
      await stat(path.join(stateDir, 'current.yaml'));
    }

    await assert.rejects(stat(path.join(stateDir, 'ledger.json')));
  });

  it('keeps unsafe session ids collision-resistant and uses a process-local fallback', async () => {
    await writeProjectFile(path.join('.ai-factory', 'state', 'current.yaml'), 'change: persistent-change\n');

    const slash = resolveLedgerPath('team/a', { rootDir });
    const dash = resolveLedgerPath('team-a', { rootDir });
    const dots = resolveLedgerPath('..', { rootDir });
    const empty = resolveLedgerPath('', { rootDir });
    assert.notEqual(slash, dash);
    assert.notEqual(dots, empty);

    const first = await resolveSessionId({ rootDir, env: {} });
    const second = await resolveSessionId({ rootDir, env: {} });
    assert.equal(first, second);
    assert.match(first, /^process-/);
    assert.notEqual(first, 'persistent-change');
    assert.notEqual(first, 'default');
  });

  it('serves full content when the ledger persistence seam fails on every platform', async () => {
    const policy = await enabledPolicy();
    const content = body('unwritable');
    const saveLedgerFn = async () => {
      throw new Error('synthetic persistence failure');
    };
    const result = await recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 'ro', saveLedgerFn });

    assert.equal(result.decision, 'full');
    assert.equal(result.content, content);
    assert.ok(result.warnings.some((warning) => warning.code === 'context-dedup-ledger-unwritable'));
  });

  it('serializes concurrent updates without losing read totals', async () => {
    const policy = await enabledPolicy();
    const content = body('concurrent');
    const concurrentReads = 200;

    const results = await Promise.all(
      Array.from({ length: concurrentReads }, () =>
        recordRead({ filePath: 'src/session.ts', content, rootDir, policy, sessionId: 'parallel' }))
    );
    const summary = await summarizeSession({ rootDir, policy, sessionId: 'parallel' });

    assert.deepEqual({
      reads: summary.reads,
      dedupHits: summary.dedupHits,
      fullReads: results.filter((result) => result.decision === 'full').length,
      deduplicatedReads: results.filter((result) => result.decision === 'deduplicated').length,
      unwritableWarnings: results.filter((result) =>
        result.warnings.some((warning) => warning.code === 'context-dedup-ledger-unwritable')).length
    }, {
      reads: concurrentReads,
      dedupHits: 0,
      fullReads: concurrentReads,
      deduplicatedReads: 0,
      unwritableWarnings: 0
    });
  });

  it('writes a schema-versioned ledger', async () => {
    const policy = await enabledPolicy();
    await recordRead({ filePath: 'src/session.ts', content: body('ledger'), rootDir, policy, sessionId: 's1' });

    const ledger = JSON.parse(await readFile(resolveLedgerPath('s1', { rootDir }), 'utf8'));

    assert.equal(ledger.schemaVersion, CONTEXT_DEDUP_SCHEMA_VERSION);
    assert.equal(ledger.sessionId, 's1');
    assert.equal(ledger.entries['src/session.ts'].readCount, 1);
  });
});

describe('cli', () => {
  it('returns full text on an unconfirmed CLI repeat and JSON summaries on demand', async () => {
    await enabledPolicy();
    const content = body('cli');
    await writeProjectFile('src/session.ts', content);
    const baseArgs = ['--root', rootDir, '--session', 'cli'];

    const first = collect();
    assert.equal(await main(['check', '--file', 'src/session.ts', ...baseArgs, '--json'], { stdout: first, stderr: collect() }), 0);
    assert.equal(JSON.parse(first.text()).decision, 'full');

    const second = collect();
    assert.equal(await main(['check', '--file', 'src/session.ts', ...baseArgs], { stdout: second, stderr: collect() }), 0);
    assert.equal(second.text().trimEnd(), content.trimEnd());

    const status = collect();
    assert.equal(await main(['status', ...baseArgs, '--json'], { stdout: status, stderr: collect() }), 0);
    assert.equal(JSON.parse(status.text()).dedupHits, 0);

    const purge = collect();
    assert.equal(await main(['purge', ...baseArgs, '--json'], { stdout: purge, stderr: collect() }), 0);
    assert.equal(JSON.parse(purge.text()).sessionId, 'cli');
  });

  it('fails with usage guidance when check has no file', async () => {
    const stderr = collect();
    assert.equal(await main(['check', '--root', rootDir], { stdout: collect(), stderr }), 1);
    assert.match(stderr.text(), /--file/);
  });
});

function containsOrderedFactLines(content, facts) {
  const lines = content.split(/\r?\n/);
  let nextLine = 0;
  for (const fact of facts) {
    const found = lines.indexOf(fact, nextLine);
    if (found === -1) return false;
    nextLine = found + 1;
  }
  return true;
}

describe('issue 186 content fidelity', () => {
  it('delivers the exact bytes and ordered facts of each revision read from disk', async () => {
    const fixtureUrl = new URL('../docs/memory-tools-research/context-dedup-ai-tester/issue-186/fixtures/fidelity.json', import.meta.url);
    const cases = JSON.parse(await readFile(fixtureUrl, 'utf8'));
    assert.deepEqual(cases.map(item => path.extname(item.path)).sort(),
      ['.diff', '.go', '.json', '.log', '.md', '.php', '.sql', '.stderr', '.stdout', '.ts', '.yaml']);
    const policy = { ...await enabledPolicy(), minBytes: 1 };
    for (const { path: filePath, revisions } of cases) {
      assert.ok(revisions.length > 0, filePath);
      let previous;
      for (const { text, facts } of revisions) {
        await writeProjectFile(filePath, text);
        const result = await recordRead({ filePath, rootDir, policy, sessionId: 'fidelity' });
        assert.equal(result.decision, previous ? 'changed' : 'full', filePath);
        assert.equal(result.content, text, filePath);
        assert.ok(facts.length > 0 && containsOrderedFactLines(result.content, facts), filePath);
        if (previous) {
          assert.equal(containsOrderedFactLines(previous.content, facts), false, filePath);
          assert.equal(containsOrderedFactLines(result.content, previous.facts), false, filePath);
        }
        previous = { content: result.content, facts };
      }
    }
  });
});

describe('issue 186 production read boundary', () => {
  it('observes the command, outcome and delivered text at each cold read', async () => {
    // Running Node as the configured executable makes "compress" the script
    // and "--no-cache" its argument on both Windows and Linux.
    await writeProjectFile('compress', [
      "const fs = require('node:fs');",
      "const input = fs.readFileSync(0, 'utf8');",
      "fs.appendFileSync('calls.jsonl', JSON.stringify({ args: process.argv.slice(2), bytes: Buffer.byteLength(input) }) + '\\n');",
      "switch (fs.readFileSync('behavior', 'utf8')) {",
      "  case 'compact': process.stdout.write(input.slice(input.indexOf('\\n') + 1)); break;",
      "  case 'expand': process.stdout.write(input + 'extra'); break;",
      "  case 'fail': process.stdout.write('partial'); process.exitCode = 9; break;",
      "  default: process.exitCode = 2;",
      "}"
    ].join('\n'));
    await writeProjectFile('calls.jsonl', '');
    const corpus = JSON.parse(await readFile(new URL(
      '../docs/memory-tools-research/context-dedup-ai-tester/issue-186/fixtures/fidelity.json', import.meta.url
    ), 'utf8'));
    const { text, facts } = corpus.find(item => item.path === 'reports/check.stderr').revisions[0];
    const original = 'Synthetic test runner banner\n' + text;
    const filePath = 'reports/check.stderr';
    await writeProjectFile(filePath, original);

    for (const [mode, behavior, decision] of [
      ['off', 'compact', 'disabled'],
      ['aifhub', 'compact', 'full'],
      ['sqz', 'compact', 'compressed'],
      ['sqz', 'expand', 'full'],
      ['sqz', 'fail', 'full']
    ]) {
      await writeProjectFile('behavior', behavior);
      await writeProjectFile('calls.jsonl', '');
      const policy = resolveContextDedupPolicy('aifhub:\n  contextDedup:\n    mode: ' + mode + '\n    minBytes: 1\n');
      policy.sqz.command = process.execPath;
      const result = await recordRead({ rootDir, policy, filePath, sessionId: mode + '-' + behavior });
      const calls = (await readFile(path.join(rootDir, 'calls.jsonl'), 'utf8')).trim();
      const expected = decision === 'compressed' ? text : original;
      assert.deepEqual(calls ? calls.split('\n').map(line => JSON.parse(line)) : [],
        mode === 'sqz' ? [{ args: ['--no-cache'], bytes: Buffer.byteLength(original) }] : []);
      assert.equal(result.decision, decision);
      assert.equal(result.content, expected);
      assert.ok(containsOrderedFactLines(result.content, facts));
      assert.equal(result.savedBytes, Buffer.byteLength(original) - Buffer.byteLength(expected));
      if (mode === 'sqz') {
        assert.equal(result.providerOutcome, decision);
        assert.equal(result.outputBytes, Buffer.byteLength(expected));
        assert.deepEqual(result.warnings.map(item => item.code), behavior === 'fail' ? ['context-dedup-sqz-unavailable'] : []);
      }
    }
  });

  it('checks delivered facts against the pinned Windows SQZ 1.3.0 executable', {
    skip: process.platform !== 'win32' || !process.env.AIFHUB_TEST_SQZ_WINDOWS_EXE
      ? 'Requires the pinned Windows executable via AIFHUB_TEST_SQZ_WINDOWS_EXE' : false
  }, async () => {
    const base = new URL('../docs/memory-tools-research/context-dedup-ai-tester/', import.meta.url);
    const { sqz: pin } = JSON.parse(await readFile(new URL('matrix-catalog.json', base), 'utf8'));
    const binary = path.resolve(process.env.AIFHUB_TEST_SQZ_WINDOWS_EXE);
    const { createHash } = await import('node:crypto');
    assert.equal(pin.version, '1.3.0');
    assert.equal(createHash('sha256').update(await readFile(binary)).digest('hex'), pin.officialBinarySha256.toLowerCase());

    const cases = JSON.parse(await readFile(new URL('issue-186/fixtures/fidelity.json', base), 'utf8'));
    const policy = resolveContextDedupPolicy('aifhub:\n  contextDedup:\n    mode: sqz\n    minBytes: 1\n');
    policy.sqz.command = binary;
    let compressed = 0;
    for (const { path: filePath, revisions } of cases) {
      for (const { text, facts } of revisions) {
        await writeProjectFile(filePath, text);
        const calls = [];
        const result = await recordRead({
          rootDir, filePath, policy, sessionId: hashContent(text),
          sqzRunner: async options => {
            const reply = await runSqzCompression(options);
            calls.push(reply);
            return reply;
          }
        });
        assert.equal(calls.length, 1, filePath);
        const [reply] = calls;
        assert.equal(reply.code, 'ok', filePath);
        assert.deepEqual(result.warnings, [], filePath);
        if (result.decision === 'compressed') {
          compressed++;
          assert.equal(result.content, reply.stdout, filePath);
          assert.ok(Buffer.byteLength(result.content) < Buffer.byteLength(text), filePath);
          if (filePath.endsWith('.json')) {
            // The pinned CLI may prefix a compact JSON object with "TOON:".
            const expected = JSON.parse('{\n' + facts.join('\n') + '\n}');
            assert.deepEqual(JSON.parse(result.content.replace(/^TOON:/, '')), expected, filePath);
          } else {
            assert.ok(containsOrderedFactLines(result.content, facts), filePath);
          }
        } else {
          assert.equal(result.decision, 'full', filePath);
          assert.equal(result.content, text, filePath);
        }
        assert.equal(result.savedBytes, Buffer.byteLength(text) - Buffer.byteLength(result.content));
      }
    }
    assert.ok(compressed > 0, 'the pinned binary must exercise an actual compressed delivery');
  });
});

describe('delivery after a context transition', () => {
  for (const mode of ['aifhub', 'sqz']) {
    it(mode + ' serves original text for a legacy ledger entry without delivery evidence', async () => {
      const policy = resolveContextDedupPolicy({ mode, minBytes: 1 });
      const content = body('legacy source fact');
      const opts = { rootDir, policy, sessionId: 'legacy', filePath: 'notes.txt', content,
        sqzRunner: async () => ({ ok: true, stdout: content }) };
      await recordRead(opts);
      const ledger = (await loadLedger(opts)).ledger;
      const entry = ledger.entries['notes.txt'];
      ledger.entries['notes.txt'] = Object.fromEntries(
        ['digest', 'bytes', 'readCount', 'revisions', 'firstSeenAt', 'lastSeenAt'].map(key => [key, entry[key]])
      );
      await saveLedger(ledger, opts);
      assert.equal((await recordRead(opts)).content, content);
    });
  }

  it('returns current facts to a restarted reader reusing the session id', async () => {
    const policy = await enabledPolicy();
    const content = body('restart fact');
    const filePath = 'notes.txt';
    await writeProjectFile(filePath, content);
    await recordRead({ rootDir, policy, sessionId: 'resumed', filePath });
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const program = [
      'import {recordRead} from ' + JSON.stringify(new URL('./context-dedup.mjs', import.meta.url).href) + ';',
      'const r = await recordRead({rootDir:process.argv[1],sessionId:"resumed",filePath:"notes.txt"});',
      'process.stdout.write(r.content ?? r.replay.text);'
    ].join('\n');
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program, rootDir]);
    assert.equal(stdout, content);
  });

  it('serves a fresh SQZ session with a prefilled test cache and skips the process on a confirmed repeat', async () => {
    const policy = resolveContextDedupPolicy({ mode: 'sqz', minBytes: 1, sqz: { command: process.execPath } });
    const sessionId = 'fresh', filePath = 'notes.txt';
    const cache = path.join(path.dirname(resolveLedgerPath(sessionId, { rootDir, policy })), 'sqz', 'cached.txt');
    await mkdir(path.dirname(cache), { recursive: true });
    await writeFile(cache, 'prior test value');
    assert.equal(await readFile(cache, 'utf8'), 'prior test value');
    await writeProjectFile('compress', [
      "const fs = require('node:fs'), path = require('node:path');",
      "const cached = fs.readFileSync(path.join(process.env.SQZ_HOME,'cached.txt'),'utf8');",
      "fs.appendFileSync('calls.txt','called\\n');",
      "process.stdout.write(process.argv.includes('--no-cache') ? fs.readFileSync(0) : cached);"
    ].join('\n'));
    const content = body('current test value');
    await writeProjectFile(filePath, content);
    const opts = { rootDir, policy, filePath, sessionId };
    assert.equal((await recordRead(opts)).content, content);
    assert.equal((await recordRead({ ...opts, replayAvailable: true })).decision, 'deduplicated');
    assert.equal((await recordRead({ ...opts, force: true })).content, content);
    assert.equal(await readFile(path.join(rootDir, 'calls.txt'), 'utf8'), 'called\n');
  });
});
