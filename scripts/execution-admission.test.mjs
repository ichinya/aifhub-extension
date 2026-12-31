import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fakeRepository, helperWithGit } from './fixtures/snapshot-test.mjs';
import { decode } from './execution-records.mjs';
import * as sourceApi from './execution-task-source.mjs';

async function project(t, mutate = async () => {}) {
  const p = await fakeRepository(t, ['data/a.txt', 'openspec/changes/work/proposal.md', 'openspec/changes/work/tasks.md']);
  await fs.mkdir(path.join(p.root, '.ai-factory')); await fs.writeFile(path.join(p.root, '.ai-factory/config.yaml'), 'aifhub:\n  tools:\n    openspec: true\n');
  await fs.writeFile(path.join(p.root, 'openspec/changes/work/tasks.md'), '- [ ] 1.1 Task\n');
  const api = await helperWithGit('workflow-state-store.mjs', p.git), key = `admission-test-${randomUUID()}`;
  let hit = false, resolutions = 0;
  globalThis[key] = { ...api, storeFor: async root => {
    const store = await api.storeFor(root), read = store.readLeaf;
    store.readLeaf = async name => { const leaf = await read(name); if (name === 'data/a.txt' && !hit) { hit = true; await mutate(p); } return leaf; };
    return store;
  } };
  globalThis[key+'-source'] = { ...sourceApi, resolveExecutionSource: async (...args) => { resolutions++; return sourceApi.resolveExecutionSource(...args); } };
  const execute = await helperWithGit('execution-state.mjs', null, false, source => source
    .replace(/import\('[^']+\/workflow-state-store\.mjs'\)/, `Promise.resolve(globalThis[${JSON.stringify(key)}])`)
    .replace(/import\('[^']+\/execution-task-source\.mjs'\)/, `Promise.resolve(globalThis[${JSON.stringify(key+'-source')}])`));
  t.after(() => { delete globalThis[key]; delete globalThis[key+'-source']; });
  const input = { change_id: 'work', run_id: 'run-1', task_id: '1.1', owner: 'parent', worker: 'worker', role: 'implement', scope: ['data/a.txt'] };
  const call = (options = {}) => execute.executionCommand('start', input, { rootDir: p.root, ...options });
  return { ...p, input, call, execute, resolutions: () => resolutions, hit: () => hit };
}
test('normal start acquires source twice and publishes validated admission', async t => {
  const p = await project(t); const result = await p.call();
  assert.equal(result.version, 1); assert.equal(p.resolutions(), 2); assert.equal(p.hit(), true);
});
for (const variant of ['proposal', 'tasks', 'config', 'new-context', 'final-source-failure']) test(`snapshot interval ${variant} drift leaves no run/source/ledger/journal`, async t => {
  const p = await project(t, async fixture => {
    if (variant === 'proposal') await fs.appendFile(path.join(fixture.root, 'openspec/changes/work/proposal.md'), '\nChanged policy\n');
    if (variant === 'tasks') await fs.writeFile(path.join(fixture.root, 'openspec/changes/work/tasks.md'), '- [x] 1.1 Task\n');
    if (variant === 'config') await fs.appendFile(path.join(fixture.root, '.ai-factory/config.yaml'), '\npaths:\n  description: policy/new.md\n');
    if (variant === 'new-context') { await fs.mkdir(path.join(fixture.root, 'openspec/specs'), { recursive: true }); await fs.writeFile(path.join(fixture.root, 'openspec/specs/new.md'), 'New context\n'); }
    if (variant === 'final-source-failure') await fs.unlink(path.join(fixture.root, 'openspec/changes/work/tasks.md'));
  });
  await assert.rejects(p.call(), e => ['stale-admission', 'missing-tasks'].includes(e.code));
  assert.equal(p.hit(), true); assert.equal(p.resolutions(), 2);
  const files = await fs.readdir(path.join(p.root, '.ai-factory/state'), { recursive: true, withFileTypes: true });
  assert.equal(files.filter(e => e.isFile()).length, 0);
});
test('beforeLock source race still fails final comparison before publication', async t => {
  const p = await project(t);
  await assert.rejects(p.call({ beforeLock: () => fs.appendFile(path.join(p.root, 'openspec/changes/work/tasks.md'), '- [ ] 1.2 Added task\n') }), { code: 'stale-admission' });
  assert.equal(p.resolutions(), 2);
});
test('prepared admission recovery skips the fresh admission source path', async t => {
  const p = await project(t);
  await assert.rejects(p.call({ failpoint: point => { if (point === 'after-journal') throw new Error('interrupted'); } }), /interrupted/);
  const before = p.resolutions(); await fs.writeFile(path.join(p.root, '.ai-factory/config.yaml'), 'invalid: [yaml');
  assert.equal((await p.call()).version, 1); assert.equal(p.resolutions(), before);
});

test('R11 audit journal capacity includes interrupts and refuses an overflow before any save', async t => {
  const p = await project(t);
  await p.call();
  const folder = '.ai-factory/state/work/execution', dir = folder + '/transactions';
  const [name] = await fs.readdir(path.join(p.root, dir));
  const tx = decode(await fs.readFile(path.join(p.root, dir, name), 'utf8'));
  const records = tx.writes.map(w => [w.path, decode(w.after)]);
  // Reuse a validated start image to exercise the catalogue boundary without
  // creating thousands of on-disk runs or relying on directory timing.
  const journals = new Map();
  function fill(size) {
    for (let i = journals.size; i < size; i++) {
      const id = i.toString(16).padStart(64, '0');
      journals.set(dir + '/' + id + '.json', { ...tx, id });
    }
  }
  const key = 'audit-directory-' + randomUUID();
  globalThis[key] = async relative => {
    if (relative === '.ai-factory/state') return ['work', 'other'].map(name => ({ name, isDirectory: () => true }));
    assert.ok(relative.endsWith('/transactions'));
    return relative === dir ? [...journals.keys()].map(file => ({ name: path.basename(file), isFile: () => true })) : [];
  };
  t.after(() => { delete globalThis[key]; });
  const api = await helperWithGit('execution-transactions.mjs', null, false, source =>
    source.replace("import { lstat, readdir } from 'node:fs/promises';", 'const readdir = globalThis[' + JSON.stringify(key) + '];'));
  let writes = 0;
  const store = {
    target: async file => file, load: async file => journals.get(file),
    textFile: async file => tx.writes.find(w => w.path === file).before,
    write: async () => { writes++; }, save: async (file, value) => { writes++; journals.set(file, value); }
  };
  const publish = id => api.publish(store, folder, id, tx.action, p.input, records, tx.response);
  fill(1000);
  await publish(tx.id);
  assert.equal(journals.size, 1001);
  assert.deepEqual(await api.pendingTransactions(store), []);
  fill(2001);
  const before = writes;
  await assert.rejects(publish('f'.repeat(64)), { code: 'execution-catalogue-full' });
  assert.equal(writes, before);
  assert.equal((await publish(tx.id)).replay, true);
  journals.set(dir + '/' + tx.id + '.json', { ...tx, state: 'prepared' });
  assert.equal((await api.pendingTransactions(store)).length, 1);
  assert.equal((await publish(tx.id)).recovered, true);
  assert.equal(journals.size, 2001);
  assert.deepEqual(await api.pendingTransactions(store), []);
});

for (const action of ['start', 'batch-start']) test('R12 audit concurrent recovery returns the applied ' + action + ' receipt', async t => {
  const p = await project(t);
  const { task_id, scope, ...common } = p.input;
  const evidence = '.ai-factory/evidence/preflight.md';
  await fs.mkdir(path.dirname(path.join(p.root, evidence)), { recursive: true });
  await fs.writeFile(path.join(p.root, evidence), 'Independent files');
  if (action === 'batch-start') {
    await fs.appendFile(path.join(p.root, 'openspec/changes/work/tasks.md'), '- [ ] 1.2 Second task\n');
    await fs.writeFile(path.join(p.root, 'data/b.txt'), 'second\n');
  }
  const input = action === 'start' ? p.input : { ...common, preflight_paths: [evidence],
    manifest: [{ task_id, files: scope }, { task_id: '1.2', files: ['data/b.txt'] }].map(item => ({
      ...item, expected_change: 'Mechanical item', check: 'fixture', dependencies: [] })) };
  const call = (options = {}) => p.execute.executionCommand(action, input, { rootDir: p.root, ...options });
  await assert.rejects(call({ failpoint: point => { if (point === 'after-journal') throw new Error('interrupted'); } }), /interrupted/);
  let first;
  const second = await call({ beforeLock: async () => { first = await call(); } });
  const { recovered, ...receipt } = first;
  assert.equal(recovered, true);
  assert.deepEqual(second, { ...receipt, replay: true });
});

test('R12 audit a vanished prepared start fails with a typed conflict and creates no run', async t => {
  const p = await project(t);
  await assert.rejects(p.call({ failpoint: point => { if (point === 'after-journal') throw new Error('interrupted'); } }), /interrupted/);
  const dir = path.join(p.root, '.ai-factory/state/work/execution');
  const [name] = await fs.readdir(path.join(dir, 'transactions'));
  await assert.rejects(p.call({ beforeLock: () => fs.unlink(path.join(dir, 'transactions', name)) }), { code: 'transaction-conflict' });
  await assert.rejects(fs.stat(path.join(dir, 'runs/run-1.json')), { code: 'ENOENT' });
});
