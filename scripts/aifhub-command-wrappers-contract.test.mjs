// aifhub-command-wrappers-contract.test.mjs - installed command wrapper contract tests
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { access, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const execFileAsync = promisify(execFile);

const WRAPPER_COMMANDS = [
  {
    name: 'aifhub-gate-coverage',
    description: 'Inspect required gate coverage without changing evidence or authorizing progression.',
    module: './commands/aifhub-gate-coverage.mjs',
    script: 'aif-gate-coverage.mjs',
    args: ['--change', 'add-oauth', '--require', 'review,security', '--json']
  },
  {
    name: 'aifhub-providers',
    description: 'Inspect and run configured AIFHub validation and semantic model providers.',
    module: './commands/aifhub-providers.mjs',
    script: 'aifhub-providers.mjs',
    args: ['verify', '--change', 'add-oauth', '--write', '--json']
  },
  {
    name: 'aifhub-execution',
    description: 'Manage source-bound execution, sealed batches, isolated integration, fix attempts, and recovery.',
    module: './commands/aifhub-execution.mjs',
    script: 'execution-state.mjs',
    args: ['resume', '--json']
  },
  {
    name: 'aifhub-evolution',
    description: 'Propose, apply, and roll back versioned skill-context changes.',
    module: './commands/aifhub-evolution.mjs',
    script: 'evolution-transactions.mjs',
    args: ['show', '--json']
  },
  {
    name: 'aifhub-session-brief',
    description: 'Compile, prepare, inspect, or show a source-bound AIFHub SessionBrief.',
    module: './commands/aifhub-session-brief.mjs',
    script: 'session-brief.mjs',
    args: ['compile', '--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-plan-compliance',
    description: 'Compare plan, SessionBrief, and changed scope to produce a drift receipt.',
    module: './commands/aifhub-plan-compliance.mjs',
    script: 'plan-compliance.mjs',
    args: ['check', '--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-fresh-context-review',
    description: 'Prepare a fresh-context AI review package and receipt.',
    module: './commands/aifhub-fresh-context-review.mjs',
    script: 'fresh-context-review.mjs',
    args: ['prepare', '--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-tracer',
    description: 'Run a tracer profile: run, promote, discard, replan, blocked, status.',
    module: './commands/aifhub-tracer.mjs',
    script: 'tracer.mjs',
    args: ['run', '--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-plan-context',
    description: 'Resolve a common plan context from a methodology adapter.',
    module: './commands/aifhub-plan-context.mjs',
    script: 'common-plan-resolver.mjs',
    args: ['resolve', '--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-mode',
    description: 'Run AIFHub artifact mode status, switch, sync, and doctor commands.',
    module: './commands/aifhub-mode.mjs',
    script: 'aif-mode.mjs',
    args: ['sync', '--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-migrate-legacy-plans',
    description: 'Run AIFHub legacy AI Factory plan migration commands.',
    module: './commands/aifhub-migrate-legacy-plans.mjs',
    script: 'migrate-legacy-plans.mjs',
    args: ['add-oauth', '--dry-run']
  },
  {
    name: 'aifhub-write-gate-evidence',
    description: 'Persist validated AIFHub gate evidence under QA paths.',
    module: './commands/aifhub-write-gate-evidence.mjs',
    script: 'write-gate-evidence.mjs',
    args: ['--change', 'add-oauth', '--gate', 'rules', '--from', 'rules.md']
  },
  {
    name: 'aifhub-coverage',
    description: 'Build and optionally write AIFHub OpenSpec coverage evidence.',
    module: './commands/aifhub-coverage.mjs',
    script: 'openspec-coverage-matrix.mjs',
    args: ['--change', 'add-oauth', '--write', '--json']
  },
  {
    name: 'aifhub-done-readiness',
    description: 'Run AIFHub OpenSpec done-readiness diagnostics.',
    module: './commands/aifhub-done-readiness.mjs',
    script: 'openspec-done-readiness.mjs',
    args: ['--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-done-finalizer',
    description: 'Finalize a verified AIFHub OpenSpec change from an installed project.',
    module: './commands/aifhub-done-finalizer.mjs',
    script: 'openspec-done-finalizer.mjs',
    args: ['--change', 'add-oauth', '--skip-specs', '--record-dirty-state', '--json']
  },
  {
    name: 'aifhub-validate-artifacts',
    description: 'Run AIFHub OpenSpec artifact contract validation.',
    module: './commands/aifhub-validate-artifacts.mjs',
    script: 'openspec-artifact-validator.mjs',
    args: ['--change', 'add-oauth', '--json']
  },
  {
    name: 'aifhub-handoff-gate-summary',
    description: 'Run AIFHub Handoff gate summary diagnostics.',
    module: './commands/aifhub-handoff-gate-summary.mjs',
    script: 'handoff-gate-summary.mjs',
    args: ['--change', 'add-oauth', '--stage', 'review', '--json']
  },
  {
    name: 'aifhub-memory-tools',
    description: 'Run AIFHub optional memory and context tool recommendation diagnostics.',
    module: './commands/aifhub-memory-tools.mjs',
    script: 'memory-tool-recommender.mjs',
    args: ['recommend', '--shape', 'large_framework_app', '--task', 'architecture_or_impact_discovery', '--json']
  },
  {
    name: 'aifhub-analyze-config-diff',
    description: 'Run the read-only AIFHub analyze config required-keys diff.',
    module: './commands/aifhub-analyze-config-diff.mjs',
    script: 'aif-analyze-config-diff.mjs',
    args: ['--json']
  },
  {
    name: 'aifhub-review-policy',
    description: 'Resolve, load, or scaffold the configured review policy through canonical path safety checks.',
    module: './commands/aifhub-review-policy.mjs',
    script: 'review-policy-resolver.mjs',
    args: ['resolve', '--json']
  },
  {
    name: 'aifhub-context-dedup',
    description: 'Run AIFHub session context dedup checks, status, and purge.',
    module: './commands/aifhub-context-dedup.mjs',
    script: 'context-dedup.mjs',
    args: ['status', '--json']
  },
  {
    name: 'aifhub-docs-readability',
    description: 'Run opt-in non-blocking readability diagnostics for documents bound to an OpenSpec change without changing evidence or authorizing progression.',
    module: './commands/aifhub-docs-readability.mjs',
    script: 'docs-readability.mjs',
    args: ['--change', 'add-oauth', '--enabled', 'true', '--file', 'docs/usage.md', '--json']
  },
  {
    name: 'aifhub-requirement-lint',
    description: 'Run opt-in advisory requirement ambiguity diagnostics for presented requirement sources without changing evidence or authorizing progression.',
    module: './commands/aifhub-requirement-lint.mjs',
    script: 'requirement-lint.mjs',
    args: ['--change', 'add-oauth', '--enabled', 'true', '--file', 'openspec/changes/add-oauth/proposal.md', '--json']
  },
  {
    name: 'aifhub-claim-evidence-check',
    description: 'Run opt-in advisory claim evidence diagnostics for presented claim-source pairs without changing evidence or authorizing progression.',
    module: './commands/aifhub-claim-evidence-check.mjs',
    script: 'claim-evidence-check.mjs',
    args: ['--change', 'add-oauth', '--enabled', 'true', '--pairs', 'docs/research-claims.json', '--json']
  },
  {
    name: 'aifhub-trace-link-suggestions',
    description: 'Run opt-in advisory trace link suggestions over the closed typed graph of requirements, symbols, scenarios, and tests without changing evidence or authorizing progression.',
    module: './commands/aifhub-trace-link-suggestions.mjs',
    script: 'trace-link-suggestions.mjs',
    args: ['--change', 'add-oauth', '--enabled', 'true', '--test', 'test/auth.spec.mjs', '--json']
  },
  {
    name: 'aifhub-context-selection-overlay',
    description: 'Run opt-in advisory context selection over the exact baseline SessionBrief for presented supporting candidates without changing evidence, replacing the protected minimum, or authorizing progression.',
    module: './commands/aifhub-context-selection-overlay.mjs',
    script: 'context-selection-overlay.mjs',
    args: ['--change', 'add-oauth', '--enabled', 'true', '--candidate', 'notes/research.md', '--json']
  },
  {
    name: 'aifhub-workspace-trust',
    description: 'Inspect native workspace agent configurations and evaluate or hand off read-only WorkspaceTrustGate admission policies.',
    module: './commands/aifhub-workspace-trust.mjs',
    script: 'workspace-trust-gate.mjs',
    args: ['inspect', '--workspace', '.', '--json']
  }
];

const INSTALLED_FACING_ROOT_SCRIPT_RE = /\bnode\s+scripts\/[A-Za-z0-9_.-]+\.mjs\b/;

let tmpDir;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-command-wrappers-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function readRepoFile(relativePath) {
  return readFile(path.join(REPO_ROOT, relativePath), 'utf8');
}

async function readJson(relativePath) {
  return JSON.parse(await readRepoFile(relativePath));
}

async function copyInstalledCommandLayout(userProjectDir) {
  const extensionDir = path.join(userProjectDir, '.ai-factory', 'extensions', 'aifhub-extension');
  await mkdir(path.join(extensionDir, 'commands'), { recursive: true });
  await mkdir(path.join(extensionDir, 'scripts'), { recursive: true });

  await copyFile(
    path.join(REPO_ROOT, 'commands', 'run-installed-script.mjs'),
    path.join(extensionDir, 'commands', 'run-installed-script.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'commands', 'post-update-init.mjs'),
    path.join(extensionDir, 'commands', 'post-update-init.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'execution-provenance.mjs'),
    path.join(extensionDir, 'scripts', 'execution-provenance.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'prompt-assets.mjs'),
    path.join(extensionDir, 'scripts', 'prompt-assets.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'prompt-reference-graph.mjs'),
    path.join(extensionDir, 'scripts', 'prompt-reference-graph.mjs')
  );
  // post-update-init rebases composition baselines; the import closure must
  // resolve inside the fake installed extension.
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'instruction-composition.mjs'),
    path.join(extensionDir, 'scripts', 'instruction-composition.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'workflow-state-store.mjs'),
    path.join(extensionDir, 'scripts', 'workflow-state-store.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'qa-manifest-store.mjs'),
    path.join(extensionDir, 'scripts', 'qa-manifest-store.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'scripts', 'aif-gate-result.mjs'),
    path.join(extensionDir, 'scripts', 'aif-gate-result.mjs')
  );

  for (const command of WRAPPER_COMMANDS) {
    await copyFile(
      path.join(REPO_ROOT, command.module.replace(/^\.\//, '')),
      path.join(extensionDir, command.module.replace(/^\.\//, ''))
    );

    await writeFile(
      path.join(extensionDir, 'scripts', command.script),
      [
        "import { writeFile } from 'node:fs/promises';",
        'const recordPath = process.env.AIFHUB_WRAPPER_RECORD_PATH;',
        'const record = {',
        '  scriptPath: process.argv[1].replaceAll(String.fromCharCode(92), "/"),',
        '  argv: process.argv.slice(2),',
        '  cwd: process.cwd().replaceAll(String.fromCharCode(92), "/"),',
        '  marker: process.env.AIFHUB_WRAPPER_TEST_MARKER ?? null',
        '};',
        'await writeFile(recordPath, JSON.stringify(record, null, 2));'
      ].join('\n'),
      'utf8'
    );
  }

  return extensionDir;
}

async function copyRealWrapperLayout(userProjectDir, command) {
  const extensionDir = path.join(userProjectDir, '.ai-factory', 'extensions', 'aifhub-extension');
  await mkdir(path.join(extensionDir, 'commands'), { recursive: true });
  await copyFile(
    path.join(REPO_ROOT, 'commands', 'run-installed-script.mjs'),
    path.join(extensionDir, 'commands', 'run-installed-script.mjs')
  );
  await copyFile(
    path.join(REPO_ROOT, 'commands', `${command}.mjs`),
    path.join(extensionDir, 'commands', `${command}.mjs`)
  );
  await cp(
    path.join(REPO_ROOT, 'scripts'),
    path.join(extensionDir, 'scripts'),
    { recursive: true }
  );
  if (command === 'aifhub-plan-context') {
    await cp(path.join(REPO_ROOT, 'adapters'), path.join(extensionDir, 'adapters'), { recursive: true });
  }
  return extensionDir;
}

async function pathExists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function runWrapperHarness(userProjectDir, extensionDir, command, args) {
  const harnessPath = path.join(tmpDir, 'run-installed-wrapper.mjs');
  await writeFile(harnessPath, [
    "import { pathToFileURL } from 'node:url';",
    'const wrapperPath = process.argv[2];',
    'const mod = await import(pathToFileURL(wrapperPath).href);',
    'let actionHandler = null;',
    'const chain = {',
    '  description() { return this; },',
    '  allowUnknownOption() { return this; },',
    '  allowExcessArguments() { return this; },',
    '  argument() { return this; },',
    '  action(handler) { actionHandler = handler; return this; }',
    '};',
    'mod.register({ command() { return chain; } });',
    'await actionHandler(process.argv.slice(3));'
  ].join('\n'), 'utf8');

  try {
    const result = await execFileAsync(process.execPath, [
      harnessPath,
      path.join(extensionDir, 'commands', `${command}.mjs`),
      ...args
    ], {
      cwd: userProjectDir,
      env: { LOG_LEVEL: 'standard', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
      windowsHide: true
    });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (err) {
    return {
      exitCode: typeof err?.code === 'number' ? err.code : (err?.status ?? 1),
      stdout: String(err?.stdout ?? ''),
      stderr: String(err?.stderr ?? '')
    };
  }
}

function createFakeProgram() {
  const commands = new Map();
  return {
    commands,
    hook() { return this; },
    command(name) {
      const registered = {
        name,
        descriptionText: null,
        allowUnknown: false,
        allowExcess: false,
        argumentSpec: null,
        actionHandler: null,
        description(value) {
          this.descriptionText = value;
          return this;
        },
        allowUnknownOption(value = true) {
          this.allowUnknown = value;
          return this;
        },
        allowExcessArguments(value = true) {
          this.allowExcess = value;
          return this;
        },
        argument(value) {
          this.argumentSpec = value;
          return this;
        },
        action(handler) {
          this.actionHandler = handler;
          commands.set(name, this);
          return this;
        }
      };
      return registered;
    }
  };
}

describe('AIFHub command wrapper manifest contract', () => {
  it('publishes installed-project wrappers through extension.json', async () => {
    const manifest = await readJson('extension.json');

    for (const expected of WRAPPER_COMMANDS) {
      const command = (manifest.commands || []).find((entry) => entry.name === expected.name);
      assert.ok(command, `extension.json must declare ${expected.name}`);
      assert.equal(command.description, expected.description);
      assert.equal(command.module, expected.module);
    }
  });
});

describe('AIFHub installed command wrappers', () => {
  it('resolve scripts from the installed extension while preserving argv and user cwd', async () => {
    const userProjectDir = path.join(tmpDir, 'user-project');
    await mkdir(userProjectDir, { recursive: true });
    const extensionDir = await copyInstalledCommandLayout(userProjectDir);

    const originalEnv = {
      recordPath: process.env.AIFHUB_WRAPPER_RECORD_PATH,
      marker: process.env.AIFHUB_WRAPPER_TEST_MARKER
    };
    const originalExitCode = process.exitCode;

    try {
      for (const command of WRAPPER_COMMANDS) {
        const program = createFakeProgram();
        const modulePath = path.join(extensionDir, command.module.replace(/^\.\//, ''));
        const mod = await import(pathToFileURL(modulePath).href);
        mod.register(program);

        const registered = program.commands.get(command.name);
        assert.ok(registered, `${command.name} should register with the program`);
        assert.equal(registered.descriptionText, command.description);
        assert.equal(registered.allowUnknown, true);
        assert.equal(registered.allowExcess, true);
        assert.equal(registered.argumentSpec, '[args...]');

        const recordPath = path.join(tmpDir, `${command.name}.json`);
        process.env.AIFHUB_WRAPPER_RECORD_PATH = recordPath;
        process.env.AIFHUB_WRAPPER_TEST_MARKER = command.name;

        const oldCwd = process.cwd();
        process.chdir(userProjectDir);
        try {
          await registered.actionHandler(command.args);
        } finally {
          process.chdir(oldCwd);
        }

        const record = JSON.parse(await readFile(recordPath, 'utf8'));
        assert.deepEqual(record.argv, command.args, `${command.name} should preserve helper args`);
        assert.equal(record.cwd, userProjectDir.replaceAll(path.sep, '/'));
        assert.equal(record.marker, command.name);
        assert.ok(
          record.scriptPath.endsWith(`/.ai-factory/extensions/aifhub-extension/scripts/${command.script}`),
          `${command.name} should execute the installed extension script, got ${record.scriptPath}`
        );
        assert.ok(
          !record.scriptPath.endsWith(`/user-project/scripts/${command.script}`),
          `${command.name} must not resolve scripts from the user project root`
        );
      }
    } finally {
      restoreEnvValue('AIFHUB_WRAPPER_RECORD_PATH', originalEnv.recordPath);
      restoreEnvValue('AIFHUB_WRAPPER_TEST_MARKER', originalEnv.marker);
      process.exitCode = originalExitCode;
    }
  });

  it('runs the real installed finalizer graph without project-root helper scripts', async () => {
    const userProjectDir = path.join(tmpDir, 'installed-finalizer-project');
    await mkdir(userProjectDir, { recursive: true });
    const extensionDir = await copyRealWrapperLayout(userProjectDir, 'aifhub-done-finalizer');

    assert.equal(
      await pathExists(path.join(userProjectDir, 'scripts', 'openspec-done-finalizer.mjs')),
      false,
      'consumer project must not need a root finalizer script'
    );

    const command = await runWrapperHarness(userProjectDir, extensionDir, 'aifhub-done-finalizer', ['--change', 'missing-change', '--json']);
    const output = JSON.parse(command.stdout);

    assert.equal(command.exitCode, 2, 'unresolved explicit change should propagate command exit 2');
    assert.equal(command.stderr, '');
    assert.equal(output.ok, false);
    assert.equal(output.mode, 'openspec-native');
    assert.equal(output.change_id, null);
    assert.equal(output.status, 'FAIL');
    assert.equal(output.archive.status, 'SKIPPED');
    assert.equal(output.errors[0].code, 'explicit-change-not-found');
    assert.equal(Object.hasOwn(output, 'context'), false);
  });

  it('runs task through the real installed resolver from a consumer root', async () => {
    const root = path.join(tmpDir, 'installed-task-context-project');
    const wrapper = 'aifhub-plan-context';
    const extensionDir = await copyRealWrapperLayout(root, wrapper);
    await cp(path.join(REPO_ROOT, 'test/fixtures/openspec-valid-change/openspec'), path.join(root, 'openspec'), { recursive: true });
    await mkdir(path.join(root, 'openspec/specs/unrelated'), { recursive: true });
    await writeFile(path.join(root, 'openspec/specs/unrelated/spec.md'), '# Unrelated capability\n');
    await writeFile(path.join(root, '.ai-factory/config.yaml'), 'aifhub:\n  tools:\n    openspec: true\n');
    assert.equal(await pathExists(path.join(root, 'scripts')), false);
    const args = ['task', '--change', 'fixture-change', '--task', '1.1'];
    const command = await runWrapperHarness(root, extensionDir, wrapper, [...args, '--json']);
    assert.equal(command.exitCode, 0, command.stderr);
    assert.equal(command.stderr, '');
    const output = JSON.parse(command.stdout);
    assert.equal(output.schema, 'aifhub.task_context.v1');
    assert.equal(output.task_id, '1.1');
    assert.deepEqual(output.task, { line: 3, checked: true });
    assert.equal(output.section.markdown, await readFile(path.join(root, 'openspec/changes/fixture-change/tasks.md'), 'utf8'));
    assert.equal(output.context.status, 'disabled');
    assert.equal(output.rules.generated.status, 'missing');
    assert.deepEqual(output.context.refs.map(ref => ref.path).filter(file => file.startsWith('openspec/specs/')), [
      'openspec/specs/auth/spec.md'
    ]);
    const invalid = await runWrapperHarness(root, extensionDir, wrapper, [...args, '--output', 'out.json', '--json']);
    assert.equal(invalid.exitCode, 2);
    assert.deepEqual(JSON.parse(invalid.stdout), { ok: false, error: 'invalid_task_arguments' });
    assert.equal(await pathExists(path.join(root, 'out.json')), false);
    assert.equal(await pathExists(path.join(root, '.ai-factory/state')), false);
  });

  it('runs the upstream retry hypothesis from conditional through bound and stale in an installed project', async () => {
    const root = path.join(tmpDir, 'installed-hypothesis-project');
    const wrapper = 'aifhub-plan-context';
    const extension = await copyRealWrapperLayout(root, wrapper);
    const change = 'fixture-change';
    const proposalPath = path.join(root, 'openspec/changes', change, 'proposal.md');
    const researchPath = path.join(root, '.ai-factory/RESEARCH.md');
    const stateDir = path.join(root, '.ai-factory/state');
    await cp(path.join(REPO_ROOT, 'test/fixtures/openspec-valid-change/openspec'), path.join(root, 'openspec'), { recursive: true });
    await writeFile(path.join(root, '.ai-factory/config.yaml'), 'aifhub:\n  tools:\n    openspec: true\n');
    await writeFile(path.join(root, '.gitignore'), '/.ai-factory/state/\n');
    await execFileAsync('git', ['init', '--quiet'], { cwd: root, windowsHide: true });
    assert.equal(await pathExists(path.join(root, 'scripts')), false);
    assert.equal(await pathExists(path.join(root, '.agents/skills')), false);
    const run = async (args, expectedCode = 0) => {
      const response = await runWrapperHarness(root, extension, wrapper, [...args, '--json']);
      assert.equal(response.exitCode, expectedCode, response.stderr || response.stdout);
      assert.equal(response.stderr, '');
      return JSON.parse(response.stdout);
    };
    const status = ['hypothesis', 'status', '--change', change];
    const bind = ['hypothesis', 'bind', '--change', change, '--hypothesis', 'HYP-001', '--revision', '1'];
    const originalProposal = await readFile(proposalPath, 'utf8');
    assert.deepEqual(await run(status), { ok: true, bindings: [] });
    assert.deepEqual(await run(['hypothesis', 'status', '--change', 'unknown-change'], 2), { ok: false, error: 'change_not_found' });
    assert.equal(await readFile(proposalPath, 'utf8'), originalProposal);
    assert.equal(await pathExists(stateDir), false);

    // lee-to/ai-factory@6106c55, skills/aif-explore/examples/RETRY-HYPOTHESIS.md
    // Git blob 9a95adad82eca8c1d468a566ee34c34788c6efcf. Use its rows under the persisted research H3.
    const source = 'This example, SYN-001 revision 1, section 1';
    const conditions = 'A retry can recover a response; the receiver must handle duplicate delivery';
    const criterion = 'During EXP-001 revision 1, control and fault cases each record exactly one action, and the client receives a reply within two attempts';
    const constraints = 'In-memory simulation only; no network, files, secrets, paid services, or real effects; stop on unexpected faults, more than two attempts, or 1000 ms budget';
    const conditional = 'accepted only if the user approves this experiment; the claim remains unproven';
    const card = [
      '### HYP-001, revision 1: proposed interpretation', '', '| Field | Value |', '|-------|-------|',
      '| Project scope | Disposable in-memory client/service; one benign action, one lost response, at most one retry |',
      `| Source | ${source} |`, `| Source claim and conditions | ${conditions} |`,
      '| Hypothesis | If the client retries once after losing the response, it will receive a reply with exactly one action recorded, because the interruption might have occurred before the action. |',
      '| Baseline | unknown until the control is measured; no existing-project baseline |',
      `| Decision criterion and window | ${criterion} |`, `| Balancing constraints / stop conditions | ${constraints} |`,
      `| Planning status | ${conditional} |`,
      '| Experiment | EXP-001 revision 1: control without loss, then identical fresh service with first response dropped after the effect; independent effect sink counts actions |',
      '| Outcome | not_evaluated |'
    ].join('\n');
    const saveResearch = async (summary, selectedCard) => {
      const sha = createHash('sha256').update(summary + '\n').digest('hex');
      const meta = `Source: .ai-factory/RESEARCH.md (Active Summary, Updated: 2026-11-28, SHA256: ${sha})`;
      await writeFile(proposalPath, `${originalProposal}\n## Research Context\n\n${meta}\n\n${summary}\n`);
      const research = ['# Research', 'Updated: 2026-11-28', '', '## Active Summary', '<!-- aif:active-summary:start -->',
        summary, '<!-- aif:active-summary:end -->', '', '## Project hypotheses', '', selectedCard, '', '## Sessions', ''].join('\n');
      await writeFile(researchPath, research);
      return research;
    };
    await saveResearch('HYP-001 revision 1, source SYN-001 revision 1 section 1: accepted action is the local EXP-001 revision 1 evaluation, not adoption of the claim.', card);
    assert.deepEqual(await run(bind, 2), { ok: false, error: 'hypothesis_not_accepted' });
    assert.equal(await pathExists(stateDir), false);

    const agreed = `HYP-001 revision 1. Accepted action: evaluate EXP-001 revision 1. ${source}. ${conditions}. ${criterion}. ${constraints}.`;
    const accepted = await saveResearch(agreed, card.replace(conditional, 'accepted'));
    const snapshot = await readFile(proposalPath, 'utf8');
    const binding = await run(bind);
    assert.equal(binding.created, true);
    const file = path.join(stateDir, change, 'hypothesis-links', binding.binding_id + '.json');
    const saved = await readFile(file, 'utf8');
    const record = JSON.parse(saved);
    assert.equal(record.hypothesis.id, 'HYP-001');
    assert.equal(record.hypothesis.revision, 1);
    assert.deepEqual(record.experiment, { id: 'EXP-001', revision: 1 });
    assert.equal(Object.hasOwn(record, 'outcome'), false);
    const qaDir = path.join(root, '.ai-factory/qa', change);
    assert.equal(await pathExists(qaDir), false);
    await mkdir(qaDir, { recursive: true });
    const qaReport = '# Verification\n\nStatus: PASS\n';
    await writeFile(path.join(qaDir, 'verify.md'), qaReport);
    const current = await run(status);
    assert.deepEqual(current.bindings.map(row => [row.binding_id, row.status]), [[binding.binding_id, 'current']]);
    assert.equal(Object.hasOwn(current.bindings[0], 'outcome'), false);

    const revised = accepted.replace(`| Source | ${source} |`, `| Source | ${source.replace('revision 1', 'revision 2')} |`);
    await writeFile(researchPath, revised);
    const stale = await run(status);
    assert.deepEqual(stale.bindings.map(row => [row.binding_id, row.status, row.reasons]), [[binding.binding_id, 'stale', ['source_changed']]]);
    assert.equal(Object.hasOwn(stale.bindings[0], 'outcome'), false);
    assert.equal(await readFile(researchPath, 'utf8'), revised);
    assert.equal(await readFile(proposalPath, 'utf8'), snapshot);
    assert.equal(await readFile(file, 'utf8'), saved);
    assert.equal(await readFile(path.join(qaDir, 'verify.md'), 'utf8'), qaReport);
  });

  it('keeps ordinary list, resolve and task available without the optional hypothesis module', async () => {
    const root = path.join(tmpDir, 'ordinary-plan-project');
    const wrapper = 'aifhub-plan-context';
    const extension = await copyRealWrapperLayout(root, wrapper);
    await rm(path.join(extension, 'scripts/hypothesis-link.mjs'));
    await cp(path.join(REPO_ROOT, 'test/fixtures/openspec-valid-change/openspec'), path.join(root, 'openspec'), { recursive: true });
    await writeFile(path.join(root, '.ai-factory/config.yaml'), 'aifhub:\n  tools:\n    openspec: true\n');
    for (const [args, key, expected] of [
      [['list'], 'ok', true],
      [['resolve', '--change', 'fixture-change'], 'plan_id', 'fixture-change'],
      [['task', '--change', 'fixture-change', '--task', '1.1'], 'task_id', '1.1']
    ]) {
      const result = await runWrapperHarness(root, extension, wrapper, [...args, '--json']);
      assert.equal(result.exitCode, 0, result.stderr || result.stdout);
      assert.deepEqual(JSON.parse(result.stdout)[key], expected);
    }
    assert.equal(await pathExists(path.join(root, '.ai-factory/state')), false);
  });

  it('task context guidance preserves admission and restricts fallback to the legacy response', async () => {
    const instructions = await readFile(path.join(REPO_ROOT, 'injections/references/aif-implement/openspec-native.md'), 'utf8');
    const prepare = instructions.indexOf('ai-factory aifhub-session-brief prepare --change');
    const task = instructions.indexOf('ai-factory aifhub-plan-context task --change <change-id> --task <task-id> --json');
    const dispatch = instructions.indexOf('#### Persistent execution and worker result acceptance');
    assert.ok(prepare >= 0 && prepare < task && task < dispatch);
    const guidance = instructions.slice(task, dispatch);
    assert.match(guidance, /exit code `2`.*single stdout line `Plan resolver: invalid_arguments`/s);
    assert.match(guidance, /Invalid JSON or other errors.*retain existing blockers/s);
  });

  it('runInstalledScript forwards process settings and reports child failures', async () => {
    const { runInstalledScript, resolveInstalledScriptPath } = await import('../commands/run-installed-script.mjs');
    const moduleUrl = pathToFileURL(path.join(tmpDir, 'installed', 'commands', 'wrapper.mjs')).href;
    const processLike = {
      execPath: 'node-bin',
      env: { AIFHUB_TEST: '1' },
      exitCode: undefined,
      cwd: () => path.join(tmpDir, 'user-project')
    };
    const calls = [];
    const spawn = (command, args, options) => {
      calls.push({ command, args, options });
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 7));
      return child;
    };

    assert.equal(
      resolveInstalledScriptPath('../scripts/example.mjs', moduleUrl),
      path.join(tmpDir, 'installed', 'scripts', 'example.mjs')
    );

    const exitCode = await runInstalledScript('../scripts/example.mjs', ['--flag'], moduleUrl, {
      processLike,
      spawn
    });

    assert.equal(exitCode, 7);
    assert.equal(processLike.exitCode, 7);
    assert.equal(calls[0].command, 'node-bin');
    assert.deepEqual(calls[0].args, [
      path.join(tmpDir, 'installed', 'scripts', 'example.mjs'),
      '--flag'
    ]);
    assert.equal(calls[0].options.cwd, path.join(tmpDir, 'user-project'));
    assert.deepEqual(calls[0].options.env, processLike.env);
    assert.equal(calls[0].options.stdio, 'inherit');
  });

  it('runInstalledScript bounds a hanging child with TERM and KILL fallback', async () => {
    const { runInstalledScript } = await import('../commands/run-installed-script.mjs');
    const moduleUrl = pathToFileURL(path.join(tmpDir, 'installed', 'commands', 'wrapper.mjs')).href;
    const processLike = {
      execPath: 'node-bin',
      env: {},
      exitCode: undefined,
      cwd: () => path.join(tmpDir, 'user-project')
    };
    const scheduled = [];
    const cleared = [];
    const signals = [];
    let unrefCalls = 0;
    const child = new EventEmitter();
    child.kill = (signal) => {
      signals.push(signal);
      return true;
    };
    child.unref = () => {
      unrefCalls += 1;
    };
    const setTimeoutImplementation = (callback, delay) => {
      const handle = { callback, delay };
      scheduled.push(handle);
      return handle;
    };
    const clearTimeoutImplementation = (handle) => {
      cleared.push(handle);
    };

    const pending = runInstalledScript('../scripts/example.mjs', [], moduleUrl, {
      processLike,
      spawn: () => child,
      timeout: 100,
      killTimeout: 25,
      setTimeout: setTimeoutImplementation,
      clearTimeout: clearTimeoutImplementation
    });

    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].delay, 100);
    scheduled[0].callback();
    assert.deepEqual(signals, ['SIGTERM']);
    assert.equal(scheduled.length, 2);
    assert.equal(scheduled[1].delay, 25);
    scheduled[1].callback();

    assert.equal(await pending, 124);
    assert.equal(processLike.exitCode, 124);
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    assert.equal(unrefCalls, 1);
    assert.ok(cleared.length >= 1);
  });

  it('configures a bounded timeout for the installed done finalizer wrapper', async () => {
    const source = await readRepoFile('commands/aifhub-done-finalizer.mjs');

    assert.match(source, /FINALIZER_TIMEOUT_MS/);
    assert.match(source, /timeout:\s*FINALIZER_TIMEOUT_MS/);
    assert.match(source, /killTimeout:\s*FINALIZER_KILL_TIMEOUT_MS/);
    assert.match(source, /timeoutExitCode:\s*2/);
  });
});

describe('AIFHub wrapper guidance contract', () => {
  it('declares aif-done metadata for installed finalization', async () => {
    const source = await readRepoFile('skills/aif-done/SKILL.md');
    const frontmatterMatch = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);

    assert.ok(frontmatterMatch, 'skills/aif-done/SKILL.md should include YAML frontmatter');

    const fields = new Map(frontmatterMatch[1].split(/\r?\n/).map((line) => {
      const separator = line.indexOf(':');
      return separator === -1
        ? [line.trim(), '']
        : [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
    }));
    const version = fields.get('version') ?? '';
    const versionParts = version.split('.').map((part) => Number.parseInt(part, 10));
    const argumentHint = fields.get('argument-hint') ?? '';
    const allowedTools = fields.get('allowed-tools') ?? '';

    assert.equal(fields.get('name'), 'aif-done');
    assert.ok(fields.get('description'), 'aif-done description should be non-empty');
    assert.match(version, /^\d+\.\d+\.\d+$/, 'aif-done version should use X.Y.Z semver');
    assert.ok(
      versionParts[0] > 1 || (versionParts[0] === 1 && versionParts[1] >= 4),
      'aif-done version should be at least 1.4.0 for marker-bounded roadmap lifecycle co-ownership'
    );
    for (const expected of ['change-id', 'plan-id', '--skip-specs', '--record-dirty-state']) {
      assert.ok(argumentHint.includes(expected), `aif-done argument-hint should include ${expected}`);
    }
    for (const expected of [
      'Read',
      'Write',
      'Edit',
      'Glob',
      'Grep',
      'Bash(ai-factory aifhub-done-finalizer *)',
      'Bash(git status *)',
      'Bash(git branch --show-current)',
      'Bash(git diff *)',
      'Bash(git log *)',
      'Bash(gh --version)'
    ]) {
      assert.ok(allowedTools.includes(expected), `aif-done allowed-tools should include ${expected}`);
    }
    assert.doesNotMatch(
      allowedTools,
      /(?:^|\s)Bash(?:\s|$)/,
      'aif-done allowed-tools should not include unrestricted Bash'
    );
  });

  it('documents installed-project wrapper commands instead of root scripts', async () => {
    const expectations = [
      ['README.md', [
        'ai-factory aifhub-migrate-legacy-plans --list',
        'ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run',
        'ai-factory aifhub-done-finalizer --change <change-id> --json',
        'Omitting `--change` delegates to the active-change resolver'
      ]],
      ['docs/usage.md', [
        'ai-factory aifhub-write-gate-evidence --change add-oauth-login --gate rules',
        'ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run',
        'ai-factory aifhub-migrate-legacy-plans --all --dry-run',
        'ai-factory aifhub-done-finalizer --change <change-id> --json',
        'ai-factory aifhub-requirement-lint --change <id> [--enabled true|false]',
        'ai-factory aifhub-claim-evidence-check --change <id> [--enabled true|false]'
      ]],
      ['docs/openspec-validation.md', [
        'ai-factory aifhub-write-gate-evidence --change add-oauth-login --gate rules',
        'ai-factory aifhub-done-readiness --change <change-id> --json',
        'ai-factory aifhub-validate-artifacts --change <change-id> --json',
        'ai-factory aifhub-done-finalizer --change <change-id> --json',
        'Omitting `--change` delegates to the active-change resolver'
      ]],
      ['docs/openspec-compatibility.md', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['docs/codex-agents.md', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['docs/claude-agents.md', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['skills/aif-done/SKILL.md', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['skills/aif-done/references/finalization-contract.md', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['agent-files/codex/aifhub-done-finalizer.toml', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['agent-files/claude/aifhub-done-finalizer.md', [
        'ai-factory aifhub-done-finalizer --change <change-id> --json'
      ]],
      ['docs/spec-coverage.md', [
        'ai-factory aifhub-coverage --change <change-id> --write --json'
      ]],
      ['docs/handoff-validation-profile.md', [
        'ai-factory aifhub-handoff-gate-summary --change <change-id> --stage review --json'
      ]],
      ['docs/memory-tool-recommendations.md', [
        'ai-factory aifhub-memory-tools labels --from-project --json',
        'ai-factory aifhub-memory-tools recommend --from-project --json',
        'ai-factory aifhub-memory-tools recommend --command aif-analyze',
        'ai-factory aifhub-memory-tools status --json',
        'ai-factory aifhub-memory-tools metadata --json'
      ]],
      ['docs/legacy-plan-migration.md', [
        'ai-factory aifhub-migrate-legacy-plans --list',
        'ai-factory aifhub-migrate-legacy-plans <change-id> --on-collision merge-safe'
      ]],
      ['docs/active-change-resolver.md', [
        'ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run'
      ]],
      ['skills/aif-mode/SKILL.md', [
        'ai-factory aifhub-mode status',
        'ai-factory aifhub-migrate-legacy-plans --all --dry-run'
      ]],
      ['injections/core/aif-improve-plan-folder.md', [
        'ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run',
        'ai-factory aifhub-requirement-lint --change <change-id> --enabled true',
        'ai-factory aifhub-trace-link-suggestions --change <change-id> --enabled true --test <test-path> [--test <test-path> ...] --json',
        'without `--write`'
      ]],
      ['injections/core/aif-implement-plan-folder.md', [
        'ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run'
      ]],
      ['injections/core/aif-verify-plan-folder.md', [
        'ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run'
      ]],
      ['injections/core/aif-plan-plan-folder.md', [
        'ai-factory aifhub-mode status --json',
        'ai-factory aifhub-requirement-lint --change <change-id> --enabled true'
      ]],
      ['injections/core/aif-explore-plan-folder.md', [
        'ai-factory aifhub-claim-evidence-check --change <change-id> --enabled true --stdin --json',
        'without `--write`'
      ]],
      ['injections/core/aif-review-context-providers.md', [
        'ai-factory aifhub-claim-evidence-check --change <change-id> --enabled true --stdin --json',
        'without `--write`',
        'ai-factory aifhub-trace-link-suggestions --change <change-id> --enabled true --test <test-path> [--test <test-path> ...] --json'
      ]],
      ['agent-files/codex/aifhub-plan-polisher.toml', [
        'ai-factory aifhub-mode status --json'
      ]],
      ['agent-files/claude/aifhub-plan-polisher.md', [
        'ai-factory aifhub-mode status --json'
      ]]
    ];

    for (const [relativePath, expectedFragments] of expectations) {
      const source = await readRepoFile(relativePath);
      for (const expected of expectedFragments) {
        assert.ok(source.includes(expected), `${relativePath} should include ${JSON.stringify(expected)}`);
      }
      assert.doesNotMatch(
        source,
        INSTALLED_FACING_ROOT_SCRIPT_RE,
        `${relativePath} should not expose root scripts as installed-project helper commands`
      );
    }
  });
});

function restoreEnvValue(key, value) {
  if (value === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = value;
}
