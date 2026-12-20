/**
 * Prove AGENTS.md instruction origin and transparent MCP roundtrip in OpenCode V2.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LocalProviderServer,
  extractToolNames,
  sha256Text,
  splitMessageBuckets,
  verifyMcpRoundtrip
} from './local-provider.mjs';
import {
  LAUNCHER,
  SmokeError,
  assertCond,
  freePort,
  httpJson,
  isolatedEnv,
  log,
  run,
  runWithIsolatedCleanup,
  sanitizedError,
  sleep,
  spawnInJob,
  stageFactoryAndArchive,
  verifyNoAuth,
  verifyRuntimePaths,
  withProcessJob
} from './smoke.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OBSERVER_SCRIPT = path.join(HERE, 'local-provider.mjs');
const MCP_TOOL_NAME = 'providers_status';
const MCP_TOOL_ARGS = Object.freeze({ phase: 'status' });

function readMcpEvents(logPath) {
  if (!fs.existsSync(logPath) || !fs.statSync(logPath).isFile()) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function writeV2SessionConfig(project, providerUrl, mcpCommand) {
  const cfg = {
    providers: {
      localprobe: {
        name: 'Local Probe',
        package: 'aisdk:@ai-sdk/openai-compatible',
        settings: {
          baseURL: providerUrl,
          apiKey: 'local-test-key'
        },
        models: {
          'local-test': {
            name: 'Local Test',
            capabilities: { tools: true }
          }
        }
      }
    },
    model: { providerID: 'localprobe', id: 'local-test' },
    mcp: {
      servers: {
        aifhub: {
          type: 'local',
          command: mcpCommand
        }
      }
    }
  };
  fs.writeFileSync(path.join(project, 'opencode.json'), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}

async function waitForMcpConnected(base, dirQ, authHeader, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;
  while (Date.now() < deadline) {
    try {
      const { status, json } = await httpJson('GET', `${base}/api/mcp?directory=${dirQ}`, { authHeader, timeoutMs: 3000 });
      if (status === 200) {
        const items = json.data || [];
        const entry = items.find((i) => i.name === 'aifhub');
        lastState = entry?.status?.status ?? null;
        if (lastState === 'connected') return;
      }
    } catch {
      // retry until deadline
    }
    await sleep(400);
  }
  throw new SmokeError(`OpenCode V2 MCP readiness timed out (last_state=${lastState})`);
}

function checkNonceBuckets(payload, nonce) {
  const buckets = splitMessageBuckets(payload);
  return {
    system: buckets.system.includes(nonce),
    user: buckets.user.includes(nonce),
    tools: buckets.tools_json.includes(nonce),
    history: buckets.history.includes(nonce)
  };
}

function runNegativeRoundtripChecks(requestsLog, mcpEvents, callId) {
  const checks = {};
  let accepted = false;
  try {
    verifyMcpRoundtrip(requestsLog, mcpEvents, 'call_foreign_999', MCP_TOOL_NAME, MCP_TOOL_ARGS);
    accepted = true;
  } catch {
    checks.foreignCallIdRejected = true;
  }
  if (accepted) throw new SmokeError('verifier accepted a foreign tool_call_id');

  accepted = false;
  try {
    verifyMcpRoundtrip(requestsLog.slice(0, 1), mcpEvents, callId, MCP_TOOL_NAME, MCP_TOOL_ARGS);
    accepted = true;
  } catch {
    checks.missingSecondRequestRejected = true;
  }
  if (accepted) throw new SmokeError('verifier accepted a trace missing the second request');

  const tampered = structuredClone(requestsLog);
  for (const message of tampered[tampered.length - 1].payload.messages || []) {
    if (message.role === 'tool' && message.tool_call_id === callId) {
      message.content = JSON.stringify({ substituted: true, fake: 'override' });
    }
  }
  accepted = false;
  try {
    verifyMcpRoundtrip(tampered, mcpEvents, callId, MCP_TOOL_NAME, MCP_TOOL_ARGS);
    accepted = true;
  } catch {
    checks.substitutedResponseRejected = true;
  }
  if (accepted) throw new SmokeError('verifier accepted a substituted MCP response');
  return checks;
}

async function runSessionCase(
  caseName, mode, nonceAgents, nonceClaude, binary, nodeExe, gitExe, launcher, sourceDir, scratch, tools, pins, row
) {
  log.info(`session case start case=${caseName} mode=${mode}`);
  const caseRoot = path.join(scratch, caseName);
  const project = path.join(caseRoot, 'project');
  fs.mkdirSync(project, { recursive: true });
  const mcpLog = path.join(caseRoot, 'mcp-events.jsonl');
  const env = isolatedEnv(path.join(caseRoot, 'profile'), nodeExe, gitExe, tools, path.dirname(binary));
  const password = randomBytes(24).toString('base64url');
  env.OPENCODE_SERVER_PASSWORD = password;
  env.OPENCODE_PASSWORD = password;
  const authHeader = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`;

  let version = (await run('opencode version', [binary, '--version'], project, env)).toString('utf8').trim();
  if (version.startsWith('opencode v')) version = version.slice('opencode v'.length);
  assertCond(version === pins.opencode.v2.version, 'OpenCode V2 version mismatch');
  await run('git init', [gitExe, 'init', '--quiet', '--template='], project, env);
  await run('ai-factory init', [nodeExe, launcher, 'init', '--agents', 'opencode', '--no-symlinks', '--config'], project, env);
  await run('ai-factory extension add', [nodeExe, launcher, 'extension', 'add', sourceDir], project, env);
  const beforePaths = await verifyRuntimePaths(binary, project, env, caseRoot, { expectDb: true });
  verifyNoAuth(caseRoot, beforePaths);

  if (mode === 'agents_md') {
    fs.writeFileSync(path.join(project, 'AGENTS.md'), `# Project Instructions\n\nMarker: ${nonceAgents}\n`, 'utf8');
  } else if (mode === 'claude_md') {
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), `# Claude Instructions\n\nMarker: ${nonceClaude}\n`, 'utf8');
  }

  const callId = `call_aifhub_${randomBytes(6).toString('hex')}`;
  const searchCallId = `call_search_${randomBytes(6).toString('hex')}`;
  const mcpCommand = [
    nodeExe, OBSERVER_SCRIPT,
    '--observe-mcp', mcpLog,
    '--', nodeExe, launcher, 'aifhub-mcp'
  ];

  const provider = new LocalProviderServer((idx, payload) => {
    const toolNames = extractToolNames(payload);
    if (mode === 'agents_md' && toolNames.includes('execute')) {
      if (idx === 0) {
        return {
          kind: 'tool_call',
          call_id: searchCallId,
          name: 'execute',
          arguments: { code: 'return await search({ query: "providers_status" });' }
        };
      }
      if (idx === 1) {
        return {
          kind: 'tool_call',
          call_id: callId,
          name: 'execute',
          arguments: { code: `return await tools.aifhub.${MCP_TOOL_NAME}(${JSON.stringify(MCP_TOOL_ARGS)});` }
        };
      }
    }
    return { kind: 'text', text: 'SESSION_DONE' };
  });
  await provider.start();

  let sessionId;
  try {
    writeV2SessionConfig(project, provider.baseUrl, mcpCommand);
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dirQ = encodeURIComponent(project);
    await withProcessJob(async (assign) => {
      await spawnInJob([binary, 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
        cwd: project,
        env,
        assign
      });
      await waitForMcpConnected(base, dirQ, authHeader, 30000);
      const sessResp = await httpJson('POST', `${base}/api/session?directory=${dirQ}`, {
        authHeader,
        data: { title: `session-${mode}`, model: { providerID: 'localprobe', id: 'local-test' } }
      });
      assertCond(sessResp.status === 200, `failed to create V2 session: ${sessResp.status}`);
      sessionId = (sessResp.json.data || sessResp.json).id;
      const promptResp = await httpJson('POST', `${base}/api/session/${sessionId}/prompt?directory=${dirQ}`, {
        authHeader,
        data: { text: 'Report the configured provider status.' }
      });
      assertCond(promptResp.status === 200, `failed to send prompt: ${promptResp.status}`);
      await httpJson('POST', `${base}/api/experimental/session/${sessionId}/wait?directory=${dirQ}`, {
        authHeader,
        timeoutMs: 30000
      });
    });
  } finally {
    await provider.close();
  }

  const afterPaths = await verifyRuntimePaths(binary, project, env, caseRoot, { expectDb: true });
  assertCond(JSON.stringify(afterPaths) === JSON.stringify(beforePaths), 'OpenCode V2 paths changed during session');
  verifyNoAuth(caseRoot, afterPaths);

  const reqs = provider.requestsLog;
  assertCond(reqs.length >= 1, 'local provider received no requests');
  const first = reqs[0].payload;
  const agentsBuckets = checkNonceBuckets(first, nonceAgents);
  const claudeBuckets = checkNonceBuckets(first, nonceClaude);

  let instructionObservation;
  let mcpSummary = null;
  if (mode === 'agents_md') {
    assertCond(agentsBuckets.system, 'AGENTS.md nonce missing from system instructions');
    assertCond(!agentsBuckets.user && !agentsBuckets.tools && !agentsBuckets.history, 'AGENTS.md nonce leaked outside system instructions');
    assertCond(!Object.values(claudeBuckets).some(Boolean), 'CLAUDE.md nonce leaked into AGENTS.md project');
    const mcpEvents = readMcpEvents(mcpLog);
    assertCond(reqs.length >= 3, `expected >=3 provider requests (search, call, result), got ${reqs.length}`);
    const roundtrip = verifyMcpRoundtrip(reqs, mcpEvents, callId, MCP_TOOL_NAME, MCP_TOOL_ARGS);
    const negativeChecks = runNegativeRoundtripChecks(reqs, mcpEvents, callId);
    mcpSummary = {
      eventsObserved: mcpEvents.length,
      roundtrip,
      negativeChecks
    };
    instructionObservation = 'loaded_in_system';
  } else if (mode === 'claude_md') {
    assertCond(!Object.values(agentsBuckets).some(Boolean), 'AGENTS.md nonce leaked into CLAUDE.md project');
    assertCond(!claudeBuckets.user && !claudeBuckets.tools && !claudeBuckets.history, 'CLAUDE.md nonce leaked outside system instructions');
    instructionObservation = claudeBuckets.system ? 'loaded_in_system' : 'not_loaded';
  } else {
    assertCond(!Object.values(agentsBuckets).some(Boolean), 'AGENTS.md nonce leaked into control project');
    assertCond(!Object.values(claudeBuckets).some(Boolean), 'CLAUDE.md nonce leaked into control project');
    instructionObservation = 'none_loaded';
  }

  Object.assign(row, {
    status: 'pass',
    version,
    mode,
    sessionIdSha256: sha256Text(sessionId),
    providerRequests: reqs.length,
    instructionObservation,
    markerChecks: {
      agents: agentsBuckets,
      claude: claudeBuckets
    },
    systemInstructionsSha256: sha256Text(splitMessageBuckets(first).system),
    toolsCount: extractToolNames(first).length,
    runtimePaths: afterPaths,
    authFilesAbsent: true
  });
  if (mcpSummary !== null) row.mcp = mcpSummary;
  log.info(`session case exit case=${caseName} status=pass observation=${instructionObservation} requests=${reqs.length}`);
}

export async function runSession(pins, result, destination) {
  await runWithIsolatedCleanup({
    prefix: 'aif-oc-sess-',
    pins,
    result,
    destination,
    runBody: async ({ v2, v2Zip, factory, nodeExe, gitExe, scratch }) => {
      const tools = path.join(scratch, 'tools');
      fs.mkdirSync(tools);
      const { binaries, source, stagedFactory } = await stageFactoryAndArchive({
        v2, v2Zip, factory, nodeExe, gitExe, scratch, tools, pins, result
      });
      const nonceAgents = `AIF_AGENTS_NONCE_${randomBytes(8).toString('hex')}`;
      const nonceClaude = `AIF_CLAUDE_NONCE_${randomBytes(8).toString('hex')}`;
      result.phase = 'session';
      let firstError = null;
      for (const [caseName, mode] of [
        ['v2_agents_md', 'agents_md'],
        ['v2_claude_md', 'claude_md'],
        ['v2_control_none', 'control_none']
      ]) {
        const row = { status: 'in_progress' };
        result.cases[caseName] = row;
        try {
          await runSessionCase(
            caseName, mode, nonceAgents, nonceClaude, binaries.v2, nodeExe, gitExe,
            path.join(stagedFactory, LAUNCHER), source, scratch, tools, pins, row
          );
        } catch (error) {
          row.status = 'fail';
          row.error = sanitizedError(error);
          log.error(`session case failed case=${caseName} reason=${row.error}`);
          if (firstError === null) firstError = error;
        }
      }
      if (firstError !== null) throw firstError;
    }
  });
}
