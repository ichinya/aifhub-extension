// AI Factory exposes Commander registration, but no manifest post-update hook.
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInstalledScript } from './run-installed-script.mjs';
import { HELPER_MODULES, helperBaseline, helperBytes, sha256 } from '../scripts/execution-provenance.mjs';
import { preservePromptAssets, finishPromptPreservation } from '../scripts/prompt-assets.mjs';

const registered = new WeakSet();
const EXTENSION_NAME = 'aifhub-extension';

export function registerPostUpdateInit(program, moduleUrl, options = {}) {
  if (registered.has(program)) return;
  registered.add(program);
  const processLike = options.processLike ?? process;
  const run = options.runInstalledScript ?? runInstalledScript;
  const pending = new WeakMap();

  program.hook('preAction', async (_root, action) => {
    pending.delete(action);
    if (!updatesAifhub(program, action)) return;
    const rootDir = processLike.cwd();
    const before = await refreshStamp(rootDir, moduleUrl);
    if (before !== null || await installedProject(rootDir, moduleUrl)) {
      try {
        const promptPreservation = await preservePromptAssets(rootDir);
        const preservation = await preserveHelper(rootDir);
        pending.set(action, { rootDir, before, preservation, promptPreservation });
        // Commander skips postAction when the update action itself throws; the exit
        // fallback is the last chance to hand off preserved copies for review.
        processLike.once?.('exit', () => {
          if (!pending.get(action)) return;
          processLike.stderr.write('AIFHub: update failed after helper preservation; preserved copies and diff-manifest.json remain under .ai-factory/state/extension-updates. Review them before retrying.\n');
          if (promptPreservation) processLike.stderr.write(`AIFHub: prompt assets preserved at ${promptPreservation.manifestPath}; review before retrying.\n`);
        });
      } catch {
        processLike.exitCode = 1;
        throw new Error('AIFHub: helper or prompt-asset preservation failed; update stopped before replacement. Review .ai-factory/state/extension-updates and extension-prompt-updates and retry.');
      }
    }
  });
  program.hook('postAction', async (_root, action) => {
    const state = pending.get(action);
    pending.delete(action);
    if (!state) return;
    // Finalize the handoff even if the updater/initializer failed or skipped its refresh.
    try {
      await finishPreservation(state, processLike);
      await finishPromptPreservation(state.rootDir, state.promptPreservation);
      if (state.promptPreservation) processLike.stderr.write(`AIFHub: preserved modified/unknown prompt assets: ${state.promptPreservation.manifestPath}. Compare preserve/ with incoming files and migrate local edits explicitly.\n`);
    } catch {
      if (Number(processLike.exitCode ?? 0) === 0) processLike.exitCode = 1;
      processLike.stderr.write('AIFHub: helper or prompt diff finalization failed; preserved copies remain under .ai-factory/state/extension-updates and extension-prompt-updates. Review them before retrying.\n');
    }
    const strictHandoff = (state.preservation || state.promptPreservation) && processLike.env?.AIFHUB_UPDATE_STRICT === '1';
    if (Number(processLike.exitCode ?? 0) !== 0) return;
    let hasPrompts = false;
    let legacyPrompts = false;
    async function runPromptPhase(phase) {
      if (processLike.cwd() !== state.rootDir || !await installedProject(state.rootDir, moduleUrl)) throw new Error('invalid-update-root');
      const script = path.resolve(state.rootDir, '.ai-factory', 'extensions', EXTENSION_NAME, 'scripts', 'post-update-prompts.mjs');
      const info = await lstat(script).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!info) {
        if (phase === 'validate') legacyPrompts = await hasInlinePromptHook(path.dirname(path.dirname(script)));
        if (!legacyPrompts) throw new Error('missing-prompt-runner');
        return runLegacyPromptPhase(path.dirname(script), phase, processLike);
      }
      if (!info.isFile() || info.nlink !== 1 || path.resolve(await realpath(script)) !== script) throw new Error('unsafe-prompt-runner');
      const code = await run('../scripts/post-update-prompts.mjs', [phase], moduleUrl, { processLike });
      if (code !== 0) throw new Error('prompt-phase-failed');
    }
    try {
      const file = path.join(state.rootDir, '.ai-factory/extensions', EXTENSION_NAME, 'extension.json');
      const info = await lstat(file).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (info && (!info.isFile() || info.nlink !== 1 || path.resolve(await realpath(file)) !== file)) throw new Error('unsafe-installed-manifest');
      const manifest = info ? JSON.parse(await readFile(file, 'utf8')) : null;
      // Older helper-only installations do not publish prompts.
      hasPrompts = Boolean(manifest?.injections?.length || manifest?.skills?.length || manifest?.agentFiles?.length);
      if (hasPrompts) await runPromptPhase('validate');
    } catch {
      processLike.exitCode = 1;
      processLike.stderr.write('AIFHub: installed prompt marker/reference validation failed; update is incomplete. Preserved local edits remain under .ai-factory/state/extension-prompt-updates. Repair extension delivery and retry.\n');
      return;
    }
    const after = await refreshStamp(state.rootDir, moduleUrl);
    if (after === state.before) {
      if (strictHandoff) processLike.exitCode = 1;
      return; // The installed initializer was not refreshed.
    }
    try {
      if (after === null || processLike.cwd() !== state.rootDir) throw new Error('initialization_unavailable');
      // Upstream update already refreshed base and re-applied injections;
      // record the independent baseline only after successful initialization.
      processLike.stdout.write('\nAIFHub: initializing the project after extension update.\n');
      // Resolve at execution time: the updater has replaced the installed scripts.
      const code = await run('../scripts/aif-mode.mjs', ['init', '--json'], moduleUrl, { processLike });
      if (code !== 0) {
        processLike.exitCode = code;
        throw new Error('initialization_failed');
      }
      if (hasPrompts) await runPromptPhase('baseline');
    } catch {
      if (Number(processLike.exitCode ?? 0) === 0) processLike.exitCode = 1;
      processLike.stderr.write('AIFHub: post-update initialization failed. Resolve the setup error and retry ai-factory aifhub-mode init --json.\n');
    }
    if (strictHandoff && Number(processLike.exitCode ?? 0) === 0) processLike.exitCode = 1;
  });
}

// The pre-runner release and the first runner release share a version. Only
// accept the older hook's explicit inline contract, never a broken new runner.
async function hasInlinePromptHook(extension) {
  const file = path.join(extension, 'commands/post-update-init.mjs');
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || await realpath(file) !== file) return false;
  const source = await readFile(file, 'utf8');
  return !source.includes('post-update-prompts.mjs')
    && source.includes('await validateInstalledPromptAssets(state.rootDir)')
    && source.includes('await recordPromptBaseline(state.rootDir)');
}

// Use a fresh module graph for each phase, just like the modern runner.
// The program is constant. No project path or manifest data is executable text.
async function runLegacyPromptPhase(scripts, phase, processLike) {
  for (const name of ['prompt-assets.mjs', 'instruction-composition.mjs']) {
    const file = path.join(scripts, name);
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || await realpath(file) !== file) throw new Error('unsafe-legacy-prompts');
  }
  if (processLike.env?.LOG_LEVEL === 'debug') processLike.stdout.write('[FIX:R6] legacy prompts ' + phase + '\n');
  const program = `
    import { validateInstalledPromptAssets, recordPromptBaseline } from './prompt-assets.mjs';
    import { rebaseCompositions } from './instruction-composition.mjs';
    const [root, phase] = process.argv.slice(1);
    if (phase === 'validate') await validateInstalledPromptAssets(root);
    else {
      await recordPromptBaseline(root);
      try { await rebaseCompositions(root); } catch { console.log('PROMPT_REBASE_FAILED'); }
    }`;
  const { stdout } = await promisify(execFile)(processLike.execPath,
    ['--input-type=module', '--eval', program, '--', processLike.cwd(), phase],
    { cwd: scripts, env: processLike.env, windowsHide: true });
  if (stdout.includes('PROMPT_REBASE_FAILED')) processLike.stderr.write('PROMPT_REBASE_FAILED\n');
}

async function ensureDirectory(rootDir, relative) {
  let current = await realpath(rootDir);
  for (const segment of relative.split('/')) {
    current = path.join(current, segment);
    await mkdir(current).catch(e => { if (e.code !== 'EEXIST') throw e; });
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('unsafe-preserve-directory');
  }
  return current;
}

async function preserveHelper(rootDir) {
  const installed = path.join(rootDir, '.ai-factory/extensions', EXTENSION_NAME);
  const baseline = await helperBaseline(installed), changed = [];
  for (const relative of HELPER_MODULES) {
    const filename = path.join(installed, relative);
    const bytes = await helperBytes(installed, relative).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (bytes === null) continue; // There is no installed byte stream to preserve.
    if (path.resolve(await realpath(filename)) !== path.resolve(filename)) throw new Error('unsafe-installed-helper');
    const hash = sha256(bytes);
    if (!baseline.expected || baseline.expected[relative] !== hash) changed.push({ path: relative, bytes, hash });
  }
  if (!changed.length) return null;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
  const relative = `.ai-factory/state/extension-updates/${timestamp}`;
  const directory = await ensureDirectory(rootDir, `${relative}/preserve/scripts`);
  for (const file of changed) await writeFile(path.join(directory, path.basename(file.path)), file.bytes, { flag: 'wx' });
  const manifest = {
    schema: 'aifhub.extension_update_diff.v1', declared_version: baseline.version, baseline: baseline.source,
    files: changed.map(file => ({ path: file.path, installed_sha256: file.hash, incoming_sha256: null, disposition: 'preserved-review-required' })),
  };
  const manifestPath = `${relative}/diff-manifest.json`;
  await writeFile(path.join(rootDir, manifestPath), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return { manifestPath, manifest };
}

async function finishPreservation(state, processLike) {
  const preserved = state.preservation;
  if (!preserved) return;
  const installed = path.join(state.rootDir, '.ai-factory/extensions', EXTENSION_NAME);
  for (const file of preserved.manifest.files) {
    file.incoming_sha256 = await helperBytes(installed, file.path).then(sha256).catch(() => null);
    file.disposition = file.incoming_sha256 === null ? 'preserved-incoming-unavailable' : 'preserved-review-required';
  }
  const filename = path.join(state.rootDir, preserved.manifestPath);
  if (path.resolve(await realpath(filename)) !== path.resolve(filename) || (await lstat(filename)).nlink !== 1) throw new Error('unsafe-diff-manifest');
  await writeFile(filename, JSON.stringify(preserved.manifest, null, 2) + '\n');
  processLike.stderr.write(`AIFHub: preserved modified/unknown installed helper files: ${preserved.manifest.files.map(f => f.path).join(', ')}.\n` +
    `Review ${preserved.manifestPath} and compare preserve/ with the incoming files; migrate the local patch explicitly. Run ai-factory aifhub-execution diagnostics --json with {} on stdin.\n`);
}

function updatesAifhub(program, action) {
  if (action.name() !== 'update') return false;
  if (action.parent === program) return true;
  if (action.parent?.name() !== 'extension' || action.parent.parent !== program) return false;
  const target = (action.processedArgs ?? action.args ?? [])[0];
  return target === undefined || target === EXTENSION_NAME;
}

async function refreshStamp(rootDir, moduleUrl) {
  try {
    const installedRoot = path.resolve(rootDir, '.ai-factory', 'extensions', EXTENSION_NAME);
    if (!await installedProject(rootDir, moduleUrl)) return null;
    const scriptPath = path.join(installedRoot, 'scripts', 'aif-mode.mjs');
    if (path.resolve(await realpath(scriptPath)) !== scriptPath) return null;
    const script = await lstat(scriptPath, { bigint: true });
    if (!script.isFile() || script.isSymbolicLink() || script.nlink !== 1n) return null;
    return [script.dev, script.ino, script.size, script.mtimeNs, script.ctimeNs].join(':');
  } catch {
    return null;
  }
}

async function installedProject(rootDir, moduleUrl) {
  try {
    const installedRoot = path.resolve(rootDir, '.ai-factory', 'extensions', EXTENSION_NAME);
    if (path.resolve(fileURLToPath(new URL('../', moduleUrl))) !== installedRoot) return false;
    const config = JSON.parse(await readFile(path.join(rootDir, '.ai-factory.json'), 'utf8'));
    return Boolean(config.extensions?.some(entry => entry.name === EXTENSION_NAME));
  } catch { return false; }
}
