// ai-factory-2-18-consumer-smoke.mjs - deterministic/live consumer compatibility orchestration
import { buildNoShellInvocation, createNoShellProcessRunner as sharedProcessRunner } from './no-shell-process.mjs';
export { buildNoShellInvocation } from './no-shell-process.mjs';
import { createHash } from 'node:crypto';
import {
  access,
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  AI_FACTORY_ULTRA_MIN_VERSION,
  compareStableAiFactoryVersions,
  parseStableAiFactoryVersion
} from './ai-factory-version-resolver.mjs';
import { classifyLegacyPlanShape } from './legacy-plan-migration.mjs';
import { validatePromptReferences } from './prompt-reference-graph.mjs';
import { parseToolConfig } from './tool-config.mjs';

export const SMOKE_SCHEMA_VERSION = 1;
export const EXPECTED_AI_FACTORY_VERSIONS = Object.freeze({
  v217: '2.17.0',
  v218Boundary: AI_FACTORY_ULTRA_MIN_VERSION,
  v218: '2.18.1',
  v219: '2.19.0',
  v220: '2.20.0',
  v222: '2.22.0',
  v223: '2.23.0',
  v224: '2.24.0',
  v225: '2.25.0'
});
export const CONSUMER_TARGET_KEYS = Object.freeze(['v218', 'v219', 'v220', 'v222', 'v223', 'v224', 'v225']);
export const AI_FACTORY_RELEASE_SENTINELS = Object.freeze({
  implementReconciliationGate: 'Run the requirement consistency gate',
  implementConflictToken: 'ERROR [requirement-conflict]',
  qaCheckBrowserReplay: 'browser-replay',
  warmupSkillPath: 'skills/aif-warmup/SKILL.md',
  // Path-aware gate source (issue #290): 2.22.0 moved the requirement
  // consistency gate into the implement references architecture, so every
  // record pins the exact file the gate is read from. Historical targets keep
  // the SKILL.md binding unchanged.
  implementGateUpstreamPath: 'skills/aif-implement/SKILL.md'
});
export const AI_FACTORY_2220_RELEASE_SENTINELS = Object.freeze({
  ...AI_FACTORY_RELEASE_SENTINELS,
  implementGateUpstreamPath: 'skills/aif-implement/references/IMPLEMENT-TASK.md'
});
// 2.23.0 keeps the contract layer byte-identical to 2.22.0 (custody re-audit,
// issue #290): the gate still lives in the pinned reference file, so the v223
// sentinel record reuses the same reference-path binding.
export const AI_FACTORY_2230_RELEASE_SENTINELS = AI_FACTORY_2220_RELEASE_SENTINELS;
// Retained export for callers of the historical v219 fixture contract.
export const AI_FACTORY_2190_RELEASE_SENTINELS = AI_FACTORY_RELEASE_SENTINELS;
export const RELEASE_SENTINELS_BY_TARGET = Object.freeze({
  v219: AI_FACTORY_RELEASE_SENTINELS,
  v220: AI_FACTORY_RELEASE_SENTINELS,
  v222: AI_FACTORY_2220_RELEASE_SENTINELS,
  v223: AI_FACTORY_2230_RELEASE_SENTINELS,
  // The reconciliation gate stays in IMPLEMENT-TASK.md through 2.25.
  v224: AI_FACTORY_2220_RELEASE_SENTINELS,
  v225: AI_FACTORY_2220_RELEASE_SENTINELS
});
export const AI_FACTORY_2181_EXPLORE_SENTINELS = Object.freeze({
  coherenceHeading: '#### Research Coherence Gate (all persisted modes)',
  ultraHeading: '#### Ultra mode: adaptive bundle',
  bundleIntegrityOrdering: 'Run the Research Coherence Gate, then the Bundle Integrity Gate'
});
export const SMOKE_STATUS = Object.freeze({
  PASS: 'PASS',
  NOT_RUN: 'NOT_RUN',
  FAIL: 'FAIL',
  TIMEOUT: 'TIMEOUT',
  TRANSPORT_FAILURE: 'TRANSPORT_FAILURE',
  ENVIRONMENT_FAILURE: 'ENVIRONMENT_FAILURE'
});

const EXTENSION_NAME = 'aifhub-extension';
const DUMMY_EXTENSION_NAME = 'aifhub-smoke-dummy';
const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_BUFFER_BYTES = 1024 * 1024;
const CONFIG_SENTINEL = 'aifhub-issue-152-config-preserved';
const LEDGER_SENTINEL = 'aifhub-issue-152-ledger-preserved';
const CUSTOM_AGENT_SENTINEL = 'aifhub-issue-152-custom-agent-preserved';
const STALE_AGENT_SENTINEL = 'aifhub-issue-152-stale-managed-agent';
const SAFE_LOCAL_PATH = '<local-path>';
const TRANSPORT_PATTERN = /(?:EAI_AGAIN|ENETUNREACH|ECONNRESET|ECONNREFUSED|ETIMEDOUT|network|registry|remote repository|fetch failed|unable to access|rate limit)/i;
const LEGACY_PLAN_SOURCE_ROOT = '.ai-factory/plans';
const CLASSIC_PLAN_ID = 'classic-smoke';
const ULTRA_PLAN_ID = 'ultra-smoke';
const SHARED_LANGUAGE_POLICY_PATH = 'skills/shared/LANGUAGE-POLICY.md';
const PROMPT_LANGUAGE_TARGET = 'aif-review';
const UPSTREAM_REVIEW_LANGUAGE_DEFAULT = 'Language: `en` (English)';
const UI_LANGUAGE_RESOLUTION_CLAUSE = 'Resolve user-facing prose language in this order: use a usable non-empty `language.ui`; otherwise preserve the current conversation language for this response only; use English only when that language is indeterminate. This rule overrides downstream generic English defaults; do not infer from OS locale or persist the inferred choice. On that hard-English fallback, add exactly one concise setup hint only when the output contract permits human-readable prose, before any required final machine-readable block; never add it inside or after `aif-gate-result`, and never alter exact handoffs, fixed commands, paths, keys/enums, or machine-only output.';

const ARTIFACT_FIXTURES = Object.freeze({
  'openspec/changes/smoke-preserved/proposal.md': '# Proposal\n\nPreserve canonical proposal.\n',
  'openspec/changes/smoke-preserved/design.md': '# Design\n\nPreserve canonical design.\n',
  'openspec/changes/smoke-preserved/tasks.md': '# Tasks\n\n- [ ] Preserve canonical task.\n',
  'openspec/changes/smoke-preserved/specs/consumer/spec.md': '# Consumer delta\n\n## ADDED Requirements\n\n### Requirement: Preserve\n\n#### Scenario: Update\n\n- **WHEN** update runs\n- **THEN** bytes remain unchanged\n',
  '.ai-factory/plans/classic-smoke.md': '# Classic plan\n\nPreserve classic source.\n',
  '.ai-factory/plans/classic-smoke/task.md': '# Classic tasks\n\n- [ ] Preserve classic task.\n',
  '.ai-factory/plans/ultra-smoke/index.md': '<!-- aif:plan-mode:ultra -->\n\n# Ultra plan\n\n## Phase Index\n\n1. [Phase 01](phase-01-contract.md)\n\n## Tasks\n\n- [ ] **Task 1:** Preserve phase.\n',
  '.ai-factory/plans/ultra-smoke/phase-01-contract.md': '# Phase 01: Contract\n\n## Task 1: Preserve phase\n\nPreserve ultra phase without phase-local progress checkboxes.\n'
});

const ARTIFACT_PATHS = Object.freeze(Object.keys(ARTIFACT_FIXTURES).sort());

class SmokeFailure extends Error {
  constructor(status, flow, code, message = code, details = {}) {
    super(message);
    this.name = 'SmokeFailure';
    this.status = status;
    this.flow = flow;
    this.code = code;
    this.details = details;
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function pathDigest(value) {
  return sha256(path.resolve(value));
}

function normalizeRelativePath(value) {
  return value.replaceAll('\\', '/');
}

function normalizeManifestPath(value) {
  return normalizeRelativePath(String(value ?? '').replace(/^\.\//, ''));
}

function countOccurrences(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while ((offset = text.indexOf(needle, offset)) !== -1) {
    count += 1;
    offset += needle.length;
  }
  return count;
}

export function aiFactoryVersionIncludesTransfer(version) {
  const parsed = parseStableAiFactoryVersion(version);
  return parsed.ok && compareStableAiFactoryVersions(parsed.version, AI_FACTORY_ULTRA_MIN_VERSION) >= 0;
}

function assertContract(condition, flow, code, details = {}) {
  if (!condition) {
    throw new SmokeFailure(SMOKE_STATUS.FAIL, flow, code, code, details);
  }
}

function assertSafeToken(value, label) {
  if (typeof value !== 'string' || value.length === 0 || /[\u0000\r\n]/.test(value)) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'invalid-toolchain-token', label);
  }
}

function resolveTimeoutMs(value) {
  const timeoutMs = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new SmokeFailure(
      SMOKE_STATUS.NOT_RUN,
      'preflight',
      'invalid-timeout',
      `timeout must be an integer from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`
    );
  }
  return timeoutMs;
}

async function exists(value) {
  try {
    await access(value);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function writeProjectFile(projectDir, relativePath, content) {
  const target = path.join(projectDir, ...relativePath.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
  return target;
}

async function hashFile(filePath) {
  return sha256(await readFile(filePath));
}

async function snapshotRelativeFiles(rootDir, relativePaths) {
  const entries = [];
  for (const relativePath of [...relativePaths].sort()) {
    const absolutePath = path.join(rootDir, ...relativePath.split('/'));
    const bytes = await readFile(absolutePath);
    entries.push({
      path: relativePath,
      size: bytes.byteLength,
      sha256: sha256(bytes)
    });
  }
  const digest = sha256(entries.map((entry) => `${entry.path}\0${entry.size}\0${entry.sha256}\n`).join(''));
  return { paths: entries.map((entry) => entry.path), entries, digest };
}

async function listRegularFiles(rootDir) {
  if (!await exists(rootDir)) return [];
  const files = [];

  async function walk(currentDir) {
    for (const entry of await readdir(currentDir, { withFileTypes: true })) {
      const target = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
      } else if (entry.isFile()) {
        files.push(target);
      } else {
        throw new SmokeFailure(SMOKE_STATUS.FAIL, 'targeted-update', 'unsupported-dummy-file-type');
      }
    }
  }

  await walk(rootDir);
  return files.sort((left, right) => left.localeCompare(right));
}

async function snapshotTrees(projectDir, roots) {
  const entries = [];
  for (const relativeRoot of [...roots].sort()) {
    const absoluteRoot = path.join(projectDir, ...relativeRoot.split('/'));
    for (const filePath of await listRegularFiles(absoluteRoot)) {
      const relativePath = normalizeRelativePath(path.relative(projectDir, filePath));
      const bytes = await readFile(filePath);
      entries.push({ path: relativePath, size: bytes.byteLength, sha256: sha256(bytes) });
    }
  }
  entries.sort((left, right) => left.path.localeCompare(right.path));
  return {
    paths: entries.map((entry) => entry.path),
    entries,
    digest: sha256(entries.map((entry) => `${entry.path}\0${entry.size}\0${entry.sha256}\n`).join(''))
  };
}

function stableJsonDigest(value) {
  function sortValue(input) {
    if (Array.isArray(input)) return input.map(sortValue);
    if (input && typeof input === 'object') {
      return Object.fromEntries(Object.keys(input).sort().map((key) => [key, sortValue(input[key])]));
    }
    return input;
  }
  return sha256(JSON.stringify(sortValue(value)));
}

function isWithin(parentDir, childPath) {
  const relative = path.relative(parentDir, childPath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// Smoke owns its environment defaults; the shared runner has no smoke dependencies.
export function createNoShellProcessRunner(options = {}) {
  return sharedProcessRunner({ ...options, environment: { ...(options.environment ?? process.env), CI: '1', NO_COLOR: '1' } });
}

function classifyProcessFailure(processResult, networkEnabled) {
  if (processResult.timedOut) return SMOKE_STATUS.TIMEOUT;
  if (processResult.processCode === 'ENOENT' || processResult.processCode === 'EACCES') {
    return SMOKE_STATUS.ENVIRONMENT_FAILURE;
  }
  const combined = `${processResult.stderr ?? ''}\n${processResult.stdout ?? ''}\n${processResult.processCode ?? ''}`;
  if (TRANSPORT_PATTERN.test(combined)) return SMOKE_STATUS.TRANSPORT_FAILURE;
  if (networkEnabled && /(?:git|npm|https?:)/i.test(combined)) return SMOKE_STATUS.TRANSPORT_FAILURE;
  return SMOKE_STATUS.FAIL;
}

function parseReportedVersion(stdout) {
  const normalized = String(stdout ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .trim();
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(normalized) ? normalized : null;
}

async function validateBoundToolchain(toolchain, key, expectedVersion) {
  if (!toolchain || typeof toolchain !== 'object') {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `missing-${key}-toolchain`);
  }
  const { command, argv = [], provenanceRoot } = toolchain;
  assertSafeToken(command, `${key}.command`);
  if (!path.isAbsolute(command) || !await exists(command) || !(await stat(command)).isFile()) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `missing-${key}-command`);
  }
  if (!Array.isArray(argv)) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `invalid-${key}-argv`);
  }
  for (const [index, argument] of argv.entries()) assertSafeToken(argument, `${key}.argv[${index}]`);
  if (!provenanceRoot || !path.isAbsolute(provenanceRoot) || !await exists(provenanceRoot)) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `missing-${key}-provenance`);
  }

  const resolvedRoot = await realpath(provenanceRoot);
  if (!(await stat(resolvedRoot)).isDirectory()) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `invalid-${key}-provenance`);
  }
  const packageJsonPath = path.join(resolvedRoot, 'package.json');
  if (!await exists(packageJsonPath)) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `missing-${key}-package-json`);
  }
  let packageJson;
  try {
    packageJson = await readJson(packageJsonPath);
  } catch {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `invalid-${key}-package-json`);
  }
  if (packageJson.name !== 'ai-factory' || packageJson.version !== expectedVersion) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `${key}-provenance-mismatch`, undefined, {
      expectedVersion,
      packageName: packageJson.name ?? null,
      packageVersion: packageJson.version ?? null
    });
  }
  const binValue = typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.['ai-factory'];
  if (typeof binValue !== 'string') {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `${key}-missing-bin-provenance`);
  }
  const entrypoint = path.resolve(resolvedRoot, binValue);
  if (!isWithin(resolvedRoot, entrypoint) || !await exists(entrypoint) || !(await stat(entrypoint)).isFile()) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `${key}-invalid-bin-provenance`);
  }

  const resolvedCommand = await realpath(command);
  const argvPaths = [];
  for (const argument of argv) {
    if (path.isAbsolute(argument) && await exists(argument)) argvPaths.push(await realpath(argument));
  }
  let bound = resolvedCommand === entrypoint || argvPaths.includes(entrypoint);
  const commandExtension = path.extname(resolvedCommand).toLowerCase();
  if (!bound && (commandExtension === '.cmd' || commandExtension === '.bat')) {
    const shim = normalizeRelativePath(await readFile(resolvedCommand, 'utf8')).toLowerCase();
    const entrypointNormalized = normalizeRelativePath(entrypoint).toLowerCase();
    const packageTail = `${path.basename(resolvedRoot).toLowerCase()}/${normalizeManifestPath(binValue).toLowerCase()}`;
    bound = shim.includes(entrypointNormalized) || shim.includes(packageTail);
  }
  if (!bound) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `${key}-unbound-provenance`);
  }

  return {
    key,
    command: resolvedCommand,
    argv: [...argv],
    provenanceRoot: resolvedRoot,
    entrypoint,
    expectedVersion,
    stepTag: `2.${key.slice(2)}`,
    safeProvenance: {
      packageName: 'ai-factory',
      packageVersion: packageJson.version,
      commandDigest: pathDigest(resolvedCommand),
      entrypointDigest: pathDigest(entrypoint),
      rootDigest: pathDigest(resolvedRoot)
    }
  };
}

async function resolveConsumerTargetToolchain(toolchains) {
  const candidates = CONSUMER_TARGET_KEYS
    .filter((key) => toolchains?.[key])
    .map((key) => [key, toolchains[key], EXPECTED_AI_FACTORY_VERSIONS[key]]);
  if (candidates.length > 1) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'ambiguous-target-toolchain', undefined, {
      candidates: candidates.map(([key]) => key)
    });
  }
  if (candidates.length === 0) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'missing-target-toolchain', undefined, {
      candidates: [...CONSUMER_TARGET_KEYS]
    });
  }
  const [key, toolchain, expectedVersion] = candidates[0];
  return validateBoundToolchain(toolchain, key, expectedVersion);
}

async function validateExtensionRoot(extensionRoot) {
  if (!extensionRoot || !path.isAbsolute(extensionRoot) || !await exists(extensionRoot)) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'missing-extension-root');
  }
  const resolvedRoot = await realpath(extensionRoot);
  const manifestPath = path.join(resolvedRoot, 'extension.json');
  if (!await exists(manifestPath)) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'missing-extension-manifest');
  }
  let manifest;
  try {
    manifest = await readJson(manifestPath);
  } catch {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'invalid-extension-manifest');
  }
  if (manifest.name !== EXTENSION_NAME) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'extension-name-mismatch');
  }
  const codexAgentFiles = (manifest.agentFiles ?? []).filter((entry) => entry.runtime === 'codex');
  if (codexAgentFiles.length === 0) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'missing-codex-agent-files');
  }
  const injectionKeys = (manifest.injections ?? []).map((entry) => `${entry.target}:${entry.position}`);
  if (new Set(injectionKeys).size !== injectionKeys.length) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'duplicate-extension-injection');
  }
  const contributesTransfer = (manifest.skills ?? []).some((entry) => path.basename(normalizeManifestPath(entry)) === 'aif-transfer')
    || (manifest.injections ?? []).some((entry) => entry.target === 'aif-transfer')
    || await exists(path.join(resolvedRoot, 'skills', 'aif-transfer'));
  if (contributesTransfer) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', 'duplicate-transfer-ownership');
  }

  return {
    root: resolvedRoot,
    manifest,
    manifestDigest: await hashFile(manifestPath),
    codexAgentFiles,
    injectionKeys
  };
}

function safeCliArgs(cliArgs) {
  return cliArgs.map((argument) => path.isAbsolute(argument) ? SAFE_LOCAL_PATH : argument);
}

function createResult(evidence) {
  return {
    schemaVersion: SMOKE_SCHEMA_VERSION,
    suite: 'ai-factory-2.x-consumer-compatibility',
    evidence,
    status: SMOKE_STATUS.NOT_RUN,
    compatibilityScope: 'isolated-local-consumer-contract',
    provesReleaseOrDeployment: false,
    versions: {},
    flows: {
      cleanInstall: { status: SMOKE_STATUS.NOT_RUN },
      globalUpdate: { status: SMOKE_STATUS.NOT_RUN },
      targetedUpdate: { status: SMOKE_STATUS.NOT_RUN }
    },
    events: []
  };
}

function createRecorder(result) {
  return function record(flow, step, status, details = {}) {
    result.events.push({
      sequence: result.events.length + 1,
      flow,
      step,
      status,
      ...details
    });
  };
}

async function invokeCli({ toolchain, cliArgs, projectDir, runner, timeoutMs, flow, step, networkEnabled, record }) {
  const processResult = await runner({
    command: toolchain.command,
    args: [...toolchain.argv, ...cliArgs],
    cwd: projectDir,
    timeoutMs,
    logicalToolchain: toolchain.key,
    cliArgs: [...cliArgs],
    networkEnabled
  });
  const safeDetails = {
    toolchain: toolchain.key,
    argv: safeCliArgs(cliArgs),
    adapter: processResult.adapter ?? 'injected-executor',
    timeoutMs
  };
  if (processResult.exitCode !== 0 || processResult.processCode) {
    const status = classifyProcessFailure(processResult, networkEnabled);
    record(flow, step, status, {
      ...safeDetails,
      outputFingerprint: sha256(`${processResult.stdout ?? ''}\0${processResult.stderr ?? ''}`)
    });
    throw new SmokeFailure(status, flow, `${step}-command-failed`);
  }
  record(flow, step, SMOKE_STATUS.PASS, safeDetails);
  return processResult;
}

async function probeToolchain({ toolchain, runner, timeoutMs, networkEnabled, record }) {
  const result = await invokeCli({
    toolchain,
    cliArgs: ['--version'],
    projectDir: toolchain.provenanceRoot,
    runner,
    timeoutMs,
    flow: 'preflight',
    step: `${toolchain.key}-version`,
    networkEnabled,
    record
  });
  const reportedVersion = parseReportedVersion(result.stdout);
  if (reportedVersion !== toolchain.expectedVersion) {
    throw new SmokeFailure(SMOKE_STATUS.NOT_RUN, 'preflight', `${toolchain.key}-reported-version-mismatch`, undefined, {
      expectedVersion: toolchain.expectedVersion,
      reportedVersion
    });
  }
  return {
    expected: toolchain.expectedVersion,
    reported: reportedVersion,
    provenance: toolchain.safeProvenance
  };
}

export function createTemporaryWorkspaceFactory({ temporaryRoot = os.tmpdir() } = {}) {
  return async function createWorkspace(label) {
    const rootDir = await mkdtemp(path.join(temporaryRoot, `aifhub-218-${label}-`));
    const projectDir = path.join(rootDir, 'project');
    const fixtureDir = path.join(rootDir, 'fixtures');
    await mkdir(projectDir, { recursive: true });
    await mkdir(fixtureDir, { recursive: true });
    const resolvedTemporaryRoot = path.resolve(temporaryRoot);
    const resolvedRoot = path.resolve(rootDir);
    return {
      projectDir,
      fixtureDir,
      async cleanup() {
        if (!isWithin(resolvedTemporaryRoot, resolvedRoot) || !path.basename(resolvedRoot).startsWith('aifhub-218-')) {
          throw new Error('Refusing to remove an unverified smoke workspace.');
        }
        await rm(resolvedRoot, { recursive: true, force: true });
      }
    };
  };
}

async function readConsumerLedger(projectDir) {
  return readJson(path.join(projectDir, '.ai-factory.json'));
}

function findCodexAgent(ledger, flow) {
  const agent = (ledger.agents ?? []).find((entry) => entry.id === 'codex');
  assertContract(agent, flow, 'missing-codex-ledger');
  return agent;
}

async function consumerSkillsRoot(projectDir, flow) {
  const agent = findCodexAgent(await readConsumerLedger(projectDir), flow);
  const relative = agent.skillsDir;
  assertContract(typeof relative === 'string' && relative.length > 0 && !path.isAbsolute(relative)
    && !/^[A-Za-z]:/.test(relative) && !relative.replaceAll('\\', '/').split('/').includes('..'),
    flow, 'unsafe-ledger-skills-dir');
  const root = path.resolve(projectDir, relative);
  assertContract(isWithin(projectDir, root) && root !== path.resolve(projectDir), flow, 'unsafe-ledger-skills-dir');
  assertContract(isWithin(await realpath(projectDir), await realpath(root)), flow, 'unsafe-ledger-skills-dir');
  return root;
}

async function assertCanonicalOpenSpecConfig(projectDir, flow) {
  const configPath = path.join(projectDir, '.ai-factory', 'config.yaml');
  assertContract(await exists(configPath), flow, 'missing-aif-config');
  const config = await readFile(configPath, 'utf8');
  let selection;
  try {
    selection = parseToolConfig(config);
  } catch {
    assertContract(false, flow, 'noncanonical-openspec-config');
  }
  assertContract(selection.explicit && selection.tools.openspec, flow, 'noncanonical-openspec-config');
  return { digest: sha256(config), markerCount: 1 };
}

function markerPositions(content, marker) {
  const positions = [];
  let offset = 0;
  while ((offset = content.indexOf(marker, offset)) !== -1) {
    positions.push(offset);
    offset += marker.length;
  }
  return positions;
}

function failMarkerShape(flow, target, shape) {
  throw new SmokeFailure(
    SMOKE_STATUS.FAIL,
    flow,
    `injection-marker-pair-${shape}`,
    `injection-marker-pair-${shape}`,
    { target, shape }
  );
}

function inspectManagedMarkerPair(content, injection, flow) {
  const target = injection.target;
  const startMarker = `<!-- aif-ext:${EXTENSION_NAME}:${target}:${injection.position}:start -->`;
  const endMarker = `<!-- aif-ext:${EXTENSION_NAME}:${target}:${injection.position}:end -->`;
  const starts = markerPositions(content, startMarker);
  const ends = markerPositions(content, endMarker);

  if (starts.length === 0 || ends.length === 0 || starts.length !== ends.length) {
    failMarkerShape(flow, target, 'incomplete');
  }

  const tokens = [
    ...starts.map((index) => ({ index, type: 'start' })),
    ...ends.map((index) => ({ index, type: 'end' }))
  ].sort((left, right) => left.index - right.index || left.type.localeCompare(right.type));
  let depth = 0;
  let pairCount = 0;
  let nested = false;
  let reversed = false;

  for (const token of tokens) {
    if (token.type === 'start') {
      if (depth > 0) nested = true;
      depth += 1;
      continue;
    }
    if (depth === 0) {
      reversed = true;
      continue;
    }
    depth -= 1;
    if (depth === 0) pairCount += 1;
  }

  if (nested) failMarkerShape(flow, target, 'nested');
  if (reversed) failMarkerShape(flow, target, 'reversed');
  if (depth !== 0) failMarkerShape(flow, target, 'incomplete');
  if (starts.length !== 1 || ends.length !== 1 || pairCount !== 1) {
    failMarkerShape(flow, target, 'duplicate');
  }

  return {
    startMarker,
    endMarker,
    startMarkerCount: starts.length,
    endMarkerCount: ends.length,
    markerPairCount: pairCount,
    startIndex: starts[0],
    endIndex: ends[0]
  };
}

function classifyLanguageUiState(config) {
  const lines = config.split(/\r?\n/);
  let languageIndent = null;

  for (const line of lines) {
    if (languageIndent === null) {
      const languageMatch = /^(\s*)language\s*:\s*(?:#.*)?$/.exec(line);
      if (languageMatch) languageIndent = languageMatch[1].length;
      continue;
    }

    if (line.trim().length === 0 || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= languageIndent) break;
    const uiMatch = /^\s*ui\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!uiMatch) continue;
    const value = uiMatch[1].trim();
    return value.length === 0 || value === "''" || value === '""' ? 'blank' : 'present';
  }

  return 'missing';
}

async function inspectInjectionContracts(projectDir, manifest, flow) {
  const entries = [];
  try {
    await validatePromptReferences(path.join(projectDir, '.ai-factory/extensions', EXTENSION_NAME));
  } catch {
    assertContract(false, flow, 'installed-prompt-reference-unresolved');
  }
  const skillsRoot = await consumerSkillsRoot(projectDir, flow);
  for (const name of ['aif-mode', 'aif-analyze']) {
    const source = await readFile(path.join(skillsRoot, name, 'SKILL.md'), 'utf8');
    const documents = ['skills/shared/TOOLS.md'];
    if (name === 'aif-mode') documents.push('docs/validation-providers.md');
    for (const file of documents) {
      const installed = `.ai-factory/extensions/${EXTENSION_NAME}/${file}`;
      assertContract(source.includes(installed) && await exists(path.join(projectDir, installed)),
        flow, 'installed-skill-document-unresolved', { target: name, file });
    }
  }
  for (const injection of manifest.injections ?? []) {
    const skillPath = path.join(skillsRoot, injection.target, 'SKILL.md');
    assertContract(await exists(skillPath), flow, 'missing-injection-target', { target: injection.target });
    const content = await readFile(skillPath, 'utf8');
    const markerPair = inspectManagedMarkerPair(content, injection, flow);
    const clauseCount = countOccurrences(content, UI_LANGUAGE_RESOLUTION_CLAUSE);
    assertContract(clauseCount === 1, flow, 'injection-language-clause-cardinality-mismatch', {
      target: injection.target,
      count: clauseCount
    });
    const clauseIndex = content.indexOf(UI_LANGUAGE_RESOLUTION_CLAUSE);
    const clauseInsidePair = clauseIndex > markerPair.startIndex
      && clauseIndex + UI_LANGUAGE_RESOLUTION_CLAUSE.length < markerPair.endIndex;
    assertContract(clauseInsidePair, flow, 'injection-language-clause-outside-marker-pair', {
      target: injection.target
    });
    entries.push({
      target: injection.target,
      position: injection.position,
      startMarkerCount: markerPair.startMarkerCount,
      endMarkerCount: markerPair.endMarkerCount,
      markerPairCount: markerPair.markerPairCount,
      clauseCount,
      clauseInsidePair
    });
  }
  entries.sort((left, right) => `${left.target}:${left.position}`.localeCompare(`${right.target}:${right.position}`));
  return { count: entries.length, digest: stableJsonDigest(entries), entries };
}

// Codex writes runtime invocations into skills and references. Derive the
// expected installed copy from source only, so a partially rewritten file or
// a changed wire command still fails the byte comparison.
function codexBytes(bytes, reference = false) {
  const source = bytes.toString('utf8');
  const invocation = /(^|[^A-Za-z0-9_.~\/}-])\/(aif(?:-[a-z0-9-]+)?)/g;
  const render = text => text.replace(invocation, (_, before, name) => before + '$' + name);
  if (!reference) return Buffer.from(render(source));
  const gates = /^(`{3,}|~{3,})aif-gate-result[ \t]*\r?\n[\s\S]*?(?:^\1[ \t]*(?=\r?$)|$(?![\s\S]))/gm;
  let rendered = '', offset = 0;
  for (const match of source.matchAll(gates)) {
    rendered += render(source.slice(offset, match.index)) + match[0];
    offset = match.index + match[0].length;
  }
  return Buffer.from(rendered + render(source.slice(offset)));
}

// Real applyInjection() inserts the prepend after the upstream frontmatter, so
// the injected file is not a contiguous upstream tail: strip the single marker
// block and require exact byte equality with the upstream bytes (rules gate R1:
// a substring check would tolerate arbitrary extra content).
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function assertInjectedUpstreamBytes(flow, code, upstreamBytes, installedBytes, markerStart, markerEnd, details) {
  const installed = installedBytes.toString('utf8');
  const stripped = installed.replace(
    new RegExp(`${escapeRegExp(markerStart)}[\\s\\S]*?${escapeRegExp(markerEnd)}\\s*`, 'g'),
    ''
  );
  assertContract(stripped === upstreamBytes.toString('utf8'), flow, code, details);
}

async function inspectPromptLanguageContract(projectDir, extension, toolchain, flow) {
  const reviewInjections = (extension.manifest.injections ?? []).filter((entry) => entry.target === PROMPT_LANGUAGE_TARGET);
  assertContract(
    reviewInjections.length === 1 && reviewInjections[0].position === 'prepend',
    flow,
    'review-language-injection-contract-mismatch',
    { target: PROMPT_LANGUAGE_TARGET, count: reviewInjections.length }
  );

  const injection = reviewInjections[0];
  const installedPath = path.join(await consumerSkillsRoot(projectDir, flow), PROMPT_LANGUAGE_TARGET, 'SKILL.md');
  const upstreamPath = path.resolve(toolchain.provenanceRoot, 'skills', PROMPT_LANGUAGE_TARGET, 'SKILL.md');
  const installedPolicyPath = path.join(
    projectDir,
    '.ai-factory',
    'extensions',
    EXTENSION_NAME,
    ...SHARED_LANGUAGE_POLICY_PATH.split('/')
  );
  const sourcePolicyPath = path.resolve(extension.root, SHARED_LANGUAGE_POLICY_PATH);
  const configPath = path.join(projectDir, '.ai-factory', 'config.yaml');

  assertContract(await exists(installedPath), flow, 'missing-installed-review-skill', { target: PROMPT_LANGUAGE_TARGET });
  assertContract(isWithin(toolchain.provenanceRoot, upstreamPath), flow, 'unsafe-upstream-review-source');
  assertContract(await exists(upstreamPath), flow, 'missing-upstream-review-source');
  assertContract(isWithin(extension.root, sourcePolicyPath), flow, 'unsafe-source-language-policy');
  assertContract(await exists(sourcePolicyPath), flow, 'missing-source-language-policy');
  assertContract(await exists(installedPolicyPath), flow, 'missing-packaged-language-policy');
  assertContract(await exists(configPath), flow, 'missing-aif-config');

  const [installedBytes, upstreamBytes, installedPolicyBytes, sourcePolicyBytes, config] = await Promise.all([
    readFile(installedPath),
    readFile(upstreamPath),
    readFile(installedPolicyPath),
    readFile(sourcePolicyPath),
    readFile(configPath, 'utf8')
  ]);
  assertInjectedUpstreamBytes(flow, 'upstream-review-bytes-changed', codexBytes(upstreamBytes), installedBytes,
    `<!-- aif-ext:${EXTENSION_NAME}:${PROMPT_LANGUAGE_TARGET}:prepend:start -->`,
    `<!-- aif-ext:${EXTENSION_NAME}:${PROMPT_LANGUAGE_TARGET}:prepend:end -->`,
    { target: PROMPT_LANGUAGE_TARGET });
  assertContract(installedPolicyBytes.equals(sourcePolicyBytes), flow, 'packaged-language-policy-bytes-changed');

  const installed = installedBytes.toString('utf8');
  const upstream = upstreamBytes.toString('utf8');
  const markerPair = inspectManagedMarkerPair(installed, injection, flow);
  const clauseCount = countOccurrences(installed, UI_LANGUAGE_RESOLUTION_CLAUSE);
  assertContract(clauseCount === 1, flow, 'review-language-clause-cardinality-mismatch', {
    target: PROMPT_LANGUAGE_TARGET,
    count: clauseCount
  });
  const clauseIndex = installed.indexOf(UI_LANGUAGE_RESOLUTION_CLAUSE);
  const clauseInsidePair = clauseIndex > markerPair.startIndex
    && clauseIndex + UI_LANGUAGE_RESOLUTION_CLAUSE.length < markerPair.endIndex;
  assertContract(clauseInsidePair, flow, 'review-language-clause-outside-marker-pair', {
    target: PROMPT_LANGUAGE_TARGET
  });
  const upstreamSentinelCount = countOccurrences(upstream, UPSTREAM_REVIEW_LANGUAGE_DEFAULT);
  assertContract(upstreamSentinelCount === 1, flow, 'upstream-review-language-default-mismatch', {
    target: PROMPT_LANGUAGE_TARGET,
    count: upstreamSentinelCount
  });
  const upstreamStartIndex = installed.length - upstream.length;
  const clauseBeforeUpstream = clauseIndex < upstreamStartIndex + upstream.indexOf(UPSTREAM_REVIEW_LANGUAGE_DEFAULT);
  assertContract(clauseBeforeUpstream, flow, 'review-language-clause-ordering-mismatch', {
    target: PROMPT_LANGUAGE_TARGET
  });

  return {
    target: PROMPT_LANGUAGE_TARGET,
    languageUiState: classifyLanguageUiState(config),
    startMarkerCount: markerPair.startMarkerCount,
    endMarkerCount: markerPair.endMarkerCount,
    markerPairCount: markerPair.markerPairCount,
    clauseCount,
    clauseInsidePair,
    clauseBeforeUpstream,
    upstreamSentinelCount,
    upstreamDigest: sha256(upstreamBytes),
    packagedPolicyDigest: sha256(installedPolicyBytes)
  };
}

async function inspectExploreUpstreamContract(projectDir, extension, toolchain, flow) {
  const exploreInjections = (extension.manifest.injections ?? []).filter((entry) => entry.target === 'aif-explore');
  assertContract(
    exploreInjections.length === 1 && exploreInjections[0].position === 'prepend',
    flow,
    'explore-injection-contract-mismatch',
    { count: exploreInjections.length, position: exploreInjections[0]?.position ?? null }
  );

  const upstreamPath = path.resolve(toolchain.provenanceRoot, 'skills', 'aif-explore', 'SKILL.md');
  assertContract(isWithin(toolchain.provenanceRoot, upstreamPath), flow, 'unsafe-upstream-explore-source');
  assertContract(await exists(upstreamPath), flow, 'missing-upstream-explore-source');
  const installedPath = path.join(await consumerSkillsRoot(projectDir, flow), 'aif-explore', 'SKILL.md');
  assertContract(await exists(installedPath), flow, 'missing-installed-explore-skill');

  const [upstreamBytes, installedBytes] = await Promise.all([
    readFile(upstreamPath),
    readFile(installedPath)
  ]);
  assertInjectedUpstreamBytes(flow, 'upstream-explore-bytes-changed', codexBytes(upstreamBytes), installedBytes,
    `<!-- aif-ext:${EXTENSION_NAME}:aif-explore:prepend:start -->`,
    `<!-- aif-ext:${EXTENSION_NAME}:aif-explore:prepend:end -->`,
    { upstreamVersion: toolchain.expectedVersion });

  const upstream = upstreamBytes.toString('utf8');
  const installed = installedBytes.toString('utf8');
  const injectionMarker = `<!-- aif-ext:${EXTENSION_NAME}:aif-explore:prepend:start -->`;
  const injectionMarkerCount = countOccurrences(installed, injectionMarker);
  const coherenceHeadingCount = countOccurrences(upstream, AI_FACTORY_2181_EXPLORE_SENTINELS.coherenceHeading);
  const bundleIntegrityOrderingCount = countOccurrences(
    upstream,
    AI_FACTORY_2181_EXPLORE_SENTINELS.bundleIntegrityOrdering
  );
  const allowedTools = /^allowed-tools:\s*(.+)$/m.exec(upstream)?.[1]?.trim().split(/\s+/) ?? [];
  const taskCapabilityCount = allowedTools.filter((entry) => entry === 'Task').length;
  assertContract(injectionMarkerCount === 1, flow, 'explore-injection-marker-cardinality-mismatch', {
    count: injectionMarkerCount
  });
  assertContract(coherenceHeadingCount === 1, flow, 'upstream-explore-coherence-sentinel-mismatch', {
    count: coherenceHeadingCount
  });
  assertContract(taskCapabilityCount === 1, flow, 'upstream-explore-task-capability-mismatch', {
    count: taskCapabilityCount
  });
  assertContract(bundleIntegrityOrderingCount === 1, flow, 'upstream-explore-bundle-ordering-mismatch', {
    count: bundleIntegrityOrderingCount
  });
  assertContract(
    upstream.indexOf(AI_FACTORY_2181_EXPLORE_SENTINELS.coherenceHeading)
      < upstream.indexOf(AI_FACTORY_2181_EXPLORE_SENTINELS.ultraHeading),
    flow,
    'upstream-explore-gate-ordering-mismatch'
  );

  return {
    upstreamVersion: toolchain.expectedVersion,
    injectionMarkerCount,
    coherenceHeadingCount,
    taskCapabilityCount,
    bundleIntegrityOrderingCount,
    upstreamDigest: sha256(upstreamBytes)
  };
}

async function inspectImplementUpstreamContract(projectDir, extension, toolchain, flow) {
  const implementInjections = (extension.manifest.injections ?? []).filter((entry) => entry.target === 'aif-implement');
  assertContract(
    implementInjections.length === 1 && implementInjections[0].position === 'prepend',
    flow,
    'implement-injection-contract-mismatch',
    { count: implementInjections.length, position: implementInjections[0]?.position ?? null }
  );

  const upstreamPath = path.resolve(toolchain.provenanceRoot, 'skills', 'aif-implement', 'SKILL.md');
  assertContract(isWithin(toolchain.provenanceRoot, upstreamPath), flow, 'unsafe-upstream-implement-source');
  assertContract(await exists(upstreamPath), flow, 'missing-upstream-implement-source');
  const installedPath = path.join(await consumerSkillsRoot(projectDir, flow), 'aif-implement', 'SKILL.md');
  assertContract(await exists(installedPath), flow, 'missing-installed-implement-skill');

  const [upstreamBytes, installedBytes] = await Promise.all([
    readFile(upstreamPath),
    readFile(installedPath)
  ]);
  assertInjectedUpstreamBytes(flow, 'upstream-implement-bytes-changed', codexBytes(upstreamBytes), installedBytes,
    `<!-- aif-ext:${EXTENSION_NAME}:aif-implement:prepend:start -->`,
    `<!-- aif-ext:${EXTENSION_NAME}:aif-implement:prepend:end -->`,
    { upstreamVersion: toolchain.expectedVersion });

  const upstream = upstreamBytes.toString('utf8');
  const installed = installedBytes.toString('utf8');
  const injectionMarker = `<!-- aif-ext:${EXTENSION_NAME}:aif-implement:prepend:start -->`;
  const injectionMarkerCount = countOccurrences(installed, injectionMarker);
  assertContract(injectionMarkerCount === 1, flow, 'implement-injection-marker-cardinality-mismatch', {
    count: injectionMarkerCount
  });

  let reconciliationGateCount = null;
  let conflictTokenCount = null;
  let reconciliationGatePath = null;
  let installedGateDigest = null;
  const sentinels = RELEASE_SENTINELS_BY_TARGET[toolchain.key];
  if (sentinels) {
    // Path-aware gate source (issue #290): the gate is counted on the exact
    // version-pinned file; SKILL.md keeps byte-equality and the conflict token.
    reconciliationGatePath = sentinels.implementGateUpstreamPath;
    const gatePath = path.resolve(toolchain.provenanceRoot, ...sentinels.implementGateUpstreamPath.split('/'));
    assertContract(isWithin(toolchain.provenanceRoot, gatePath), flow, 'unsafe-upstream-implement-gate-source', {
      path: sentinels.implementGateUpstreamPath
    });
    assertContract(await exists(gatePath), flow, 'missing-upstream-implement-gate-source', {
      path: sentinels.implementGateUpstreamPath
    });
    const gateBytes = await readFile(gatePath);
    const gateSource = gateBytes.toString('utf8');
    reconciliationGateCount = countOccurrences(gateSource, sentinels.implementReconciliationGate);
    conflictTokenCount = countOccurrences(upstream, sentinels.implementConflictToken);
    assertContract(reconciliationGateCount === 1, flow, 'upstream-implement-reconciliation-gate-mismatch', {
      count: reconciliationGateCount,
      path: sentinels.implementGateUpstreamPath
    });
    assertContract(conflictTokenCount >= 1, flow, 'upstream-implement-conflict-token-mismatch', {
      count: conflictTokenCount
    });
    // Installed-side binding (review round 3, issue #290): when the pinned
    // gate lives outside the implement SKILL.md, the installed consumer tree
    // must also carry that reference — a broken install or update that omits
    // or mutates it must fail closed in every flow, not pass by reading the
    // upstream copy alone.
    if (sentinels.implementGateUpstreamPath !== 'skills/aif-implement/SKILL.md') {
      const installedGatePath = path.join(
        await consumerSkillsRoot(projectDir, flow),
        ...sentinels.implementGateUpstreamPath.split('/').slice(1)
      );
      assertContract(await exists(installedGatePath), flow, 'missing-installed-implement-gate-source', {
        path: sentinels.implementGateUpstreamPath
      });
      const installedGateBytes = await readFile(installedGatePath);
      assertContract(installedGateBytes.equals(codexBytes(gateBytes, true)), flow, 'installed-implement-gate-bytes-changed', {
        path: sentinels.implementGateUpstreamPath
      });
      installedGateDigest = sha256(installedGateBytes);
    }
  }

  return {
    upstreamVersion: toolchain.expectedVersion,
    injectionMarkerCount,
    reconciliationGateCount,
    conflictTokenCount,
    reconciliationGatePath,
    installedGateDigest,
    upstreamDigest: sha256(upstreamBytes)
  };
}

async function inspectReleaseSurface(toolchain, flow) {
  const sentinels = RELEASE_SENTINELS_BY_TARGET[toolchain.key];
  const qaCheckPath = path.resolve(toolchain.provenanceRoot, 'skills', 'aif-qa-check', 'SKILL.md');
  const warmupPath = path.resolve(toolchain.provenanceRoot, sentinels.warmupSkillPath);
  assertContract(
    isWithin(toolchain.provenanceRoot, qaCheckPath) && isWithin(toolchain.provenanceRoot, warmupPath),
    flow,
    'unsafe-upstream-release-surface'
  );
  assertContract(await exists(qaCheckPath), flow, 'missing-upstream-qa-check-skill');
  assertContract(await exists(warmupPath), flow, 'missing-upstream-warmup-skill');
  const qaCheck = (await readFile(qaCheckPath)).toString('utf8');
  const browserReplayCount = countOccurrences(qaCheck, sentinels.qaCheckBrowserReplay);
  assertContract(browserReplayCount >= 1, flow, 'upstream-qa-check-browser-replay-missing', {
    count: browserReplayCount
  });
  return { browserReplayCount, warmupSkillPresent: true };
}

async function inspectTransferInventory(projectDir, expectedCount, flow) {
  const ledger = await readConsumerLedger(projectDir);
  const codexAgent = findCodexAgent(ledger, flow);
  const recordedCount = (codexAgent.installedSkills ?? []).filter((entry) => entry === 'aif-transfer').length;
  const fileCount = await exists(path.join(await consumerSkillsRoot(projectDir, flow), 'aif-transfer', 'SKILL.md')) ? 1 : 0;
  assertContract(recordedCount === expectedCount, flow, 'transfer-ledger-count-mismatch', { expectedCount, recordedCount });
  assertContract(fileCount === expectedCount, flow, 'transfer-file-count-mismatch', { expectedCount, fileCount });
  return { expectedCount, recordedCount, fileCount, owner: expectedCount === 1 ? 'upstream' : 'not-selected' };
}

async function assertAdapterInventory(projectDir, manifest, flow) {
  const adapters = [];
  for (const skillPath of manifest.skills ?? []) {
    const skillName = path.basename(normalizeManifestPath(skillPath));
    const target = path.join(await consumerSkillsRoot(projectDir, flow), skillName, 'SKILL.md');
    assertContract(await exists(target), flow, 'missing-aifhub-adapter', { skillName });
    adapters.push(skillName);
  }
  assertContract(new Set(adapters).size === adapters.length, flow, 'duplicate-aifhub-adapter');
  return adapters.sort();
}

// AI Factory hashes a path-framed record for managed Codex TOML files.
function managedAgentHash(target, bytes) {
  return createHash('sha256').update(`path:${target}\n`).update(bytes).update('\n').digest('hex');
}

async function assertManagedAgentsMatchSource(projectDir, extension, flow) {
  const ledger = await readConsumerLedger(projectDir);
  const codexAgent = findCodexAgent(ledger, flow);
  const entries = [];
  for (const agentFile of extension.codexAgentFiles) {
    const sourcePath = path.resolve(extension.root, normalizeManifestPath(agentFile.source));
    const targetPath = path.resolve(projectDir, codexAgent.agentsDir ?? '.codex/agents', agentFile.target);
    assertContract(isWithin(extension.root, sourcePath), flow, 'unsafe-agent-source');
    assertContract(isWithin(projectDir, targetPath), flow, 'unsafe-agent-target');
    assertContract(await exists(sourcePath) && await exists(targetPath), flow, 'missing-managed-agent', { target: agentFile.target });
    const sourceBytes = await readFile(sourcePath);
    const sourceHash = sha256(sourceBytes);
    const targetHash = await hashFile(targetPath);
    assertContract(targetHash === sourceHash, flow, 'managed-agent-source-mismatch', { target: agentFile.target });
    const ledgerHash = managedAgentHash(agentFile.target, sourceBytes);
    const managed = codexAgent.managedAgentFiles?.[agentFile.target];
    assertContract(
      managed?.sourceHash === ledgerHash && managed?.installedHash === ledgerHash,
      flow,
      'managed-agent-ledger-mismatch',
      { target: agentFile.target }
    );
    assertContract(
      codexAgent.agentFileSources?.[agentFile.target]?.extensionName === EXTENSION_NAME,
      flow,
      'managed-agent-owner-mismatch',
      { target: agentFile.target }
    );
    entries.push({ target: agentFile.target, sourceHash, targetHash });
  }
  entries.sort((left, right) => left.target.localeCompare(right.target));
  return { count: entries.length, digest: stableJsonDigest(entries), entries };
}

async function seedPreservationSentinels(projectDir, target) {
  const configPath = path.join(projectDir, '.ai-factory', 'config.yaml');
  await appendFile(configPath, `\nconsumerSmoke:\n  unknownKey: ${CONFIG_SENTINEL}\n`, 'utf8');

  const ledgerPath = path.join(projectDir, '.ai-factory.json');
  const ledger = await readJson(ledgerPath);
  // Normalization drops unknown ledger keys. Exercise a supported preference
  // on either side of the dispatch boundary without running an MCP server.
  if (['v223', 'v224', 'v225'].includes(target)) {
    ledger.dispatch = 'manual';
    ledger.phases = { plan: { agent: LEDGER_SENTINEL, timeoutMs: 42_000 } };
  } else {
    const codex = findCodexAgent(ledger, 'global-update');
    codex.mcp = { ...codex.mcp, playwright: true };
  }
  await writeJson(ledgerPath, ledger);

  await writeProjectFile(
    projectDir,
    '.codex/agents/consumer-custom.toml',
    `name = "consumer-custom"\nsentinel = "${CUSTOM_AGENT_SENTINEL}"\n`
  );
  for (const [relativePath, content] of Object.entries(ARTIFACT_FIXTURES)) {
    await writeProjectFile(projectDir, relativePath, content);
  }
}

async function inspectRepresentativeArtifactShapes(projectDir, flow) {
  const classifierOptions = {
    rootDir: projectDir,
    legacyPlanSourceRoot: LEGACY_PLAN_SOURCE_ROOT
  };
  const [classic, ultra] = await Promise.all([
    classifyLegacyPlanShape(CLASSIC_PLAN_ID, classifierOptions),
    classifyLegacyPlanShape(ULTRA_PLAN_ID, classifierOptions)
  ]);
  const classicDetails = {
    shape: classic.shape,
    planFile: classic.planFile,
    planDir: classic.planDir,
    companionCount: Object.keys(classic.files ?? {}).length
  };
  assertContract(classic.shape === 'classic-pair', flow, 'classic-fixture-shape-invalid', classicDetails);
  assertContract(
    classic.planDir === `${LEGACY_PLAN_SOURCE_ROOT}/${CLASSIC_PLAN_ID}`,
    flow,
    'classic-fixture-companion-missing',
    classicDetails
  );
  assertContract(
    classic.files?.task === `${LEGACY_PLAN_SOURCE_ROOT}/${CLASSIC_PLAN_ID}/task.md`,
    flow,
    'classic-fixture-task-missing',
    classicDetails
  );

  const ultraDetails = {
    shape: ultra.shape,
    planDir: ultra.planDir,
    markerCount: ultra.markerCount,
    phaseCount: ultra.phaseFiles.length,
    errorCodes: ultra.errors.map((entry) => entry.code)
  };
  assertContract(ultra.shape === 'ultra-valid', flow, 'ultra-fixture-shape-invalid', ultraDetails);

  return {
    classic: {
      shape: classic.shape,
      planDir: classic.planDir,
      companionCount: classicDetails.companionCount
    },
    ultra: {
      shape: ultra.shape,
      markerCount: ultra.markerCount,
      phaseCount: ultra.phaseFiles.length
    }
  };
}

async function snapshotPreservationState(projectDir, flow) {
  const ledger = await readConsumerLedger(projectDir);
  const config = await readFile(path.join(projectDir, '.ai-factory', 'config.yaml'), 'utf8');
  const customAgent = await readFile(path.join(projectDir, '.codex', 'agents', 'consumer-custom.toml'));
  return {
    configDigest: sha256(config),
    configSentinelPresent: config.includes(CONFIG_SENTINEL),
    ledgerSentinel: {
      playwright: findCodexAgent(ledger, flow).mcp?.playwright,
      dispatch: ledger.dispatch,
      phases: ledger.phases
    },
    customAgentDigest: sha256(customAgent),
    artifacts: await snapshotRelativeFiles(projectDir, ARTIFACT_PATHS),
    artifactShapes: await inspectRepresentativeArtifactShapes(projectDir, flow)
  };
}

async function assertPreservationState(projectDir, baseline, flow) {
  const current = await snapshotPreservationState(projectDir, flow);
  assertContract(current.configSentinelPresent, flow, 'unknown-yaml-config-key-lost');
  assertContract(current.configDigest === baseline.configDigest, flow, 'yaml-config-changed');
  assertContract(stableJsonDigest(current.ledgerSentinel) === stableJsonDigest(baseline.ledgerSentinel), flow, 'ledger-preference-changed');
  assertContract(current.customAgentDigest === baseline.customAgentDigest, flow, 'unmanaged-agent-changed');
  assertContract(current.artifacts.digest === baseline.artifacts.digest, flow, 'artifact-digest-changed');
  assertContract(
    stableJsonDigest(current.artifacts.paths) === stableJsonDigest(baseline.artifacts.paths),
    flow,
    'artifact-path-set-changed'
  );
  assertContract(
    stableJsonDigest(current.artifactShapes) === stableJsonDigest(baseline.artifactShapes),
    flow,
    'artifact-shape-summary-changed'
  );
  return current;
}

async function createDummyExtension(fixtureDir) {
  const root = path.join(fixtureDir, DUMMY_EXTENSION_NAME);
  await writeProjectFile(root, 'extension.json', `${JSON.stringify({
    name: DUMMY_EXTENSION_NAME,
    version: '1.0.0',
    description: 'Local consumer smoke sentinel.',
    skills: ['skills/aifhub-smoke-dummy']
  }, null, 2)}\n`);
  await writeProjectFile(
    root,
    'skills/aifhub-smoke-dummy/SKILL.md',
    '---\nname: aifhub-smoke-dummy\ndescription: Consumer smoke sentinel.\n---\n\nDummy bytes must remain unchanged.\n'
  );
  return root;
}

async function snapshotDummyState(projectDir) {
  const ledger = await readConsumerLedger(projectDir);
  const extensionRecord = (ledger.extensions ?? []).find((entry) => entry.name === DUMMY_EXTENSION_NAME);
  assertContract(extensionRecord, 'targeted-update', 'missing-dummy-ledger');
  const trees = await snapshotTrees(projectDir, [
    `.ai-factory/extensions/${DUMMY_EXTENSION_NAME}`,
    normalizeRelativePath(path.relative(projectDir, path.join(await consumerSkillsRoot(projectDir, 'targeted-update'), 'aifhub-smoke-dummy')))
  ]);
  assertContract(trees.entries.length > 0, 'targeted-update', 'missing-dummy-files');
  return {
    ledgerDigest: stableJsonDigest(extensionRecord),
    filesDigest: trees.digest,
    fileCount: trees.entries.length
  };
}

function selectiveSkillList(manifest) {
  return [...new Set((manifest.injections ?? []).map((entry) => entry.target))].sort();
}

async function runCleanInstallFlow(context) {
  const { extension, toolchains, runner, timeoutMs, networkEnabled, workspaceFactory, record } = context;
  const workspace = await workspaceFactory('clean');
  try {
    await invokeCli({
      toolchain: toolchains.target,
      cliArgs: ['init', '--agents', 'codex', '--skills', 'all', '--config'],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'clean-install',
      step: `init-${toolchains.target.stepTag}`,
      networkEnabled,
      record
    });
    await invokeCli({
      toolchain: toolchains.target,
      cliArgs: ['extension', 'add', extension.root],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'clean-install',
      step: 'extension-add',
      networkEnabled,
      record
    });
    await invokeCli({
      toolchain: toolchains.target,
      cliArgs: ['aifhub-mode', 'openspec', '--json'],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'clean-install',
      step: 'openspec-mode',
      networkEnabled,
      record
    });

    const ledger = await readConsumerLedger(workspace.projectDir);
    assertContract(ledger.version === toolchains.target.expectedVersion, 'clean-install', 'clean-ledger-version-mismatch');
    const config = await assertCanonicalOpenSpecConfig(workspace.projectDir, 'clean-install');
    const injections = await inspectInjectionContracts(workspace.projectDir, extension.manifest, 'clean-install');
    const promptLanguage = await inspectPromptLanguageContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'clean-install'
    );
    const upstreamExplore = await inspectExploreUpstreamContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'clean-install'
    );
    const upstreamImplement = await inspectImplementUpstreamContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'clean-install'
    );
    const releaseSurface = RELEASE_SENTINELS_BY_TARGET[toolchains.target.key]
      ? await inspectReleaseSurface(toolchains.target, 'clean-install')
      : null;
    const transfer = await inspectTransferInventory(workspace.projectDir, 1, 'clean-install');
    const adapters = await assertAdapterInventory(workspace.projectDir, extension.manifest, 'clean-install');
    const agents = await assertManagedAgentsMatchSource(workspace.projectDir, extension, 'clean-install');
    record('clean-install', 'contract-assertions', SMOKE_STATUS.PASS, {
      injectionCount: injections.count,
      promptLanguageTarget: promptLanguage.target,
      promptLanguageMarkerPairCount: promptLanguage.markerPairCount,
      promptLanguageClauseCount: promptLanguage.clauseCount,
      promptLanguageUpstreamDigest: promptLanguage.upstreamDigest,
      packagedPolicyDigest: promptLanguage.packagedPolicyDigest,
      exploreUpstreamDigest: upstreamExplore.upstreamDigest,
      implementUpstreamDigest: upstreamImplement.upstreamDigest,
      implementInstalledGateDigest: upstreamImplement.installedGateDigest,
      transferCount: transfer.fileCount,
      adapterCount: adapters.length,
      managedAgentCount: agents.count
    });
    return {
      status: SMOKE_STATUS.PASS,
      version: ledger.version,
      config,
      injections: { count: injections.count, digest: injections.digest },
      promptLanguage,
      upstreamExplore,
      upstreamImplement,
      releaseSurface,
      transfer,
      adapters,
      managedAgents: { count: agents.count, digest: agents.digest }
    };
  } finally {
    await workspace.cleanup();
  }
}

async function runUpdateFlows(context) {
  const { extension, toolchains, runner, timeoutMs, networkEnabled, workspaceFactory, record, result } = context;
  const workspace = await workspaceFactory('update');
  try {
    const selectedSkills = selectiveSkillList(extension.manifest);
    await invokeCli({
      toolchain: toolchains.v217,
      cliArgs: ['init', '--agents', 'codex', '--skills', selectedSkills.join(','), '--config'],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'global-update',
      step: 'init-2.17',
      networkEnabled,
      record
    });
    await invokeCli({
      toolchain: toolchains.v217,
      cliArgs: ['extension', 'add', extension.root],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'global-update',
      step: 'extension-add-2.17',
      networkEnabled,
      record
    });
    await invokeCli({
      toolchain: toolchains.v217,
      cliArgs: ['aifhub-mode', 'openspec', '--json'],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'global-update',
      step: 'openspec-mode-2.17',
      networkEnabled,
      record
    });
    await seedPreservationSentinels(workspace.projectDir, toolchains.target.key);
    const preservationBaseline = await snapshotPreservationState(workspace.projectDir, 'global-update');
    const beforeInjections = await inspectInjectionContracts(workspace.projectDir, extension.manifest, 'global-update');
    const beforeTransfer = await inspectTransferInventory(workspace.projectDir, 0, 'global-update');
    record('global-update', 'preservation-snapshot', SMOKE_STATUS.PASS, {
      artifactCount: preservationBaseline.artifacts.paths.length,
      artifactDigest: preservationBaseline.artifacts.digest,
      artifactShapes: preservationBaseline.artifactShapes,
      injectionDigest: beforeInjections.digest,
      transferCount: beforeTransfer.fileCount,
      logPrefix: '[FIX:issue-152]'
    });

    await invokeCli({
      toolchain: toolchains.target,
      cliArgs: ['update', '--force'],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'global-update',
      step: 'global-update-force',
      networkEnabled,
      record
    });

    const globalLedger = await readConsumerLedger(workspace.projectDir);
    assertContract(globalLedger.version === toolchains.target.expectedVersion, 'global-update', 'global-ledger-version-mismatch');
    const globalPreservation = await assertPreservationState(workspace.projectDir, preservationBaseline, 'global-update');
    const globalInjections = await inspectInjectionContracts(workspace.projectDir, extension.manifest, 'global-update');
    const globalPromptLanguage = await inspectPromptLanguageContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'global-update'
    );
    const globalExplore = await inspectExploreUpstreamContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'global-update'
    );
    const globalImplement = await inspectImplementUpstreamContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'global-update'
    );
    const globalReleaseSurface = RELEASE_SENTINELS_BY_TARGET[toolchains.target.key]
      ? await inspectReleaseSurface(toolchains.target, 'global-update')
      : null;
    const globalTransfer = await inspectTransferInventory(workspace.projectDir, 0, 'global-update');
    const globalAgents = await assertManagedAgentsMatchSource(workspace.projectDir, extension, 'global-update');
    record('global-update', 'contract-assertions-recorded', SMOKE_STATUS.PASS, {
      artifactDigest: globalPreservation.artifacts.digest,
      injectionDigest: globalInjections.digest,
      promptLanguageTarget: globalPromptLanguage.target,
      promptLanguageMarkerPairCount: globalPromptLanguage.markerPairCount,
      promptLanguageClauseCount: globalPromptLanguage.clauseCount,
      promptLanguageUpstreamDigest: globalPromptLanguage.upstreamDigest,
      packagedPolicyDigest: globalPromptLanguage.packagedPolicyDigest,
      exploreUpstreamDigest: globalExplore.upstreamDigest,
      transferCount: globalTransfer.fileCount,
      managedAgentCount: globalAgents.count
    });
    const globalResult = {
      status: SMOKE_STATUS.PASS,
      fromVersion: EXPECTED_AI_FACTORY_VERSIONS.v217,
      toVersion: globalLedger.version,
      preservation: {
        configDigest: globalPreservation.configDigest,
        customAgentDigest: globalPreservation.customAgentDigest,
        artifactCount: globalPreservation.artifacts.paths.length,
        artifactDigest: globalPreservation.artifacts.digest,
        artifactShapes: globalPreservation.artifactShapes
      },
      injections: { count: globalInjections.count, digest: globalInjections.digest },
      promptLanguage: globalPromptLanguage,
      upstreamExplore: globalExplore,
      upstreamImplement: globalImplement,
      releaseSurface: globalReleaseSurface,
      transfer: globalTransfer,
      managedAgents: { count: globalAgents.count, digest: globalAgents.digest }
    };
    result.flows.globalUpdate = globalResult;

    const dummySource = await createDummyExtension(workspace.fixtureDir);
    await invokeCli({
      toolchain: toolchains.target,
      cliArgs: ['extension', 'add', dummySource],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'targeted-update',
      step: 'dummy-extension-add-after-global',
      networkEnabled,
      record
    });
    const dummyBaseline = await snapshotDummyState(workspace.projectDir);
    const targetedPreservationBaseline = await snapshotPreservationState(workspace.projectDir, 'targeted-update');
    const targetedInjectionBaseline = await inspectInjectionContracts(workspace.projectDir, extension.manifest, 'targeted-update');
    const targetAgent = extension.codexAgentFiles[0];
    const ledger = await readConsumerLedger(workspace.projectDir);
    const codexAgent = findCodexAgent(ledger, 'targeted-update');
    const targetPath = path.resolve(workspace.projectDir, codexAgent.agentsDir ?? '.codex/agents', targetAgent.target);
    const sourcePath = path.resolve(extension.root, normalizeManifestPath(targetAgent.source));
    assertContract(isWithin(workspace.projectDir, targetPath), 'targeted-update', 'unsafe-stale-agent-target');
    const sourceHash = await hashFile(sourcePath);
    // Model an older managed version in the isolated consumer. Editing only
    // the file simulates a local customization that --force must preserve.
    const staleBytes = Buffer.from(`# ${STALE_AGENT_SENTINEL}\n`);
    await writeFile(targetPath, staleBytes);
    const previousHash = managedAgentHash(targetAgent.target, staleBytes);
    codexAgent.managedAgentFiles[targetAgent.target] = { sourceHash: previousHash, installedHash: previousHash };
    await writeJson(path.join(workspace.projectDir, '.ai-factory.json'), ledger);
    const staleHash = await hashFile(targetPath);
    assertContract(staleHash !== sourceHash, 'targeted-update', 'stale-sentinel-hash-collision');
    record('targeted-update', 'dummy-snapshotted-and-agent-staled', SMOKE_STATUS.PASS, {
      dummyLedgerDigest: dummyBaseline.ledgerDigest,
      dummyFilesDigest: dummyBaseline.filesDigest,
      target: targetAgent.target,
      staleHash
    });

    await invokeCli({
      toolchain: toolchains.target,
      cliArgs: ['extension', 'update', EXTENSION_NAME, '--force'],
      projectDir: workspace.projectDir,
      runner,
      timeoutMs,
      flow: 'targeted-update',
      step: 'exact-targeted-extension-update',
      networkEnabled,
      record
    });

    const targetHash = await hashFile(targetPath);
    assertContract(targetHash !== staleHash, 'targeted-update', 'targeted-update-was-no-op');
    assertContract(targetHash === sourceHash, 'targeted-update', 'targeted-agent-source-mismatch');
    const targetedAgents = await assertManagedAgentsMatchSource(workspace.projectDir, extension, 'targeted-update');
    const dummyCurrent = await snapshotDummyState(workspace.projectDir);
    assertContract(dummyCurrent.ledgerDigest === dummyBaseline.ledgerDigest, 'targeted-update', 'dummy-ledger-changed');
    assertContract(dummyCurrent.filesDigest === dummyBaseline.filesDigest, 'targeted-update', 'dummy-files-changed');
    const targetedPreservation = await assertPreservationState(
      workspace.projectDir,
      targetedPreservationBaseline,
      'targeted-update'
    );
    const targetedInjections = await inspectInjectionContracts(workspace.projectDir, extension.manifest, 'targeted-update');
    const targetedPromptLanguage = await inspectPromptLanguageContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'targeted-update'
    );
    const targetedExplore = await inspectExploreUpstreamContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'targeted-update'
    );
    const targetedImplement = await inspectImplementUpstreamContract(
      workspace.projectDir,
      extension,
      toolchains.target,
      'targeted-update'
    );
    const targetedReleaseSurface = RELEASE_SENTINELS_BY_TARGET[toolchains.target.key]
      ? await inspectReleaseSurface(toolchains.target, 'targeted-update')
      : null;
    assertContract(
      targetedInjections.digest === targetedInjectionBaseline.digest,
      'targeted-update',
      'targeted-injection-cardinality-changed'
    );
    const targetedTransfer = await inspectTransferInventory(workspace.projectDir, 0, 'targeted-update');
    record('targeted-update', 'contract-assertions', SMOKE_STATUS.PASS, {
      target: targetAgent.target,
      sourceHash,
      targetHash,
      dummyLedgerDigest: dummyCurrent.ledgerDigest,
      dummyFilesDigest: dummyCurrent.filesDigest,
      artifactDigest: targetedPreservation.artifacts.digest,
      injectionDigest: targetedInjections.digest,
      promptLanguageTarget: targetedPromptLanguage.target,
      promptLanguageMarkerPairCount: targetedPromptLanguage.markerPairCount,
      promptLanguageClauseCount: targetedPromptLanguage.clauseCount,
      promptLanguageUpstreamDigest: targetedPromptLanguage.upstreamDigest,
      packagedPolicyDigest: targetedPromptLanguage.packagedPolicyDigest
    });
    return {
      globalUpdate: globalResult,
      targetedUpdate: {
        status: SMOKE_STATUS.PASS,
        exactCommand: ['extension', 'update', EXTENSION_NAME, '--force'],
        target: targetAgent.target,
        staleHash,
        sourceHash,
        targetHash,
        dummy: dummyCurrent,
        preservation: {
          configDigest: targetedPreservation.configDigest,
          customAgentDigest: targetedPreservation.customAgentDigest,
          artifactCount: targetedPreservation.artifacts.paths.length,
          artifactDigest: targetedPreservation.artifacts.digest,
          artifactShapes: targetedPreservation.artifactShapes
        },
        injections: { count: targetedInjections.count, digest: targetedInjections.digest },
        promptLanguage: targetedPromptLanguage,
        upstreamExplore: targetedExplore,
        upstreamImplement: targetedImplement,
        releaseSurface: targetedReleaseSurface,
        transfer: targetedTransfer,
        managedAgents: { count: targetedAgents.count, digest: targetedAgents.digest }
      }
    };
  } finally {
    await workspace.cleanup();
  }
}

function applyFailure(result, error) {
  if (process.env.QA_DEBUG && !(error instanceof SmokeFailure)) console.error('QA-DEBUG smoke error:', error && (error.stack || error));
  const failure = error instanceof SmokeFailure
    ? error
    : new SmokeFailure(SMOKE_STATUS.FAIL, 'internal', 'unexpected-smoke-error');
  if (process.env.DEBUG_FIX) console.error('[FIX:R5-R6] consumer check failed', failure.flow, failure.code);
  result.status = failure.status;
  result.failure = {
    flow: failure.flow,
    code: failure.code,
    ...(Object.keys(failure.details ?? {}).length > 0 ? { details: failure.details } : {})
  };
  const flowKey = failure.flow === 'clean-install'
    ? 'cleanInstall'
    : failure.flow === 'global-update'
      ? 'globalUpdate'
      : failure.flow === 'targeted-update'
        ? 'targetedUpdate'
        : null;
  if (flowKey) result.flows[flowKey] = { status: failure.status, code: failure.code };
  return result;
}

export async function runAiFactory218ConsumerSmoke({
  toolchains,
  extensionRoot,
  runner = createNoShellProcessRunner(),
  workspaceFactory = createTemporaryWorkspaceFactory(),
  timeoutMs: timeoutInput,
  networkEnabled = false,
  evidence = 'live'
} = {}) {
  const result = createResult(evidence);
  const record = createRecorder(result);
  try {
    const timeoutMs = resolveTimeoutMs(timeoutInput);
    const extension = await validateExtensionRoot(extensionRoot);
    const boundToolchains = {
      v217: await validateBoundToolchain(toolchains?.v217, 'v217', EXPECTED_AI_FACTORY_VERSIONS.v217),
      target: await resolveConsumerTargetToolchain(toolchains)
    };
    if (typeof runner.preflight === 'function') {
      await runner.preflight({
        command: boundToolchains.v217.command,
        args: [...boundToolchains.v217.argv, '--version']
      });
      await runner.preflight({
        command: boundToolchains.target.command,
        args: [...boundToolchains.target.argv, '--version']
      });
    }
    record('preflight', 'local-prerequisites', SMOKE_STATUS.PASS, {
      extensionManifestDigest: extension.manifestDigest,
      networkEnabled: Boolean(networkEnabled),
      timeoutMs
    });

    result.versions.v217 = await probeToolchain({
      toolchain: boundToolchains.v217,
      runner,
      timeoutMs,
      networkEnabled,
      record
    });
    result.versions[boundToolchains.target.key] = await probeToolchain({
      toolchain: boundToolchains.target,
      runner,
      timeoutMs,
      networkEnabled,
      record
    });
    record('preflight', 'identity-complete-before-project-mutation', SMOKE_STATUS.PASS);

    const context = {
      extension,
      toolchains: boundToolchains,
      runner,
      timeoutMs,
      networkEnabled,
      workspaceFactory,
      record,
      result
    };
    if (process.env.DEBUG_FIX) console.error('[FIX:R5-R6] checking consumer', boundToolchains.target.key);
    result.flows.cleanInstall = await runCleanInstallFlow(context);
    const updates = await runUpdateFlows(context);
    result.flows.globalUpdate = updates.globalUpdate;
    result.flows.targetedUpdate = updates.targetedUpdate;
    result.status = SMOKE_STATUS.PASS;
    if (process.env.DEBUG_FIX) console.error('[FIX:R5-R6] consumer checks passed', boundToolchains.target.key);
    return result;
  } catch (error) {
    return applyFailure(result, error);
  }
}

export function summarizeSmokeResult(result) {
  return {
    schemaVersion: result.schemaVersion,
    suite: result.suite,
    evidence: result.evidence,
    status: result.status,
    compatibilityScope: result.compatibilityScope,
    provesReleaseOrDeployment: false,
    versions: result.versions,
    flows: result.flows,
    events: result.events,
    ...(result.failure ? { failure: result.failure } : {})
  };
}
