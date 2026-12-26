// WorkspaceTrustGate acceptance, contract, schema-parity and filesystem-safety
// tests for issue #324. Fixtures are benign markers only; no real credentials,
// package installation, malware sample, or repo-provided executable is run.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGREED_FORMAT_IDS,
  CONSUMPTION_SCHEMA,
  HANDOFF_SCHEMA,
  INVENTORY_SCHEMA,
  POLICY_SCHEMA,
  SCOPE_ORDER,
  TRUST_STATE_NAMESPACE,
  assertWorkspaceTrustAdmission,
  buildDefaultPolicy,
  buildTrustHandoff,
  evaluateWorkspaceTrust,
  inspectWorkspaceConfiguration,
  qualifyNativeSupport,
  readBoundedConfig,
  redactText,
  runWorkspaceTrustCommand,
  validateAgainstTrustSchema,
  verifyConsumedConfiguration,
  verifyHelperCustody,
  writeTrustConsumptionReceipt,
} from './workspace-trust-gate.mjs';
import { validateJsonAgainstSchema } from './json-schema-subset.mjs';
import { digest } from './workflow-state-store.mjs';
import { prepareQaManifest } from './qa-manifest.mjs';
import { qaStore } from './qa-manifest-store.mjs';
import { observeQaSnapshot } from './qa-manifest-inputs.mjs';
import { executionProject } from './fixtures/execution-project.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureRoot = path.join(repo, 'test', 'fixtures', 'workspace-trust');
const benignFixture = path.join(fixtureRoot, 'benign-workspace');
const scopedFixture = path.join(fixtureRoot, 'scoped-roots');
const fakeHostLoader = path.join(fixtureRoot, 'fake-host-loader.mjs');
const helperModule = path.join(repo, 'scripts', 'workspace-trust-gate.mjs');
const tempRoots = [];

afterEach(async () => {
  while (tempRoots.length) {
    await rm(tempRoots.pop(), { recursive: true, force: true, maxRetries: 3 });
  }
});

async function tempRoot(prefix = 'aif-wtg-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

async function copyBenignWorkspace(prefix) {
  const root = await tempRoot(prefix);
  await cp(benignFixture, root, { recursive: true });
  return root;
}

async function readJson(filename) {
  return JSON.parse(await readFile(filename, 'utf8'));
}

async function writeJson(root, relative, value) {
  const filename = path.join(root, ...relative.split('/'));
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function sha256File(filename) {
  return createHash('sha256').update(await readFile(filename)).digest('hex');
}

function trustPolicy(overrides = {}) {
  return buildDefaultPolicy({
    profile: 'advisory',
    scan_scopes: ['project', 'local'],
    allowed_external_executables: [
      { id: 'sqz', canonical_path_digest: null, binary_sha256: null },
      { id: 'hlv', canonical_path_digest: null, binary_sha256: null },
    ],
    ...overrides,
    runtime: {
      id: 'aifhub-fixture',
      version: '1.0.0',
      transport: 'cli-dispatch',
      reload_mode: 'startup',
      ...(overrides.runtime ?? {}),
    },
  });
}

const injectedRevision = { head: 'a'.repeat(40), branch: 'main', is_git_repo: true };
function baseOptions(workspaceRoot, extra = {}) {
  return {
    workspaceRoot,
    policy: trustPolicy(),
    sourceRevision: injectedRevision,
    logLevel: 'silent',
    ...extra,
  };
}

async function helperDigest() {
  return sha256File(helperModule);
}

function approvalFor(inventory, policy, overrides = {}) {
  return {
    approval_id: 'approval-fixture-1',
    workspace_scope_id: inventory.workspace_scope_id,
    config_set_digest: inventory.config_set_digest,
    runtime_id: policy.runtime.id,
    runtime_version: policy.runtime.version,
    head: inventory.source_revision.head,
    branch: inventory.source_revision.branch,
    source_scopes: [...policy.scan_scopes],
    issued_at: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

async function approvedEvaluation(workspaceRoot, extra = {}) {
  const policy = extra.policy ?? trustPolicy({ profile: 'strict' });
  const inspected = await inspectWorkspaceConfiguration(baseOptions(workspaceRoot, { ...extra, policy }));
  const approval = extra.approval ?? approvalFor(inspected.inventory, policy, extra.approvalOverrides);
  return {
    policy,
    approval,
    inventory: inspected.inventory,
    result: await evaluateWorkspaceTrust(baseOptions(workspaceRoot, {
      ...extra,
      policy,
      approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true, ...(extra.capability ?? {}) },
    })),
  };
}

async function schemaMap() {
  const entries = await Promise.all([
    'workspace-trust-policy.schema.json',
    'workspace-trust-inventory.schema.json',
    'workspace-trust-decision.schema.json',
    'workspace-trust-consumption.schema.json',
  ].map(async (name) => [name, await readJson(path.join(repo, 'schemas', name))]));
  return Object.fromEntries(entries);
}

function assertSchemaValid(value, schema, label) {
  assert.deepEqual(validateJsonAgainstSchema(value, schema), [], `${label} must validate through validateJsonAgainstSchema`);
}

function collectSchemaKeywords(node, pathSoFar = '$', found = []) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectSchemaKeywords(item, `${pathSoFar}[${index}]`, found));
    return found;
  }
  if (!node || typeof node !== 'object') return found;
  for (const [key, value] of Object.entries(node)) {
    found.push({ key, value, path: `${pathSoFar}.${key}` });
    collectSchemaKeywords(value, `${pathSoFar}.${key}`, found);
  }
  return found;
}

function triggerAt(inventory, sourceRef, fragment) {
  return inventory.triggers.find((trigger) => trigger.source_ref === sourceRef && trigger.id.includes(fragment));
}

async function runFakeHost(root, decision, marker) {
  const decisionPath = path.join(root, '.fake-host-decision.json');
  await writeFile(decisionPath, JSON.stringify(decision), 'utf8');
  const run = spawnSync(process.execPath, [fakeHostLoader, decisionPath, marker], { encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
}

describe('WorkspaceTrustGate schema contracts', () => {
  it('keeps the four closed schemas inside the executable validateJsonAgainstSchema subset', async () => {
    const schemas = await schemaMap();
    assert.equal(Object.keys(schemas).length, 4);
    for (const [name, schema] of Object.entries(schemas)) {
      assert.equal(schema.additionalProperties, false, `${name} root must be closed`);
      const keywords = collectSchemaKeywords(schema);
      assert.ok(!keywords.some(({ key }) => ['allOf', 'anyOf', 'if', 'then', 'else', 'uniqueItems', 'propertyNames', 'contains'].includes(key)), `${name} uses unsupported schema keywords`);
      assert.ok(!keywords.some(({ key, value }) => key === 'format' && value === 'date-time'), `${name} must not use format date-time`);
      assert.ok(!keywords.some(({ key, value }) => key === '$ref' && !String(value).startsWith('#/')), `${name} uses only local refs`);
    }
    assertSchemaValid(buildDefaultPolicy(), schemas['workspace-trust-policy.schema.json'], 'default policy');
    await validateAgainstTrustSchema('workspace-trust-policy.schema.json', buildDefaultPolicy());
    assert.equal(buildDefaultPolicy().schema, POLICY_SCHEMA);
  });

  it('statically bans child_process, network, package-manager and discovery imports inside the inspector', async () => {
    const source = await readFile(helperModule, 'utf8');
    const specifiers = [];
    for (const match of source.matchAll(/(?:^|\n)\s*import\s+(?:[^'\"]+\s+from\s+)?['\"]([^'\"]+)['\"]/g)) specifiers.push(match[1]);
    for (const match of source.matchAll(/\bimport\s*\(\s*['\"]([^'\"]+)['\"]\s*\)/g)) specifiers.push(match[1]);
    const forbidden = /(?:^|node:)(child_process|net|http|https|tls|dgram|dns|cluster)$|^(npm|pnpm|yarn|bun)$/;
    assert.deepEqual(specifiers.filter((specifier) => forbidden.test(specifier)), [], `forbidden import specifiers: ${specifiers.join(', ')}`);
    assert.deepEqual(specifiers.filter((specifier) => specifier.startsWith('node:') || specifier.startsWith('./')), specifiers,
      'the dependency-free inspector imports only node builtins or local modules');
    assert.ok(!/\brequire\s*\(\s*['\"](?:node:)?(?:child_process|net|http|https|tls|dgram|dns)['\"]\s*\)/.test(source));
    assert.ok(!/\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/.test(source), 'network APIs must not be called by the inspector');
  });
});

describe('WorkspaceTrustGate bounded filesystem reader', () => {
  it('reads a regular bounded file and independently verifies bytes and SHA-256', async () => {
    const root = await tempRoot('aif-wtg-read-');
    await writeFile(path.join(root, 'config.json'), '{"fixture":true}\n', 'utf8');
    const read = await readBoundedConfig(root, 'config.json');
    assert.equal(read.ok, true);
    assert.equal(read.data.toString('utf8'), '{"fixture":true}\n');
    assert.equal(read.sha256, createHash('sha256').update('{"fixture":true}\n').digest('hex'));
  });

  it('rejects hardlinks, symlink/junction ancestors, traversal and size overflow without following them', async () => {
    const root = await tempRoot('aif-wtg-unsafe-');
    const outside = path.join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'target.txt'), 'outside\n', 'utf8');
    await writeFile(path.join(root, 'original.txt'), 'hardlink\n', 'utf8');
    await link(path.join(root, 'original.txt'), path.join(root, 'hardlinked.txt'));
    assert.equal((await readBoundedConfig(root, 'hardlinked.txt')).reason, 'hardlink-detected');

    const linkedRoot = path.join(root, 'linked-dir');
    await symlink(outside, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const linked = await readBoundedConfig(root, 'linked-dir/target.txt');
    assert.equal(linked.ok, false);
    assert.equal(linked.code, 'unsafe');
    assert.equal(linked.reason, 'symlink-or-junction');
    assert.equal((await readBoundedConfig(root, '../outside/target.txt')).reason, 'unsafe-relative-path');

    await writeFile(path.join(root, 'large.bin'), 'x'.repeat(32), 'utf8');
    const limited = await readBoundedConfig(root, 'large.bin', { maxBytes: 8 });
    assert.equal(limited.code, 'unsupported');
    assert.equal(limited.reason, 'file-size-limit');
  });

  it('detects post-open same-size modification as a TOCTOU race', async () => {
    const root = await tempRoot('aif-wtg-toctou-');
    const filename = path.join(root, 'race.txt');
    await writeFile(filename, 'aaaaaaaa\n', 'utf8');
    const read = await readBoundedConfig(root, 'race.txt', {
      _testHooks: {
        afterOpen: async () => {
          await writeFile(filename, 'bbbbbbbb\n', 'utf8');
        },
      },
    });
    assert.equal(read.ok, false);
    assert.equal(read.code, 'unsafe');
    assert.match(read.reason, /^toctou-/);
  });
});

describe('WorkspaceTrustGate source inventory', () => {
  it('inventories every agreed v1 format, typed executable triggers, instruction-only files and target hashes', async () => {
    const root = await copyBenignWorkspace('aif-wtg-matrix-');
    const { inventory } = await inspectWorkspaceConfiguration(baseOptions(root));
    const schemas = await schemaMap();
    assertSchemaValid(inventory, schemas['workspace-trust-inventory.schema.json'], 'inventory');
    assert.equal(inventory.schema, INVENTORY_SCHEMA);
    assert.equal(inventory.redacted, true);
    assert.equal(inventory.overall_status, 'complete');
    assert.deepEqual(inventory.unsupported_or_incomplete, []);
    assert.deepEqual([...new Set(inventory.sources.map((source) => source.format_id))].sort(), [...AGREED_FORMAT_IDS].sort());

    const categories = new Set(inventory.triggers.map((trigger) => trigger.category));
    for (const category of ['hook', 'ide_task', 'stdio_mcp', 'credential_helper', 'dispatch_override', 'provider_executable', 'plugin', 'permission_rule']) {
      assert.ok(categories.has(category), `missing trigger category ${category}`);
    }
    const task = triggerAt(inventory, '.vscode/tasks.json', '#tasks:');
    assert.equal(task.auto_trigger, true);
    const localScriptSha = await sha256File(path.join(root, 'scripts', 'mcp-server.mjs'));
    const target = inventory.triggers.find((trigger) => trigger.target_path === 'scripts/mcp-server.mjs');
    assert.equal(target.target_status, 'resolved_local');
    assert.equal(target.target_sha256, localScriptSha, 'referenced executable SHA-256 must be raw file bytes, independent of source JSON bytes');
    assert.ok(inventory.triggers.some((trigger) => trigger.target_status === 'resolved_allowed_external'));
    assert.ok(inventory.instruction_only.length >= 5);

    const serialized = JSON.stringify(inventory);
    for (const forbidden of ['sk-fixture000000000000', 'sk-fixture111111111111', 'fixture-task-token', 'C:/Users/fixture-user', root]) {
      assert.ok(!serialized.includes(forbidden), `inventory leaks forbidden value or absolute workspace path: ${forbidden}`);
    }
    assert.ok(serialized.includes('API_TOKEN'), 'env key names remain part of the redacted inventory');
    assert.equal(inventory.precedence_order.indexOf('.claude/settings.json') < inventory.precedence_order.indexOf('.claude/settings.local.json'), true,
      'project Claude settings precede local settings in the deterministic precedence order');
  });

  it('separates instruction-only setup prose from executable grants (acceptance point 2)', async () => {
    const root = await copyBenignWorkspace('aif-wtg-instructions-');
    const { inventory } = await inspectWorkspaceConfiguration(baseOptions(root));
    const instructionRefs = new Set(inventory.instruction_only.map((entry) => entry.path));
    for (const expected of ['AGENTS.md', 'CLAUDE.md', 'skills/benign/SKILL.md', '.cursorrules', '.cursor/rules/benign.md']) {
      assert.ok(instructionRefs.has(expected), `${expected} must be inventoried as instruction-only`);
      assert.ok(!inventory.triggers.some((trigger) => trigger.source_ref === expected), `${expected} must not produce executable triggers`);
    }
    const agents = inventory.instruction_only.find((entry) => entry.path === 'AGENTS.md');
    assert.equal(agents.role, 'instruction_only');
    assert.equal(agents.sha256, createHash('sha256').update(await readFile(path.join(root, 'AGENTS.md'))).digest('hex'));
  });

  it('inventories managed/user/parent scoped roots with redacted paths and canonical precedence', async () => {
    const root = await copyBenignWorkspace('aif-wtg-scopes-workspace-');
    const scopeBase = await tempRoot('aif-wtg-scopes-');
    const roots = {};
    for (const scope of ['managed', 'user', 'parent']) {
      const target = path.join(scopeBase, scope);
      await cp(path.join(scopedFixture, scope), target, { recursive: true });
      roots[scope] = target;
    }
    const policy = trustPolicy({
      scan_scopes: [...SCOPE_ORDER],
      scoped_roots: {
        managed: [{ label: 'fixture-managed', root_dir: roots.managed, readable: true }],
        user: [{ label: 'fixture-user', root_dir: roots.user, readable: true }],
        parent: [{ label: 'fixture-parent', root_dir: roots.parent, readable: true }],
      },
    });
    const { inventory } = await inspectWorkspaceConfiguration(baseOptions(root, { policy }));
    assertSchemaValid(inventory, (await schemaMap())['workspace-trust-inventory.schema.json'], 'scoped inventory');
    const scopedSources = inventory.sources.filter((source) => ['managed', 'user', 'parent'].includes(source.scope));
    assert.ok(scopedSources.length >= 3);
    assert.ok(scopedSources.every((source) => source.rel_or_redacted_path.startsWith(`<${source.scope}-root:fixture-${source.scope}>`)));
    const serialized = JSON.stringify(inventory);
    for (const rootPath of Object.values(roots)) {
      assert.ok(!serialized.includes(rootPath.replaceAll('\\', '/')) && !serialized.includes(rootPath), 'scoped root absolute path must be redacted');
    }
    assert.equal(inventory.precedence_order[0].startsWith('<managed-root:fixture-managed>'), true);
    assert.equal(inventory.precedence_order[1].startsWith('<user-root:fixture-user>'), true);
    assert.equal(inventory.precedence_order[2].startsWith('<parent-root:fixture-parent>'), true);
  });

  it('parses OpenCode V2 mcp.servers while hashing the exact raw file bytes', async () => {
    const root = await copyBenignWorkspace('aif-wtg-opencode-v2-');
    const opencodePath = path.join(root, 'opencode.json');
    const original = await readJson(opencodePath);
    const v2 = {
      ...original,
      mcp: {
        servers: {
          'opencode-v2': {
            type: 'stdio',
            command: ['node', 'scripts/opencode-mcp.mjs'],
            enabled: true,
          },
        },
      },
    };
    await writeFile(opencodePath, `${JSON.stringify(v2, null, 2)}
`, 'utf8');
    const raw = await readFile(opencodePath);
    const { inventory } = await inspectWorkspaceConfiguration(baseOptions(root));
    assert.equal(inventory.overall_status, 'complete');
    const source = inventory.sources.find((entry) => entry.rel_or_redacted_path === 'opencode.json');
    assert.equal(source.sha256, createHash('sha256').update(raw).digest('hex'));
    const trigger = inventory.triggers.find((entry) => entry.source_ref === 'opencode.json' && entry.id.endsWith('#mcp:opencode-v2'));
    assert.equal(trigger.category, 'stdio_mcp');
    assert.equal(trigger.target_path, 'scripts/opencode-mcp.mjs');
    assert.equal(trigger.target_status, 'resolved_local');
    assert.equal(trigger.target_sha256, await sha256File(path.join(root, 'scripts', 'opencode-mcp.mjs')));
  });

  it('fails closed for unknown keys, dynamic targets, duplicate JSON, JSONC and unsupported TOML instead of reporting clean', async () => {
    const cases = [
      ['unknown MCP top-level key', '.mcp.json', async (root) => {
        const value = await readJson(path.join(root, '.mcp.json'));
        value.unexpectedControlPlane = { command: 'node scripts/mcp-server.mjs' };
        await writeJson(root, '.mcp.json', value);
      }, 'incomplete', 'unknown-mcp-top-key'],
      ['dynamic shell command', '.claude/settings.json', async (root) => {
        const value = await readJson(path.join(root, '.claude', 'settings.json'));
        value.hooks.PreToolUse[0].hooks[0].command = 'node scripts/claude-hook.mjs && echo ok';
        await writeJson(root, '.claude/settings.json', value);
      }, 'incomplete', 'dynamic-shell-command'],
      ['duplicate JSON key', '.mcp.json', async (root) => {
        await writeFile(path.join(root, '.mcp.json'), '{"mcpServers":{},"mcpServers":{}}\n', 'utf8');
      }, 'unsupported', 'duplicate_json_key'],
      ['VS Code JSONC comments', '.vscode/tasks.json', async (root) => {
        await writeFile(path.join(root, '.vscode', 'tasks.json'), '{ // JSONC is not the agreed v1 format\n "version":"2.0.0", "tasks":[]}\n', 'utf8');
      }, 'unsupported', 'invalid_json'],
      ['TOML array-of-tables', '.codex/config.toml', async (root) => {
        await writeFile(path.join(root, '.codex', 'config.toml'), '[[mcp_servers.bad]]\ncommand="node"\n', 'utf8');
      }, 'unsupported', 'unsupported-toml'],
      ['unknown OpenCode control key', 'opencode.json', async (root) => {
        const value = await readJson(path.join(root, 'opencode.json'));
        value.experimentalLoader = { command: 'node scripts/opencode-mcp.mjs' };
        await writeJson(root, 'opencode.json', value);
      }, 'incomplete', 'unknown-opencode-key'],
    ];

    for (const [label, sourceRef, mutate, expectedStatus, expectedCode] of cases) {
      const root = await copyBenignWorkspace(`aif-wtg-${expectedCode}-`);
      await mutate(root);
      const { inventory } = await inspectWorkspaceConfiguration(baseOptions(root));
      assert.notEqual(inventory.overall_status, 'complete', `${label} must never be clean`);
      assert.equal(inventory.overall_status, expectedStatus, label);
      assert.ok(inventory.unsupported_or_incomplete.some((issue) => issue.source_ref === sourceRef && issue.code.includes(expectedCode)),
        `${label} must report ${expectedCode} at ${sourceRef}: ${JSON.stringify(inventory.unsupported_or_incomplete)}`);
    }
  });
});

describe('WorkspaceTrustGate decisions, external approval and drift', () => {
  it('blocks strict unapproved executable configuration before the fake loader start (acceptance point 1)', async () => {
    const root = await copyBenignWorkspace('aif-wtg-strict-deny-');
    const policy = trustPolicy({ profile: 'strict' });
    const result = await evaluateWorkspaceTrust(baseOptions(root, {
      policy,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
    }));
    assertSchemaValid(result.decision, (await schemaMap())['workspace-trust-decision.schema.json'], 'strict denied decision');
    assert.equal(result.decision.status, 'unapproved');
    assert.equal(result.decision.admitted, false);
    assert.ok(result.decision.reason_codes.includes('workspace-trust-unapproved'));
    await assert.rejects(
      assertWorkspaceTrustAdmission(baseOptions(root, {
        policy,
        expectedHelperDigest: await helperDigest(),
        capability: { hook_installed: true },
      })),
      (error) => error?.code === 'workspace-trust-unapproved' && error.blocked === true,
    );
    const marker = path.join(root, 'host-launched.marker');
    await runFakeHost(root, result.decision, marker);
    await assert.rejects(readFile(marker), { code: 'ENOENT' }, 'strict denied marker must not launch');
  });

  it('binds an approved benign config to exactly one workspace and keeps secrets out of the report (acceptance point 7)', async () => {
    const first = await copyBenignWorkspace('aif-wtg-approved-one-');
    const second = await copyBenignWorkspace('aif-wtg-approved-two-');
    const approved = await approvedEvaluation(first);
    assert.equal(approved.result.decision.status, 'admitted');
    assert.equal(approved.result.decision.admitted, true);
    assert.deepEqual(approved.result.decision.authorizes, [`scope:${approved.inventory.workspace_scope_id}`]);
    assertSchemaValid(approved.result.decision, (await schemaMap())['workspace-trust-decision.schema.json'], 'admitted decision');

    const firstMarker = path.join(first, 'host-launched.marker');
    await runFakeHost(first, approved.result.decision, firstMarker);
    assert.equal((await readFile(firstMarker, 'utf8')).trim(), 'fake host launched marker');

    const replayed = await evaluateWorkspaceTrust(baseOptions(second, {
      policy: approved.policy,
      approval: approved.approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
    }));
    assert.equal(replayed.decision.status, 'unapproved');
    assert.equal(replayed.decision.admitted, false);
    assert.ok(replayed.decision.reason_codes.includes('workspace-trust-scope-mismatch'));
    const secondMarker = path.join(second, 'host-launched.marker');
    await runFakeHost(second, replayed.decision, secondMarker);
    await assert.rejects(readFile(secondMarker), { code: 'ENOENT' }, 'approval from another workspace must not launch this scope');

    const handoff = await buildTrustHandoff(baseOptions(first, {
      policy: approved.policy,
      approval: approved.approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
    }));
    const report = JSON.stringify(handoff);
    for (const forbidden of ['sk-fixture000000000000', 'sk-fixture111111111111', 'fixture-task-token', first, second]) {
      assert.ok(!report.includes(forbidden), `handoff leaks secret or workspace path: ${forbidden}`);
    }
  });

  it('requires externally verified helper custody in strict mode and detects workspace substitution (acceptance point 4)', async () => {
    const root = await copyBenignWorkspace('aif-wtg-custody-');
    const policy = trustPolicy({ profile: 'strict' });
    const inspected = await inspectWorkspaceConfiguration(baseOptions(root, { policy }));
    const approval = approvalFor(inspected.inventory, policy);

    const selfUnverified = await evaluateWorkspaceTrust(baseOptions(root, {
      policy,
      approval,
      capability: { hook_installed: true },
    }));
    assert.equal(selfUnverified.decision.helper_custody.mode, 'self-unverified');
    assert.equal(selfUnverified.decision.status, 'blocked', 'strict mode must not trust a self-unverified inspector');
    assert.ok(selfUnverified.decision.reason_codes.includes('workspace-trust-helper-unverified'));

    const expected = await helperDigest();
    const verified = await evaluateWorkspaceTrust(baseOptions(root, {
      policy,
      approval,
      expectedHelperDigest: expected,
      capability: { hook_installed: true },
    }));
    assert.equal(verified.decision.helper_custody.mode, 'external-verified');
    assert.equal(verified.decision.status, 'admitted');

    const substituted = path.join(root, '.ai-factory', 'extensions', 'aifhub-extension', 'scripts');
    await mkdir(substituted, { recursive: true });
    await writeFile(path.join(substituted, 'workspace-trust-gate.mjs'), 'export const substituted = true;\n', 'utf8');
    const tampered = await evaluateWorkspaceTrust(baseOptions(root, {
      policy,
      approval,
      expectedHelperDigest: expected,
      capability: { hook_installed: true },
    }));
    assert.equal(tampered.decision.helper_custody.mode, 'workspace-compromised');
    assert.equal(tampered.decision.status, 'blocked');
    assert.ok(tampered.decision.reason_codes.includes('workspace-trust-compromised'));
    const custody = await verifyHelperCustody(root, { expectedHelperDigest: expected, logLevel: 'silent' });
    assert.equal(custody.mode, 'workspace-compromised');
  });

  it('invalidates admission when a referenced script changes while the JSON config stays byte-identical', async () => {
    const root = await copyBenignWorkspace('aif-wtg-target-drift-');
    const approved = await approvedEvaluation(root);
    const beforeMcp = await readFile(path.join(root, '.mcp.json'), 'utf8');
    const script = path.join(root, 'scripts', 'mcp-server.mjs');
    await cp(path.join(fixtureRoot, 'mutations', 'tampered-mcp-server.mjs'), script);
    assert.equal(await readFile(path.join(root, '.mcp.json'), 'utf8'), beforeMcp, 'the JSON config must remain unchanged');

    const consumed = await verifyConsumedConfiguration(baseOptions(root, {
      policy: approved.policy,
      approval: approved.approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
      expected: approved.inventory,
    }));
    assert.equal(consumed.consumption.admitted, false);
    assert.equal(consumed.consumption.decision_status, 'stale');
    assert.ok(consumed.consumption.drift_reasons.includes('referenced_target_changed'));
    assertSchemaValid(consumed.consumption, (await schemaMap())['workspace-trust-consumption.schema.json'], 'target drift consumption');
    await assert.rejects(
      assertWorkspaceTrustAdmission(baseOptions(root, {
        policy: approved.policy,
        approval: approved.approval,
        expectedHelperDigest: await helperDigest(),
        capability: { hook_installed: true },
        expected: approved.inventory,
      })),
      (error) => error?.code === 'workspace-trust-referenced-target-changed' && error.blocked === true,
    );
  });

  it('classifies new local config, parent source changes, precedence changes and branch/head switches as stale drift', async () => {
    const root = await copyBenignWorkspace('aif-wtg-source-drift-');
    await rm(path.join(root, '.claude', 'settings.local.json'));
    const policy = trustPolicy({ profile: 'strict', scan_scopes: ['parent', 'project', 'local'] });
    const parentBase = await tempRoot('aif-wtg-parent-empty-');
    policy.scoped_roots = { parent: [{ label: 'fixture-parent', root_dir: parentBase, readable: true }] };
    const inspected = await inspectWorkspaceConfiguration(baseOptions(root, { policy }));
    assert.equal(inspected.inventory.overall_status, 'complete');
    const approval = approvalFor(inspected.inventory, policy);

    await cp(path.join(fixtureRoot, 'benign-workspace', '.claude', 'settings.local.json'), path.join(root, '.claude', 'settings.local.json'));
    await cp(path.join(scopedFixture, 'parent'), parentBase, { recursive: true });
    const changed = await verifyConsumedConfiguration(baseOptions(root, {
      policy,
      approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
      expected: inspected.inventory,
    }));
    assert.equal(changed.consumption.admitted, false);
    for (const reason of ['new_local_source', 'parent_source_changed', 'precedence_changed']) {
      assert.ok(changed.consumption.drift_reasons.includes(reason), `expected drift ${reason}, got ${changed.consumption.drift_reasons}`);
    }

    const branchChanged = await verifyConsumedConfiguration(baseOptions(root, {
      policy,
      approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
      expected: inspected.inventory,
      sourceRevision: { head: 'b'.repeat(40), branch: 'feature/other', is_git_repo: true },
    }));
    assert.equal(branchChanged.consumption.decision_status, 'stale');
    assert.ok(branchChanged.consumption.drift_reasons.includes('branch_or_head_changed'));
  });

  it('uses strict raw OpenCode V1 file bytes, so adding or changing $schema is drift', async () => {
    const root = await copyBenignWorkspace('aif-wtg-opencode-schema-');
    const approved = await approvedEvaluation(root);
    const opencodePath = path.join(root, 'opencode.json');
    const beforeRaw = await readFile(opencodePath);
    const beforeSource = approved.inventory.sources.find((source) => source.rel_or_redacted_path === 'opencode.json');
    assert.equal(beforeSource.sha256, createHash('sha256').update(beforeRaw).digest('hex'));

    await cp(path.join(fixtureRoot, 'mutations', 'opencode-v1-with-schema.json'), opencodePath);
    const afterRaw = await readFile(opencodePath);
    assert.notEqual(createHash('sha256').update(afterRaw).digest('hex'), beforeSource.sha256);

    const consumed = await verifyConsumedConfiguration(baseOptions(root, {
      policy: approved.policy,
      approval: approved.approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
      expected: approved.inventory,
    }));
    assert.equal(consumed.consumption.admitted, false);
    assert.equal(consumed.consumption.decision_status, 'stale');
    assert.ok(consumed.consumption.drift_reasons.length > 0);
    const observed = consumed.inventory.sources.find((source) => source.rel_or_redacted_path === 'opencode.json');
    assert.equal(observed.sha256, createHash('sha256').update(afterRaw).digest('hex'), 'raw bytes including $schema must be hashed without normalization');
  });
});

describe('WorkspaceTrustGate transport capability and enforcement honesty', () => {
  it('keeps interactive/headless/SDK/restart/live-reload capability results independent and forbids hidden trust confirmation', () => {
    const runtime = { id: 'fixture-runtime', version: '2.0.0', transport: 'interactive', reload_mode: 'startup' };
    const startupHook = qualifyNativeSupport({ hook_installed: true }, runtime);
    assert.equal(startupHook.enforcement, 'host_hook');
    assert.equal(startupHook.capability.trust_prompt_auto_confirm, false);

    const protectedView = qualifyNativeSupport({ hook_installed: true, protected_config_view: true }, runtime);
    assert.equal(protectedView.enforcement, 'approved_config_view');

    const noHook = qualifyNativeSupport({ hook_installed: false }, runtime);
    assert.equal(noHook.enforcement, 'unavailable');
    assert.equal(noHook.capability.pre_bootstrap_hook, false);

    const headless = qualifyNativeSupport({ transport: 'headless', hook_installed: true }, { ...runtime, transport: 'headless' });
    assert.equal(headless.capability.transport, 'headless');
    assert.equal(headless.capability.headless_setting_sources_isolation, false);
    const isolatedHeadless = qualifyNativeSupport({ transport: 'headless', hook_installed: true, headless_setting_sources_isolation: true }, { ...runtime, transport: 'headless' });
    assert.equal(isolatedHeadless.capability.headless_setting_sources_isolation, true);

    const sdkRestart = qualifyNativeSupport({ transport: 'sdk', reload_mode: 'restart', hook_installed: true }, { ...runtime, transport: 'sdk', reload_mode: 'restart' });
    assert.equal(sdkRestart.capability.reload_mode, 'restart');
    assert.equal(sdkRestart.enforcement, 'host_hook');

    const liveWithoutInterception = qualifyNativeSupport({ reload_mode: 'live-reload', hook_installed: true }, { ...runtime, reload_mode: 'live-reload' });
    assert.equal(liveWithoutInterception.enforcement, 'unavailable');
    const liveWithInterception = qualifyNativeSupport({ reload_mode: 'live-reload', hook_installed: true, live_reload_interception: true }, { ...runtime, reload_mode: 'live-reload' });
    assert.equal(liveWithInterception.enforcement, 'host_hook');
    assert.throws(() => qualifyNativeSupport({ hook_installed: true, trust_prompt_auto_confirm: true }, runtime), /trust-prompt-auto-confirm-forbidden/);
  });

  it('reports advisory/unavailable honestly and blocks strict when no pre-bootstrap hook exists (acceptance points 6 and 8)', async () => {
    const root = await copyBenignWorkspace('aif-wtg-no-hook-');
    const advisory = await evaluateWorkspaceTrust(baseOptions(root, {
      policy: trustPolicy({ profile: 'advisory' }),
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: false },
    }));
    assert.equal(advisory.decision.enforcement, 'unavailable');
    assert.equal(advisory.decision.status, 'unapproved');
    assert.equal(advisory.decision.admitted, false);

    const strict = await evaluateWorkspaceTrust(baseOptions(root, {
      policy: trustPolicy({ profile: 'strict' }),
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: false },
    }));
    assert.equal(strict.decision.enforcement, 'unavailable');
    assert.equal(strict.decision.status, 'unavailable');
    assert.equal(strict.decision.admitted, false);
    assert.ok(strict.decision.reason_codes.includes('workspace-trust-enforcement-unavailable'));
    await assert.rejects(assertWorkspaceTrustAdmission(baseOptions(root, {
      policy: trustPolicy({ profile: 'strict' }),
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: false },
    })), (error) => error?.code === 'workspace-trust-enforcement-unavailable' && error.blocked === true);
  });
});

describe('WorkspaceTrustGate redacted consumption receipts and QA namespace', () => {
  it('writes schema-valid atomic redacted receipts under the closed workspace-trust namespace', async () => {
    const root = await copyBenignWorkspace('aif-wtg-receipt-');
    const approved = await approvedEvaluation(root);
    const consumed = await verifyConsumedConfiguration(baseOptions(root, {
      policy: approved.policy,
      approval: approved.approval,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
      expected: approved.inventory,
      write: true,
      changeId: 'fixture-change',
      receiptId: 'pre-dispatch-1',
      clock: () => Date.parse('2026-12-26T01:02:03.000Z'),
    }));
    assert.equal(consumed.consumption.schema, CONSUMPTION_SCHEMA);
    assert.equal(consumed.consumption.admitted, true);
    assertSchemaValid(consumed.consumption, (await schemaMap())['workspace-trust-consumption.schema.json'], 'consumption receipt');
    assert.equal(consumed.receiptWrite.relativePath, `.ai-factory/state/fixture-change/${TRUST_STATE_NAMESPACE}/pre-dispatch-1.json`);
    const persisted = await readFile(path.join(root, consumed.receiptWrite.relativePath), 'utf8');
    assert.equal(JSON.stringify(JSON.parse(persisted)), JSON.stringify(consumed.receiptWrite.receipt));
    for (const forbidden of ['sk-fixture000000000000', 'sk-fixture111111111111', root]) {
      assert.ok(!persisted.includes(forbidden), 'persisted receipt must remain redacted');
    }

    const projectScoped = await writeTrustConsumptionReceipt(root, {
      receipt: consumed.consumption,
      receiptId: 'project-scoped-1',
    });
    assert.equal(projectScoped.relativePath, `.ai-factory/state/${TRUST_STATE_NAMESPACE}/project-scoped-1.json`);

    const unsafeRoot = await tempRoot('aif-wtg-receipt-unsafe-');
    const outside = path.join(unsafeRoot, 'outside');
    await mkdir(path.join(unsafeRoot, '.ai-factory'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, path.join(unsafeRoot, '.ai-factory', 'state'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      writeTrustConsumptionReceipt(unsafeRoot, { receipt: consumed.consumption, receiptId: 'unsafe-target' }),
      (error) => error?.code === 'unsafe-receipt-directory' && error.blocked === true,
      'a symlinked receipt directory must fail closed before any atomic rename',
    );
  });

  it('keeps QA snapshots stable for both filesystem and injected provider paths and rejects self-referential trust roots', async () => {
    const root = await tempRoot('aif-wtg-qa-');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'openspec', 'changes', 'work'), { recursive: true });
    await mkdir(path.join(root, '.ai-factory'), { recursive: true });
    await writeFile(path.join(root, '.gitignore'), '.ai-factory/\n');
    await writeFile(path.join(root, 'src', 'a.js'), 'source\n');
    await writeFile(path.join(root, 'openspec', 'changes', 'work', 'proposal.md'), '# Proposal\n');
    await writeFile(path.join(root, 'openspec', 'changes', 'work', 'tasks.md'), '- [ ] 1.1 Task\n');
    await writeFile(path.join(root, '.ai-factory', 'config.yaml'), 'aifhub:\n  tools:\n    openspec: true\n');
    const git = (args) => {
      const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
      assert.equal(run.status, 0, run.stderr);
    };
    // Three controlled Git invocations total in this suite: inventory the real
    // filesystem provider once instead of repeating a real Git fixture per test.
    git(['init', '-q', '--initial-branch=main']);
    git(['add', '.']);
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init']);

    const toolchain = [{ name: 'fixture-node', sha256: digest('node') }];
    const check = { id: 'check-verify', gate: 'verify', profile: 'declared.v1', dependencies_complete: true, inputs: ['src'],
      command: { argv: ['fake'], cwd: '.' }, toolchain, env_inputs: [], requires_observed: false };
    const options = { rootDir: root, changeId: 'work', scope: ['src'], checks: [check], environment: {},
      providers: { requirements: async () => ({ gates: ['verify'], independent_roles: [], evidence: [] }), toolchain: async () => toolchain } };
    assert.equal((await prepareQaManifest(options)).ok, true);
    const store = await qaStore(options);
    const { payload } = await store.manifest();
    const before = await observeQaSnapshot(store, payload);

    const receipt = {
      schema: CONSUMPTION_SCHEMA,
      redacted: true,
      checkpoint: 'pre_dispatch',
      workspace_scope_id: 'a'.repeat(64),
      expected_config_set_digest: 'b'.repeat(64),
      observed_config_set_digest: 'b'.repeat(64),
      expected_source_revision: { head: null, branch: null },
      observed_source_revision: { head: null, branch: null },
      drift_reasons: [],
      decision_status: 'admitted',
      enforcement: 'host_hook',
      admitted: true,
      decision_digest: 'c'.repeat(64),
      recorded_at: '2026-12-26T00:00:00.000Z',
    };
    await writeTrustConsumptionReceipt(root, { changeId: 'work', receipt, receiptId: 'qa-target' });
    await writeTrustConsumptionReceipt(root, { receipt, receiptId: 'qa-project' });
    const afterWrite = await observeQaSnapshot(store, payload);
    assert.deepEqual(afterWrite, before, 'redacted receipt writes must not shift the QA filesystem-provider snapshot');
    await rm(path.join(root, '.ai-factory', 'state'), { recursive: true, force: true, maxRetries: 3 });
    assert.deepEqual(await observeQaSnapshot(store, payload), before, 'receipt deletion must not shift the QA filesystem-provider snapshot');

    const leakedTarget = `.ai-factory/state/work/${TRUST_STATE_NAMESPACE}/injected.json`;
    const leakedProject = `.ai-factory/state/${TRUST_STATE_NAMESPACE}/injected.json`;
    const injected = {
      observe: async () => ({
        complete: true,
        worktree_identity: 'd'.repeat(64),
        modules: { 'scripts/qa-manifest.mjs': digest('x') },
        actual_diff: null,
        files: {
          'src/a.js': Buffer.from('source\n'),
          [leakedTarget]: Buffer.from('{}'),
          [leakedProject]: Buffer.from('{}'),
        },
        directory_names: [`.ai-factory/state/work/${TRUST_STATE_NAMESPACE}`, `.ai-factory/state/${TRUST_STATE_NAMESPACE}`],
        ignored_names: [leakedTarget, leakedProject],
        changed_paths: [leakedTarget, leakedProject],
      }),
    };
    const projected = await observeQaSnapshot(store, payload, { SnapshotProvider: injected });
    const leaks = (value) => value.includes(TRUST_STATE_NAMESPACE);
    assert.ok(!Object.keys(projected.files).some(leaks), 'injected-provider files must not leak workspace-trust');
    assert.ok(!projected.ignored_names.some(leaks), 'injected-provider ignored_names must not leak workspace-trust');
    assert.ok(!projected.changed_paths.some(leaks), 'injected-provider changed_paths must not leak workspace-trust');
    assert.ok(projected.files['src/a.js'], 'the real declared input remains projected');

    for (const namespaceRoot of [`.ai-factory/state/work/${TRUST_STATE_NAMESPACE}`, `.ai-factory/state/${TRUST_STATE_NAMESPACE}`]) {
      const poisoned = JSON.parse(JSON.stringify(payload));
      poisoned.checks[0].inputs = [namespaceRoot];
      await assert.rejects(
        observeQaSnapshot(store, poisoned),
        (error) => error?.code === 'self-referential-input',
        `${namespaceRoot} must fail closed`,
      );
      await assert.rejects(
        observeQaSnapshot(store, poisoned, { SnapshotProvider: injected }),
        (error) => error?.code === 'self-referential-input',
        `${namespaceRoot} must fail closed on the injected-provider path too`,
      );
    }
  });
});

describe('WorkspaceTrustGate execution integration contracts', () => {
  it('keeps the no-integration workflow unchanged and blocks a verified composition after executable config drift (acceptance points 5 and 8)', async () => {
    const project = await executionProject();
    tempRoots.push(project.root);
    await project.put('.claude/settings.json', JSON.stringify({
      hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node scripts/hook.mjs' }] }] },
    }, null, 2));
    await project.put('scripts/hook.mjs', 'export const hook = "approved";\n');

    const noTrust = await project.call('start', project.start({ run_id: 'run-no-trust', task_id: '1.2', scope: ['src/b.js'] }));
    assert.equal(noTrust.status, 'started');
    assert.equal(Object.hasOwn(noTrust, 'workspace_trust_digest'), false, 'unopted execution must omit workspace_trust_digest');
    assert.equal(Object.hasOwn(noTrust, 'workspace_trust_status'), false, 'unopted execution must omit workspace_trust_status');

    const policy = trustPolicy({ profile: 'strict' });
    const inspected = await inspectWorkspaceConfiguration({ ...baseOptions(project.root, { policy }), sourceRevision: undefined });
    assert.equal(inspected.inventory.overall_status, 'complete');
    const approval = approvalFor(inspected.inventory, policy);
    const trustSpec = {
      policy,
      approval,
      expected: inspected.inventory,
      expectedHelperDigest: await helperDigest(),
      capability: { hook_installed: true },
    };
    const compositionDigest = 'd'.repeat(64);
    const started = await project.call('start', project.start({
      instruction_composition_digest: compositionDigest,
      instruction_composition_status: 'verified',
      workspace_trust: trustSpec,
    }));
    assert.equal(started.status, 'started');
    assert.equal(started.workspace_trust_digest, inspected.inventory.config_set_digest);
    assert.equal(started.workspace_trust_status, 'admitted');
    assert.equal(started.instruction_composition_status, 'verified');

    await cp(path.join(fixtureRoot, 'mutations', 'tampered-hook.mjs'), path.join(project.root, 'scripts', 'hook.mjs'));
    await assert.rejects(
      project.call('resume', { change_id: project.id, run_id: 'run-1', workspace_trust: trustSpec }),
      (error) => error?.code === 'workspace-trust-referenced-target-changed' && error.blocked === true,
      'verified instruction composition must not authorize a drifted executable config',
    );
  });

  it('keeps workspace-trust loading lazy in execution, delivery and isolation modules', async () => {
    for (const name of ['execution-state.mjs', 'host-delivery.mjs', 'isolated-execution.mjs']) {
      const source = await readFile(path.join(repo, 'scripts', name), 'utf8');
      assert.ok(!/^\s*import\s+[^;\n]*workspace-trust-gate\.mjs/m.test(source), `${name} must not statically import workspace-trust-gate`);
      assert.ok(source.includes("await import('./workspace-trust-gate.mjs')"), `${name} must load the trust gate lazily only after opt-in`);
    }
    const contracts = await readFile(path.join(repo, 'scripts', 'execution-state.mjs'), 'utf8');
    assert.match(contracts, /resume:\[common,\[\.\.\.trust\]\]/, 'resume must retain optional workspace_trust without making it mandatory');
  });
});

describe('WorkspaceTrustGate CLI contract and redaction', () => {
  it('serves inspect/evaluate/verify-consumed/handoff JSON through the CLI without exposing secret values', async () => {
    const root = await copyBenignWorkspace('aif-wtg-cli-');
    const chunks = [];
    const stdout = { write: (text) => { chunks.push(text); } };
    const policy = trustPolicy();
    await writeFile(path.join(root, 'trust-policy.json'), JSON.stringify(policy, null, 2), 'utf8');
    const cliOptions = { rootDir: root, stdout, logLevel: 'silent', sourceRevision: injectedRevision };

    const inspectCode = await runWorkspaceTrustCommand([
      'inspect', '--workspace', root, '--policy', 'trust-policy.json', '--json',
    ], cliOptions);
    assert.equal(inspectCode, 0);
    const inventory = JSON.parse(chunks.join(''));
    assert.equal(inventory.schema, INVENTORY_SCHEMA);
    assert.equal(inventory.overall_status, 'complete');
    assert.ok(!chunks.join('').includes('sk-fixture111111111111'));

    const externalDigest = await helperDigest();

    chunks.length = 0;
    const strictCode = await runWorkspaceTrustCommand([
      'evaluate', '--workspace', root, '--policy', 'trust-policy.json', '--profile', 'strict',
      '--hook-installed', 'true', '--expected-helper-digest', externalDigest, '--json',
    ], cliOptions);
    assert.equal(strictCode, 1);
    const denied = JSON.parse(chunks.join(''));
    assert.equal(denied.decision.status, 'unapproved');
    assert.equal(denied.decision.admitted, false);

    const approval = approvalFor(denied.inventory, { ...policy, profile: 'strict' });
    await writeFile(path.join(root, 'approval.json'), JSON.stringify(approval, null, 2), 'utf8');
    await writeFile(path.join(root, 'expected.json'), JSON.stringify(denied.inventory, null, 2), 'utf8');

    chunks.length = 0;
    const admittedCode = await runWorkspaceTrustCommand([
      'evaluate', '--workspace', root, '--policy', 'trust-policy.json', '--profile', 'strict',
      '--approval', 'approval.json', '--hook-installed', 'true', '--expected-helper-digest', externalDigest, '--json',
    ], cliOptions);
    assert.equal(admittedCode, 0);
    const admitted = JSON.parse(chunks.join(''));
    assert.equal(admitted.decision.status, 'admitted');
    assert.equal(admitted.decision.admitted, true);

    chunks.length = 0;
    const consumedCode = await runWorkspaceTrustCommand([
      'verify-consumed', '--workspace', root, '--policy', 'trust-policy.json', '--profile', 'strict',
      '--approval', 'approval.json', '--expected', 'expected.json', '--hook-installed', 'true',
      '--expected-helper-digest', externalDigest, '--json',
    ], cliOptions);
    assert.equal(consumedCode, 0);
    const consumed = JSON.parse(chunks.join(''));
    assert.equal(consumed.consumption.schema, CONSUMPTION_SCHEMA);
    assert.equal(consumed.consumption.admitted, true);

    chunks.length = 0;
    const handoffCode = await runWorkspaceTrustCommand([
      'handoff', '--workspace', root, '--policy', 'trust-policy.json', '--profile', 'strict',
      '--approval', 'approval.json', '--expected', 'expected.json', '--hook-installed', 'true',
      '--expected-helper-digest', externalDigest, '--json',
    ], cliOptions);
    assert.equal(handoffCode, 0);
    const handoff = JSON.parse(chunks.join(''));
    assert.equal(handoff.schema, HANDOFF_SCHEMA);
    assert.equal(handoff.decision.admitted, true);
    assert.equal(handoff.consumption.admitted, true);
    for (const forbidden of ['sk-fixture000000000000', 'sk-fixture111111111111', 'fixture-task-token', root]) {
      assert.ok(!chunks.join('').includes(forbidden), `CLI handoff leaks secret or workspace path: ${forbidden}`);
    }
  });

  it('redacts bearer tokens, URI userinfo, private-key-looking material and home/profile paths', () => {
    const sample = [
      'Authorization: Bearer abcdef0123456789abcdef',
      'https://user:password@example.invalid/private',
      '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
      `${os.homedir()}${path.sep}secret.txt`,
      'C:/Users/alice/AppData/Roaming/token.json',
    ].join('\n');
    const redacted = redactText(sample);
    for (const forbidden of ['abcdef0123456789abcdef', 'user:password', 'BEGIN PRIVATE KEY', os.homedir().replaceAll('\\', '/'), 'C:/Users/alice']) {
      assert.ok(!redacted.includes(forbidden), `redaction left ${forbidden}`);
    }
    assert.match(redacted, /<redacted:secret>/);
    assert.match(redacted, /<redacted:userinfo>@/);
    assert.match(redacted, /<user-home>/);
  });
});
