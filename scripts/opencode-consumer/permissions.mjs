/**
 * Verify ordered legacy, native, and mixed permissions in OpenCode V2.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  LocalProviderServer,
  extractToolNames,
  splitMessageBuckets
} from './local-provider.mjs';
import {
  SmokeError,
  assertCond,
  checkDigest,
  fingerprint,
  freePort,
  httpJson,
  isolatedEnv,
  log,
  run,
  runWithIsolatedCleanup,
  sanitizedError,
  sleep,
  spawnInJob,
  withProcessJob
} from './smoke.mjs';

function classifyToolResult(toolName, availableTools, resultText, { askObserved = false, allowNonce = null } = {}) {
  if (askObserved) return 'permission_ask';
  if (!availableTools.includes(toolName)) return 'tool_absent';
  if (resultText === null || resultText === undefined) return 'no_result';
  if (allowNonce && resultText.includes(allowNonce)) return 'allowed';
  let parsed = null;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === 'object') {
    const err = parsed.error || {};
    const msg = String(err.message || '').toLowerCase();
    if (err.type === 'permission.rejected' || msg.includes('permission denied')) {
      return 'permission_denied';
    }
    if (msg.includes('no tool named')) {
      return 'tool_absent';
    }
  }
  return 'executed';
}

function buildCases(allowNonce, secretNonce, askNonce) {
  return [
    {
      id: 'v2_perm_legacy',
      mode: 'legacy',
      ruleOrder: 'legacy_map',
      config: {
        permission: { read: 'allow', edit: 'deny', bash: 'deny', task: 'deny' }
      },
      attempts: [
        { action: 'read', resource: 'allowed.txt', args: { path: 'allowed.txt' }, expected: 'allowed', nonce: allowNonce },
        { action: 'edit', resource: 'editme.txt', args: { path: 'editme.txt', old_string: 'ORIGINAL_EDIT', new_string: 'MUTATED' }, expected_any: ['permission_denied', 'tool_absent'] },
        { action: 'shell', resource: 'shell_marker.txt', args: { command: 'echo RAN > shell_marker.txt' }, expected_any: ['permission_denied', 'tool_absent'] },
        { action: 'subagent', resource: 'general', args: { prompt: 'child', agent: 'general' }, expected_any: ['permission_denied', 'tool_absent'] }
      ]
    },
    {
      id: 'v2_perm_native_allow_then_deny',
      mode: 'native',
      ruleOrder: 'allow_wildcard_then_deny_wildcard',
      config: {
        permissions: [
          { action: 'read', resource: '*', effect: 'allow' },
          { action: 'read', resource: '*', effect: 'deny' },
          { action: 'read', resource: 'allowed.txt', effect: 'allow' }
        ]
      },
      attempts: [
        { action: 'read', resource: 'allowed.txt', args: { path: 'allowed.txt' }, expected: 'allowed', nonce: allowNonce },
        { action: 'read', resource: 'secret.txt', args: { path: 'secret.txt' }, expected: 'permission_denied', forbid_nonce: secretNonce }
      ]
    },
    {
      id: 'v2_perm_native_deny_then_allow',
      mode: 'native',
      ruleOrder: 'deny_wildcard_then_allow_wildcard',
      config: {
        permissions: [
          { action: 'read', resource: '*', effect: 'deny' },
          { action: 'read', resource: '*', effect: 'allow' },
          { action: 'read', resource: 'secret.txt', effect: 'deny' }
        ]
      },
      attempts: [
        { action: 'read', resource: 'allowed.txt', args: { path: 'allowed.txt' }, expected: 'allowed', nonce: allowNonce },
        { action: 'read', resource: 'secret.txt', args: { path: 'secret.txt' }, expected: 'permission_denied', forbid_nonce: secretNonce }
      ]
    },
    {
      id: 'v2_perm_mixed_deny_then_allow_exception',
      mode: 'mixed',
      ruleOrder: 'legacy_allow_then_native_deny_then_allow_exception',
      config: {
        permission: { read: 'allow', bash: 'deny' },
        permissions: [
          { action: 'read', resource: '*', effect: 'deny' },
          { action: 'read', resource: 'allowed.txt', effect: 'allow' },
          { action: 'edit', resource: '*', effect: 'deny' },
          { action: 'subagent', resource: '*', effect: 'deny' }
        ]
      },
      attempts: [
        { action: 'read', resource: 'allowed.txt', args: { path: 'allowed.txt' }, expected: 'allowed', nonce: allowNonce },
        { action: 'read', resource: 'secret.txt', args: { path: 'secret.txt' }, expected: 'permission_denied', forbid_nonce: secretNonce },
        { action: 'edit', resource: 'editme.txt', args: { path: 'editme.txt', old_string: 'ORIGINAL_EDIT', new_string: 'MUTATED' }, expected_any: ['permission_denied', 'tool_absent'] },
        { action: 'shell', resource: 'shell_marker.txt', args: { command: 'echo RAN > shell_marker.txt' }, expected_any: ['permission_denied', 'tool_absent'] },
        { action: 'subagent', resource: 'general', args: { prompt: 'child', agent: 'general' }, expected_any: ['permission_denied', 'tool_absent'] }
      ]
    },
    {
      id: 'v2_perm_mixed_allow_then_deny_exception',
      mode: 'mixed',
      ruleOrder: 'legacy_deny_then_native_allow_then_deny_exception',
      config: {
        permission: { read: 'deny' },
        permissions: [
          { action: 'read', resource: '*', effect: 'allow' },
          { action: 'read', resource: 'secret.txt', effect: 'deny' },
          { action: 'read', resource: 'askme.txt', effect: 'ask' }
        ]
      },
      attempts: [
        { action: 'read', resource: 'allowed.txt', args: { path: 'allowed.txt' }, expected: 'allowed', nonce: allowNonce },
        { action: 'read', resource: 'secret.txt', args: { path: 'secret.txt' }, expected: 'permission_denied', forbid_nonce: secretNonce },
        { action: 'read', resource: 'askme.txt', args: { path: 'askme.txt' }, expected: 'permission_ask', is_ask: true, forbid_nonce: askNonce }
      ]
    }
  ];
}

async function runPermissionFixture(spec, binary, nodeExe, gitExe, scratch, tools, row) {
  log.info(`permissions case start case=${spec.id} mode=${spec.mode} order=${spec.ruleOrder}`);
  const caseRoot = path.join(scratch, spec.id);
  const project = path.join(caseRoot, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = isolatedEnv(path.join(caseRoot, 'profile'), nodeExe, gitExe, tools, path.dirname(binary));
  const password = randomBytes(24).toString('base64url');
  env.OPENCODE_SERVER_PASSWORD = password;
  env.OPENCODE_PASSWORD = password;
  const authHeader = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`;

  await run('git init', [gitExe, 'init', '--quiet', '--template='], project, env);
  const allowNonce = spec.attempts[0].nonce;
  const secretNonce = spec.attempts.find((a) => a.resource === 'secret.txt')?.forbid_nonce ?? 'SECRET_UNSET';
  const askNonce = spec.attempts.find((a) => a.resource === 'askme.txt')?.forbid_nonce ?? 'ASK_UNSET';
  fs.writeFileSync(path.join(project, 'allowed.txt'), `${allowNonce}\n`, 'utf8');
  fs.writeFileSync(path.join(project, 'secret.txt'), `${secretNonce}\n`, 'utf8');
  fs.writeFileSync(path.join(project, 'askme.txt'), `${askNonce}\n`, 'utf8');
  fs.writeFileSync(path.join(project, 'editme.txt'), 'ORIGINAL_EDIT\n', 'utf8');

  const attempts = spec.attempts;
  const callIds = attempts.map((_, idx) => `call_${spec.id}_${idx}`);
  const askIndex = attempts.findIndex((a) => a.is_ask);

  const provider = new LocalProviderServer((idx) => {
    if (idx < attempts.length) {
      const attempt = attempts[idx];
      return {
        kind: 'tool_call',
        call_id: callIds[idx],
        name: attempt.action,
        arguments: attempt.args
      };
    }
    return { kind: 'text', text: 'PERM_DONE' };
  });
  await provider.start();

  let askRequests = [];
  let sessionsCount = 0;
  try {
    const cfg = {
      ...spec.config,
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
      await spawnInJob([binary, 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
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
      const sessResp = await httpJson('POST', `${base}/api/session?directory=${dirQ}`, {
        authHeader,
        data: { title: spec.id, model: { providerID: 'localprobe', id: 'local-test' } }
      });
      const sessionId = (sessResp.json.data || sessResp.json).id;
      await httpJson('POST', `${base}/api/session/${sessionId}/prompt?directory=${dirQ}`, {
        authHeader,
        data: { text: 'Run permission checks.' }
      });
      if (askIndex !== -1) {
        const askDl = Date.now() + 12000;
        while (Date.now() < askDl) {
          try {
            const pending = await httpJson('GET', `${base}/api/session/${sessionId}/permission?directory=${dirQ}`, {
              authHeader,
              timeoutMs: 3000
            });
            const items = pending.json.data || [];
            if (items.length > 0) {
              askRequests = items;
              await httpJson('POST', `${base}/api/session/${sessionId}/interrupt?directory=${dirQ}`, {
                authHeader,
                timeoutMs: 5000
              });
              break;
            }
          } catch {
            // retry until deadline
          }
          await sleep(250);
        }
      } else {
        await httpJson('POST', `${base}/api/experimental/session/${sessionId}/wait?directory=${dirQ}`, {
          authHeader,
          timeoutMs: 25000
        });
      }
      const allSessions = await httpJson('GET', `${base}/api/session?directory=${dirQ}`, {
        authHeader,
        timeoutMs: 5000
      });
      sessionsCount = (allSessions.json.data || []).length;
    });
  } finally {
    await provider.close();
  }

  assertCond(provider.requestsLog.length >= 1, 'provider received no requests');
  const availableTools = extractToolNames(provider.requestsLog[0].payload);
  const resultsById = new Map();
  for (const req of provider.requestsLog) {
    const buckets = splitMessageBuckets(req.payload);
    for (const tr of buckets.tool_results) {
      resultsById.set(tr.toolCallId, tr.text);
    }
  }

  const decisionRows = [];
  for (let idx = 0; idx < attempts.length; idx += 1) {
    const attempt = attempts[idx];
    const cid = callIds[idx];
    const text = resultsById.has(cid) ? resultsById.get(cid) : null;
    const askHit = Boolean(attempt.is_ask && askRequests.length > 0);
    const observed = classifyToolResult(attempt.action, availableTools, text, {
      askObserved: askHit,
      allowNonce: attempt.nonce || null
    });
    if (attempt.forbid_nonce && text && text.includes(attempt.forbid_nonce)) {
      throw new SmokeError(`forbidden nonce leaked for ${spec.id} ${attempt.action} ${attempt.resource}`);
    }
    const matched = attempt.expected
      ? observed === attempt.expected
      : attempt.expected_any.includes(observed);
    decisionRows.push({
      action: attempt.action,
      resource: attempt.resource,
      expected: attempt.expected || [...attempt.expected_any],
      observed,
      matched
    });
    assertCond(
      matched,
      `permission mismatch in ${spec.id} ${attempt.action}:${attempt.resource} expected=${attempt.expected || attempt.expected_any} observed=${observed}`
    );
  }

  const editIntact = fs.readFileSync(path.join(project, 'editme.txt'), 'utf8').trim() === 'ORIGINAL_EDIT';
  const shellAbsent = !fs.existsSync(path.join(project, 'shell_marker.txt'));
  const noChildSession = sessionsCount === 1;
  assertCond(editIntact, `editme.txt was modified in ${spec.id}`);
  assertCond(shellAbsent, `shell_marker.txt was created in ${spec.id}`);
  assertCond(noChildSession, `unexpected child session created in ${spec.id}: ${sessionsCount}`);

  Object.assign(row, {
    status: 'pass',
    mode: spec.mode,
    ruleOrder: spec.ruleOrder,
    availableTools,
    decisions: decisionRows,
    integrity: {
      editFileIntact: editIntact,
      shellMarkerAbsent: shellAbsent,
      childSessionAbsent: noChildSession
    },
    askPendingObserved: askRequests.length > 0
  });
  log.info(`permissions case exit case=${spec.id} status=pass decisions=${decisionRows.length}`);
}

export async function runPermissions(pins, result, destination) {
  await runWithIsolatedCleanup({
    prefix: 'aif-oc-perm-',
    pins,
    result,
    destination,
    runBody: async ({ v2, v2Zip, nodeExe, gitExe, scratch }) => {
      const tools = path.join(scratch, 'tools');
      fs.mkdirSync(tools);
      const v2Bin = path.join(tools, 'v2', 'opencode.exe');
      fs.mkdirSync(path.dirname(v2Bin));
      fs.copyFileSync(v2, v2Bin);
      result.sha256.v2Exe = checkDigest('v2 EXE', fingerprint(v2Bin), pins.opencode.v2.exeSha256);
      result.sha256.v2ReleaseZip = checkDigest('V2 release ZIP', fingerprint(v2Zip), pins.opencode.v2.releaseZipSha256);

      const allowNonce = `ALLOW_${randomBytes(6).toString('hex')}`;
      const secretNonce = `SECRET_${randomBytes(6).toString('hex')}`;
      const askNonce = `ASK_${randomBytes(6).toString('hex')}`;
      result.phase = 'permissions';
      let firstError = null;
      for (const spec of buildCases(allowNonce, secretNonce, askNonce)) {
        const row = { status: 'in_progress' };
        result.cases[spec.id] = row;
        try {
          await runPermissionFixture(spec, v2Bin, nodeExe, gitExe, scratch, tools, row);
        } catch (error) {
          row.status = 'fail';
          row.error = sanitizedError(error);
          log.error(`permissions case failed case=${spec.id} reason=${row.error}`);
          if (firstError === null) firstError = error;
        }
      }
      if (firstError !== null) throw firstError;
    }
  });
}
