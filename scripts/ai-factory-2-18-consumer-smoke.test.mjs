// ai-factory-2-18-consumer-smoke.test.mjs - offline install/update contract coverage
import assert from 'node:assert/strict';
import { validateInstalledPromptAssets, recordPromptBaseline, preservePromptAssets, inventoryPromptAssets } from './prompt-assets.mjs';
import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rename,
  stat,
  writeFile
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AI_FACTORY_2181_EXPLORE_SENTINELS,
  AI_FACTORY_2190_RELEASE_SENTINELS,
  AI_FACTORY_2220_RELEASE_SENTINELS,
  AI_FACTORY_2230_RELEASE_SENTINELS,
  RELEASE_SENTINELS_BY_TARGET,
  CONSUMER_TARGET_KEYS,
  EXPECTED_AI_FACTORY_VERSIONS,
  SMOKE_STATUS,
  aiFactoryVersionIncludesTransfer,
  buildNoShellInvocation,
  createNoShellProcessRunner,
  createTemporaryWorkspaceFactory,
  runAiFactory218ConsumerSmoke,
  summarizeSmokeResult
} from './ai-factory-2-18-consumer-smoke.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const tempRoots = [];
const UI_LANGUAGE_RESOLUTION_CLAUSE = 'Resolve user-facing prose language in this order: use a usable non-empty `language.ui`; otherwise preserve the current conversation language for this response only; use English only when that language is indeterminate. This rule overrides downstream generic English defaults; do not infer from OS locale or persist the inferred choice. On that hard-English fallback, add exactly one concise setup hint only when the output contract permits human-readable prose, before any required final machine-readable block; never add it inside or after `aif-gate-result`, and never alter exact handoffs, fixed commands, paths, keys/enums, or machine-only output.';
const REVIEW_UPSTREAM_SENTINEL = 'AIFHUB_REVIEW_UPSTREAM_SENTINEL';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function createTempRoot(prefix = 'aifhub-218-consumer-test-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

async function writeFixture(root, relativePath, content) {
  const target = path.join(root, ...relativePath.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
  return target;
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function normalizeManifestPath(value) {
  return String(value).replace(/^\.\//, '').replaceAll('\\', '/');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fakeExploreBase(version) {
  if (!CONSUMER_TARGET_KEYS.some((key) => EXPECTED_AI_FACTORY_VERSIONS[key] === version)) {
    return `---\nname: aif-explore\ndescription: Fake AI Factory ${version} base skill.\nallowed-tools: Read\n---\n\n# aif-explore\n`;
  }
  return [
    '---',
    'name: aif-explore',
    `description: Fake AI Factory ${version} base skill.`,
    'allowed-tools: Read Task',
    '---',
    '',
    '# aif-explore',
    '### Persist exploration context',
    AI_FACTORY_2181_EXPLORE_SENTINELS.coherenceHeading,
    '',
    'Delegate the read-only pass to a fresh-context subagent when supported.',
    AI_FACTORY_2181_EXPLORE_SENTINELS.ultraHeading,
    '',
    AI_FACTORY_2181_EXPLORE_SENTINELS.bundleIntegrityOrdering,
    ''
  ].join('\n');
}

// Negative-fixture shape for the off-reference v222 gate tests. Set before
// createHarness so the fake installer and the fake toolchain stay byte-consistent.
let implementFixtureShape = 'default';

// Version-aware sentinel lookup (issue #290 phase 2): reference-path fixtures
// derive their write location from the per-target sentinel record instead of a
// hard-coded 2.22.0 constant.
function releaseSentinelsForVersion(version) {
  const key = Object.keys(RELEASE_SENTINELS_BY_TARGET)
    .find((candidate) => EXPECTED_AI_FACTORY_VERSIONS[candidate] === version);
  return key ? RELEASE_SENTINELS_BY_TARGET[key] : null;
}

function supportsSharedSkills(version) {
  return Boolean(releaseSentinelsForVersion(version)) && version !== EXPECTED_AI_FACTORY_VERSIONS.v219;
}

function fakeImplementBase(version) {
  const base = [
    '---',
    'name: aif-implement',
    `description: Fake AI Factory ${version} implement skill.`,
    'allowed-tools: Read Edit',
    '---',
    '',
    '# aif-implement',
    ''
  ];
  if ([EXPECTED_AI_FACTORY_VERSIONS.v219, EXPECTED_AI_FACTORY_VERSIONS.v220].includes(version)) {
    base.push(
      `**3.1.1: ${AI_FACTORY_2190_RELEASE_SENTINELS.implementReconciliationGate}**`,
      '',
      `On a clear unresolved conflict emit \`${AI_FACTORY_2190_RELEASE_SENTINELS.implementConflictToken}\` and stop.`,
      ''
    );
  }
  const referenceSentinels = releaseSentinelsForVersion(version);
  const referenceForm = referenceSentinels
    && referenceSentinels.implementGateUpstreamPath !== AI_FACTORY_2190_RELEASE_SENTINELS.implementGateUpstreamPath;
  if (referenceForm) {
    // Mirror the real 2.22.0/2.23.0 references architecture: the requirement
    // consistency gate lives in the pinned reference while the conflict token
    // stays in SKILL.md (issue #290).
    base.push(
      `On a clear unresolved conflict emit \`${referenceSentinels.implementConflictToken}\` and stop.`,
      ''
    );
    if (implementFixtureShape === 'skill-only') {
      base.push(`**3.1.1: ${referenceSentinels.implementReconciliationGate}**`, '');
    }
  }
  return base.join('\n');
}

function fakeImplementReference(version) {
  const sentinels = releaseSentinelsForVersion(version);
  if (!sentinels || sentinels.implementGateUpstreamPath === AI_FACTORY_2190_RELEASE_SENTINELS.implementGateUpstreamPath) return null;
  if (implementFixtureShape === 'missing-reference') return null;
  const gate = `**3.1.1: ${sentinels.implementReconciliationGate}**`;
  const body = [
    '---',
    'name: aif-implement reference',
    `description: Fake AI Factory ${version} implement task reference.`,
    '---',
    '',
    '# Implement task',
    'Use /aif-verify. See skills/aif-verify.', '```aif-gate-result', '{"command":"/aif-fix"}', '```',
    '',
    implementFixtureShape === 'skill-only' || implementFixtureShape === 'other-reference' || implementFixtureShape === 'injection-only'
      ? '3.1.1: gate removed'
      : gate,
    ''
  ];
  if (implementFixtureShape === 'duplicate-gate') body.push(gate, '');
  return body.join('\n');
}

function fakeReviewBase(version) {
  return [
    '---',
    'name: aif-review',
    `description: Fake AI Factory ${version} review skill.`,
    'allowed-tools: Read',
    '---',
    '',
    '# aif-review',
    '',
    'Language: `en` (English)',
    'Review with /aif-review.',
    REVIEW_UPSTREAM_SENTINEL,
    ''
  ].join('\n');
}

async function createFakeToolchain(root, key, version) {
  const packageRoot = path.join(root, `ai-factory-${version}`);
  const entrypoint = await writeFixture(
    packageRoot,
    'bin/ai-factory.js',
    `#!/usr/bin/env node\nconsole.log(${JSON.stringify(version)});\n`
  );
  await writeJson(path.join(packageRoot, 'package.json'), {
    name: 'ai-factory',
    version,
    type: 'module',
    bin: { 'ai-factory': './bin/ai-factory.js' }
  });
  await writeFixture(packageRoot, 'skills/aif-explore/SKILL.md', fakeExploreBase(version));
  await writeFixture(packageRoot, 'skills/aif-review/SKILL.md', fakeReviewBase(version));
  await writeFixture(packageRoot, 'skills/aif-implement/SKILL.md', fakeImplementBase(version));
  const reference = fakeImplementReference(version);
  const versionSentinels = releaseSentinelsForVersion(version);
  if (reference !== null && versionSentinels) {
    // Reference-form fixtures write the gate at the target's pinned upstream
    // path (v222/v223 -> references/IMPLEMENT-TASK.md), never a hard-coded
    // 2.22.0 constant.
    await writeFixture(packageRoot, versionSentinels.implementGateUpstreamPath, reference);
  }
  if (version === EXPECTED_AI_FACTORY_VERSIONS.v222 && implementFixtureShape === 'other-reference') {
    // Gate present in a different upstream reference: never satisfies the pinned path.
    const gate = `**3.1.1: ${AI_FACTORY_2220_RELEASE_SENTINELS.implementReconciliationGate}**`;
    await writeFixture(packageRoot, 'skills/aif-implement/references/OTHER.md', `${gate}\n`);
  }
  if (releaseSentinelsForVersion(version)) {
    await writeFixture(
      packageRoot,
      'skills/aif-qa-check/SKILL.md',
      `---\nname: aif-qa-check\ndescription: Fake AI Factory ${version} QA check skill.\n---\n\n# aif-qa-check\n\nBranch-scoped ${AI_FACTORY_2190_RELEASE_SENTINELS.qaCheckBrowserReplay}/TC-NNN.js scripts with history.\n`
    );
    await writeFixture(
      packageRoot,
      AI_FACTORY_2190_RELEASE_SENTINELS.warmupSkillPath,
      `---\nname: aif-warmup\ndescription: Fake AI Factory ${version} warmup skill.\n---\n\n# aif-warmup\n`
    );
  }
  return {
    key,
    command: process.execPath,
    argv: [entrypoint],
    provenanceRoot: packageRoot
  };
}

async function hashFile(filePath) {
  return sha256(await readFile(filePath));
}

async function ensureBaseSkill(projectDir, skillName, version, skillsDir = '.codex/skills') {
  const content = skillName === 'aif-explore'
    ? fakeExploreBase(version)
    : skillName === 'aif-review'
      ? fakeReviewBase(version)
    : skillName === 'aif-implement'
      ? fakeImplementBase(version)
    : `---\nname: ${skillName}\ndescription: Fake AI Factory ${version} base skill.\n---\n\n# ${skillName}\n`;
  await writeFixture(
    projectDir,
    `${skillsDir}/${skillName}/SKILL.md`,
    content.replace('with /aif-review.', 'with $aif-review.')
  );
  if (skillName === 'aif-implement') {
    // Model the real installer copying the implement references architecture:
    // the installed consumer tree carries the pinned gate reference too, so
    // the smoke can verify it on the installed side (issue #290 review).
    const reference = fakeImplementReference(version);
    const sentinels = releaseSentinelsForVersion(version);
    if (reference !== null && sentinels) {
      const gateRelative = sentinels.implementGateUpstreamPath.split('/').slice(1).join('/');
      await writeFixture(projectDir, `${skillsDir}/${gateRelative}`, reference.replace('Use /aif-verify.', 'Use $aif-verify.'));
    }
  }
}

async function applyFakeInjection(projectDir, extensionName, injection, extensionRoot) {
  const { skillsDir } = (await readJson(path.join(projectDir, '.ai-factory.json'))).agents.find(a => a.id === 'codex');
  const targetPath = path.join(projectDir, skillsDir, injection.target, 'SKILL.md');
  let target = await readFile(targetPath, 'utf8');
  const source = await readFile(path.resolve(extensionRoot, normalizeManifestPath(injection.file)), 'utf8');
  const start = `<!-- aif-ext:${extensionName}:${injection.target}:${injection.position}:start -->`;
  const end = `<!-- aif-ext:${extensionName}:${injection.target}:${injection.position}:end -->`;
  const existing = new RegExp(`${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}\\s*`, 'g');
  target = target.replace(existing, '');
  const block = `${start}\n${source.trim()}\n${end}\n\n`;
  target = injection.position === 'append' ? `${target.trimEnd()}\n\n${block}` : `${block}${target}`;
  await writeFile(targetPath, target, 'utf8');
}

async function copyReferencedAsset(sourceRoot, installedRoot, relativePath) {
  const normalized = normalizeManifestPath(relativePath);
  const source = path.resolve(sourceRoot, normalized);
  const target = path.resolve(installedRoot, normalized);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(source, target, { recursive: true, force: true });
}

async function installFakeExtension(projectDir, sourceRoot) {
  const manifest = await readJson(path.join(sourceRoot, 'extension.json'));
  const ledgerPath = path.join(projectDir, '.ai-factory.json');
  const ledger = await readJson(ledgerPath);
  const codex = ledger.agents.find((entry) => entry.id === 'codex');
  const installedRoot = path.join(projectDir, '.ai-factory', 'extensions', manifest.name);
  await rm(installedRoot, { recursive: true, force: true });
  await mkdir(installedRoot, { recursive: true });
  await cp(path.join(sourceRoot, 'extension.json'), path.join(installedRoot, 'extension.json'));

  const assetPaths = new Set([
    ...(manifest.skills ?? []),
    ...(manifest.injections ?? []).map((entry) => entry.file),
    ...(manifest.agentFiles ?? []).map((entry) => entry.source),
    ...(manifest.name === 'aifhub-extension' ? ['skills/shared', 'injections/references', 'docs/workflow-mechanics.md', 'docs/isolated-execution.md', 'docs/validation-providers.md'] : [])
  ]);
  for (const assetPath of assetPaths) {
    await copyReferencedAsset(sourceRoot, installedRoot, assetPath);
  }

  for (const skillPath of manifest.skills ?? []) {
    const skillName = path.basename(normalizeManifestPath(skillPath));
    const target = path.join(projectDir, codex.skillsDir, skillName);
    await rm(target, { recursive: true, force: true });
    await cp(path.resolve(sourceRoot, normalizeManifestPath(skillPath)), target, { recursive: true });
    if (!codex.installedSkills.includes(skillName)) codex.installedSkills.push(skillName);
  }

  for (const agentFile of (manifest.agentFiles ?? []).filter((entry) => entry.runtime === 'codex')) {
    const source = path.resolve(sourceRoot, normalizeManifestPath(agentFile.source));
    const target = path.join(projectDir, codex.agentsDir, agentFile.target);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target, { force: true });
    const digest = sha256(Buffer.concat([Buffer.from(`path:${agentFile.target}\n`), await readFile(source), Buffer.from('\n')]));
    if (!codex.installedAgentFiles.includes(agentFile.target)) codex.installedAgentFiles.push(agentFile.target);
    codex.agentFileSources[agentFile.target] = {
      kind: 'extension',
      sourcePath: agentFile.source,
      extensionName: manifest.name
    };
    codex.managedAgentFiles[agentFile.target] = {
      sourceHash: digest,
      installedHash: digest
    };
  }

  for (const injection of manifest.injections ?? []) {
    await applyFakeInjection(projectDir, manifest.name, injection, sourceRoot);
  }

  const existingIndex = (ledger.extensions ?? []).findIndex((entry) => entry.name === manifest.name);
  const record = {
    name: manifest.name,
    version: manifest.version,
    source: sourceRoot,
    replacedSkills: []
  };
  if (existingIndex >= 0) ledger.extensions[existingIndex] = record;
  else ledger.extensions.push(record);
  codex.installedSkills.sort();
  codex.installedAgentFiles.sort();
  await writeJson(ledgerPath, ledger);
}

async function fakeInit(projectDir, version, cliArgs, manifest) {
  const skillsIndex = cliArgs.indexOf('--skills');
  const requested = skillsIndex >= 0 ? cliArgs[skillsIndex + 1] : 'all';
  const injectionTargets = [...new Set((manifest.injections ?? []).map((entry) => entry.target))].sort();
  const selectedSkills = requested === 'all'
    ? [...new Set([...injectionTargets, 'aif-loop', ...(aiFactoryVersionIncludesTransfer(version) ? ['aif-transfer'] : [])])].sort()
    : requested.split(',').filter(Boolean).sort();
  const shared = supportsSharedSkills(version)
    && await stat(path.join(projectDir, '.agents')).then(s => s.isDirectory()).catch(() => false);
  const skillsDir = shared ? '.agents/skills' : '.codex/skills';
  for (const skillName of selectedSkills) await ensureBaseSkill(projectDir, skillName, version, skillsDir);
  await mkdir(path.join(projectDir, '.codex', 'agents'), { recursive: true });
  await writeFixture(
    projectDir,
    '.ai-factory/config.yaml',
    'version: 1\npaths:\n  plans: .ai-factory/plans\n  tasks: .ai-factory/tasks\n  research: .ai-factory/RESEARCH.md\n'
  );
  await writeJson(path.join(projectDir, '.ai-factory.json'), {
    version,
    agents: [{
      id: 'codex',
      skillsDir,
      installedSkills: selectedSkills,
      managedSkills: {},
      agentsDir: '.codex/agents',
      installedAgentFiles: [],
      agentFileSources: {},
      managedAgentFiles: {},
      mcp: {}
    }],
    extensions: []
  });
}

async function fakeOpenSpecMode(projectDir) {
  const configPath = path.join(projectDir, '.ai-factory', 'config.yaml');
  const current = await readFile(configPath, 'utf8');
  const withoutAifhub = current.replace(/\naifhub:\n(?:  .*\n)*/g, '\n');
  await writeFile(
    configPath,
    `${withoutAifhub.trimEnd()}\naifhub:\n  tools:\n    openspec: true\n    hlv: false\n    lekalo: false\n  openspec:\n    installSkills: false\n`,
    'utf8'
  );
}

function successfulProcess(stdout = '') {
  return {
    exitCode: 0,
    processCode: null,
    signal: null,
    timedOut: false,
    stdout,
    stderr: '',
    adapter: 'injected-fake-executor',
    shell: false
  };
}

function createFakeExecutor({
  manifest,
  trace = [],
  reportedVersions = {},
  failWhen,
  targetedNoop = false,
  mutateInstalledInjection,
  mutateInstalledReference
} = {}) {
  const calls = [];
  const runner = async (request) => {
    const cliArgs = request.cliArgs ?? [];
    const call = { toolchain: request.logicalToolchain, cliArgs: [...cliArgs] };
    calls.push(call);
    trace.push({ type: 'command', ...call });
    const failure = failWhen?.(call);
    if (failure) return failure;

    const version = EXPECTED_AI_FACTORY_VERSIONS[request.logicalToolchain] ?? EXPECTED_AI_FACTORY_VERSIONS.v218;
    if (cliArgs.length === 1 && cliArgs[0] === '--version') {
      return successfulProcess(`${reportedVersions[request.logicalToolchain] ?? version}\n`);
    }
    if (cliArgs[0] === 'init') {
      await fakeInit(request.cwd, version, cliArgs, manifest);
      return successfulProcess();
    }
    if (cliArgs[0] === 'aifhub-mode' && cliArgs[1] === 'openspec') {
      await fakeOpenSpecMode(request.cwd);
      return successfulProcess('{"mode":"openspec"}\n');
    }
    if (cliArgs[0] === 'extension' && cliArgs[1] === 'add') {
      await installFakeExtension(request.cwd, cliArgs[2]);
      await mutateInstalledInjection?.({ projectDir: request.cwd, stage: 'clean-install' });
      await mutateInstalledReference?.({ projectDir: request.cwd, stage: 'clean-install' });
      return successfulProcess();
    }
    if (cliArgs[0] === 'update' && cliArgs[1] === '--force') {
      const ledgerPath = path.join(request.cwd, '.ai-factory.json');
      const ledger = await readJson(ledgerPath);
      ledger.version = version;
      if (supportsSharedSkills(version)
        && await stat(path.join(request.cwd, '.agents')).then(s => s.isDirectory()).catch(() => false)) {
        const codex = ledger.agents.find(a => a.id === 'codex');
        if (codex.skillsDir !== '.agents/skills') {
          await rename(path.join(request.cwd, codex.skillsDir), path.join(request.cwd, '.agents/skills'));
          codex.skillsDir = '.agents/skills';
        }
      }
      await writeJson(ledgerPath, ledger);
      const injectionTargets = [...new Set((manifest.injections ?? []).map((entry) => entry.target))].sort();
      for (const skillName of injectionTargets) {
        await ensureBaseSkill(request.cwd, skillName, version, ledger.agents.find(a => a.id === 'codex').skillsDir);
      }
      trace.push({
        type: 'base-refresh-complete',
        version,
        skills: injectionTargets
      });
      for (const extension of ledger.extensions) {
        trace.push({ type: 'extension-reapply-start', name: extension.name });
        await installFakeExtension(request.cwd, extension.source);
      }
      await mutateInstalledInjection?.({ projectDir: request.cwd, stage: 'global-update' });
      await mutateInstalledReference?.({ projectDir: request.cwd, stage: 'global-update' });
      return successfulProcess();
    }
    if (
      cliArgs[0] === 'extension'
      && cliArgs[1] === 'update'
      && cliArgs[2] === 'aifhub-extension'
      && cliArgs[3] === '--force'
    ) {
      if (!targetedNoop) {
        const ledger = await readJson(path.join(request.cwd, '.ai-factory.json'));
        const codex = ledger.agents.find(agent => agent.id === 'codex');
        const target = manifest.agentFiles.find(file => file.runtime === 'codex').target;
        const bytes = await readFile(path.join(request.cwd, codex.agentsDir, target));
        const digest = sha256(Buffer.concat([Buffer.from(`path:${target}\n`), bytes, Buffer.from('\n')]));
        assert.deepEqual(codex.managedAgentFiles[target], { sourceHash: digest, installedHash: digest });
        const record = ledger.extensions.find((entry) => entry.name === 'aifhub-extension');
        await installFakeExtension(request.cwd, record.source);
        await mutateInstalledInjection?.({ projectDir: request.cwd, stage: 'targeted-update' });
        await mutateInstalledReference?.({ projectDir: request.cwd, stage: 'targeted-update' });
      }
      return successfulProcess();
    }
    return {
      ...successfulProcess(),
      exitCode: 1,
      stderr: `Unsupported fake command: ${cliArgs.join(' ')}`
    };
  };
  runner.calls = calls;
  return runner;
}

async function createHarness({
  reportedVersions,
  failWhen,
  targetedNoop = false,
  mutateInstalledInjection,
  mutateInstalledReference,
  target = 'v218',
  sharedCodex = false
} = {}) {
  const root = await createTempRoot();
  const manifest = await readJson(path.join(REPO_ROOT, 'extension.json'));
  const toolchains = {
    v217: await createFakeToolchain(root, 'v217', EXPECTED_AI_FACTORY_VERSIONS.v217),
    [target]: await createFakeToolchain(root, target, EXPECTED_AI_FACTORY_VERSIONS[target])
  };
  const trace = [];
  const runner = createFakeExecutor({
    manifest,
    trace,
    reportedVersions,
    failWhen,
    targetedNoop,
    mutateInstalledInjection,
    mutateInstalledReference
  });
  const baseFactory = createTemporaryWorkspaceFactory({ temporaryRoot: root });
  const workspaceFactory = async (label) => {
    trace.push({ type: 'workspace', label });
    const workspace = await baseFactory(label);
    if (sharedCodex) await mkdir(path.join(workspace.projectDir, '.agents'), { recursive: true });
    return workspace;
  };
  return { root, manifest, toolchains, trace, runner, workspaceFactory };
}

async function mutateReviewMarkerShape(projectDir, shape) {
  const target = path.join(projectDir, '.codex', 'skills', 'aif-review', 'SKILL.md');
  const start = '<!-- aif-ext:aifhub-extension:aif-review:prepend:start -->';
  const end = '<!-- aif-ext:aifhub-extension:aif-review:prepend:end -->';
  let content = await readFile(target, 'utf8');

  if (shape === 'duplicate') {
    content = content.replace(end, `${end}\n${start}\n# duplicate\n${end}`);
  } else if (shape === 'reversed') {
    content = content.replace(start, '__AIFHUB_START__').replace(end, start).replace('__AIFHUB_START__', end);
  } else if (shape === 'nested') {
    content = content.replace(start, `${start}\n${start}`).replace(end, `${end}\n${end}`);
  } else if (shape === 'incomplete') {
    content = content.replace(end, '');
  } else {
    throw new Error(`Unsupported marker fixture: ${shape}`);
  }

  await writeFile(target, content, 'utf8');
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('AI Factory 2.18/2.19 consumer compatibility smoke', () => {
  it('reapplies the short kernel twice with stable references and exact outside-marker bytes', async () => {
    const harness = await createHarness();
    const projectDir = path.join(harness.root, 'repeat-update');
    const manifest = await readJson(path.join(REPO_ROOT, 'extension.json'));
    await mkdir(projectDir, { recursive: true });
    await fakeInit(projectDir, EXPECTED_AI_FACTORY_VERSIONS.v218, ['init'], manifest);
    await installFakeExtension(projectDir, REPO_ROOT);
    const injection = manifest.injections.find(i => i.target === 'aif-implement');
    const file = path.join(projectDir, '.codex/skills/aif-implement/SKILL.md');
    const end = '<!-- aif-ext:aifhub-extension:aif-implement:prepend:end -->';
    let initial = await readFile(file, 'utf8');
    initial = initial.slice(0, initial.indexOf(end) + end.length) + '\n\nuser outside marker\r\n' + initial.slice(initial.indexOf(end) + end.length + 2);
    await writeFile(file, initial);
    const outside = value => value.slice(value.indexOf(end) + end.length);
    await recordPromptBaseline(projectDir);
    const before = await inventoryPromptAssets(projectDir);
    for (let i = 0; i < 2; i++) {
      assert.equal(await preservePromptAssets(projectDir), null);
      await applyFakeInjection(projectDir, 'aifhub-extension', injection, REPO_ROOT);
      const current = await readFile(file, 'utf8');
      assert.equal(current, initial);
      assert.equal(outside(current), outside(initial));
      await validateInstalledPromptAssets(projectDir);
      assert.deepEqual(await inventoryPromptAssets(projectDir), before);
    }
  });

  it('rejects an update whose installed mode reference was omitted', async () => {
    const harness = await createHarness({ mutateInstalledInjection: async ({ projectDir, stage }) => {
      if (stage === 'global-update') await rm(path.join(projectDir, '.ai-factory/extensions/aifhub-extension/injections/references/aif-implement/classic-sdd.md'));
    } });
    const result = await runAiFactory218ConsumerSmoke({ toolchains: harness.toolchains, extensionRoot: REPO_ROOT,
      runner: harness.runner, workspaceFactory: harness.workspaceFactory, timeoutMs: 5_000, networkEnabled: false, evidence: 'deterministic' });
    assert.equal(result.status, SMOKE_STATUS.FAIL);
    assert.equal(result.failure.code, 'installed-prompt-reference-unresolved');
  });

  it('uses injected 2.17.0/2.18.1 executors for clean, global, and exact targeted update contracts', async () => {
    const harness = await createHarness();
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      networkEnabled: false,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.PASS, `failure=${JSON.stringify(result.failure ?? null)}`);
    assert.equal(result.evidence, 'deterministic');
    assert.equal(result.provesReleaseOrDeployment, false);
    assert.equal(result.versions.v217.reported, '2.17.0');
    assert.equal(result.versions.v218.expected, '2.18.1');
    assert.equal(result.versions.v218.reported, '2.18.1');
    assert.equal(result.versions.v218.provenance.packageVersion, '2.18.1');
    assert.equal(result.flows.cleanInstall.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.targetedUpdate.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.cleanInstall.transfer.fileCount, 1);
    assert.equal(result.flows.cleanInstall.transfer.owner, 'upstream');
    assert.equal(result.flows.globalUpdate.transfer.fileCount, 0);
    assert.equal(result.flows.globalUpdate.transfer.owner, 'not-selected');
    assert.equal(result.flows.targetedUpdate.transfer.fileCount, 0);
    const baselinePromptLanguage = result.flows.cleanInstall.promptLanguage;
    assert.ok(baselinePromptLanguage, 'cleanInstall should expose bounded prompt-language inspection');
    for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
      const promptLanguage = result.flows[flow].promptLanguage;
      assert.ok(promptLanguage, `${flow} should expose bounded prompt-language inspection`);
      assert.deepEqual(result.flows[flow].upstreamExplore, {
        upstreamVersion: '2.18.1',
        injectionMarkerCount: 1,
        coherenceHeadingCount: 1,
        taskCapabilityCount: 1,
        bundleIntegrityOrderingCount: 1,
        upstreamDigest: result.flows.cleanInstall.upstreamExplore.upstreamDigest
      });
      assert.deepEqual(promptLanguage, {
        target: 'aif-review',
        languageUiState: 'missing',
        startMarkerCount: 1,
        endMarkerCount: 1,
        markerPairCount: 1,
        clauseCount: 1,
        clauseInsidePair: true,
        clauseBeforeUpstream: true,
        upstreamSentinelCount: 1,
        upstreamDigest: baselinePromptLanguage.upstreamDigest,
        packagedPolicyDigest: baselinePromptLanguage.packagedPolicyDigest
      });
      assert.match(promptLanguage.upstreamDigest, /^[a-f0-9]{64}$/);
      assert.match(promptLanguage.packagedPolicyDigest, /^[a-f0-9]{64}$/);
    }
    assert.equal(result.flows.globalUpdate.preservation.artifactCount, 8);
    assert.equal(result.flows.targetedUpdate.preservation.artifactCount, 8);
    const expectedArtifactShapes = {
      classic: {
        shape: 'classic-pair',
        planDir: '.ai-factory/plans/classic-smoke',
        companionCount: 1
      },
      ultra: {
        shape: 'ultra-valid',
        markerCount: 1,
        phaseCount: 1
      }
    };
    assert.deepEqual(result.flows.globalUpdate.preservation.artifactShapes, expectedArtifactShapes);
    assert.deepEqual(result.flows.targetedUpdate.preservation.artifactShapes, expectedArtifactShapes);
    assert.notEqual(result.flows.targetedUpdate.staleHash, result.flows.targetedUpdate.targetHash);
    assert.equal(result.flows.targetedUpdate.sourceHash, result.flows.targetedUpdate.targetHash);
    assert.deepEqual(result.flows.targetedUpdate.exactCommand, [
      'extension',
      'update',
      'aifhub-extension',
      '--force'
    ]);

    const identityEvent = result.events.find((entry) => entry.step === 'identity-complete-before-project-mutation');
    const cleanInitEvent = result.events.find((entry) => entry.step === 'init-2.18');
    const preservationSnapshot = result.events.find((entry) => entry.step === 'preservation-snapshot');
    const globalRecorded = result.events.find((entry) => entry.step === 'contract-assertions-recorded');
    const dummyAdd = result.events.find((entry) => entry.step === 'dummy-extension-add-after-global');
    const staleEvent = result.events.find((entry) => entry.step === 'dummy-snapshotted-and-agent-staled');
    const targetedCommand = result.events.find((entry) => entry.step === 'exact-targeted-extension-update');
    assert.ok(identityEvent.sequence < cleanInitEvent.sequence);
    assert.equal(preservationSnapshot.logPrefix, '[FIX:issue-152]');
    assert.deepEqual(preservationSnapshot.artifactShapes, expectedArtifactShapes);
    assert.ok(globalRecorded.sequence < dummyAdd.sequence);
    assert.ok(dummyAdd.sequence < staleEvent.sequence);
    assert.ok(staleEvent.sequence < targetedCommand.sequence);

    const firstWorkspaceIndex = harness.trace.findIndex((entry) => entry.type === 'workspace');
    assert.deepEqual(harness.trace.slice(0, firstWorkspaceIndex).map((entry) => entry.cliArgs), [
      ['--version'],
      ['--version']
    ]);
    const exactTargetedCalls = harness.runner.calls.filter((entry) => (
      entry.toolchain === 'v218'
      && entry.cliArgs.join('\0') === ['extension', 'update', 'aifhub-extension', '--force'].join('\0')
    ));
    assert.equal(exactTargetedCalls.length, 1);
    const baseRefreshIndex = harness.trace.findIndex((entry) => entry.type === 'base-refresh-complete');
    const extensionReapplyIndex = harness.trace.findIndex((entry) => entry.type === 'extension-reapply-start');
    assert.ok(baseRefreshIndex >= 0);
    assert.ok(baseRefreshIndex < extensionReapplyIndex, 'Global update must refresh the current base before reapplying injections.');
    assert.equal(
      harness.runner.calls.some((entry) => ['npm', 'npx', 'pnpm', 'yarn'].includes(entry.cliArgs[0])),
      false,
      'The harness must not acquire or download toolchains.'
    );

    const serialized = JSON.stringify(summarizeSmokeResult(result));
    assert.doesNotMatch(serialized, new RegExp(escapeRegExp(harness.root), 'i'));
    assert.doesNotMatch(serialized, new RegExp(escapeRegExp(REPO_ROOT), 'i'));
  });

  it('rejects duplicate, reversed, nested, and incomplete managed marker pairs with bounded codes', async () => {
    const fixtures = [
      ['duplicate', 'injection-marker-pair-duplicate'],
      ['reversed', 'injection-marker-pair-reversed'],
      ['nested', 'injection-marker-pair-nested'],
      ['incomplete', 'injection-marker-pair-incomplete']
    ];

    for (const [shape, expectedCode] of fixtures) {
      const harness = await createHarness({
        mutateInstalledInjection: async ({ projectDir, stage }) => {
          if (stage === 'clean-install') await mutateReviewMarkerShape(projectDir, shape);
        }
      });
      const result = await runAiFactory218ConsumerSmoke({
        toolchains: harness.toolchains,
        extensionRoot: REPO_ROOT,
        runner: harness.runner,
        workspaceFactory: harness.workspaceFactory,
        timeoutMs: 5_000,
        networkEnabled: false,
        evidence: 'deterministic'
      });

      assert.equal(result.status, SMOKE_STATUS.FAIL, `shape=${shape}`);
      assert.equal(result.failure.flow, 'clean-install', `shape=${shape}`);
      assert.equal(result.failure.code, expectedCode, `shape=${shape}`);
      assert.deepEqual(result.failure.details, { target: 'aif-review', shape });

      const serialized = JSON.stringify(summarizeSmokeResult(result));
      assert.doesNotMatch(serialized, new RegExp(escapeRegExp(harness.root), 'i'));
      assert.doesNotMatch(serialized, new RegExp(escapeRegExp(REPO_ROOT), 'i'));
      assert.doesNotMatch(serialized, new RegExp(escapeRegExp(UI_LANGUAGE_RESOLUTION_CLAUSE)));
      assert.doesNotMatch(serialized, new RegExp(REVIEW_UPSTREAM_SENTINEL));
    }
  });

  it('keeps 2.18.0 as the stable transfer boundary while targeting 2.18.1 or 2.19.0', () => {
    assert.equal(EXPECTED_AI_FACTORY_VERSIONS.v218Boundary, '2.18.0');
    assert.equal(EXPECTED_AI_FACTORY_VERSIONS.v218, '2.18.1');
    assert.equal(EXPECTED_AI_FACTORY_VERSIONS.v219, '2.19.0');
    assert.deepEqual([...CONSUMER_TARGET_KEYS], ['v218', 'v219', 'v220', 'v222', 'v223', 'v224', 'v225']);
    assert.equal(EXPECTED_AI_FACTORY_VERSIONS.v220, '2.20.0');
    assert.equal(EXPECTED_AI_FACTORY_VERSIONS.v222, '2.22.0');
    assert.equal(EXPECTED_AI_FACTORY_VERSIONS.v223, '2.23.0');
    assert.equal(RELEASE_SENTINELS_BY_TARGET.v220, RELEASE_SENTINELS_BY_TARGET.v219);
    assert.equal(RELEASE_SENTINELS_BY_TARGET.v219.implementGateUpstreamPath, 'skills/aif-implement/SKILL.md');
    assert.equal(RELEASE_SENTINELS_BY_TARGET.v222.implementGateUpstreamPath, 'skills/aif-implement/references/IMPLEMENT-TASK.md');
    // 2.23.0 keeps the contract layer byte-identical to 2.22.0, so the v223
    // sentinel record is the same reference-path binding (issue #290 phase 2).
    assert.equal(RELEASE_SENTINELS_BY_TARGET.v223, RELEASE_SENTINELS_BY_TARGET.v222);
    assert.equal(RELEASE_SENTINELS_BY_TARGET.v223, AI_FACTORY_2230_RELEASE_SENTINELS);
    assert.equal(RELEASE_SENTINELS_BY_TARGET.v223.implementGateUpstreamPath, 'skills/aif-implement/references/IMPLEMENT-TASK.md');
    assert.equal(aiFactoryVersionIncludesTransfer('2.17.0'), false);
    assert.equal(aiFactoryVersionIncludesTransfer('2.18.0'), true);
    assert.equal(aiFactoryVersionIncludesTransfer('2.18.1'), true);
    assert.equal(aiFactoryVersionIncludesTransfer('2.19.0'), true);
    assert.equal(aiFactoryVersionIncludesTransfer('2.22.0'), true);
    assert.equal(aiFactoryVersionIncludesTransfer('2.23.0'), true);
    assert.equal(aiFactoryVersionIncludesTransfer('2.18.1-rc.1'), false);
    assert.equal(aiFactoryVersionIncludesTransfer('latest'), false);
  });

  for (const [target, version] of [['v223', '2.23.0'], ['v224', '2.24.0'], ['v225', '2.25.0']]) {
    it(`runs the same consumer contracts against an injected ${version} target toolchain`, async () => {
      const harness = await createHarness({ target });
      const result = await runAiFactory218ConsumerSmoke({
        toolchains: harness.toolchains,
        extensionRoot: REPO_ROOT,
        runner: harness.runner,
        workspaceFactory: harness.workspaceFactory,
        timeoutMs: 5_000,
        evidence: 'deterministic'
      });

      assert.equal(result.status, SMOKE_STATUS.PASS, `failure=${JSON.stringify(result.failure ?? null)}`);
      assert.equal(result.versions.v217.reported, '2.17.0');
      assert.equal(result.versions[target].expected, version);
      assert.equal(result.versions[target].reported, version);
      assert.equal(result.flows.cleanInstall.version, version);
      assert.equal(result.flows.globalUpdate.toVersion, version);
      assert.equal(result.flows.cleanInstall.status, SMOKE_STATUS.PASS);
      assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.PASS);
      assert.equal(result.flows.targetedUpdate.status, SMOKE_STATUS.PASS);
      assert.ok(result.events.some((entry) => entry.step === `init-${version.slice(0, -2)}`), `${target} init event`);
      for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
        assert.equal(result.flows[flow].upstreamExplore.upstreamVersion, version);
        assert.equal(result.flows[flow].upstreamExplore.injectionMarkerCount, 1);
        assert.equal(result.flows[flow].upstreamImplement.upstreamVersion, version);
        assert.equal(result.flows[flow].upstreamImplement.injectionMarkerCount, 1);
        // Path-aware binding carried over from 2.22.0: the gate lives in the
        // pinned reference, the conflict token stays on SKILL.md, and the
        // installed consumer copy of the reference is verified in every flow.
        assert.equal(result.flows[flow].upstreamImplement.reconciliationGatePath, 'skills/aif-implement/references/IMPLEMENT-TASK.md');
        assert.equal(result.flows[flow].upstreamImplement.reconciliationGateCount, 1);
        assert.ok(result.flows[flow].upstreamImplement.installedGateDigest, 'installed gate reference must be verified and recorded');
        assert.ok(result.flows[flow].upstreamImplement.conflictTokenCount >= 1);
        assert.ok(result.flows[flow].releaseSurface.browserReplayCount >= 1);
        assert.equal(result.flows[flow].releaseSurface.warmupSkillPresent, true);
      }
    });
  }

  for (const shape of ['installed-reference-missing', 'installed-reference-drift', 'wire-command-drift']) {
    it('rejects a broken installed v225 gate reference: ' + shape, async () => {
      const harness = await createHarness({
        target: 'v225',
        mutateInstalledReference: async ({ projectDir }) => {
          const codex = (await readJson(path.join(projectDir, '.ai-factory.json'))).agents.find(a => a.id === 'codex');
          const installed = path.join(projectDir, codex.skillsDir, 'aif-implement', 'references', 'IMPLEMENT-TASK.md');
          if (shape === 'installed-reference-missing') {
            await rm(installed, { force: true });
          } else if (shape === 'wire-command-drift') {
            await writeFile(installed, (await readFile(installed, 'utf8')).replace('/aif-fix', '$aif-fix'));
          } else {
            await writeFile(installed, (await readFile(installed, 'utf8')).replace('3.1.1', '3.1.2'), 'utf8');
          }
        }
      });
      const result = await runAiFactory218ConsumerSmoke({
        toolchains: harness.toolchains,
        extensionRoot: REPO_ROOT,
        runner: harness.runner,
        workspaceFactory: harness.workspaceFactory,
        timeoutMs: 5_000,
        evidence: 'deterministic'
      });
      assert.equal(result.status, SMOKE_STATUS.FAIL, `shape=${shape}`);
      assert.equal(
        result.failure.code,
        shape === 'installed-reference-missing' ? 'missing-installed-implement-gate-source' : 'installed-implement-gate-bytes-changed',
        `shape=${shape}`
      );
    });
  }

  it('R5 detects a lost Codex preference after the AI Factory update', async () => {
    const harness = await createHarness({
      target: 'v222',
      mutateInstalledReference: async ({ projectDir, stage }) => {
        if (stage !== 'global-update') return;
        const file = path.join(projectDir, '.ai-factory.json');
        const ledger = await readJson(file);
        delete ledger.agents.find(agent => agent.id === 'codex').mcp.playwright;
        await writeJson(file, ledger);
      }
    });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });
    assert.equal(result.status, SMOKE_STATUS.FAIL);
    assert.equal(result.failure.code, 'ledger-preference-changed');
  });

  it('detects a lost dispatch preference after the AI Factory update', async () => {
    const harness = await createHarness({
      target: 'v224',
      mutateInstalledReference: async ({ projectDir, stage }) => {
        if (stage !== 'global-update') return;
        const file = path.join(projectDir, '.ai-factory.json');
        const ledger = await readJson(file);
        delete ledger.phases;
        await writeJson(file, ledger);
      }
    });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });
    assert.equal(result.status, SMOKE_STATUS.FAIL);
    assert.equal(result.failure.code, 'ledger-preference-changed');
  });

  it('rejects a raw TOML digest in the managed Codex file ledger even when the file matches', async () => {
    const harness = await createHarness({
      target: 'v225',
      mutateInstalledReference: async ({ projectDir }) => {
        const file = path.join(projectDir, '.ai-factory.json');
        const ledger = await readJson(file);
        const codex = ledger.agents.find(agent => agent.id === 'codex');
        const [target] = Object.keys(codex.managedAgentFiles);
        codex.managedAgentFiles[target].installedHash = await hashFile(path.join(projectDir, codex.agentsDir, target));
        await writeJson(file, ledger);
      }
    });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });
    assert.equal(result.status, SMOKE_STATUS.FAIL);
    assert.equal(result.failure.code, 'managed-agent-ledger-mismatch');
  });

  it('runs the v223 consumer contracts through the shared .agents/skills route', async () => {
    const harness = await createHarness({ target: 'v223', sharedCodex: true });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.PASS, `failure=${JSON.stringify(result.failure ?? null)}`);
    for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
      assert.equal(result.flows[flow].status, SMOKE_STATUS.PASS, `flow=${flow}`);
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGatePath, 'skills/aif-implement/references/IMPLEMENT-TASK.md');
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGateCount, 1);
      assert.ok(result.flows[flow].upstreamImplement.installedGateDigest, `flow=${flow}: installed gate reference must be verified`);
      assert.ok(result.flows[flow].releaseSurface.browserReplayCount >= 1);
      assert.equal(result.flows[flow].releaseSurface.warmupSkillPresent, true);
    }
  });

  it('rejects two bound consumer target toolchains including v225 before any project mutation', async () => {
    const harness = await createHarness({ target: 'v224' });
    harness.toolchains.v225 = await createFakeToolchain(harness.root, 'v225', EXPECTED_AI_FACTORY_VERSIONS.v225);
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.flow, 'preflight');
    assert.equal(result.failure.code, 'ambiguous-target-toolchain');
    assert.deepEqual(result.failure.details, { candidates: ['v224', 'v225'] });
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
    assert.equal(harness.runner.calls.length, 0);
  });

  it('runs the same consumer contracts against an injected 2.22.0 target toolchain', async () => {
    const harness = await createHarness({ target: 'v222' });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.PASS, `failure=${JSON.stringify(result.failure ?? null)}`);
    assert.equal(result.versions.v217.reported, '2.17.0');
    assert.equal(result.versions.v222.expected, '2.22.0');
    assert.equal(result.versions.v222.reported, '2.22.0');
    assert.equal(result.flows.cleanInstall.version, '2.22.0');
    assert.equal(result.flows.globalUpdate.toVersion, '2.22.0');
    assert.equal(result.flows.cleanInstall.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.targetedUpdate.status, SMOKE_STATUS.PASS);
    assert.ok(result.events.some((entry) => entry.step === 'init-2.22'), 'v222 target must record the init-2.22 step');
    for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
      assert.equal(result.flows[flow].upstreamExplore.upstreamVersion, '2.22.0');
      assert.equal(result.flows[flow].upstreamExplore.injectionMarkerCount, 1);
      assert.equal(result.flows[flow].upstreamImplement.upstreamVersion, '2.22.0');
      assert.equal(result.flows[flow].upstreamImplement.injectionMarkerCount, 1);
      // Path-aware binding: the gate lives in the pinned reference, the conflict
      // token stays on SKILL.md. The installed consumer copy of that reference
      // is verified too (existence plus byte equality), not only upstream.
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGatePath, 'skills/aif-implement/references/IMPLEMENT-TASK.md');
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGateCount, 1);
      assert.ok(result.flows[flow].upstreamImplement.installedGateDigest, 'installed gate reference must be verified and recorded');
      assert.ok(result.flows[flow].upstreamImplement.conflictTokenCount >= 1);
      assert.ok(result.flows[flow].releaseSurface.browserReplayCount >= 1);
      assert.equal(result.flows[flow].releaseSurface.warmupSkillPresent, true);
    }
  });

  for (const shape of ['skill-only', 'other-reference', 'injection-only', 'missing-reference', 'duplicate-gate']) {
    it('rejects an off-reference v222 gate: ' + shape, async () => {
      implementFixtureShape = shape;
      try {
        const harness = await createHarness({
          target: 'v222',
          mutateInstalledInjection: shape === 'injection-only'
            ? async ({ projectDir, stage }) => {
                // Gate carried only inside the managed marker block of the
                // installed consumer copy; the pinned upstream reference has
                // none, so the smoke must still fail closed (issue #290).
                if (stage !== 'clean-install') return;
                const codex = (await readJson(path.join(projectDir, '.ai-factory.json'))).agents.find(a => a.id === 'codex');
                const installed = path.join(projectDir, codex.skillsDir, 'aif-implement', 'SKILL.md');
                const start = '<!-- aif-ext:aifhub-extension:aif-implement:prepend:start -->';
                const content = await readFile(installed, 'utf8');
                assert.ok(content.includes(start), 'fixture requires the managed marker pair');
                await writeFile(
                  installed,
                  content.replace(start, `${start}\n**3.1.1: ${AI_FACTORY_2220_RELEASE_SENTINELS.implementReconciliationGate}**`),
                  'utf8'
                );
              }
            : undefined
        });
        const result = await runAiFactory218ConsumerSmoke({
          toolchains: harness.toolchains,
          extensionRoot: REPO_ROOT,
          runner: harness.runner,
          workspaceFactory: harness.workspaceFactory,
          timeoutMs: 5_000,
          evidence: 'deterministic'
        });
        assert.equal(result.status, SMOKE_STATUS.FAIL, `shape=${shape}`);
        if (shape === 'missing-reference') assert.equal(result.failure.code, 'missing-upstream-implement-gate-source');
        else assert.equal(result.failure.code, 'upstream-implement-reconciliation-gate-mismatch', `shape=${shape}`);
      } finally {
        implementFixtureShape = 'default';
      }
    });
  }

  for (const shape of ['installed-reference-missing', 'installed-reference-drift']) {
    it('rejects a broken installed v222 gate reference: ' + shape, async () => {
      const harness = await createHarness({
        target: 'v222',
        mutateInstalledReference: async ({ projectDir }) => {
          const codex = (await readJson(path.join(projectDir, '.ai-factory.json'))).agents.find(a => a.id === 'codex');
          const installed = path.join(projectDir, codex.skillsDir, 'aif-implement', 'references', 'IMPLEMENT-TASK.md');
          if (shape === 'installed-reference-missing') {
            await rm(installed, { force: true });
          } else {
            await writeFile(installed, (await readFile(installed, 'utf8')).replace('3.1.1', '3.1.2'), 'utf8');
          }
        }
      });
      const result = await runAiFactory218ConsumerSmoke({
        toolchains: harness.toolchains,
        extensionRoot: REPO_ROOT,
        runner: harness.runner,
        workspaceFactory: harness.workspaceFactory,
        timeoutMs: 5_000,
        evidence: 'deterministic'
      });
      assert.equal(result.status, SMOKE_STATUS.FAIL, `shape=${shape}`);
      assert.equal(
        result.failure.code,
        shape === 'installed-reference-missing' ? 'missing-installed-implement-gate-source' : 'installed-implement-gate-bytes-changed',
        `shape=${shape}`
      );
    });
  }

  it('runs the v222 consumer contracts through the shared .agents/skills route', async () => {
    const harness = await createHarness({ target: 'v222', sharedCodex: true });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.PASS, `failure=${JSON.stringify(result.failure ?? null)}`);
    for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
      assert.equal(result.flows[flow].status, SMOKE_STATUS.PASS, `flow=${flow}`);
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGatePath, 'skills/aif-implement/references/IMPLEMENT-TASK.md');
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGateCount, 1);
      assert.ok(result.flows[flow].upstreamImplement.installedGateDigest, `flow=${flow}: installed gate reference must be verified`);
      assert.ok(result.flows[flow].releaseSurface.browserReplayCount >= 1);
      assert.equal(result.flows[flow].releaseSurface.warmupSkillPresent, true);
    }
  });

  it('rejects two bound consumer target toolchains including v222 before any project mutation', async () => {
    const harness = await createHarness({ target: 'v220' });
    harness.toolchains.v222 = await createFakeToolchain(harness.root, 'v222', EXPECTED_AI_FACTORY_VERSIONS.v222);
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.flow, 'preflight');
    assert.equal(result.failure.code, 'ambiguous-target-toolchain');
    assert.deepEqual(result.failure.details, { candidates: ['v220', 'v222'] });
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
    assert.equal(harness.runner.calls.length, 0);
  });

  it('runs the same consumer contracts against an injected 2.19.0 target toolchain', async () => {
    const harness = await createHarness({ target: 'v219' });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      networkEnabled: false,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.PASS, `failure=${JSON.stringify(result.failure ?? null)}`);
    assert.equal(result.versions.v217.reported, '2.17.0');
    assert.equal(result.versions.v218, undefined);
    assert.equal(result.versions.v219.expected, '2.19.0');
    assert.equal(result.versions.v219.reported, '2.19.0');
    assert.equal(result.flows.cleanInstall.version, '2.19.0');
    assert.equal(result.flows.globalUpdate.toVersion, '2.19.0');
    assert.equal(result.flows.cleanInstall.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.targetedUpdate.status, SMOKE_STATUS.PASS);
    assert.ok(result.events.some((entry) => entry.step === 'init-2.19'), 'v219 target must record the init-2.19 step');
    for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
      assert.equal(result.flows[flow].upstreamExplore.upstreamVersion, '2.19.0');
      assert.equal(result.flows[flow].upstreamExplore.injectionMarkerCount, 1);
      assert.equal(result.flows[flow].upstreamImplement.upstreamVersion, '2.19.0');
      assert.equal(result.flows[flow].upstreamImplement.injectionMarkerCount, 1);
      assert.equal(result.flows[flow].upstreamImplement.reconciliationGateCount, 1);
      assert.ok(result.flows[flow].upstreamImplement.conflictTokenCount >= 1);
      assert.ok(result.flows[flow].releaseSurface.browserReplayCount >= 1);
      assert.equal(result.flows[flow].releaseSurface.warmupSkillPresent, true);
    }
  });

  for (const sharedCodex of [false, true]) {
    it('runs strict v220 contracts with ledger skillsDir, shared=' + sharedCodex, async () => {
      const harness = await createHarness({ target: 'v220', sharedCodex });
      const result = await runAiFactory218ConsumerSmoke({ toolchains: harness.toolchains, extensionRoot: REPO_ROOT,
        runner: harness.runner, workspaceFactory: harness.workspaceFactory, timeoutMs: 5_000, evidence: 'deterministic' });
      assert.equal(result.status, SMOKE_STATUS.PASS, JSON.stringify(result.failure));
      assert.equal(result.versions.v220.reported, '2.20.0');
      for (const flow of ['cleanInstall', 'globalUpdate', 'targetedUpdate']) {
        assert.equal(result.flows[flow].upstreamImplement.reconciliationGateCount, 1);
        assert.ok(result.flows[flow].upstreamImplement.conflictTokenCount >= 1);
        assert.equal(result.flows[flow].upstreamImplement.injectionMarkerCount, 1);
        assert.ok(result.flows[flow].releaseSurface.browserReplayCount >= 1);
        assert.equal(result.flows[flow].releaseSurface.warmupSkillPresent, true);
      }
    });
  }

  for (const target of ['v219', 'v220']) {
    for (const surface of ['review', 'implement']) {
      it('rejects a fake-only or absent real sentinel: ' + target + '/' + surface, async () => {
        const needle = surface === 'review' ? 'Language: `en` (English)' : 'Run the requirement consistency gate';
        const harness = await createHarness({ target, mutateInstalledInjection: async ({ projectDir }) => {
          const codex = (await readJson(path.join(projectDir, '.ai-factory.json'))).agents.find(a => a.id === 'codex');
          const installed = path.join(projectDir, codex.skillsDir, 'aif-' + surface, 'SKILL.md');
          await writeFile(installed, (await readFile(installed, 'utf8')).replace(needle, 'Language: en'));
        } });
        const file = path.join(harness.toolchains[target].provenanceRoot, 'skills', 'aif-' + surface, 'SKILL.md');
        const content = await readFile(file, 'utf8');
        await writeFile(file, content.replace(needle, 'Language: en'));
        await writeFixture(harness.toolchains[target].provenanceRoot, 'skills/aif-' + surface + '/references/IMPLEMENT-TASK.md', needle);
        const result = await runAiFactory218ConsumerSmoke({ toolchains: harness.toolchains, extensionRoot: REPO_ROOT,
          runner: harness.runner, workspaceFactory: harness.workspaceFactory, timeoutMs: 5_000, evidence: 'deterministic' });
        assert.equal(result.status, SMOKE_STATUS.FAIL);
        assert.equal(result.failure.code, surface === 'review'
          ? 'upstream-review-language-default-mismatch' : 'upstream-implement-reconciliation-gate-mismatch');
      });
    }
  }

  it('rejects an unsafe ledger skillsDir before reading a skill outside the consumer', async () => {
    const harness = await createHarness({ target: 'v220', mutateInstalledInjection: async ({ projectDir }) => {
      const file = path.join(projectDir, '.ai-factory.json');
      const ledger = await readJson(file);
      ledger.agents.find(a => a.id === 'codex').skillsDir = '../outside';
      await writeJson(file, ledger);
    } });
    const result = await runAiFactory218ConsumerSmoke({ toolchains: harness.toolchains, extensionRoot: REPO_ROOT,
      runner: harness.runner, workspaceFactory: harness.workspaceFactory, timeoutMs: 5_000, evidence: 'deterministic' });
    assert.equal(result.status, SMOKE_STATUS.FAIL);
    assert.equal(result.failure.code, 'unsafe-ledger-skills-dir');
  });

  it('rejects two bound consumer target toolchains before any project mutation', async () => {
    const harness = await createHarness();
    harness.toolchains.v219 = await createFakeToolchain(harness.root, 'v219', EXPECTED_AI_FACTORY_VERSIONS.v219);
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.flow, 'preflight');
    assert.equal(result.failure.code, 'ambiguous-target-toolchain');
    assert.deepEqual(result.failure.details, { candidates: ['v218', 'v219'] });
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
    assert.equal(harness.runner.calls.length, 0);
  });

  it('fails closed with an explicit code when no consumer target toolchain is bound', async () => {
    const harness = await createHarness();
    delete harness.toolchains.v218;
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.flow, 'preflight');
    assert.equal(result.failure.code, 'missing-target-toolchain');
    assert.deepEqual(result.failure.details, { candidates: ['v218', 'v219', 'v220', 'v222', 'v223', 'v224', 'v225'] });
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
    assert.equal(harness.runner.calls.length, 0);
  });

  it('reports exact version mismatch as NOT_RUN before creating a consumer project', async () => {
    const harness = await createHarness({ reportedVersions: { v217: '2.17.1' } });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.flow, 'preflight');
    assert.equal(result.failure.code, 'v217-reported-version-mismatch');
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
    assert.deepEqual(harness.runner.calls.map((entry) => entry.cliArgs), [['--version']]);
  });

  it('reports a missing local prerequisite as NOT_RUN and never invokes a downloader', async () => {
    const harness = await createHarness();
    harness.toolchains.v218.command = path.join(harness.root, 'missing-node-executable');
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.code, 'missing-v218-command');
    assert.equal(harness.runner.calls.length, 0);
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
  });

  it('rejects mismatched package provenance before executing either toolchain', async () => {
    const harness = await createHarness();
    const packagePath = path.join(harness.toolchains.v217.provenanceRoot, 'package.json');
    const packageJson = await readJson(packagePath);
    packageJson.version = '2.17.1';
    await writeJson(packagePath, packageJson);
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(result.failure.flow, 'preflight');
    assert.equal(result.failure.code, 'v217-provenance-mismatch');
    assert.equal(harness.runner.calls.length, 0);
    assert.equal(harness.trace.some((entry) => entry.type === 'workspace'), false);
  });

  it('attributes registry transport failure to global update and does not start targeted update', async () => {
    const harness = await createHarness({
      failWhen: ({ cliArgs }) => cliArgs.join(' ') === 'update --force'
        ? {
            exitCode: 1,
            processCode: null,
            signal: null,
            timedOut: false,
            stdout: '',
            stderr: 'npm registry request failed: ECONNRESET',
            adapter: 'injected-fake-executor',
            shell: false
          }
        : null
    });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      networkEnabled: true,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.TRANSPORT_FAILURE);
    assert.equal(result.failure.flow, 'global-update');
    assert.equal(result.failure.code, 'global-update-force-command-failed');
    assert.equal(result.flows.cleanInstall.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.TRANSPORT_FAILURE);
    assert.equal(result.flows.targetedUpdate.status, SMOKE_STATUS.NOT_RUN);
    assert.equal(
      harness.runner.calls.some((entry) => entry.cliArgs.join(' ') === 'extension update aifhub-extension --force'),
      false
    );
  });

  it('attributes a bounded process timeout to the exact clean-install flow', async () => {
    const harness = await createHarness({
      failWhen: ({ cliArgs }) => cliArgs.join(' ') === 'init --agents codex --skills all --config'
        ? {
            exitCode: null,
            processCode: 'ETIMEDOUT',
            signal: 'SIGTERM',
            timedOut: true,
            stdout: '',
            stderr: '',
            adapter: 'injected-fake-executor',
            shell: false
          }
        : null
    });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.TIMEOUT);
    assert.equal(result.failure.flow, 'clean-install');
    assert.equal(result.failure.code, 'init-2.18-command-failed');
    assert.equal(result.flows.cleanInstall.status, SMOKE_STATUS.TIMEOUT);
    assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.NOT_RUN);
  });

  it('fails the targeted flow when the exact command returns success without replacing stale bytes', async () => {
    const harness = await createHarness({ targetedNoop: true });
    const result = await runAiFactory218ConsumerSmoke({
      toolchains: harness.toolchains,
      extensionRoot: REPO_ROOT,
      runner: harness.runner,
      workspaceFactory: harness.workspaceFactory,
      timeoutMs: 5_000,
      evidence: 'deterministic'
    });

    assert.equal(result.status, SMOKE_STATUS.FAIL);
    assert.equal(result.failure.flow, 'targeted-update', `failure=${JSON.stringify(result.failure ?? null)}`);
    assert.equal(result.failure.code, 'targeted-update-was-no-op');
    assert.equal(result.flows.globalUpdate.status, SMOKE_STATUS.PASS);
    assert.equal(result.flows.targetedUpdate.status, SMOKE_STATUS.FAIL);
  });

  it('uses execFile with shell=false, a bounded timeout, and the Windows ComSpec adapter', async () => {
    const command = 'C:\\Local Toolchains\\ai-factory.cmd';
    const comSpec = 'C:\\Windows\\System32\\cmd.exe';
    const invocation = buildNoShellInvocation({
      command,
      args: ['extension', 'update', 'aifhub-extension', '--force'],
      platform: 'win32',
      comSpec
    });
    assert.equal(invocation.command, comSpec);
    assert.equal(invocation.adapter, 'windows-comspec');
    assert.deepEqual(invocation.args.slice(0, 4), ['/d', '/v:off', '/s', '/c']);
    assert.match(invocation.args[4], /"C:\\Local Toolchains\\ai-factory\.cmd"/);
    assert.equal(invocation.options.shell, false);
    assert.throws(
      () => buildNoShellInvocation({ command, args: ['%PATH%'], platform: 'win32', comSpec }),
      /unsafe-windows-command-token/
    );

    let captured;
    const runner = createNoShellProcessRunner({
      platform: 'win32',
      comSpec,
      environment: {},
      execFileImpl(executable, args, options, callback) {
        captured = { executable, args, options };
        callback(null, '2.18.1\n', '');
      }
    });
    const processResult = await runner({ command, args: ['--version'], cwd: 'C:\\Temp', timeoutMs: 2_500 });
    assert.equal(processResult.exitCode, 0);
    assert.equal(processResult.adapter, 'windows-comspec');
    assert.equal(captured.executable, comSpec);
    assert.equal(captured.options.shell, false);
    assert.equal(captured.options.timeout, 2_500);
    assert.equal(captured.options.windowsHide, true);
  });

  it('keeps the live driver outside the default glob and exposes it only via the opt-in package script', async () => {
    const packageJson = await readJson(path.join(REPO_ROOT, 'package.json'));
    assert.equal(packageJson.scripts.test, 'node scripts/run-tests.mjs');
    assert.equal(
      packageJson.scripts['smoke:ai-factory-2-18'],
      'node scripts/ai-factory-2-18-live-smoke.mjs'
    );
    assert.doesNotMatch('ai-factory-2-18-live-smoke.mjs', /\.test\.mjs$/);
  });
});
