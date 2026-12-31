import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, it } from 'node:test';
import { registerPostUpdateInit } from '../commands/post-update-init.mjs';
import { HELPER_MODULES, sha256 } from './execution-provenance.mjs';
import { generateProvenance } from './generate-provenance.mjs';
import { recordPromptBaseline } from './prompt-assets.mjs';

const roots = [];
async function helperInstallation(f) {
  const installed = path.join(f.root, '.ai-factory/extensions/aifhub-extension');
  await writeFile(path.join(installed, 'extension.json'), JSON.stringify({ version: '1.8.0' }));
  for (const p of HELPER_MODULES) await writeFile(path.join(installed, p), `// release ${p}\n`);
  await generateProvenance({ rootDir: installed });
  return installed;
}
async function preservedManifest(f) {
  const parent = path.join(f.root, '.ai-factory/state/extension-updates');
  const entries = await readdir(parent);
  assert.equal(entries.length, 1);
  const directory = path.join(parent, entries[0]);
  return { directory, manifest: JSON.parse(await readFile(path.join(directory, 'diff-manifest.json'), 'utf8')) };
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('aifhub-post-update-'));
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

it('hook preserves modified prompt bytes separately from helper provenance before replacement', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  const relative = 'injections/references/aif-implement/local.md';
  await mkdir(path.dirname(path.join(installed, relative)), { recursive: true });
  await writeFile(path.join(installed, relative), 'release\n');
  await recordPromptBaseline(f.root);
  await writeFile(path.join(installed, relative), 'user patch\r\n');
  const action = f.action('global'); await f.pre(action);
  const parent = path.join(f.root, '.ai-factory/state/extension-prompt-updates');
  const directory = path.join(parent, (await readdir(parent))[0]);
  const original = path.join(directory, 'preserve/.ai-factory/extensions/aifhub-extension', relative);
  assert.equal(await readFile(original, 'utf8'), 'user patch\r\n');
  await writeFile(path.join(installed, relative), 'incoming\n'); await f.refresh(); await f.post(action);
  const manifest = JSON.parse(await readFile(path.join(directory, 'prompt-diff-manifest.json'), 'utf8'));
  assert.equal(manifest.files[0].incoming_sha256, sha256('incoming\n'));
  assert.equal(await readFile(original, 'utf8'), 'user patch\r\n');
  assert.match(f.stderr.join(''), /prompt-diff-manifest/);
  await assert.rejects(readdir(path.join(f.root, '.ai-factory/state/extension-updates')), { code: 'ENOENT' });
});

it('prompt preservation failure aborts update before initialization or replacement', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  await mkdir(path.join(installed, 'skills'), { recursive: true });
  await writeFile(path.join(installed, 'skills/local.md'), 'user prompt');
  await mkdir(path.join(f.root, '.ai-factory/state'), { recursive: true });
  await writeFile(path.join(f.root, '.ai-factory/state/extension-prompt-updates'), 'blocked');
  await assert.rejects(f.pre(f.action('global')), /prompt-asset preservation failed/);
  assert.equal(f.processLike.exitCode, 1); assert.equal(f.calls.length, 0);
  assert.equal(await readFile(path.join(installed, 'skills/local.md'), 'utf8'), 'user prompt');
});

it('preserves a modified installed helper before replacement and emits a reviewable migration handoff', async () => {
  const f = await fixture(), installed = await helperInstallation(f), relative = HELPER_MODULES[0];
  const patch = '// installed helper repair\n', incoming = '// incoming release\n';
  await writeFile(path.join(installed, relative), patch);
  const action = f.action('global'); await f.pre(action);
  const before = await preservedManifest(f);
  assert.equal(await readFile(path.join(before.directory, 'preserve', relative), 'utf8'), patch);
  assert.equal(before.manifest.files[0].incoming_sha256, null);
  await writeFile(path.join(installed, relative), incoming); await f.refresh(); await f.post(action);
  const after = await preservedManifest(f);
  assert.deepEqual(after.manifest.files, [{ path: relative, installed_sha256: sha256(patch), incoming_sha256: sha256(incoming), disposition: 'preserved-review-required' }]);
  assert.equal(await readFile(path.join(after.directory, 'preserve', relative), 'utf8'), patch);
  assert.match(f.stderr.join(''), /diff-manifest.json/); assert.match(f.stderr.join(''), /migrate the local patch explicitly/);
  assert.match(f.stderr.join(''), /aifhub-execution diagnostics/); assert.equal(f.calls.length, 1);
  assert.equal(f.processLike.exitCode, undefined);
});

it('clean helper installation creates no preserve state or modification handoff', async () => {
  const f = await fixture(); await helperInstallation(f);
  const action = f.action('extension', 'aifhub-extension'); await f.pre(action); await f.refresh(); await f.post(action);
  await assert.rejects(readdir(path.join(f.root, '.ai-factory/state/extension-updates')), { code: 'ENOENT' });
  assert.equal(f.stderr.length, 0); assert.equal(f.calls.length, 1);
});

it('update failure after preservation still hands off preserved copies on process exit', async () => {
  const f = await fixture(), installed = await helperInstallation(f), relative = HELPER_MODULES[0];
  const patch = '// installed helper repair\n';
  await writeFile(path.join(installed, relative), patch);
  const action = f.action('global'); await f.pre(action);
  const before = await preservedManifest(f);
  f.exit(); // Commander skips postAction when the update action itself throws.
  assert.match(f.stderr.join(''), /update failed after helper preservation/);
  assert.equal(await readFile(path.join(before.directory, 'preserve', relative), 'utf8'), patch);
  assert.equal(f.calls.length, 0);
});

it('unknown baseline conservatively preserves every existing helper module', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  await writeFile(path.join(installed, 'extension.json'), JSON.stringify({ version: '9.9.9' }));
  const action = f.action('global'); await f.pre(action); await f.post(action);
  const { manifest } = await preservedManifest(f);
  assert.equal(manifest.baseline, 'unknown'); assert.equal(manifest.files.length, HELPER_MODULES.length);
  assert.equal(f.calls.length, 0); assert.match(f.stderr.join(''), /preserved modified\/unknown/);
});

it('preserves local helper bytes even if the pre-update initializer is missing', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  await rm(f.script); await writeFile(path.join(installed, HELPER_MODULES[0]), '// local\n');
  const action = f.action('global'); await f.pre(action); await f.refresh(); await f.post(action);
  assert.equal((await preservedManifest(f)).manifest.files.length, 1);
  assert.match(f.stderr.join(''), /diff-manifest/); assert.equal(f.calls.length, 1);
});

it('strict handoff reports nonzero after successful update and still initializes', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  f.processLike.env.AIFHUB_UPDATE_STRICT = '1';
  await writeFile(path.join(installed, HELPER_MODULES[1]), '// local\n');
  const action = f.action('global'); await f.pre(action); await f.refresh(); await f.post(action);
  assert.equal(f.calls.length, 1); assert.equal(f.processLike.exitCode, 1);
  assert.match(f.stderr.join(''), /diff-manifest/);
});

it('preservation handoff survives updater failure and retains its exit code', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  await writeFile(path.join(installed, HELPER_MODULES[2]), '// local\n');
  const action = f.action('global'); await f.pre(action); f.processLike.exitCode = 7; await f.post(action);
  assert.equal(f.calls.length, 0); assert.equal(f.processLike.exitCode, 7);
  assert.match(f.stderr.join(''), /diff-manifest/);
  assert.equal((await preservedManifest(f)).manifest.files[0].incoming_sha256, sha256('// local\n'));
});

it('unsafe preservation destination blocks update before replacement', async () => {
  const f = await fixture(), installed = await helperInstallation(f);
  await writeFile(path.join(installed, HELPER_MODULES[3]), '// local\n');
  await mkdir(path.join(f.root, '.ai-factory/state'), { recursive: true });
  await writeFile(path.join(f.root, '.ai-factory/state/extension-updates'), 'blocked');
  await assert.rejects(f.pre(f.action('global')), /update stopped before replacement/);
  assert.equal(f.processLike.exitCode, 1); assert.equal(await readFile(path.join(installed, HELPER_MODULES[3]), 'utf8'), '// local\n');
});

async function fixture(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aifhub-post-update-'));
  roots.push(root);
  const installed = path.join(root, '.ai-factory/extensions/aifhub-extension');
  await mkdir(path.join(installed, 'scripts'), { recursive: true });
  const script = path.join(installed, 'scripts/aif-mode.mjs');
  await writeFile(script, '// Previous implementation\n');
  await writeFile(path.join(root, '.ai-factory.json'), JSON.stringify({ extensions: [{ name: 'aifhub-extension' }] }));
  const hooks = { preAction: [], postAction: [] };
  const program = { hook(name, callback) { hooks[name].push(callback); return this; } };
  const stdout = [], stderr = [], calls = [], exitHandlers = [];
  const processLike = {
    cwd: () => root, execPath: process.execPath, env: { ...process.env, AIFHUB_UPDATE_STRICT: '' }, exitCode: undefined,
    stdout: { write: (text) => stdout.push(text) }, stderr: { write: (text) => stderr.push(text) },
    once(type, handler) { if (type === 'exit') exitHandlers.push(handler); return this; }
  };
  const moduleUrl = pathToFileURL(path.join(installed, 'commands/aifhub-mode.mjs')).href;
  const run = options.realChild ? {} : { runInstalledScript: async (...args) => { calls.push(args); return options.exitCode ?? 0; } };
  registerPostUpdateInit(program, moduleUrl, { processLike, ...run });
  return {
    root, script, program, processLike, calls, stdout, stderr, moduleUrl, hooks,
    action: (kind, target) => ({
      name: () => kind === 'other-command' ? 'status' : 'update',
      parent: kind === 'global' ? program : { name: () => 'extension', parent: program },
      processedArgs: target === undefined ? [] : [target]
    }),
    pre: async (action) => { for (const hook of hooks.preAction) await hook(program, action); },
    post: async (action) => { for (const hook of hooks.postAction) await hook(program, action); },
    refresh: () => writeFile(script, '// Updated implementation with a different revision\n'),
    exit: () => { for (const handler of exitHandlers.splice(0)) handler(); }
  };
}

it('runs init exactly once after targeted, all-extension and global refreshes', async () => {
  for (const [kind, target] of [['extension', 'aifhub-extension'], ['extension', undefined], ['global', undefined]]) {
    const f = await fixture();
    const action = f.action(kind, target);
    await f.pre(action);
    assert.equal(f.calls.length, 0);
    await f.refresh();
    await f.post(action);
    await f.post(action);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].slice(0, 3), ['../scripts/aif-mode.mjs', ['init', '--json'], f.moduleUrl]);
    assert.equal(f.calls[0][3].processLike.cwd(), f.root);
    assert.equal(f.stderr.length, 0);
  }
});

it('executes the newly installed script in the consumer cwd instead of cached pre-update code', async () => {
  const f = await fixture({ realChild: true });
  const action = f.action('extension', 'aifhub-extension');
  await f.pre(action);
  await writeFile(f.script, [
    "import { writeFile } from 'node:fs/promises';",
    "await writeFile('post-update-result.json', JSON.stringify({ revision: 'new', cwd: process.cwd(), args: process.argv.slice(2) }));"
  ].join('\n'));
  await f.post(action);
  const result = JSON.parse(await readFile(path.join(f.root, 'post-update-result.json'), 'utf8'));
  assert.deepEqual(result, { revision: 'new', cwd: f.root, args: ['init', '--json'] });
});

it('does not initialize for other extensions, read-only commands, or unchanged/skipped refreshes', async () => {
  for (const [kind, target, changed] of [['extension', 'another-extension', true], ['other-command', undefined, true], ['global', undefined, false]]) {
    const f = await fixture();
    const action = f.action(kind, target);
    await f.pre(action);
    if (changed) await f.refresh();
    await f.post(action);
    assert.equal(f.calls.length, 0);
    assert.equal(f.stdout.length, 0);
    assert.equal(f.stderr.length, 0);
  }
});

it('preserves updater failures and does not start initialization after a nonzero exit', async () => {
  const f = await fixture();
  const action = f.action('global');
  await f.pre(action);
  await f.refresh();
  f.processLike.exitCode = 7;
  await f.post(action);
  assert.equal(f.calls.length, 0);
  assert.equal(f.processLike.exitCode, 7);
});

it('propagates initialization failure without claiming the successful update was rolled back', async () => {
  const f = await fixture({ exitCode: 3 });
  const action = f.action('global');
  await f.pre(action);
  await f.refresh();
  await f.post(action);
  assert.equal(f.processLike.exitCode, 3);
  assert.match(f.stderr.join(''), /post-update initialization failed/);
  assert.ok((await readFile(f.script, 'utf8')).includes('Updated implementation'));
  assert.equal(f.stderr.join('').includes(f.root), false);
});

it('reports an unavailable new initializer and registers lifecycle hooks only once', async () => {
  const f = await fixture();
  registerPostUpdateInit(f.program, f.moduleUrl, { processLike: f.processLike });
  assert.equal(f.hooks.preAction.length, 1);
  assert.equal(f.hooks.postAction.length, 1);
  const action = f.action('global');
  await f.pre(action);
  await rm(f.script);
  await f.post(action);
  assert.equal(f.calls.length, 0);
  assert.equal(f.processLike.exitCode, 1);
  assert.match(f.stderr.join(''), /post-update initialization failed/);
});

async function promptUpdateFixture(missing) {
  const f = await fixture({ realChild: true });
  const action = f.action('global');
  await f.pre(action);
  const scripts = path.dirname(f.script), installed = path.dirname(scripts);
  for (const dir of ['injections', 'skills', 'agent-files']) {
    await cp(new URL('../' + dir, import.meta.url), path.join(installed, dir), { recursive: true });
  }
  await mkdir(path.join(installed, 'docs'));
  for (const name of ['workflow-mechanics.md', 'isolated-execution.md']) {
    await cp(new URL('../docs/' + name, import.meta.url), path.join(installed, 'docs', name));
  }
  for (const name of await readdir(new URL('./', import.meta.url))) {
    if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) {
      await cp(new URL(name, import.meta.url), path.join(scripts, name));
    }
  }
  const graph = path.join(scripts, 'prompt-reference-graph.mjs');
  const required = 'docs/next-contract.md';
  await writeFile(graph, (await readFile(graph, 'utf8')).replace("'docs/workflow-mechanics.md'", "'docs/next-contract.md', 'docs/workflow-mechanics.md'"));
  if (!missing) await writeFile(path.join(installed, required), '# New contract\n');
  await writeFile(path.join(installed, 'extension.json'), JSON.stringify({ skills: ['skills/aif-mode'] }));
  await writeFile(path.join(f.root, '.ai-factory.json'), JSON.stringify({
    agents: [{ id: 'codex', installedSkills: [] }], extensions: [{ name: 'aifhub-extension' }]
  }));
  await mkdir(path.join(f.root, '.codex/agents'), { recursive: true });
  await cp(path.join(installed, 'skills/aif-mode'), path.join(f.root, '.codex/skills/aif-mode'), { recursive: true });
  const compositions = path.join(f.root, '.ai-factory/state/demo/compositions');
  await mkdir(compositions, { recursive: true });
  await writeFile(f.script, "import { appendFile } from 'node:fs/promises'; await appendFile('init-count', '1');");
  return { f, action, scripts, installed, required, compositions };
}

for (const missing of [false, true]) it('R8 audit reloads installed support graph, new document missing=' + missing, async () => {
  const { f, action, scripts, required, compositions } = await promptUpdateFixture(missing);
  await f.post(action);
  const count = path.join(f.root, 'init-count');
  if (missing) {
    assert.equal(f.processLike.exitCode, 1);
    await assert.rejects(readFile(count), { code: 'ENOENT' });
    // The hook inherits the real child's stderr, outside the processLike capture.
    const child = spawnSync(process.execPath, [path.join(scripts, 'post-update-prompts.mjs'), 'validate'], {
      cwd: f.root, encoding: 'utf8', env: { ...process.env, LOG_LEVEL: 'debug' }
    });
    assert.equal(child.status, 1);
    assert.equal(child.stderr, 'ENOENT .ai-factory/extensions/aifhub-extension/docs/next-contract.md\n');
    return;
  }
  assert.equal(f.processLike.exitCode ?? 0, 0, f.stderr.join(''));
  assert.equal(await readFile(count, 'utf8'), '1');
  const baseline = JSON.parse(await readFile(path.join(f.root, '.ai-factory/state/prompt-assets-baseline.json'), 'utf8'));
  assert.ok(baseline.files.some(file => file.path.endsWith('/' + required)));
  const fresh = await import(pathToFileURL(path.join(scripts, 'instruction-composition.mjs')));
  const expected = await fresh.buildCompositionBaseline(f.root);
  assert.ok(expected.digest);
  assert.deepEqual(await readdir(path.join(compositions, 'indexes')), [expected.digest + '.json']);
});

for (const variant of ['legacy', 'legacy-incomplete', 'modern-incomplete']) {
  it('PR328-R6-authenticates incoming prompt support without runner: ' + variant, async () => {
    const { f, action, installed, scripts, required, compositions } = await promptUpdateFixture(variant === 'legacy-incomplete');
    await rm(path.join(scripts, 'post-update-prompts.mjs'));
    await mkdir(path.join(installed, 'commands'), { recursive: true });
    const hook = path.join(installed, 'commands/post-update-init.mjs');
    if (variant === 'modern-incomplete') {
      await cp(new URL('../commands/post-update-init.mjs', import.meta.url), hook);
    } else {
      await writeFile(hook, [
        "import { preservePromptAssets, finishPromptPreservation, validateInstalledPromptAssets, recordPromptBaseline } from '../scripts/prompt-assets.mjs';",
        "import { rebaseCompositions } from '../scripts/instruction-composition.mjs';",
        'async function afterUpdate(state) {',
        '  await validateInstalledPromptAssets(state.rootDir);',
        '  await recordPromptBaseline(state.rootDir);',
        '  await rebaseCompositions(state.rootDir);',
        '}'
      ].join('\n'));
    }
    await f.post(action);
    const count = path.join(f.root, 'init-count');
    const baseline = path.join(f.root, '.ai-factory/state/prompt-assets-baseline.json');
    if (variant !== 'legacy') {
      assert.equal(f.processLike.exitCode, 1);
      await assert.rejects(readFile(count), { code: 'ENOENT' });
      await assert.rejects(readFile(baseline), { code: 'ENOENT' });
      return;
    }
    assert.equal(f.processLike.exitCode ?? 0, 0, f.stderr.join(''));
    assert.equal(await readFile(count, 'utf8'), '1');
    assert.ok(JSON.parse(await readFile(baseline, 'utf8')).files.some(file => file.path.endsWith('/' + required)));
    const incoming = await import(pathToFileURL(path.join(scripts, 'instruction-composition.mjs')));
    const expected = await incoming.buildCompositionBaseline(f.root);
    assert.deepEqual(await readdir(path.join(compositions, 'indexes')), [expected.digest + '.json']);
  });
}

it('PR328-R13-debug stderr excludes nested prompt progress on success and failure', async () => {
  const { f, scripts } = await promptUpdateFixture(false);
  const validate = () => spawnSync(process.execPath, [path.join(scripts, 'post-update-prompts.mjs'), 'validate'], {
    cwd: f.root, encoding: 'utf8', env: { ...process.env, LOG_LEVEL: 'debug' }
  });
  const valid = validate();
  assert.equal(valid.status, 0);
  assert.equal(valid.stderr, '');
  assert.match(valid.stdout, /complete validate/);
  await rm(path.join(f.root, '.codex/skills/aif-mode/SKILL.md'));
  const invalid = validate();
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr, 'PROMPT_PHASE_FAILED\n');
});
