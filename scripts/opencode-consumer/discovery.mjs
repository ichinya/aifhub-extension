/**
 * Verify installed AIFHub surfaces and config preservation in OpenCode V1 and V2.
 */

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { deepEqualJson } from './local-provider.mjs';
import {
  LAUNCHER,
  REPO,
  assertCond,
  freePort,
  httpRequest,
  isInsideOrEqual,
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
  verifyNoAuth,
  verifyRuntimePaths,
  withProcessJob,
  fingerprint
} from './smoke.mjs';

const FIXTURE_CHANGE_DIR = path.join(REPO, 'test', 'fixtures', 'openspec-valid-change');
const LEGACY_RULES = Object.freeze({ read: 'allow', edit: 'deny', bash: 'deny' });
const NATIVE_RULES = Object.freeze([
  { action: 'read', resource: '*', effect: 'allow' },
  { action: 'edit', resource: '*', effect: 'deny' },
  { action: 'shell', resource: '*', effect: 'deny' }
]);
const PERMISSION_ACTION_MAP = Object.freeze({ read: 'read', edit: 'edit', bash: 'shell' });
const SUPPORTED_GENERATED_KEYS = new Set(['mcp']);
const SUPPORTED_LEGACY_KEYS = new Set(['mcp', 'permission']);
const SUPPORTED_NATIVE_KEYS = new Set(['mcp', 'permissions']);

async function httpGetText(url, authHeader = null, timeoutMs = 10000) {
  const headers = authHeader ? { Authorization: authHeader } : {};
  const resp = await httpRequest('GET', url, { headers, timeoutMs, maxBytes: 16 * 1024 * 1024 });
  return resp;
}

async function httpGetJson(url, authHeader = null, timeoutMs = 10000) {
  const resp = await httpGetText(url, authHeader, timeoutMs);
  return JSON.parse(resp.body);
}

function normalizeText(text) {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim();
}

function expectedSkillsFromDelivery(stagedFactory, sourceDir) {
  const expected = new Set();
  const factorySkills = path.join(stagedFactory, 'skills');
  if (fs.existsSync(factorySkills) && fs.statSync(factorySkills).isDirectory()) {
    for (const entry of fs.readdirSync(factorySkills, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(factorySkills, entry.name, 'SKILL.md'))) {
        expected.add(entry.name);
      }
    }
  }
  const manifest = jsonFile(path.join(sourceDir, 'extension.json'));
  for (const rel of manifest.skills || []) {
    const skillDir = path.join(sourceDir, rel);
    assertCond(fs.existsSync(path.join(skillDir, 'SKILL.md')), `missing skill in extension source: ${rel}`);
    expected.add(path.basename(skillDir));
  }
  assertCond(expected.size > 0, 'expected skills list is empty');
  return [...expected].sort();
}

function verifyCommandModules(project, manifest) {
  const extDir = path.join(project, '.ai-factory', 'extensions', 'aifhub-extension');
  const commands = manifest.commands || [];
  assertCond(Array.isArray(commands) && commands.length > 0, 'extension manifest commands missing');
  const missing = [];
  for (const entry of commands) {
    const name = entry.name;
    const rel = entry.file || entry.entry || entry.module;
    if (!name || !rel) {
      missing.push(name || 'unnamed');
      continue;
    }
    const target = path.resolve(extDir, rel);
    if (!isInsideOrEqual(target, extDir) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      missing.push(name);
    }
  }
  assertCond(missing.length === 0, `missing installed command modules: ${missing.slice(0, 5).join(', ')}`);
  return { expected: commands.length, present: commands.length - missing.length, missing };
}

async function verifyPlanContextTask(project, nodeExe, launcher, env) {
  fs.cpSync(path.join(FIXTURE_CHANGE_DIR, 'openspec'), path.join(project, 'openspec'), { recursive: true, force: true });
  fs.copyFileSync(
    path.join(FIXTURE_CHANGE_DIR, '.ai-factory', 'config.yaml'),
    path.join(project, '.ai-factory', 'config.yaml')
  );
  const raw = await run(
    'aifhub-plan-context task',
    [nodeExe, launcher, 'aifhub-plan-context', 'task', '--change', 'fixture-change', '--task', '1.1', '--json'],
    project,
    env
  );
  const payload = JSON.parse(raw.toString('utf8'));
  assertCond(payload.schema === 'aifhub.task_context.v1' && payload.ok === true, 'aifhub-plan-context task returned invalid payload');
  assertCond(payload.change_id === 'fixture-change' && payload.task_id === '1.1', 'aifhub-plan-context task identity mismatch');
  const refs = payload.context?.refs || [];
  assertCond(Array.isArray(refs) && refs.length > 0, 'aifhub-plan-context task returned no refs');
  const verifiedRefs = [];
  for (const ref of refs) {
    const rel = ref.path;
    const target = path.resolve(project, rel);
    assertCond(isInsideOrEqual(target, project) && fs.existsSync(target) && fs.statSync(target).isFile(), `plan-context ref missing: ${rel}`);
    const actualSha = fingerprint(target);
    assertCond(actualSha === ref.sha256, `plan-context ref SHA-256 mismatch: ${rel}`);
    verifiedRefs.push({ path: rel, sha256: actualSha });
  }
  const sourceRev = payload.source_revision;
  assertCond(typeof sourceRev === 'string' && /^[a-f0-9]{64}$/.test(sourceRev), 'aifhub-plan-context task returned invalid source_revision');
  return {
    schema: payload.schema,
    changeId: payload.change_id,
    taskId: payload.task_id,
    sourceRevision: sourceRev,
    refsVerified: verifiedRefs.length,
    refs: verifiedRefs
  };
}

function extractInjectionFragment(skillText, target, position) {
  const startMarker = `<!-- aif-ext:aifhub-extension:${target}:${position}:start -->`;
  const endMarker = `<!-- aif-ext:aifhub-extension:${target}:${position}:end -->`;
  const normalized = skillText.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const startIdx = normalized.indexOf(startMarker);
  if (startIdx === -1) return null;
  const endIdx = normalized.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return null;
  return normalized.slice(startIdx + startMarker.length, endIdx).trim();
}

async function verifySkillsAndInjections(versionKey, project, expectedSkills, manifest, catalog, fetchSkillText) {
  const byName = new Map();
  for (const entry of catalog) {
    const key = versionKey === 'v1' ? entry.name : (entry.id || entry.name);
    if (key) {
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(entry);
    }
  }
  const missing = [];
  const shadowed = [];
  const resolved = new Map();
  for (const skillName of expectedSkills) {
    const entries = byName.get(skillName) || [];
    if (entries.length === 0) {
      missing.push(skillName);
      continue;
    }
    const expectedPath = path.resolve(project, '.opencode', 'skills', skillName, 'SKILL.md');
    const matchedEntry = entries.find((entry) => {
      const rawPath = versionKey === 'v1' ? entry.location : entry.path;
      return rawPath && path.resolve(rawPath) === expectedPath;
    });
    if (!matchedEntry || entries.length > 1) {
      shadowed.push(skillName);
      continue;
    }
    resolved.set(skillName, matchedEntry);
  }
  assertCond(missing.length === 0, `missing skills in OpenCode catalog: ${missing.slice(0, 5).join(', ')}`);
  assertCond(shadowed.length === 0, `shadowed or wrong-path skills in OpenCode catalog: ${shadowed.slice(0, 5).join(', ')}`);

  const extDir = path.join(project, '.ai-factory', 'extensions', 'aifhub-extension');
  const injections = manifest.injections || [];
  assertCond(Array.isArray(injections) && injections.length > 0, 'extension manifest injections missing');
  const verifiedInjections = [];
  for (const inj of injections) {
    const target = inj.target;
    const position = inj.position;
    const injFile = path.resolve(extDir, inj.file);
    assertCond(isInsideOrEqual(injFile, extDir) && fs.existsSync(injFile) && fs.statSync(injFile).isFile(), `missing installed injection file for ${target}`);
    const expectedBody = normalizeText(fs.readFileSync(injFile, 'utf8'));
    assertCond(resolved.has(target), `injection target skill missing from catalog: ${target}`);
    const skillText = await fetchSkillText(target, resolved.get(target));
    const actualFragment = extractInjectionFragment(skillText, target, position);
    assertCond(actualFragment !== null, `injection markers missing in OpenCode skill ${target}`);
    assertCond(actualFragment === expectedBody, `injection body mismatch in OpenCode skill ${target}`);
    verifiedInjections.push({
      skill: target,
      path: `.opencode/skills/${target}/SKILL.md`,
      position,
      sha256: createHash('sha256').update(actualFragment, 'utf8').digest('hex'),
      matched: true
    });
  }
  return {
    expectedCount: expectedSkills.length,
    catalogCount: catalog.length,
    matchedCount: resolved.size,
    missingSkills: missing,
    shadowedSkills: shadowed,
    injectionsVerified: verifiedInjections.length,
    injections: verifiedInjections
  };
}

function extractV2ProjectDoc(configSources, projectConfigPath) {
  const target = path.resolve(projectConfigPath);
  const matches = [];
  for (const item of configSources) {
    if (item.type === 'document' && item.path && path.resolve(item.path) === target) {
      matches.push(item.info || {});
    }
  }
  assertCond(matches.length === 1, `expected 1 project config document in V2 /api/config, got ${matches.length}`);
  return matches[0];
}

function canonicalPermissions(rules) {
  if (!Array.isArray(rules)) return [];
  return [...rules].sort((a, b) => {
    const ka = `${a.action || ''}\0${a.resource || ''}\0${a.effect || ''}`;
    const kb = `${b.action || ''}\0${b.resource || ''}\0${b.effect || ''}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

function mapSourceConfig(sourceCfg, variant) {
  const allowed = {
    v2_generated: SUPPORTED_GENERATED_KEYS,
    v2_legacy_rules: SUPPORTED_LEGACY_KEYS,
    v2_native_equivalent: SUPPORTED_NATIVE_KEYS
  }[variant];
  const unmapped = Object.keys(sourceCfg).filter((key) => !allowed.has(key)).sort();
  assertCond(unmapped.length === 0, `unmapped active config keys in ${variant}: ${unmapped.join(', ')}`);
  const mapping = [];
  const expectedNative = {};
  if (Object.prototype.hasOwnProperty.call(sourceCfg, 'mcp')) {
    const mcpObj = sourceCfg.mcp;
    const servers = variant === 'v2_native_equivalent' ? mcpObj.servers : mcpObj;
    assertCond(servers && typeof servers === 'object' && Object.prototype.hasOwnProperty.call(servers, 'aifhub'), `missing aifhub MCP config in ${variant}`);
    expectedNative.mcp = { servers };
    mapping.push({
      sourceField: variant === 'v2_native_equivalent' ? 'mcp.servers.aifhub' : 'mcp.aifhub',
      nativeField: 'mcp.servers.aifhub',
      expected: servers.aifhub
    });
  }
  if (variant === 'v2_legacy_rules') {
    const perms = [];
    for (const [action, effect] of Object.entries(sourceCfg.permission)) {
      assertCond(Object.prototype.hasOwnProperty.call(PERMISSION_ACTION_MAP, action), `unmapped legacy permission action: ${action}`);
      const nativeAction = PERMISSION_ACTION_MAP[action];
      perms.push({ action: nativeAction, resource: '*', effect });
      mapping.push({
        sourceField: `permission.${action}`,
        nativeField: `permissions[action=${nativeAction}]`,
        expected: { action: nativeAction, resource: '*', effect }
      });
    }
    expectedNative.permissions = canonicalPermissions(perms);
  } else if (variant === 'v2_native_equivalent') {
    expectedNative.permissions = canonicalPermissions(sourceCfg.permissions);
    for (const rule of expectedNative.permissions) {
      mapping.push({
        sourceField: `permissions[action=${rule.action}]`,
        nativeField: `permissions[action=${rule.action}]`,
        expected: rule
      });
    }
  }
  return { mapping, expectedNative, unmapped };
}

function detectCliJson(caseRoot, project) {
  const candidates = [
    path.join(caseRoot, 'profile', 'config', 'opencode', 'cli.json'),
    path.join(caseRoot, 'profile', 'data', 'opencode', 'cli.json'),
    path.join(caseRoot, 'profile', 'state', 'opencode', 'cli.json'),
    path.join(project, '.opencode', 'cli.json'),
    path.join(project, 'cli.json')
  ];
  const present = candidates.filter((p) => fs.existsSync(p)).map((p) => toPosixRel(caseRoot, p));
  return { present: present.length > 0, paths: present };
}

function agentFilesInventory(manifest) {
  const counts = {};
  for (const entry of manifest.agentFiles || []) {
    const runtime = entry.runtime || 'unknown';
    counts[runtime] = (counts[runtime] || 0) + 1;
  }
  return counts;
}

async function runSingleDiscoveryCase(
  caseName, versionKey, variant, binary, nodeExe, gitExe, launcher, sourceDir, scratch, tools, pins, row
) {
  log.info(`discovery case start case=${caseName} version=${versionKey} variant=${variant}`);
  const caseRoot = path.join(scratch, caseName);
  const project = path.join(caseRoot, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = isolatedEnv(path.join(caseRoot, 'profile'), nodeExe, gitExe, tools, path.dirname(binary));
  let authHeader = null;
  if (versionKey === 'v2') {
    const password = randomBytes(24).toString('base64url');
    env.OPENCODE_SERVER_PASSWORD = password;
    env.OPENCODE_PASSWORD = password;
    authHeader = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`;
  }

  let version = (await run('opencode version', [binary, '--version'], project, env)).toString('utf8').trim();
  if (version.startsWith('opencode v')) version = version.slice('opencode v'.length);
  assertCond(version === pins.opencode[versionKey].version, 'OpenCode version mismatch');
  await run('git init', [gitExe, 'init', '--quiet', '--template='], project, env);
  await run('ai-factory init', [nodeExe, launcher, 'init', '--agents', 'opencode', '--no-symlinks', '--config'], project, env);
  await run('ai-factory extension add', [nodeExe, launcher, 'extension', 'add', sourceDir], project, env);
  const beforePaths = await verifyRuntimePaths(binary, project, env, caseRoot, { expectDb: versionKey === 'v2' });
  verifyNoAuth(caseRoot, beforePaths);

  const configPath = path.join(project, 'opencode.json');
  const generatedCfg = jsonFile(configPath);
  let activeCfg;
  if (variant === 'v2_legacy_rules') {
    activeCfg = { mcp: generatedCfg.mcp, permission: { ...LEGACY_RULES } };
    fs.writeFileSync(configPath, `${JSON.stringify(activeCfg, null, 2)}\n`, 'utf8');
  } else if (variant === 'v2_native_equivalent') {
    activeCfg = { mcp: { servers: generatedCfg.mcp }, permissions: [...NATIVE_RULES] };
    fs.writeFileSync(configPath, `${JSON.stringify(activeCfg, null, 2)}\n`, 'utf8');
  } else {
    activeCfg = generatedCfg;
  }

  const beforeBytes = fs.readFileSync(configPath);
  const beforeSha = createHash('sha256').update(beforeBytes).digest('hex');

  const manifest = jsonFile(path.join(project, '.ai-factory', 'extensions', 'aifhub-extension', 'extension.json'));
  const expectedSkills = expectedSkillsFromDelivery(path.join(tools, 'ai-factory'), sourceDir);
  const commandModules = verifyCommandModules(project, manifest);
  const planContext = await verifyPlanContextTask(project, nodeExe, launcher, env);

  const nonce = `AIF_CTRL_${randomBytes(12).toString('hex')}`;
  fs.writeFileSync(path.join(project, 'control.txt'), `${nonce}\n`, 'utf8');

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dirQ = encodeURIComponent(project);

  let skillsReport;
  let ctrlOk;
  let commandsCount;
  let agents;
  let apiInfo;
  let pluginsInfo;
  let configCheck;

  await withProcessJob(async (assign) => {
    await spawnInJob([binary, 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: project,
      env,
      assign
    });
    const deadline = Date.now() + 30000;
    let catalog = null;
    let mcpConnected = false;
    let lastMcpState = null;
    while (Date.now() < deadline) {
      try {
        if (versionKey === 'v1') {
          const health = await httpGetJson(`${base}/global/health`, null, 3000);
          if (!health.healthy) {
            await sleep(300);
            continue;
          }
          const sk = await httpGetJson(`${base}/skill`, null, 5000);
          const mc = await httpGetJson(`${base}/mcp`, null, 5000);
          lastMcpState = mc.aifhub?.status ?? null;
          const names = new Set(sk.map((entry) => entry.name));
          if (expectedSkills.every((s) => names.has(s)) && lastMcpState === 'connected') {
            catalog = sk;
            mcpConnected = true;
            break;
          }
        } else {
          const skPayload = await httpGetJson(`${base}/api/skill?directory=${dirQ}`, authHeader, 5000);
          const mcPayload = await httpGetJson(`${base}/api/mcp?directory=${dirQ}`, authHeader, 5000);
          const sk = skPayload.data || [];
          const mcItems = mcPayload.data || [];
          const aifItem = mcItems.find((i) => i.name === 'aifhub');
          lastMcpState = aifItem?.status?.status ?? null;
          const names = new Set(sk.map((entry) => entry.id || entry.name));
          if (expectedSkills.every((s) => names.has(s)) && lastMcpState === 'connected') {
            catalog = sk;
            mcpConnected = true;
            break;
          }
        }
      } catch {
        // retry until deadline
      }
      await sleep(400);
    }
    assertCond(catalog !== null && mcpConnected, `catalog/MCP readiness timed out (last_mcp=${lastMcpState})`);

    if (versionKey === 'v1') {
      skillsReport = await verifySkillsAndInjections(
        'v1', project, expectedSkills, manifest, catalog,
        async (_name, entry) => entry.content || ''
      );
      const ctrlPayload = await httpGetJson(`${base}/file/content?path=control.txt`, null, 10000);
      ctrlOk = normalizeText(ctrlPayload.content || '') === nonce;
      assertCond(ctrlOk, 'OpenCode V1 control file read mismatch');
      const resolvedCfg = await httpGetJson(`${base}/config`, null, 10000);
      commandsCount = (await httpGetJson(`${base}/command`, null, 10000)).length;
      agents = (await httpGetJson(`${base}/agent`, null, 10000)).map((a) => a.name || '').sort();
      const apiDoc = await httpGetJson(`${base}/doc`, null, 10000);
      apiInfo = {
        endpoint: '/doc',
        openapi: apiDoc.openapi,
        pathCount: Object.keys(apiDoc.paths || {}).length
      };
      pluginsInfo = {
        source: 'config.plugin',
        entries: resolvedCfg.plugin || []
      };
      configCheck = {
        schemaAdded: !Object.prototype.hasOwnProperty.call(JSON.parse(beforeBytes.toString('utf8')), '$schema') &&
          Object.prototype.hasOwnProperty.call(resolvedCfg, '$schema'),
        unmappedKeys: [],
        mapping: [{
          sourceField: 'mcp.aifhub',
          nativeField: 'mcp.aifhub',
          expected: activeCfg.mcp.aifhub
        }],
        normalizedDoc: { mcp: resolvedCfg.mcp }
      };
    } else {
      skillsReport = await verifySkillsAndInjections(
        'v2', project, expectedSkills, manifest, catalog,
        async (name) => {
          const resp = await httpGetText(
            `${base}/api/experimental/skill/${encodeURIComponent(name)}/file/SKILL.md?directory=${dirQ}`,
            authHeader, 10000
          );
          return resp.body;
        }
      );
      const ctrlResp = await httpGetText(`${base}/api/fs/read/control.txt?directory=${dirQ}`, authHeader, 10000);
      ctrlOk = normalizeText(ctrlResp.body) === nonce;
      assertCond(ctrlOk, 'OpenCode V2 control file read mismatch');
      const cfgSources = await httpGetJson(`${base}/api/config?directory=${dirQ}`, authHeader, 10000);
      const actualDoc = extractV2ProjectDoc(cfgSources, configPath);
      const { mapping, expectedNative, unmapped } = mapSourceConfig(activeCfg, variant);
      const normalizedActual = { mcp: actualDoc.mcp };
      if (Object.prototype.hasOwnProperty.call(actualDoc, 'permissions')) {
        normalizedActual.permissions = canonicalPermissions(actualDoc.permissions);
      }
      assertCond(deepEqualJson(normalizedActual, expectedNative), `V2 resolved config mismatch for ${variant}`);
      commandsCount = ((await httpGetJson(`${base}/api/command?directory=${dirQ}`, authHeader, 10000)).data || []).length;
      agents = ((await httpGetJson(`${base}/api/agent?directory=${dirQ}`, authHeader, 10000)).data || [])
        .map((a) => a.id || '')
        .sort();
      const apiDoc = await httpGetJson(`${base}/openapi.json`, authHeader, 10000);
      apiInfo = {
        endpoint: '/openapi.json',
        openapi: apiDoc.openapi,
        pathCount: Object.keys(apiDoc.paths || {}).length
      };
      const pluginItems = (await httpGetJson(`${base}/api/plugin?directory=${dirQ}`, authHeader, 10000)).data || [];
      pluginsInfo = {
        source: '/api/plugin',
        count: pluginItems.length,
        entries: pluginItems.map((p) => ({
          id: p.id,
          sourceType: p.source?.type,
          server: Boolean(p.features?.server),
          status: p.state?.status
        }))
      };
      configCheck = {
        schemaAdded: false,
        unmappedKeys: unmapped,
        mapping,
        normalizedDoc: normalizedActual
      };
    }
  });

  const afterBytes = fs.readFileSync(configPath);
  const afterSha = createHash('sha256').update(afterBytes).digest('hex');
  const bytesUnchanged = beforeBytes.equals(afterBytes);
  if (versionKey === 'v1') {
    configCheck.schemaAdded =
      !Object.prototype.hasOwnProperty.call(JSON.parse(beforeBytes.toString('utf8')), '$schema') &&
      Object.prototype.hasOwnProperty.call(JSON.parse(afterBytes.toString('utf8')), '$schema');
  } else {
    assertCond(bytesUnchanged, `V2 opencode.json bytes changed during ${variant}`);
  }

  const afterPaths = await verifyRuntimePaths(binary, project, env, caseRoot, { expectDb: versionKey === 'v2' });
  assertCond(JSON.stringify(afterPaths) === JSON.stringify(beforePaths), 'OpenCode paths changed during discovery');
  verifyNoAuth(caseRoot, afterPaths);

  Object.assign(row, {
    status: 'pass',
    version,
    variant,
    runtimePaths: afterPaths,
    authFilesAbsent: true,
    mcp: { name: 'aifhub', status: 'connected' },
    skills: skillsReport,
    commandModules,
    opencodeCommandsCount: commandsCount,
    planContext,
    controlRead: { matched: ctrlOk, sha256: createHash('sha256').update(nonce, 'utf8').digest('hex') },
    opencodeConfig: {
      beforeSha256: beforeSha,
      afterSha256: afterSha,
      bytesUnchanged,
      ...configCheck
    },
    inventory: {
      agentFiles: agentFilesInventory(manifest),
      delegation: {
        mode: agents.includes('general') || agents.includes('explore') ? 'agent_catalog_present' : 'serial_fallback',
        agents
      },
      plugins: pluginsInfo,
      api: apiInfo,
      cliJson: detectCliJson(caseRoot, project)
    }
  });
  log.info(`discovery case exit case=${caseName} status=pass skills=${skillsReport.matchedCount} injections=${skillsReport.injectionsVerified}`);
}

export async function runDiscovery(pins, result, destination) {
  await runWithIsolatedCleanup({
    prefix: 'aif-oc-disc-',
    pins,
    result,
    destination,
    runBody: async ({ v1, v2, v2Zip, factory, nodeExe, gitExe, scratch }) => {
      const tools = path.join(scratch, 'tools');
      fs.mkdirSync(tools);
      const { binaries, source, stagedFactory, env } = await stageFactoryAndArchive({
        v1, v2, v2Zip, factory, nodeExe, gitExe, scratch, tools, pins, result
      });
      const cmd = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
      const versionOut = (await run(
        'ai-factory shim version',
        [cmd, '/d', '/v:off', '/c', 'ai-factory.cmd --version'],
        scratch,
        env
      )).toString('utf8').trim();
      assertCond(versionOut === pins.aiFactory.version, 'AI Factory CLI version mismatch');

      result.phase = 'discovery';
      const plan = [
        ['v1_generated', 'v1', 'v1_generated'],
        ['v2_generated', 'v2', 'v2_generated'],
        ['v2_legacy_rules', 'v2', 'v2_legacy_rules'],
        ['v2_native_equivalent', 'v2', 'v2_native_equivalent']
      ];
      let firstError = null;
      for (const [caseName, versionKey, variant] of plan) {
        const row = { status: 'in_progress' };
        result.cases[caseName] = row;
        try {
          await runSingleDiscoveryCase(
            caseName, versionKey, variant, binaries[versionKey],
            nodeExe, gitExe, path.join(stagedFactory, LAUNCHER), source, scratch, tools, pins, row
          );
        } catch (error) {
          row.status = 'fail';
          row.error = sanitizedError(error);
          log.error(`discovery case failed case=${caseName} reason=${row.error}`);
          if (firstError === null) firstError = error;
        }
      }
      const legacyRow = result.cases.v2_legacy_rules || {};
      const nativeRow = result.cases.v2_native_equivalent || {};
      if (legacyRow.status === 'pass' && nativeRow.status === 'pass') {
        const equivalent = deepEqualJson(legacyRow.opencodeConfig.normalizedDoc, nativeRow.opencodeConfig.normalizedDoc);
        result.configEquivalence = {
          legacyCase: 'v2_legacy_rules',
          nativeCase: 'v2_native_equivalent',
          equivalent,
          unmappedKeys: [
            ...legacyRow.opencodeConfig.unmappedKeys,
            ...nativeRow.opencodeConfig.unmappedKeys
          ]
        };
        assertCond(equivalent, 'V2 legacy and native equivalent configs normalized differently');
      }
      if (firstError !== null) throw firstError;
    }
  });
}
