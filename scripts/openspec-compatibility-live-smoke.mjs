#!/usr/bin/env node
// Opt-in exact-package audit. Never installs packages or uses a PATH OpenSpec.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  archiveOpenSpecChange, detectOpenSpec, getOpenSpecInstructions,
  getOpenSpecStatus, showOpenSpecItem, validateOpenSpecChange
} from './openspec-runner.mjs';
import { smokeOpenSpec112 } from './openspec-1-12-live-cases.mjs';
import { smokeOpenSpec113 } from './openspec-1-13-live-cases.mjs';
import { smokeOpenSpec115 } from './openspec-1-15-live-cases.mjs';
import { smokeOpenSpec117 } from './openspec-1-17-live-cases.mjs';

const args = process.argv.slice(2);
assert.equal(args.length, 2, 'Usage: node scripts/openspec-compatibility-live-smoke.mjs <installed-package-root> <verified-tarball>');
const packageRoot = path.resolve(args[0]);
const tarballPath = path.resolve(args[1]);
const tarball = readFileSync(tarballPath);
const integrity = 'sha512-' + createHash('sha512').update(tarball).digest('base64');
const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const pins = {
  '1.11.0': {
    integrity: 'sha512-P9h8H4Snit8I7tHmCopjg3QDwBllIlObxb+/DebvBwhWTj6YEPPYRYkC4n5GqG4PdQnKMA6E1AlEOI9FT4G7FA==',
    sha1: '0637db769ac89a2120f98f5ce23f05f29e50c193', files: 385, node: '>=20.19.0'
  },
  '1.12.0': {
    integrity: 'sha512-oFE2Lj7WVSc87nSibk6qe9HjHIOlxhcPAXbPey44DlLvJzBl5+9BZVrNiozOwv++CQhW+MG0kuP1XLZ/uQrrWw==',
    sha1: 'c844543999f673cdd72445879b86a4abea4c07ef', files: 389, node: '>=20.19.0'
  },
  '1.13.0': {
    integrity: 'sha512-1b1VbjELIUHPz8BLnkVxqPu4pAYS6BhfrLcmUIM7Bd0iJXQDvE+e/LBofE1kydegfxmG7R1xCMRXsl5VtZD+0w==',
    sha1: '5b124e7aafb6b539701a671e1fd015dac6b8bbf0', files: 389, node: '>=20.19.0'
  },
  '1.13.1': {
    integrity: 'sha512-UHJSV2n6ohjfRaJLvi526avOohFS/orCjM+7JPgvDzuEJbCCkykKfP2fp3gcsvthDLeWolMRT5JAE08MSPnr8Q==',
    sha1: '50fcb3d2fa8830a9fcdf036155fca4520d03dff1', files: 401, node: '>=20.19.0'
  },
  '1.13.2': {
    integrity: 'sha512-HzBaN9C1/ET+tgm/pxbWQYY4Kf+X9/1MSVEGQ8ZT3g4ZpdHn6v82CHkN+zmt9qv98Ghw0MDpmURasjJD2f90bg==',
    sha1: 'ae88d3667eff76495e517399b3e0385d9d6af009', files: 403, node: '>=20.19.0'
  },
  '1.14.0': {
    integrity: 'sha512-V+zitRK918I6B3EIcYL3gVYoPoPgzknSxE1zL0zUQdbd4NsO5kbrxU5jVceuNNEznD94pbRPCvpCDIa6BeEaPA==',
    sha1: 'ac2758566048099c1b5626ede3ab568772f8f5f9', files: 413, node: '>=20.19.0'
  },
  '1.14.1': {
    integrity: 'sha512-IU9ggB7UYMDU47S0R59NH2ngJp+CK2X/r1B8+QU2Fm8LLBPFatQRO1Ia7B8nO3FHbTE7xRXAIs9NcuUF8Beeag==',
    sha1: 'cf4c18ecda23818ae176ae41ba5a3741b18b641d', files: 429, node: '>=20.19.0'
  },
  '1.14.2': {
    integrity: 'sha512-GgCphpZD5FHfk6IGjQPkUtz+pfeztWAz2yqODlSGqOzYHRPqfYQkSds1uY783AP0S5Kx0+HiyrISlJ5LqDcsrw==',
    sha1: 'a3eae80c3e75d048d9d5cede4f395fe5c23ca157', files: 429, node: '>=20.19.0'
  },
  '1.14.3': {
    integrity: 'sha512-ALFW1d5bSm6t27Kmcle93SDFuqUc8fLwy5ZdBfIiNffo0Yk9AEOJxw6xDqBv38eMM7l7TeOZBB/7C08luxYGfg==',
    sha1: 'bf083ea41e0d2c0dbbef00ca0e4f8ca1fdd84881', files: 431, node: '>=20.19.0'
  },
  '1.15.0': {
    integrity: 'sha512-lG/EPEiL22bB70yKJhWWSPk1UQGLnwO7Dp+hNc/jUmBwb0qxPLzHCUkXEfkny4iYDOsgnsNQmc39/g9QcvnBnA==',
    sha1: '5f516375c1a340425677cb997dc8fc74954d2076', files: 441, node: '>=20.19.0'
  },
  '1.16.0': {
    integrity: 'sha512-WQVhZoIR5PoacH/H0qh84VKMcXFbKCIKuAI96arHS3KiKYhJStlRrjUKGxLqLYKLym0j+2hAAY5MZUrPE5qXIA==',
    sha1: '580efe69fa63b5678ca9b9fc9d94de139df68915', files: 441, node: '>=22.12.0'
  },
  '1.16.1': {
    integrity: 'sha512-Qu2kdUP3oiXK6WzOA1OcEYiTlG3GmLJE37whoGjTEy4vbzuW4o3OwAwYwxSQpJnKHJ/XGySvo+icRiulBCxyzw==',
    sha1: '47a78c7e1aea583527b372b0ff3a73f2432e3358', files: 441, node: '>=22.12.0'
  },
  '1.17.0': {
    integrity: 'sha512-D9MCbh1WMuJAoSYmtbkR5csHZdhiweuX5RC6+ZxMo9I2F/wq0x2wpFvlyCdo7yV0zenEqVxqmfRmLPd5wuJC7g==',
    sha1: '7dee0ac8c0a72173b59f22bc9d70c4f7caa7d8b9', files: 449, node: '>=22.12.0'
  },
  '2.0.0': {
    integrity: 'sha512-TsGwEAWogMOhuI8npa3o8Y3popwqBIHLdbn80KGUv6rSExvlmY1kYNALMfSZG+qbliH9gffc+CWC4JPlkoFshw==',
    sha1: 'c568f95c3d5277cb374e58e60b64dc56f5e5ee57', files: 457, node: '>=22.12.0'
  },
  '2.1.0': {
    integrity: 'sha512-3mVVOU97QmRsqQQYl0Jb7XvIwWES+Jh6nMbGy1tJiQvKVVI1lD7M0PTB2gH2f/ayX4SEoVJGiLKL51Z1pkTHqw==',
    sha1: 'c0dfdf93a9d7742d358b185da3123978b7d6afcd', files: 463, node: '>=22.20.0'
  },
  '2.1.1': {
    integrity: 'sha512-GQv1xU4uLrTVJ6MfOKNIxo/BgEk+e8C/XBmjTfzd/W3LNh4v2UMAsfTdn8mjHdjDA/KjfGstwUhZedQW4hdcZQ==',
    sha1: '1629d83421eb5321e4e650868c2677f2dfe82085', files: 463, node: '>=22.20.0'
  },
  '2.2.0': {
    integrity: 'sha512-tSLMp9NhjF8zqNI53lZcaeVOFxE25pmMA7WZDsHZbK1Rds4R6nXeCm3mSxvBN1DdiDbKPBHuEkoJrBzF3PVacA==',
    sha1: 'fe80d2dafc775b2776e8b657c337a4b23ae2c7e1', files: 465, node: '>=22.20.0'
  },
  '2.3.0': {
    integrity: 'sha512-WhV/S7DBDKW0ukNjfIXV8nNpmUCK6u/1xGvpudWBgztnBNbwMsBCjuwL56InmIwhXQI9iEC8IWo9wrfrcLs6VQ==',
    sha1: '6973facd4dc2a5ee1b42c26bb51364baf0aa52b1', files: 471, node: '>=22.20.0'
  },
  '2.4.0': {
    integrity: 'sha512-FJTFweSS7fTSRQkK3wPkQk7j+QbBqHi4RX30uGQMJpJVtffaPyM/sIdTXOKwyiNAYFZVV6lOeqqWO8fQVT7eRQ==',
    sha1: '0a497459399a8ef439911aeb4248dea2f4fab7a3', files: 503, node: '>=22.20.0'
  },
  '2.4.1': {
    integrity: 'sha512-sHQEVw9/o4K4CVLONr8kt2zIAUqruOw8snOz7AS4SdaXuecGLLJgkyO0/GXC5pD6ad2SLltXkm57+Cs4gGlI+A==',
    sha1: '100eb62fbabbf3aabc82cc5ae59fb5045c84baa4', files: 511, node: '>=22.20.0'
  },
  '2.4.2': {
    integrity: 'sha512-Ys5uQAjCtEnMUw7PD3EfFNTd666hKZB3Rowby/a1/O4aZe3ACiO2rlYXH88XFn5QBRDbBebT3p5wfkejXYGRTQ==',
    sha1: '3d88c42a470f2718b02624688d5206bb5e2a1762', files: 511, node: '>=22.20.0'
  }
}[pkg.version];
assert.ok(pins, 'Only exact checksum-pinned reviewed packages are accepted');
const isV2 = pkg.version.startsWith('2.');
assert.ok(isV2 || ['1.11.0', '1.12.0', '1.13.0', '1.15.0', '1.17.0'].includes(pkg.version),
  'Intermediate releases are source custody checkpoints; executable matrices are bound to 1.11/1.12/1.13/1.15/1.17 and pinned 2.x');
assert.equal(integrity, pins.integrity);
assert.equal(createHash('sha1').update(tarball).digest('hex'), pins.sha1);
assert.equal(pkg.name, '@fission-ai/openspec');
assert.equal(pkg.engines.node, pins.node);
assert.equal(pkg.bin.openspec.replace(/^\.\//, ''), 'bin/openspec.js');
for (const name of ['preinstall', 'install', 'postinstall']) assert.equal(pkg.scripts[name], undefined);
const bin = path.join(packageRoot, pkg.bin.openspec);
const command = path.resolve(packageRoot, '../../.bin', process.platform === 'win32' ? 'openspec.cmd' : 'openspec');
assert.ok(existsSync(command), 'Expected the shim installed from the verified local tarball');
const scratch = mkdtempSync(path.join(tmpdir(), 'openspec-171-smoke-'));
const env = {
  ...process.env, OPENSPEC_TELEMETRY: '0', DO_NOT_TRACK: '1', OPENSPEC_NO_UPDATE_CHECK: '1', CI: '1', NO_COLOR: '1',
  XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_DATA_HOME: path.join(scratch, 'data'),
  XDG_STATE_HOME: path.join(scratch, 'state'), XDG_CACHE_HOME: path.join(scratch, 'cache')
};
const rows = [];
function put(root, name, text) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
function project(name) {
  const root = path.join(scratch, name);
  put(root, 'openspec/config.yaml', 'schema: spec-driven\n');
  mkdirSync(path.join(root, 'openspec/changes'), { recursive: true });
  return root;
}
function invoke(root, argv, expectedExit = 0, json = true, prefix = []) {
  const result = spawnSync(process.execPath, [...prefix, bin, ...argv, '--no-color'], {
    cwd: root, env, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024
  });
  assert.ifError(result.error);
  assert.equal(result.status, expectedExit, `${argv.join(' ')}\n${result.stdout}\n${result.stderr}`);
  let data = null;
  if (json) {
    assert.ok(result.stdout.trim(), `${argv.join(' ')} expected JSON: ${result.stderr}`);
    data = JSON.parse(result.stdout);
  }
  if (json) assert.equal(result.stderr, argv[0] === 'schema' ? 'Note: Schema commands are experimental and may change.\n' : '', `${argv.join(' ')} unexpected stderr`);
  else {
    assert.doesNotMatch(result.stderr, /\u001b\[|SyntaxError|ReferenceError|Unhandled|uncaught/i, `${argv.join(' ')} unexpected text stderr`);
    if (argv[0] === '--version') assert.equal(result.stderr, '');
  }
  rows.push({ command: argv.join(' '), exitCode: result.status, jsonKeys: data ? Object.keys(data).sort() : null, stderr: result.stderr, fixture: path.basename(root) });
  return { ...result, data };
}
function requirement(name, action = `handle ${name.toLowerCase()} requests`) {
  return `### Requirement: ${name}\nThe system SHALL ${action}.\n\n#### Scenario: ${name} request\n- **WHEN** a request arrives\n- **THEN** the system handles it\n`;
}
const purpose = 'Describe how the audit fixture handles requests and preserves stable specification behavior across compatibility checks.';
function spec(body, overview = purpose) {
  return `# Widgets Specification\n\n## Purpose\n${overview}\n\n## Requirements\n${body}`;
}
function change(root, name, delta = `## ADDED Requirements\n${requirement('Extra')}`, capability = 'widgets') {
  const base = `openspec/changes/${name}`;
  put(root, `${base}/.openspec.yaml`, 'schema: spec-driven\ncreated: 2026-09-05\n');
  put(root, `${base}/proposal.md`, `# ${name}\n\n## Why\nVerify bounded compatibility behavior with a disposable fixture.\n\n## What Changes\n- **${capability}:** Update the fixture requirement.\n\n## Impact\nDisposable audit data only.\n`);
  put(root, `${base}/design.md`, '## Context\nDisposable compatibility verification.\n\n## Decisions\nUse deterministic fixtures.\n');
  put(root, `${base}/tasks.md`, '## 1. Implementation\n- [x] 1.1 Verify fixture behavior with the exact CLI smoke command.\n');
  put(root, `${base}/specs/${capability}/spec.md`, `## Purpose\n${purpose}\n\n${delta}`);
  return base;
}
function inventory(root) {
  const files = [];
  function walk(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), name + '/');
      else files.push([name, createHash('sha256').update(readFileSync(path.join(dir, entry.name))).digest('hex')]);
    }
  }
  walk(root);
  return files;
}
async function adapter(label, operation, root, extra = {}, expected = true) {
  const result = await operation({ command, cwd: root, env, ...extra });
  assert.equal(result.ok, expected, `${label}: ${result.stdout}\n${result.stderr}`);
  rows.push({ adapter: label, exitCode: result.exitCode, ok: result.ok, stderr: result.stderr });
  return result;
}

try {
  // Bind the executable bytes to the verified archive, not only its version string.
  const extracted = path.join(scratch, 'package-snapshot');
  mkdirSync(extracted);
  const unpack = spawnSync('tar', [
    // Pass the verified bytes directly. Windows bsdtar lacks GNU --force-local.
    '-xzf', '-', '-C', extracted
  ], { input: tarball, encoding: 'utf8', timeout: 60000 });
  assert.ifError(unpack.error);
  assert.equal(unpack.status, 0, unpack.stderr);
  const packedFiles = inventory(path.join(extracted, 'package'));
  assert.equal(packedFiles.length, pins.files);
  for (const [name, hash] of packedFiles) {
    assert.equal(createHash('sha256').update(readFileSync(path.join(packageRoot, name))).digest('hex'), hash, `Installed package differs: ${name}`);
  }
  rows.push({ custody: 'installed package matches verified tarball', files: packedFiles.length });
  const root = project('adapter');
  put(root, 'openspec/specs/widgets/spec.md', spec(requirement('First') + '\n' + requirement('Middle') + '\n' + requirement('Last')));
  change(root, 'audit-change', `## MODIFIED Requirements\n${requirement('Middle', 'handle middle requests with a bounded timeout')}\n## ADDED Requirements\n${requirement('Extra')}`);
  const detection = await detectOpenSpec({ command, cwd: root, env });
  assert.equal(detection.version, pkg.version);
  assert.equal(detection.canValidate, true);
  assert.equal(detection.canArchive, true);
  rows.push({ adapter: 'detect', version: detection.version, requiresNode: detection.requiresNode });
  assert.equal(invoke(root, ['--version'], 0, false).stdout.trim(), pkg.version);
  await adapter('strict validate', (options) => validateOpenSpecChange('audit-change', options), root);
  const status = await adapter('per-change status', (options) => getOpenSpecStatus('audit-change', options), root);
  assert.ok(status.json.artifacts.length);
  await adapter('spec show', (options) => showOpenSpecItem('widgets', { ...options, type: 'spec' }), root);
  const show = await adapter('delta show', (options) => showOpenSpecItem('audit-change', { ...options, type: 'change', deltasOnly: true }), root);
  assert.equal(show.json.deltas.some((delta) => 'diff' in delta), false);
  for (const artifact of ['apply', 'archive']) {
    await adapter(`${artifact} instructions`, (options) => getOpenSpecInstructions(artifact, { ...options, change: 'audit-change' }), root);
  }
  if (isV2) {
    await smokeArchiveV2(root);
  } else {
    await smokeLegacy(root, show);
  }
  console.log(JSON.stringify({ version: pkg.version, node: process.versions.node, platform: process.platform, integrity, passed: true, rows }, null, 2));
} finally {
  // Only this mkdtemp-owned tree can be removed, even on a failed assertion.
  assert.equal(path.dirname(scratch), path.resolve(tmpdir()));
  assert.ok(path.basename(scratch).startsWith('openspec-171-smoke-'));
  rmSync(scratch, { recursive: true, force: true });
}

async function smokeArchiveV2(root) {
  await adapter('valid archive', options => archiveOpenSpecChange('audit-change', options), root);
  assert.ok(!existsSync(path.join(root, 'openspec/changes/audit-change')));
  assert.ok(readdirSync(path.join(root, 'openspec/changes/archive')).some(name => /^\d{4}-\d{2}-\d{2}-audit-change$/.test(name)));
  const applied = readFileSync(path.join(root, 'openspec/specs/widgets/spec.md'), 'utf8');
  assert.match(applied, /handle middle requests with a bounded timeout/);
  assert.match(applied, /### Requirement: Extra/);
  invoke(root, ['validate', 'widgets', '--type', 'spec', '--strict', '--json']);
  change(root, 'invalid-change', '## ADDED Requirements\n### Requirement: Incomplete\nMissing scenario.\n');
  const before = inventory(root);
  await adapter('invalid strict validation', options => validateOpenSpecChange('invalid-change', options), root, {}, false);
  await adapter('invalid archive no mutation', options => archiveOpenSpecChange('invalid-change', options), root, {}, false);
  assert.deepEqual(inventory(root), before);
}

async function smokeLegacy(root, show) {
  const diff = invoke(root, ['show', 'audit-change', '--type', 'change', '--diff', '--json']).data;
  assert.deepEqual(Object.keys(diff).sort(), Object.keys(show.json).sort());
  assert.match(diff.deltas.find((delta) => delta.operation === 'MODIFIED').diff, /\+The system SHALL handle middle requests with a bounded timeout/);
  assert.equal(diff.deltas.find((delta) => delta.operation === 'ADDED').diff, undefined);
  assert.match(invoke(root, ['show', 'audit-change', '--diff'], 0, false).stdout, /Specifications Changed/);
  change(root, 'missing-base', `## MODIFIED Requirements\n${requirement('Absent')}`, 'nested/missing');
  const missingBase = invoke(root, ['show', 'missing-base', '--diff', '--json']).data.deltas[0];
  assert.equal(missingBase.diff, undefined);
  assert.match(missingBase.warning, /No main spec/);
  // 1.12 reports the missing base as INFO; strict validation still passes.
  const missingValidation = invoke(root, ['validate', 'missing-base', '--type', 'change', '--strict', '--json']).data;
  assert.equal(missingValidation.items[0].valid, true);
  if (['1.12.0', '1.13.0', '1.15.0', '1.17.0'].includes(pkg.version)) {
    assert.ok(missingValidation.items[0].issues.some((issue) => issue.level === 'INFO'
      && issue.path === 'nested/missing/spec.md' && /Archive would refuse/.test(issue.message)));
  } else assert.deepEqual(missingValidation.items[0].issues, []);
  const beforeMissingBaseArchive = inventory(root);
  invoke(root, ['archive', 'missing-base', '--yes'], 1, false);
  assert.deepEqual(inventory(root), beforeMissingBaseArchive);
  const malformed = change(root, 'invalid-change');
  put(root, `${malformed}/tasks.md`, '## 1. Implementation\n- [x] 1.1 First task.\n- [x] 1.1 Duplicate task identifier.\n');
  const invalid = await adapter('invalid strict validation', (options) => validateOpenSpecChange('invalid-change', options), root, {}, false);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.error.code, 'non-zero-exit');
  assert.equal(invalid.json, null);
  assert.ok(JSON.parse(invalid.stdout).items[0].issues.some((issue) => issue.path === 'tasks.md'));
  // Archive validates non-strictly, so use a structural error to prove no mutation.
  put(root, `${malformed}/specs/widgets/spec.md`, '## MODIFIED Requirements\n### Requirement: Missing\nNo normative statement or scenario.\n');
  const beforeArchive = inventory(root);
  await adapter('invalid archive no mutation', (options) => archiveOpenSpecChange('invalid-change', options), root, {}, false);
  assert.deepEqual(inventory(root), beforeArchive);

  const batchRoot = project('batch');
  for (const name of ['zebra-change', 'Beta-change', 'alpha-change']) change(batchRoot, name);
  const batchArgs = ['status', '--all', '--json'];
  const batch = invoke(batchRoot, batchArgs);
  assert.equal(invoke(batchRoot, batchArgs).stdout, batch.stdout);
  assert.deepEqual(batch.data.changes.map((entry) => entry.changeName), ['alpha-change', 'Beta-change', 'zebra-change']);
  const single = invoke(batchRoot, ['status', '--change', 'alpha-change', '--json']).data;
  const { root: singleRoot, ...singleStatus } = single;
  assert.deepEqual(batch.data.root, singleRoot);
  assert.deepEqual(batch.data.changes[0], singleStatus);
  put(batchRoot, 'openspec/changes/Beta-change/.openspec.yaml', 'schema: no-such-schema\n');
  const partial = invoke(batchRoot, batchArgs, 1).data;
  assert.equal(partial.changes.length, 3);
  assert.equal(partial.changes[1].status[0].severity, 'error');
  assert.equal(partial.changes[1].status[0].code, 'change_error');
  assert.ok(partial.changes[2].artifacts.length);
  invoke(batchRoot, ['status', '--all'], 1, false);
  await adapter('broken per-change status', (options) => getOpenSpecStatus('Beta-change', options), batchRoot, {}, false);
  for (const extra of [['--change', 'alpha-change'], ['--schema', 'unknown'], ['--store', 'unknown']]) {
    const failure = invoke(batchRoot, [...batchArgs, ...extra], 1).data;
    assert.deepEqual(failure.changes, []);
    assert.equal(failure.root, null);
    assert.equal(failure.status[0].severity, 'error');
  }
  const empty = project('empty');
  assert.deepEqual(invoke(empty, batchArgs).data.changes, []);
  invoke(empty, [...batchArgs, '--schema', 'unknown'], 1);

  const purposes = project('purposes');
  const mainSpec = 'openspec/specs/widgets/spec.md';
  const validateSpec = ['validate', 'widgets', '--type', 'spec', '--json', '--no-interactive'];
  for (const placeholder of [
    'TBD - created by archiving change fixture. Update Purpose after archive.',
    'TODO: Write a meaningful description of this capability before accepting the spec.'
  ]) {
    put(purposes, mainSpec, spec(requirement('First'), placeholder));
    const warning = invoke(purposes, validateSpec).data;
    const strict = invoke(purposes, [...validateSpec, '--strict'], 1).data;
    assert.equal(warning.items[0].valid, true);
    assert.equal(strict.items[0].valid, false);
    const finding = strict.items[0].issues.find((issue) => /placeholder/i.test(issue.message));
    assert.equal(finding.level, 'WARNING');
    assert.match(finding.message, /directly/);
  }
  // An existing Purpose is not replaced by a delta's Purpose at archive.
  change(purposes, 'purpose-delta');
  invoke(purposes, ['archive', 'purpose-delta', '--yes'], 0, false);
  assert.match(readFileSync(path.join(purposes, mainSpec), 'utf8'), /TODO: Write/);
  const archivedEvidence = inventory(path.join(purposes, 'openspec/changes/archive'));
  put(purposes, mainSpec, spec(requirement('First') + '\n' + requirement('Extra')));
  invoke(purposes, [...validateSpec, '--strict']);
  assert.deepEqual(inventory(path.join(purposes, 'openspec/changes/archive')), archivedEvidence);
  for (const prose of [
    purpose + ' The retry budget is TBD pending measurements.',
    purpose + '\n```text\nTBD - created by archiving change fixture. Update Purpose after archive.\n```'
  ]) {
    put(purposes, mainSpec, spec(requirement('First'), prose));
    invoke(purposes, [...validateSpec, '--strict']);
  }

  const renameRoot = project('rename');
  put(renameRoot, mainSpec, spec(requirement('First') + '\n' + requirement('Middle') + '\n' + requirement('Last')));
  change(renameRoot, 'rename-middle', '## RENAMED Requirements\n- FROM: `### Requirement: Middle`\n- TO: `### Requirement: Renamed`\n');
  invoke(renameRoot, ['archive', 'rename-middle', '--yes'], 0, false);
  const renamed = readFileSync(path.join(renameRoot, mainSpec), 'utf8');
  assert.deepEqual([...renamed.matchAll(/^### Requirement: (.+)$/gm)].map((match) => match[1]), ['First', 'Renamed', 'Last']);
  assert.match(renamed, /#### Scenario: Middle request/);
  invoke(renameRoot, ['validate', '--all', '--strict', '--json', '--no-interactive']);

  const schemaRoot = project('schema');
  put(schemaRoot, 'openspec/config.yml', '# preserve me\nschema: spec-driven\ndefaultSchema: stale\ncontext: preserved context\n');
  rmSync(path.join(schemaRoot, 'openspec/config.yaml'));
  const initArgs = ['schema', 'init', 'audit-schema', '--default', '--artifacts', 'proposal,tasks', '--description', 'Audit schema', '--json'];
  invoke(schemaRoot, initArgs);
  const config = readFileSync(path.join(schemaRoot, 'openspec/config.yml'), 'utf8');
  assert.match(config, /^schema: audit-schema$/m);
  assert.match(config, /# preserve me/);
  assert.match(config, /context: preserved context/);
  assert.doesNotMatch(config, /defaultSchema/);
  assert.equal(existsSync(path.join(schemaRoot, 'openspec/config.yaml')), false);
  invoke(schemaRoot, ['new', 'change', 'uses-default', '--json']);
  assert.match(readFileSync(path.join(schemaRoot, 'openspec/changes/uses-default/.openspec.yaml'), 'utf8'), /schema: audit-schema/);
  put(schemaRoot, 'openspec/config.yml', 'schema: [invalid yaml\n');
  const invalidConfigBefore = inventory(schemaRoot);
  invoke(schemaRoot, [...initArgs, '--force'], 1);
  assert.deepEqual(inventory(schemaRoot), invalidConfigBefore);
  // Use upstream's exported failure seam in a disposable child process.
  // This verifies rollback after schema installation, beyond input rejection.
  put(schemaRoot, 'openspec/config.yml', config);
  const hook = path.join(scratch, 'fail-schema-install.mjs');
  const schemaModule = pathToFileURL(path.join(packageRoot, 'dist/commands/schema.js')).href;
  writeFileSync(hook, `import { schemaInitFileOperations as ops } from ${JSON.stringify(schemaModule)};\nconst rename = ops.renameSync;\nops.renameSync = (from, to) => { if (String(from).includes('.schema-init-config-')) throw new Error('injected config install failure'); return rename(from, to); };\n`);
  const rollbackBefore = inventory(schemaRoot);
  const rollback = invoke(schemaRoot, [...initArgs, '--force'], 1, true, ['--import', pathToFileURL(hook).href]);
  assert.match(rollback.stdout, /injected config install failure/);
  assert.deepEqual(inventory(schemaRoot), rollbackBefore);

  const agentsRoot = project('agents');
  put(agentsRoot, '.agents/skills/aifhub-sentinel/SKILL.md', '# User-owned AIFHub sentinel\n');
  put(agentsRoot, '.agent/skills/openspec-explore/SKILL.md', '# Customized legacy Explore skill\n');
  put(agentsRoot, '.agent/workflows/opsx-explore.md', '# Customized legacy Explore workflow\n');
  const customSkill = readFileSync(path.join(agentsRoot, '.agent/skills/openspec-explore/SKILL.md'));
  const customWorkflow = readFileSync(path.join(agentsRoot, '.agent/workflows/opsx-explore.md'));
  invoke(agentsRoot, ['init', '--tools', 'antigravity,codex', '--force', '--no-animation'], 0, false);
  assert.equal(readFileSync(path.join(agentsRoot, '.agents/skills/aifhub-sentinel/SKILL.md'), 'utf8'), '# User-owned AIFHub sentinel\n');
  assert.deepEqual(readFileSync(path.join(agentsRoot, '.agent/skills/openspec-explore/SKILL.md')), customSkill);
  assert.deepEqual(readFileSync(path.join(agentsRoot, '.agent/workflows/opsx-explore.md')), customWorkflow);
  assert.ok(existsSync(path.join(agentsRoot, '.agents/skills/openspec-explore/SKILL.md')));
  assert.ok(existsSync(path.join(agentsRoot, '.agents/workflows/opsx-explore.md')));
  const sharedSkill = readFileSync(path.join(agentsRoot, '.agents/skills/openspec-explore/SKILL.md'));
  invoke(agentsRoot, ['update', '--force'], 0, false);
  assert.deepEqual(readFileSync(path.join(agentsRoot, '.agents/skills/openspec-explore/SKILL.md')), sharedSkill);
  assert.equal(readFileSync(path.join(agentsRoot, '.agents/skills/aifhub-sentinel/SKILL.md'), 'utf8'), '# User-owned AIFHub sentinel\n');
  if (['1.12.0', '1.13.0', '1.15.0', '1.17.0'].includes(pkg.version)) {
    await smokeOpenSpec112({ project, put, change, spec, requirement, invoke, inventory, adapter, scratch });
  }
  if (pkg.version === '1.15.0') {
    await smokeOpenSpec115({ project, put, change, spec, requirement, invoke, inventory, adapter, scratch, packageRoot });
  }
  if (pkg.version === '1.17.0') {
    await smokeOpenSpec117({ project, put, change, spec, requirement, invoke, inventory, adapter, scratch, packageRoot });
  }
  if (pkg.version === '1.13.0') {
    await smokeOpenSpec113({ project, put, change, spec, requirement, invoke, inventory, adapter });
  }
}
