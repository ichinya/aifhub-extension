import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseToolConfig } from './tool-config.mjs';
import { parseProviderConfig } from './provider-policy.mjs';
import { runProviderProcess } from './provider-process.mjs';
import { runProviders } from './aifhub-providers.mjs';
import { getModeStatus, doctorAifMode, renderConfigForMode, syncArtifacts, syncOpenSpecArtifacts, writeModeConfig } from './aif-artifact-sync.mjs';
import { buildOpenSpecDoneReadiness } from './openspec-done-readiness.mjs';

const roots = [];
afterEach(async () => {
  const debug = process.env.LOG_LEVEL === 'debug';
  for (const root of roots.splice(0)) {
    const fixture = path.basename(root);
    if (debug) console.error('[FIX:223] Removing tool-config fixture', fixture);
    try {
      // On Windows an entry can appear between directory enumeration and rmdir.
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      if (debug) console.error('[FIX:223] Tool-config cleanup failed', fixture, error.code);
      throw error;
    }
    if (debug) console.error('[FIX:223] Removed tool-config fixture', fixture);
  }
});
const fakeHlv = fileURLToPath(new URL('../test/fixtures/validation-providers/fake-hlv.mjs', import.meta.url));
async function rootWithConfig(config) {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-tools-'));
  roots.push(rootDir);
  await mkdir(path.join(rootDir, '.ai-factory'));
  await writeFile(path.join(rootDir, '.ai-factory/config.yaml'), config);
  return rootDir;
}
async function commit(rootDir) {
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture']]) {
    assert.equal((await runProviderProcess('git', args, { cwd: rootDir })).exitCode, 0);
  }
}

for (const openspec of [false, true]) for (const hlv of [false, true]) {
  test(`tool composition openspec=${openspec} hlv=${hlv} chooses artifacts and runs only enabled tools`, async () => {
    // Deliberately retain the opposite old mode and paths: tool booleans win.
    const staleRoot = openspec ? '.ai-factory' : 'openspec';
    const rootDir = await rootWithConfig(`aifhub:\n  tools:\n    openspec: ${openspec}\n    hlv: ${hlv}\n    lekalo: false\n  artifactProtocol: ${openspec ? 'ai-factory' : 'openspec'}\npaths:\n  plans: ${staleRoot}/${openspec ? 'plans' : 'changes'}\n  specs: ${staleRoot}/specs\n`);
    if (hlv) {
      await mkdir(path.join(rootDir, '.hlv'));
      await writeFile(path.join(rootDir, '.hlv/project.yaml'), 'schema_version: 1\nproject: fixture\n');
    }
    await commit(rootDir);
    const probes = [];
    const detectOpenSpec = async () => {
      probes.push('openspec');
      return { available: false, canValidate: false, canArchive: false, errors: [] };
    };
    const calls = [];
    const runProcess = async (executable, args, options) => {
      if (executable !== 'hlv') return runProviderProcess(executable, args, options);
      calls.push(args);
      return runProviderProcess(process.execPath, [fakeHlv, ...args], options);
    };
    const options = { rootDir, detectOpenSpec, runProcess, getCurrentBranch: async () => 'main' };
    const status = await getModeStatus(options);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(status.mode, openspec ? 'openspec' : 'ai-factory');
    assert.deepEqual(status.tools, { openspec, hlv, lekalo: false });
    assert.equal(status.config.paths.plans, openspec ? 'openspec/changes' : '.ai-factory/plans');
    assert.equal(status.config.paths.specs, openspec ? 'openspec/specs' : '.ai-factory/specs');
    const sync = await syncArtifacts({ ...options, all: true, writeReport: false });
    assert.equal(sync.ok, true, JSON.stringify(sync));
    await stat(path.join(rootDir, status.config.paths.plans));
    await stat(path.join(rootDir, status.config.paths.specs));
    await assert.rejects(stat(path.join(rootDir, openspec ? '.ai-factory/plans' : 'openspec')));
    assert.equal(probes.length > 0, openspec);
    const result = await runProviders({ ...options, phase: 'verify', changeId: 'composition', write: true });
    assert.equal(result.blocking, false, JSON.stringify(result));
    assert.equal(result.providers.length, hlv ? 1 : 0);
    assert.equal(calls.some(args => args.includes('check')), hlv);
    const evidencePath = path.join(rootDir, '.ai-factory/qa/composition/providers/hlv-verify.json');
    if (hlv) assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).kind, 'validation');
    else await assert.rejects(stat(evidencePath));
    if (!openspec) {
      probes.length = 0;
      const doctor = await doctorAifMode(options);
      assert.equal(doctor.ok, true, JSON.stringify(doctor));
      assert.deepEqual(probes, []);
    }
  });
}

test('tool mapping overrides legacy provider opt-in and omitted flags stay disabled', async () => {
  const rootDir = await rootWithConfig('aifhub:\n  tools:\n    openspec: false\n  artifactProtocol: openspec\n  providers:\n    hlv:\n      enable: true\n      policy: required\n');
  const calls = [];
  const result = await runProviders({ rootDir, phase: 'doctor', runProcess: () => calls.push('unexpected') });
  assert.equal(result.blocking, false);
  assert.deepEqual(result.providers, []);
  assert.deepEqual(calls, []);
  const raw = await readFile(path.join(rootDir, '.ai-factory/config.yaml'), 'utf8');
  assert.deepEqual(parseToolConfig(renderConfigForMode(raw, 'openspec')).tools, { openspec: true, hlv: false, lekalo: false });
  for (const mode of ['openspec', 'ai-factory']) {
    const rendered = renderConfigForMode('aifhub:\n  tools:\n    openspec: true\n    hlv: true\n    lekalo: true\n', mode);
    assert.deepEqual(parseToolConfig(rendered).tools, { openspec: mode === 'openspec', hlv: true, lekalo: true });
    assert.doesNotMatch(rendered, /artifactProtocol|enable:/);
  }
});

test('false prevents stale OpenSpec files from selecting done or writing runtime evidence', async () => {
  const rootDir = await rootWithConfig('aifhub:\n  tools:\n    openspec: false\n    hlv: false\n');
  const change = path.join(rootDir, 'openspec/changes/retained');
  await mkdir(change, { recursive: true });
  await writeFile(path.join(change, 'proposal.md'), '# retained\n');
  const calls = [];
  const result = await buildOpenSpecDoneReadiness({ rootDir, changeId: 'retained', detectOpenSpec: () => calls.push('unexpected') });
  assert.equal(result.blocking, true);
  assert.equal(result.diagnostics[0].code, 'openspec-disabled');
  assert.equal((await syncOpenSpecArtifacts({ rootDir })).errors[0].code, 'openspec-disabled');
  assert.deepEqual(calls, []);
  assert.equal(await readFile(path.join(change, 'proposal.md'), 'utf8'), '# retained\n');
  await assert.rejects(stat(path.join(rootDir, '.ai-factory/qa')));
});

test('enabled Lekalo without a project reports layout missing without creating model files', async () => {
  const rootDir = await rootWithConfig('aifhub:\n  tools:\n    openspec: false\n    hlv: false\n    lekalo: true\n');
  await commit(rootDir);
  const result = await runProviders({ rootDir, phase: 'verify', changeId: 'composition', write: true });
  assert.equal(result.blocking, true);
  assert.equal(result.providers.length, 1);
  assert.equal(result.providers[0].kind, 'semantic_model');
  assert.equal(result.providers[0].reason, 'layout_missing');
  await assert.rejects(stat(path.join(rootDir, 'lekalo')));
});

test('invalid booleans and duplicate or ambiguous tool mappings cannot silently change artifact owners', async () => {
  for (const raw of [
    ...['"false"', "'true'", 'yes', 'no', '1', '0', 'null', '[]', '{}', ''].map(value => `aifhub:\n  tools:\n    openspec: ${value}\n`),
    'aifhub:\n  tools:\n    openspec: true\n    openspec: false\n',
    'aifhub:\n  tools:\n    unknown: true\n',
    'aifhub:\n  tools:\n    hlv: true\n  tools:\n    hlv: false\n',
    'aifhub:\n  tools: {}\n    hlv: true\n',
    'aifhub:\n  tools: &alias\n',
    'aifhub:\n  tools:\n',
    'aifhub:\n    tools:\n      openspec: false\n'
  ]) assert.throws(() => parseToolConfig(raw), raw);
  assert.equal(parseToolConfig('\uFEFFaifhub:\n  tools:\n    openspec: true\n').tools.openspec, true);
  const raw = 'aifhub:\n  tools:\n    openspec: "false"\n';
  const rootDir = await rootWithConfig(raw);
  const calls = [];
  const status = await getModeStatus({ rootDir, detectOpenSpec: () => calls.push('unexpected') });
  assert.equal(status.ok, false);
  assert.equal((await writeModeConfig('ai-factory', { rootDir })).ok, false);
  assert.equal(await readFile(path.join(rootDir, '.ai-factory/config.yaml'), 'utf8'), raw);
  const result = await runProviders({ rootDir, phase: 'verify', runProcess: () => calls.push('unexpected') });
  assert.equal(result.blocking, true);
  assert.deepEqual(calls, []);
});

test('R6 audit only separated YAML switches and paired protocol quotes select tools', () => {
  for (const raw of [
    'aifhub:#oops\n  tools: {}', 'aifhub:\n  tools:#oops\n    openspec: true',
    'aifhub:\n  tools:{}', 'aifhub:\n  tools: {}#oops',
    ...['openspec:true', 'openspec: true#off', 'hlv: false#off', 'lekalo: true#off']
      .map(value => 'aifhub:\n  tools:\n    ' + value),
    ...['openspec', ' openspec#off', ' "openspec', " 'openspec\"", ' ai-factory\'']
      .map(value => 'aifhub:\n  artifactProtocol:' + value),
    'aifhub:\n   artifactProtocol: openspec'
  ]) assert.throws(() => parseToolConfig(raw), raw);
  const explicit = parseToolConfig('aifhub: # root\n  tools: # switches\n    openspec: true # ok\n    hlv: false # ok');
  assert.equal(explicit.mode, 'openspec');
  assert.equal(explicit.tools.hlv, false);
  for (const value of ['openspec', '"openspec"', "'openspec'"]) {
    assert.equal(parseToolConfig('aifhub:\n  artifactProtocol: ' + value + ' # ok').mode, 'openspec');
  }
});

test('R6 comments cannot supply keys or indentation in legacy or explicit settings', () => {
  for (const comment of [' # tools: later', ' # providers: later', ' # note\towner', '\t# note']) {
    const raw = '\uFEFFaifhub:' + comment + '\r\n  artifactProtocol: "openspec"' + comment + '\r\n';
    const legacy = parseToolConfig(raw);
    assert.equal(legacy.explicit, false);
    assert.equal(legacy.mode, 'openspec');
    const explicit = parseToolConfig(raw + '  tools:' + comment + '\r\n    openspec: false' + comment);
    assert.equal(explicit.explicit, true);
    assert.equal(explicit.mode, 'ai-factory');
  }
  for (const value of ['true#off # note', '"true # not a boolean"', 'true\tbad # note']) {
    assert.throws(() => parseToolConfig('aifhub:\n  tools:\n    openspec: ' + value), /invalid_tool_switch|unsupported_aifhub/);
  }
  assert.throws(() => parseToolConfig('aifhub:\n\ttools: {} # note'), /invalid_tools_indent/);
});

test('R6 comment integration preserves quoted hashes but rejects fused suffixes for providers', () => {
  const raw = 'aifhub:\n  providers: # tools: later\n    hlv:\n      enable: true\n      executable: "/bin/tool #1" # selected\n';
  const { hlv } = parseProviderConfig(raw);
  assert.equal(hlv.enable, true);
  assert.equal(hlv.executable, '/bin/tool #1');
  for (const token of ['providers:', 'hlv:', 'true']) {
    assert.throws(() => parseProviderConfig(raw.replace(token, token + '#off')));
  }
});

test('R6 comment integration keeps mode status, providers and writes consistent', async () => {
  for (const comment of [' # providers: later', ' # tools: later', ' # note\towner', '\t# note']) {
    const rootDir = await rootWithConfig('aifhub:\n  artifactProtocol: openspec' + comment + '\n');
    const calls = [];
    const options = { rootDir, detectOpenSpec: async () => ({ available: false, errors: [] }) };
    const status = await getModeStatus(options);
    assert.equal(status.ok, true, comment);
    assert.equal(status.mode, 'openspec');
    const result = await runProviders({ rootDir, phase: 'verify', runProcess: () => calls.push('provider') });
    assert.equal(result.blocking, false);
    assert.deepEqual(calls, []);
    assert.equal((await writeModeConfig('ai-factory', options)).ok, true);
    assert.equal((await getModeStatus(options)).mode, 'ai-factory');
  }
});

test('R6 mixed artifactProtocol leaves valid explicit tools in control', () => {
  for (const [tools, expected] of [
    ['  tools: {}', 'ai-factory'],
    ['  tools:\n    hlv: true', 'ai-factory'],
    ['  tools:\n    openspec: false', 'ai-factory'],
    ['  tools:\n    openspec: true', 'openspec']
  ]) {
    const marker = expected === 'openspec' ? '  artifactProtocol: "ai-factory" # old' : "  artifactProtocol: 'openspec' # old";
    for (const body of [[marker, tools], [tools, marker]]) {
      const config = parseToolConfig(['aifhub:', ...body].join('\n'));
      assert.equal(config.explicit, true);
      assert.equal(config.mode, expected);
    }
  }
});

test('R6 mixed artifactProtocol ignores unrelated nested data and literal text', () => {
  const raw = 'aifhub:\n  metadata:\n    artifactProtocol: unrelated\n  notes: |\n    artifactProtocol: "example\n  tools: {}\n';
  assert.equal(parseToolConfig(raw).mode, 'ai-factory');
});

for (const [problem, raw] of [
  ['mixed artifactProtocol unclosed before tools', 'aifhub:\n  artifactProtocol: "openspec\n  tools:\n    openspec: true\n'],
  ['mixed artifactProtocol unclosed after tools', 'aifhub:\n  tools:\n    openspec: true\n  artifactProtocol: "openspec\n'],
  ['mixed artifactProtocol unclosed with empty tools', 'aifhub:\n  tools: {}\n  artifactProtocol: "openspec\n'],
  ['mixed artifactProtocol fused value', 'aifhub:\n  artifactProtocol:openspec\n  tools:\n    openspec: true\n'],
  ['mixed artifactProtocol fused comment', 'aifhub:\n  tools:\n    openspec: true\n  artifactProtocol: openspec#off\n'],
  ['mixed artifactProtocol below a scalar', 'aifhub:\n  tools:\n    openspec: true\n  enabled: true\n    artifactProtocol: openspec\n'],
  ['mixed artifactProtocol repeated', 'aifhub:\n  artifactProtocol: openspec\n  tools: {}\n  artifactProtocol: ai-factory\n'],
  ['malformed switch', 'aifhub:\n  tools:\n    openspec: true#off\n    hlv: true\n'],
  ['section below a scalar', 'config_version: 1\n  aifhub:\n    tools:\n      openspec: true\n'],
  ['dedent between levels', 'language:\n  ui: ru\n aifhub:\n   tools:\n     openspec: true\n'],
  ['section below a nested scalar', 'language:\n  ui: ru\n    aifhub:\n      tools:\n        hlv: true\n'],
  ['inconsistent sibling after a nested block', 'other:\n  group:\n    label: ru\n   aifhub:\n     tools: {}\n'],
  ['misaligned tools before valid tools', 'aifhub:\n   tools:\n     hlv: true\n  tools:\n    openspec: true\n'],
  ['misaligned tools after a sibling', 'aifhub:\n  tools: {}\n  enabled: true\n    tools:\n      hlv: true\n'],
  ['tab before section', '\taifhub:\n  tools:\n    openspec: true\n'],
  ['spaces before first section', '  aifhub:\n    tools:\n      hlv: true\n'],
  ['misplaced section alongside a root section', 'config_version: 1 # version\n  aifhub:\n    tools: {}\naifhub:\n  tools: {}\n']
]) test(`R6 audit ${problem} neither calls providers nor rewrites the config`, async () => {
  const rootDir = await rootWithConfig(raw);
  const calls = [];
  const status = await getModeStatus({ rootDir });
  const result = await runProviders({ rootDir, phase: 'verify', runProcess: () => calls.push('provider') });
  const written = await writeModeConfig('ai-factory', { rootDir });
  assert.throws(() => parseToolConfig(raw));
  assert.equal(status.ok, false);
  assert.equal(result.blocking, true);
  assert.equal(written.ok, false);
  assert.deepEqual(written.operations, []);
  assert.deepEqual(await readFile(path.join(rootDir, '.ai-factory/config.yaml')), Buffer.from(raw));
  assert.deepEqual(calls, []);
});

test('R6 audit ignores aifhub keys in unrelated mappings and literal text', () => {
  const other = 'other: # metadata\n  name: example\n  aifhub:\n    tools:\n      hlv: true\n';
  const literal = 'notes: |\n  aifhub:\n    tools: {}\n';
  const nested = 'other:\n  group:\n    label: example\n    aifhub: example\n  aifhub: example\n';
  const folded = 'other:\n  notes: >-\n    example: text\n      aifhub: text\n';
  for (const prefix of [other, literal, nested, folded]) {
    assert.equal(parseToolConfig(prefix).explicit, false);
    const config = parseToolConfig(prefix + 'aifhub:\n  tools:\n    openspec: true\n');
    assert.equal(config.mode, 'openspec');
    assert.equal(config.tools.hlv, false);
  }
});

test('PR328-R8-quoted multiline values cannot supply an aifhub section', () => {
  for (const scalar of [
    '"Example:\n    aifhub: settings"',
    "'Case ''A'' # data\n    aifhub: test'",
    '"Escaped \\"quote\\"\n    aifhub: settings" # comment',
    '"Start\n    # still quoted\n    aifhub: value"',
    '"Example:\n    aifhub: value # still quoted"',
    "'Example:\n    aifhub: value # still quoted'"
  ]) {
    const prefix = 'other:\n  description: ' + scalar + '\n';
    const hub = 'aifhub:\n  tools:\n    openspec: true\n';
    assert.equal(parseToolConfig(prefix + hub).mode, 'openspec');
    assert.equal(parseToolConfig(hub + prefix).mode, 'openspec');
    assert.equal(parseToolConfig(prefix).explicit, false);
    assert.throws(() => parseToolConfig(prefix + hub + '   artifactProtocol: openspec\n'), /invalid_artifact_protocol/);
  }
});

for (const [shape, value] of [
  ['double-quoted list item', '  - "Example one: text\n    aifhub: settings"'],
  ['single-quoted list item', "  - 'Case ''A'': text\n    aifhub: settings # data'"],
  ['standalone value', '  title:\n    "Example one: text\n    more text\n      aifhub: settings"'],
  ['standalone value indented past its continuation', '  summary:\n      "hello: world\n    aifhub: example"'],
  ['nested list item', '  - - "hello world: note\n      aifhub: example"'],
  ['value under a bare dash', '  -\n      "Example one: text\n    aifhub: example"'],
  ['value under a key in a list', '  - title:\n        "Example one: text\n      aifhub: example"'],
  ['mapping in a list', '  - title: "Example one: text\n      aifhub: settings"'],
  ['quoted mapping key', '  "title": "Example one: text\n    aifhub: settings"']
]) test('PR328-R8-ignore a colon inside a multiline ' + shape, () => {
  const other = 'other:\n' + value + '\n';
  const hub = 'aifhub:\n  tools:\n    openspec: true\n    hlv: true\n';
  for (const raw of [other + hub, '\uFEFF' + (hub + other).replaceAll('\n', '\r\n')]) {
    assert.equal(parseToolConfig(raw).mode, 'openspec');
    assert.equal(parseProviderConfig(raw).hlv.enable, true);
  }
  assert.equal(parseToolConfig(other).explicit, false);
  assert.deepEqual(parseProviderConfig(other), {});
  for (const parse of [parseToolConfig, parseProviderConfig]) {
    assert.throws(() => parse(other + 'flag: true\n  aifhub:\n' + hub), /invalid_aifhub_indent/);
    assert.throws(() => parse(other + hub + '   artifactProtocol: openspec\n'), /invalid_artifact_protocol/);
  }
});

for (const parent of ['title:', '-']) {
  test('PR328-R8-reject a quoted continuation aligned with ' + parent, () => {
    const raw = 'other:\n  ' + parent + '\n      "prefix: value\n  aifhub: settings"\naifhub:\n  tools:\n    openspec: true\n';
    for (const parse of [parseToolConfig, parseProviderConfig]) {
      assert.throws(() => parse(raw), /invalid_aifhub_indent/);
    }
  });
}

for (const [shape, value] of [
  ['literal list item', '  - |\n    "Example text\n    aifhub: value'],
  ['folded list item', "  - >-\n    'Example text\n    aifhub: value"],
  ['standalone indicator', '  title:\n    |\n      "Example text\n      aifhub: value'],
  ['explicit list indentation', '  - |2\n    "Example text\n    aifhub: value'],
  ['nested list indentation', '  - - |2\n      "Example text\n      aifhub: value'],
  ['quoted key with a colon', '  "notes: label": |2\n    "Example text\n    aifhub: value']
]) test('PR328-R8-ignore section text inside a block scalar with ' + shape, () => {
  const other = 'other:\n' + value + '\n';
  const hub = 'aifhub:\n  tools:\n    openspec: true\n    hlv: true\n';
  for (const raw of [other + hub, hub + other]) {
    assert.equal(parseToolConfig(raw).mode, 'openspec');
    assert.equal(parseProviderConfig(raw).hlv.enable, true);
  }
  assert.equal(parseToolConfig(other).explicit, false);
  assert.deepEqual(parseProviderConfig(other), {});
});

for (const indicator of ['|2', '>2-', '|']) {
  test('PR328-R8-respect the block indentation of a key in a list for ' + indicator, () => {
    const body = indicator === '|' ? '\n      # text in the block\n' : '      "Example\n      aifhub: value\n';
    const block = 'other:\n  - title: ' + indicator + '\n' + body;
    const hub = 'aifhub:\n  tools:\n    openspec: true\n';
    for (const parse of [parseToolConfig, parseProviderConfig]) {
      assert.throws(() => parse(block + '     aifhub: settings\n' + hub), /invalid_aifhub_indent/);
      assert.doesNotThrow(() => parse(block + '    aifhub: sibling\n' + hub));
    }
  });
}
