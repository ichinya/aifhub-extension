import { createHash } from 'node:crypto';
import { collectCanonicalChangeArtifacts } from '../openspec-execution-context.mjs';

export async function coverageSources(rootDir, changeId) {
  const { canonicalArtifacts } = await collectCanonicalChangeArtifacts(changeId, { rootDir });
  return [canonicalArtifacts.tasks, ...canonicalArtifacts.deltaSpecs].filter(Boolean).map(source => ({
    path: source.relativePath ?? source.path,
    sha256: createHash('sha256').update(source.content).digest('hex')
  }));
}
