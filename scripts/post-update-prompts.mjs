// A new process reloads the installed graph, including transitive support files.
import path from 'node:path';

const root = process.cwd();
const phase = process.argv[2];
const debug = process.env.LOG_LEVEL === 'debug';
// This dedicated child owns stderr. Imported readers otherwise emit progress
// there before the phase can sanitize a failure. Keep phase progress on stdout.
if (debug) process.env.LOG_LEVEL = 'warn';

// The updater inherits stderr. Never forward a message, stack or external path.
function report(error, fallback) {
  const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
    ? error.code : fallback;
  const relative = typeof error?.path === 'string' && path.isAbsolute(error.path)
    ? path.relative(root, error.path).split(path.sep).join('/') : '';
  const safe = !path.isAbsolute(relative) && !relative.split('/').includes('..')
    && /^[\p{L}\p{N}._@ /-]{1,512}$/u.test(relative);
  process.stderr.write((safe ? code + ' ' + relative : code) + '\n');
}

async function updatePrompts() {
  const { validateInstalledPromptAssets, recordPromptBaseline } = await import('./prompt-assets.mjs');
  const { rebaseCompositions } = await import('./instruction-composition.mjs');
  if (phase === 'validate') return validateInstalledPromptAssets(root);
  if (phase !== 'baseline') throw new Error('unknown-prompt-phase');
  await recordPromptBaseline(root);
  // Rebasing remains advisory. Previously pinned indexes stay readable.
  try {
    const rebased = await rebaseCompositions(root);
    for (const entry of rebased) {
      process.stdout.write(`AIFHub: rebased instruction composition baseline for ${entry.change_id} (index ${entry.status === 'unavailable' ? `unavailable: ${entry.degradation}` : entry.index_digest}).\n`);
    }
  } catch (error) {
    report(error, 'PROMPT_REBASE_FAILED');
  }
}

const operation = phase === 'validate' || phase === 'baseline' ? phase : 'unknown';
try {
  if (debug) console.log('[FIX:R8] start', operation);
  await updatePrompts();
  if (debug) console.log('[FIX:R8] complete', operation);
} catch (error) {
  if (debug) console.log('[FIX:R8] failed', operation);
  report(error, 'PROMPT_PHASE_FAILED');
  process.exitCode = 1;
}
