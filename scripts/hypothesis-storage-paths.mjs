import path from 'node:path';
import { readProviderFile, safeProviderPath } from './provider-files.mjs';
import { parseToolConfig } from './tool-config.mjs';

export function overlaps(a, b) {
  const normalize = value => path.posix.normalize(value.replaceAll('\\', '/')).replace(/\/+$/, '').toLowerCase();
  const x = normalize(a), y = normalize(b);
  return x === y || x.startsWith(y + '/') || y.startsWith(x + '/');
}

// Only the writer's confined per-change directory can be projected out of QA.
export async function hypothesisStoragePaths(root, id) {
  const bytes = await readProviderFile(root, '.ai-factory/config.yaml');
  const config = bytes && new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!config || parseToolConfig(config).mode !== 'openspec') return null;
  const { parseSimpleYaml } = await import('./aif-artifact-sync.mjs');
  const paths = parseSimpleYaml(config).paths ?? {};
  const state = paths.state ?? '.ai-factory/state', researchPath = paths.research ?? '.ai-factory/RESEARCH.md';
  await safeProviderPath(root, state);
  if (['.git', 'openspec', '.ai-factory/config.yaml', paths.qa ?? '.ai-factory/qa', paths.rules ?? '.ai-factory/rules',
    '.ai-factory/plans', '.ai-factory/specs', '.ai-factory/qa', paths.plans, paths.specs, paths.generated_rules, researchPath]
    .some(dir => dir && overlaps(dir, state))) throw new Error('unsafe_state_path');
  return { researchPath, state, dir: state + '/' + id + '/hypothesis-links' };
}
