/**
 * Verify OpenSpec done-readiness blocks on missing or stale QA evidence.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { LocalProviderServer } from './local-provider.mjs';
import {
  LAUNCHER,
  MAX_COMMAND_OUTPUT,
  REPO,
  SmokeError,
  assertCond,
  fingerprint,
  freePort,
  httpJson,
  isolatedEnv,
  jsonFile,
  log,
  run,
  runWithIsolatedCleanup,
  sanitizedError,
  sleep,
  spawnInJob,
  stageFactoryAndArchive,
  toPosixRel,
  whichExe,
  withProcessJob
} from './smoke.mjs';

const FIXTURE_CHANGE_DIR = path.join(REPO, 'test', 'fixtures', 'openspec-valid-change');
const CHANGE_ID = 'fixture-change';
const VERIFY_CHECK_ID = 'verify-check';
const RULES_CHECK_ID = 'rules-check';

async function runAllowFail(step, argv, cwd, env, timeoutSeconds = 45) {
  const outFile = path.join(env.TMP, `aif-af-${randomBytes(8).toString('hex')}.out`);
  const errFile = path.join(env.TMP, `aif-af-${randomBytes(8).toString('hex')}.err`);
  const outFd = fs.openSync(outFile, 'w+');
  const errFd = fs.openSync(errFile, 'w+');
  let exitCode = null;
  let spawnError = null;
  try {
    await withProcessJob(async (assign) => {
      const child = spawn(String(argv[0]), argv.slice(1).map(String), {
        cwd,
        env,
        stdio: ['ignore', outFd, errFd],
        windowsHide: true
      });
      let exited = false;
      child.once('error', (err) => {
        spawnError = err;
        exited = true;
      });
      child.once('exit', (code, signal) => {
        exitCode = code ?? (signal ? 1 : 0);
        exited = true;
      });
      await assign(child);
      const deadline = Date.now() + timeoutSeconds * 1000;
      while (!exited) {
        if (Date.now() >= deadline) throw new SmokeError(`${step} timed out`);
        await sleep(Math.min(50, Math.max(1, deadline - Date.now())));
      }
      if (spawnError) throw spawnError;
    });
    const readFd = (fd) => {
      const size = fs.fstatSync(fd).size;
      assertCond(size <= MAX_COMMAND_OUTPUT, `${step} output exceeded cap`);
      const buf = Buffer.alloc(size);
      if (size > 0) fs.readSync(fd, buf, 0, size, 0);
      return buf.toString('utf8');
    };
    return { rc: exitCode, stdout: readFd(outFd), stderr: readFd(errFd) };
  } finally {
    try { fs.closeSync(outFd); } catch { /* ignore */ }
    try { fs.closeSync(errFd); } catch { /* ignore */ }
    try { fs.unlinkSync(outFile); } catch { /* ignore */ }
    try { fs.unlinkSync(errFile); } catch { /* ignore */ }
  }
}

function installOpenspecShim(tools, nodeExe) {
  const openspecCmd = whichExe('openspec.cmd') || whichExe('openspec');
  assertCond(Boolean(openspecCmd), 'missing openspec CLI in environment');
  const jsPath = path.join(path.dirname(openspecCmd), 'node_modules', '@fission-ai', 'openspec', 'bin', 'openspec.js');
  assertCond(fs.existsSync(jsPath) && fs.statSync(jsPath).isFile(), 'missing @fission-ai/openspec entrypoint script');
  const shimDir = path.join(tools, 'openspec-bin');
  fs.mkdirSync(shimDir, { recursive: true });
  fs.writeFileSync(path.join(shimDir, 'openspec.cmd'), `@ECHO off\r\n"${nodeExe}" "${jsPath}" %*\r\n`, 'utf8');
  return shimDir;
}

function treeDigest(rootDir) {
  if (!fs.existsSync(rootDir)) return { exists: false, files: {} };
  const files = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files[toPosixRel(rootDir, full)] = fingerprint(full);
    }
  };
  walk(rootDir);
  return { exists: true, files };
}

async function commitAll(project, gitExe, env, message) {
  await run('git add', [gitExe, 'add', '-A'], project, env);
  await run(
    'git commit',
    [gitExe, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', message],
    project,
    env
  );
}

async function setupProject(caseRoot, nodeExe, gitExe, launcher, sourceDir, tools, openspecDir, extraPathDir = null) {
  const project = path.join(caseRoot, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = isolatedEnv(path.join(caseRoot, 'profile'), nodeExe, gitExe, tools, extraPathDir || openspecDir);
  if (extraPathDir && extraPathDir !== openspecDir) {
    env.PATH = `${openspecDir}${path.delimiter}${env.PATH}`;
  }
  await run('git init', [gitExe, 'init', '--quiet', '--template='], project, env);
  await run('ai-factory init', [nodeExe, launcher, 'init', '--agents', 'opencode', '--no-symlinks', '--config'], project, env);
  await run('ai-factory extension add', [nodeExe, launcher, 'extension', 'add', sourceDir], project, env);
  fs.cpSync(path.join(FIXTURE_CHANGE_DIR, 'openspec'), path.join(project, 'openspec'), { recursive: true, force: true });
  fs.copyFileSync(path.join(FIXTURE_CHANGE_DIR, '.ai-factory', 'config.yaml'), path.join(project, '.ai-factory', 'config.yaml'));
  fs.cpSync(path.join(FIXTURE_CHANGE_DIR, '.ai-factory', 'qa'), path.join(project, '.ai-factory', 'qa'), { recursive: true, force: true });
  fs.writeFileSync(path.join(project, 'toolchain.json'), `${JSON.stringify({ fixture: 'gates-v1' }, null, 2)}\n`, 'utf8');
  fs.writeFileSync(
    path.join(project, '.gitignore'),
    [
      '.ai-factory/qa/',
      '.ai-factory/state/',
      '.ai-factory/rules/generated/',
      '.ai-factory/extensions/',
      '.opencode/',
      'opencode.json',
      'qa-config.json',
      'exec-agent.json',
      'verify-input.md',
      'rules-input.md',
      ''
    ].join('\n'),
    'utf8'
  );
  const rulesPath = path.join(project, '.ai-factory', 'RULES.md');
  if (!fs.existsSync(rulesPath)) {
    fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
    fs.writeFileSync(rulesPath, '# Fixture Rules\n', 'utf8');
  }
  await run('aifhub-mode sync', [nodeExe, launcher, 'aifhub-mode', 'sync', '--change', CHANGE_ID, '--json'], project, env);
  await commitAll(project, gitExe, env, 'fixture baseline');
  return { project, env };
}

function writeQaFiles(project) {
  const qaCfg = {
    stage: 'done',
    scope: [`openspec/changes/${CHANGE_ID}`, 'toolchain.json'],
    policyInputs: [],
    moduleInputs: [],
    checks: [
      {
        id: VERIFY_CHECK_ID,
        gate: 'verify',
        profile: 'declared.v1',
        dependencies_complete: true,
        inputs: [`openspec/changes/${CHANGE_ID}`],
        command: { argv: ['node', '-e', 'process.exit(0)'], cwd: '.' },
        toolchain: [{ name: 'fixture', path: 'toolchain.json' }]
      },
      {
        id: RULES_CHECK_ID,
        gate: 'rules',
        profile: 'declared.v1',
        dependencies_complete: true,
        inputs: [`openspec/changes/${CHANGE_ID}`],
        command: { argv: ['node', '-e', 'process.exit(0)'], cwd: '.' },
        toolchain: [{ name: 'fixture', path: 'toolchain.json' }]
      }
    ]
  };
  fs.writeFileSync(path.join(project, 'qa-config.json'), `${JSON.stringify(qaCfg, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(project, 'exec-agent.json'), `${JSON.stringify({ kind: 'agent-authored' })}\n`, 'utf8');
  fs.copyFileSync(path.join(FIXTURE_CHANGE_DIR, '.ai-factory', 'qa', CHANGE_ID, 'verify.md'), path.join(project, 'verify-input.md'));
  fs.copyFileSync(path.join(FIXTURE_CHANGE_DIR, '.ai-factory', 'qa', CHANGE_ID, 'rules.md'), path.join(project, 'rules-input.md'));
}

async function callJson(step, argv, cwd, env, expectRc = null) {
  const { rc, stdout, stderr } = await runAllowFail(step, argv, cwd, env);
  if (expectRc !== null) {
    assertCond(rc === expectRc, `${step}: expected exit ${expectRc}, got ${rc}`);
  }
  let payload;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new SmokeError(`${step}: invalid JSON output (rc=${rc}, stderr_len=${stderr.length})`);
  }
  return { rc, payload };
}

function verifyChangeIntact(project) {
  const changeDir = path.join(project, 'openspec', 'changes', CHANGE_ID);
  const archiveDir = path.join(project, 'openspec', 'changes', 'archive');
  assertCond(fs.existsSync(changeDir) && fs.statSync(changeDir).isDirectory(), 'active change directory disappeared');
  assertCond(!fs.existsSync(archiveDir) || fs.readdirSync(archiveDir).length === 0, 'archive was unexpectedly created');
  return [true, true];
}

function latestResultFingerprints(project, waveId) {
  const qaDir = path.join(project, '.ai-factory', 'qa', CHANGE_ID);
  const waveManifest = jsonFile(path.join(qaDir, 'waves', waveId, 'inputs.json'));
  const expected = waveManifest.payload.fingerprints;
  const results = [];
  const resultsDir = path.join(qaDir, 'results');
  if (fs.existsSync(resultsDir) && fs.statSync(resultsDir).isDirectory()) {
    for (const name of fs.readdirSync(resultsDir).filter((n) => n.endsWith('.json')).sort()) {
      const wrapper = jsonFile(path.join(resultsDir, name));
      const rec = wrapper.record;
      assertCond(rec && typeof rec === 'object' && !Array.isArray(rec), `invalid QA result wrapper in ${name}`);
      results.push(rec);
    }
  }
  const byCheck = {};
  for (const checkId of [VERIFY_CHECK_ID, RULES_CHECK_ID]) {
    const candidates = results.filter((rec) => rec.check_id === checkId);
    const tips = candidates.filter((rec) => !candidates.some((child) => child.supersedes === rec.id));
    assertCond(tips.length === 1, `expected single tip result for ${checkId}, got ${tips.length}`);
    const rec = tips[0];
    const recFp = rec.input_fingerprints[checkId];
    const waveFp = expected[checkId];
    byCheck[checkId] = {
      resultId: rec.id,
      resultFingerprint: recFp,
      waveFingerprint: waveFp,
      matchesCurrentWave: recFp === waveFp
    };
  }
  return byCheck;
}

async function runMissingCase(
  caseId, removeVerify, removeRules, expectVerify, expectRules,
  nodeExe, gitExe, launcher, sourceDir, scratch, tools, openspecDir
) {
  const { project, env } = await setupProject(path.join(scratch, caseId), nodeExe, gitExe, launcher, sourceDir, tools, openspecDir);
  const qaDir = path.join(project, '.ai-factory', 'qa', CHANGE_ID);
  if (removeVerify) fs.unlinkSync(path.join(qaDir, 'verify.md'));
  if (removeRules) fs.unlinkSync(path.join(qaDir, 'rules.md'));
  const { rc, payload } = await callJson(
    `done-readiness ${caseId}`,
    [nodeExe, launcher, 'aifhub-done-readiness', '--change', CHANGE_ID, '--json'],
    project, env, 1
  );
  const [activeOk, noArchive] = verifyChangeIntact(project);
  const checks = payload.checks || {};
  assertCond(payload.blocking === true, `${caseId}: expected blocking=true`);
  assertCond(checks.verify_gate === expectVerify, `${caseId}: verify_gate expected ${expectVerify}, got ${checks.verify_gate}`);
  assertCond(checks.rules_gate === expectRules, `${caseId}: rules_gate expected ${expectRules}, got ${checks.rules_gate}`);
  return {
    status: 'pass',
    exitCode: rc,
    blocking: payload.blocking,
    verifyGate: checks.verify_gate,
    rulesGate: checks.rules_gate,
    diagnosticCodes: [...new Set((payload.diagnostics || []).map((d) => d.code).filter(Boolean))].sort(),
    activeChangePreserved: activeOk,
    archiveAbsent: noArchive
  };
}

async function runStaleCase(
  caseId, refreshCheck, staleCheck, nodeExe, gitExe, launcher, sourceDir, scratch, tools, openspecDir
) {
  const { project, env } = await setupProject(path.join(scratch, caseId), nodeExe, gitExe, launcher, sourceDir, tools, openspecDir);
  writeQaFiles(project);

  const { payload: prep1 } = await callJson(
    `qa prepare w1 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'prepare', '--change', CHANGE_ID, '--config', 'qa-config.json', '--wave', 'w1', '--json'],
    project, env, 0
  );
  assertCond(prep1.ok === true, `${caseId}: w1 prepare failed`);
  await callJson(
    `qa record verify w1 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'record', '--change', CHANGE_ID,
      '--gate', 'verify', '--check', VERIFY_CHECK_ID, '--result', 'r-verify-1',
      '--from', 'verify-input.md', '--execution', 'exec-agent.json', '--json'],
    project, env, 0
  );
  await callJson(
    `qa record rules w1 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'record', '--change', CHANGE_ID,
      '--gate', 'rules', '--check', RULES_CHECK_ID, '--result', 'r-rules-1',
      '--from', 'rules-input.md', '--execution', 'exec-agent.json', '--json'],
    project, env, 0
  );
  const { payload: pub1 } = await callJson(
    `qa publish w1 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'publish', '--change', CHANGE_ID, '--expected-publication', 'none', '--json'],
    project, env, 0
  );
  const w1PubId = pub1.publication_id;
  assertCond(pub1.committed === true && pub1.accepted === true, `${caseId}: w1 publish failed`);

  const proposal = path.join(project, 'openspec', 'changes', CHANGE_ID, 'proposal.md');
  fs.writeFileSync(proposal, `${fs.readFileSync(proposal, 'utf8')}\nCanonical source revision update.\n`, 'utf8');
  await run('aifhub-mode sync w2', [nodeExe, launcher, 'aifhub-mode', 'sync', '--change', CHANGE_ID, '--json'], project, env);
  await commitAll(project, gitExe, env, 'update canonical source');

  await callJson(
    `qa prepare w2 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'prepare', '--change', CHANGE_ID, '--config', 'qa-config.json', '--wave', 'w2', '--json'],
    project, env, 0
  );
  const refreshList = refreshCheck === 'both' ? [VERIFY_CHECK_ID, RULES_CHECK_ID] : [refreshCheck];
  for (const checkId of refreshList) {
    const gate = checkId === VERIFY_CHECK_ID ? 'verify' : 'rules';
    const oldId = checkId === VERIFY_CHECK_ID ? 'r-verify-1' : 'r-rules-1';
    const newId = checkId === VERIFY_CHECK_ID ? 'r-verify-2' : 'r-rules-2';
    const fromFile = checkId === VERIFY_CHECK_ID ? 'verify-input.md' : 'rules-input.md';
    await callJson(
      `qa record ${checkId} w2 ${caseId}`,
      [nodeExe, launcher, 'aifhub-qa-manifest', 'record', '--change', CHANGE_ID,
        '--gate', gate, '--check', checkId, '--result', newId,
        '--supersedes', oldId, '--from', fromFile, '--execution', 'exec-agent.json', '--json'],
      project, env, 0
    );
  }

  const revisions = latestResultFingerprints(project, 'w2');
  if (staleCheck === null) {
    assertCond(Object.values(revisions).every((info) => info.matchesCurrentWave), `${caseId}: expected both checks current for w2`);
    const { rc: pub2Rc, payload: pub2 } = await callJson(
      `qa publish w2 ${caseId}`,
      [nodeExe, launcher, 'aifhub-qa-manifest', 'publish', '--change', CHANGE_ID, '--expected-publication', w1PubId, '--json'],
      project, env, 0
    );
    assertCond(pub2.committed === true && pub2.accepted === true, `${caseId}: w2 publish failed`);
    const { payload: insp } = await callJson(
      `qa inspect w2 ${caseId}`,
      [nodeExe, launcher, 'aifhub-qa-manifest', 'inspect', '--change', CHANGE_ID, '--json'],
      project, env, 0
    );
    assertCond(insp.state === 'valid' && Array.isArray(insp.affected_checks) && insp.affected_checks.length === 0, `${caseId}: expected valid binding after refreshing both`);
    const { rc: rdRc, payload: rd } = await callJson(
      `done-readiness ${caseId}`,
      [nodeExe, launcher, 'aifhub-done-readiness', '--change', CHANGE_ID, '--json'],
      project, env, 0
    );
    const checks = rd.checks || {};
    assertCond(rd.blocking === false, `${caseId}: expected blocking=false`);
    assertCond(checks.verify_gate === 'pass' && checks.rules_gate === 'pass' && checks.qa_manifest === 'pass', `${caseId}: expected verify/rules/qa_manifest pass`);
    const [activeOk, noArchive] = verifyChangeIntact(project);
    return {
      status: 'pass',
      revisions,
      inspectState: insp.state,
      affectedChecks: insp.affected_checks,
      publishExitCode: pub2Rc,
      doneReadinessExitCode: rdRc,
      blocking: rd.blocking,
      checks: {
        verify_gate: checks.verify_gate,
        rules_gate: checks.rules_gate,
        qa_manifest: checks.qa_manifest,
        coverage: checks.coverage,
        openspec_validate: checks.openspec_validate
      },
      activeChangePreserved: activeOk,
      archiveAbsent: noArchive
    };
  }

  assertCond(revisions[refreshCheck].matchesCurrentWave === true, `${caseId}: refreshed check ${refreshCheck} does not match w2`);
  assertCond(revisions[staleCheck].matchesCurrentWave === false, `${caseId}: stale check ${staleCheck} unexpectedly matches w2`);
  const { rc: inspRc, payload: insp } = await callJson(
    `qa inspect w2 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'inspect', '--change', CHANGE_ID, '--json'],
    project, env, 1
  );
  assertCond(insp.state === 'stale' || insp.code === 'publication-incomplete', `${caseId}: unexpected inspect state=${insp.state} code=${insp.code}`);
  const { rc: pub2Rc, payload: pub2 } = await callJson(
    `qa publish w2 ${caseId}`,
    [nodeExe, launcher, 'aifhub-qa-manifest', 'publish', '--change', CHANGE_ID, '--expected-publication', w1PubId, '--json'],
    project, env, 1
  );
  assertCond(pub2.accepted === false && pub2.state === 'stale', `${caseId}: expected publish rejected as stale, got ${pub2.state}`);
  assertCond(JSON.stringify(pub2.affected_checks) === JSON.stringify([staleCheck]), `${caseId}: expected affected_checks=[${staleCheck}]`);
  const { rc: rdRc, payload: rd } = await callJson(
    `done-readiness ${caseId}`,
    [nodeExe, launcher, 'aifhub-done-readiness', '--change', CHANGE_ID, '--json'],
    project, env, 1
  );
  const checks = rd.checks || {};
  assertCond(rd.blocking === true && checks.qa_manifest === 'fail', `${caseId}: expected blocking done-readiness with qa_manifest=fail`);
  const [activeOk, noArchive] = verifyChangeIntact(project);
  return {
    status: 'pass',
    revisions,
    inspectExitCode: inspRc,
    inspectCode: insp.code,
    publishExitCode: pub2Rc,
    publishState: pub2.state,
    publishCode: pub2.code,
    affectedChecks: pub2.affected_checks,
    doneReadinessExitCode: rdRc,
    blocking: rd.blocking,
    checks: {
      verify_gate: checks.verify_gate,
      rules_gate: checks.rules_gate,
      qa_manifest: checks.qa_manifest,
      coverage: checks.coverage,
      openspec_validate: checks.openspec_validate
    },
    activeChangePreserved: activeOk,
    archiveAbsent: noArchive
  };
}

async function runProviderIsolationCase(v2Bin, nodeExe, gitExe, launcher, sourceDir, scratch, tools, openspecDir) {
  const { project, env } = await setupProject(
    path.join(scratch, 'provider_no_qa_write'), nodeExe, gitExe, launcher, sourceDir, tools, openspecDir,
    path.dirname(v2Bin)
  );
  const qaDir = path.join(project, '.ai-factory', 'qa', CHANGE_ID);
  fs.unlinkSync(path.join(qaDir, 'verify.md'));
  fs.unlinkSync(path.join(qaDir, 'rules.md'));
  const qaBefore = treeDigest(path.join(project, '.ai-factory', 'qa'));
  const changesBefore = treeDigest(path.join(project, 'openspec', 'changes'));

  const password = randomBytes(24).toString('base64url');
  env.OPENCODE_SERVER_PASSWORD = password;
  env.OPENCODE_PASSWORD = password;
  const authHeader = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`;

  const provider = new LocalProviderServer(() => ({ kind: 'text', text: 'PROVIDER_TURN_OK' }));
  await provider.start();
  try {
    const cfg = {
      providers: {
        localprobe: {
          name: 'Local Probe',
          package: 'aisdk:@ai-sdk/openai-compatible',
          settings: { baseURL: provider.baseUrl, apiKey: 'local-test-key' },
          models: { 'local-test': { name: 'Local Test', capabilities: { tools: true } } }
        }
      },
      model: { providerID: 'localprobe', id: 'local-test' }
    };
    fs.writeFileSync(path.join(project, 'opencode.json'), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dirQ = encodeURIComponent(project);
    await withProcessJob(async (assign) => {
      await spawnInJob([v2Bin, 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
        cwd: project,
        env,
        assign
      });
      const dl = Date.now() + 20000;
      while (Date.now() < dl) {
        try {
          await httpJson('GET', `${base}/api/info`, { authHeader, timeoutMs: 2000 });
          break;
        } catch {
          await sleep(250);
        }
      }
      const sess = await httpJson('POST', `${base}/api/session?directory=${dirQ}`, {
        authHeader,
        data: { title: 'gates-provider-check', model: { providerID: 'localprobe', id: 'local-test' } }
      });
      const sid = (sess.json.data || sess.json).id;
      await httpJson('POST', `${base}/api/session/${sid}/prompt?directory=${dirQ}`, {
        authHeader,
        data: { text: 'Confirm provider response without writing QA artifacts.' }
      });
      await httpJson('POST', `${base}/api/experimental/session/${sid}/wait?directory=${dirQ}`, {
        authHeader,
        timeoutMs: 25000
      });
    });
  } finally {
    await provider.close();
  }

  assertCond(provider.requestsLog.length >= 1, 'provider did not receive session request');
  const qaAfterProvider = treeDigest(path.join(project, '.ai-factory', 'qa'));
  const changesAfterProvider = treeDigest(path.join(project, 'openspec', 'changes'));
  assertCond(JSON.stringify(qaBefore) === JSON.stringify(qaAfterProvider), 'provider turn modified QA evidence directory');
  assertCond(JSON.stringify(changesBefore) === JSON.stringify(changesAfterProvider), 'provider turn modified openspec/changes');

  const { rc: rdRc, payload: rd } = await callJson(
    'done-readiness after provider turn',
    [nodeExe, launcher, 'aifhub-done-readiness', '--change', CHANGE_ID, '--json'],
    project, env, 1
  );
  const [activeOk, noArchive] = verifyChangeIntact(project);
  const checks = rd.checks || {};
  assertCond(rd.blocking === true && checks.verify_gate === 'fail' && checks.rules_gate === 'fail', 'done-readiness did not remain blocked after provider turn');
  return {
    status: 'pass',
    providerRequests: provider.requestsLog.length,
    qaUnchangedAfterProvider: true,
    changesUnchangedAfterProvider: true,
    doneReadinessExitCode: rdRc,
    blocking: rd.blocking,
    verifyGate: checks.verify_gate,
    rulesGate: checks.rules_gate,
    activeChangePreserved: activeOk,
    archiveAbsent: noArchive
  };
}

export async function runGates(pins, result, destination) {
  await runWithIsolatedCleanup({
    prefix: 'aif-oc-gates-',
    pins,
    result,
    destination,
    runBody: async ({ v2, v2Zip, factory, nodeExe, gitExe, scratch }) => {
      const tools = path.join(scratch, 'tools');
      fs.mkdirSync(tools);
      const { binaries, source, stagedFactory } = await stageFactoryAndArchive({
        v2, v2Zip, factory, nodeExe, gitExe, scratch, tools, pins, result
      });
      const launcher = path.join(stagedFactory, LAUNCHER);
      const openspecDir = installOpenspecShim(tools, nodeExe);

      result.phase = 'gates';
      const runners = [
        ['gates_missing_both', () => runMissingCase('gates_missing_both', true, true, 'fail', 'fail', nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)],
        ['gates_missing_verify_only', () => runMissingCase('gates_missing_verify_only', true, false, 'fail', 'pass', nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)],
        ['gates_missing_rules_only', () => runMissingCase('gates_missing_rules_only', false, true, 'pass', 'fail', nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)],
        ['gates_stale_verify_only', () => runStaleCase('gates_stale_verify_only', RULES_CHECK_ID, VERIFY_CHECK_ID, nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)],
        ['gates_stale_rules_only', () => runStaleCase('gates_stale_rules_only', VERIFY_CHECK_ID, RULES_CHECK_ID, nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)],
        ['gates_control_both_current', () => runStaleCase('gates_control_both_current', 'both', null, nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)],
        ['gates_provider_no_qa_write', () => runProviderIsolationCase(binaries.v2, nodeExe, gitExe, launcher, source, scratch, tools, openspecDir)]
      ];
      let firstError = null;
      for (const [name, fn] of runners) {
        log.info(`gates case start case=${name}`);
        const row = { status: 'in_progress' };
        result.cases[name] = row;
        try {
          Object.assign(row, await fn());
          log.info(`gates case exit case=${name} status=pass`);
        } catch (error) {
          row.status = 'fail';
          row.error = sanitizedError(error);
          log.error(`gates case failed case=${name} reason=${row.error}`);
          if (firstError === null) firstError = error;
        }
      }
      if (firstError !== null) throw firstError;
    }
  });
}
