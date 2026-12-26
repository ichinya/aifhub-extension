// Test-controlled fake host loader for WorkspaceTrustGate acceptance tests.
// It writes the marker only when the supplied decision JSON is admitted.
import { readFile, writeFile } from 'node:fs/promises';

const decisionPath = process.argv[2];
const markerPath = process.argv[3];
if (!decisionPath || !markerPath) {
  console.error('usage: fake-host-loader.mjs <decision.json> <marker>');
  process.exitCode = 2;
} else {
  const decision = JSON.parse(await readFile(decisionPath, 'utf8'));
  if (decision.admitted === true) {
    await writeFile(markerPath, 'fake host launched marker\n', 'utf8');
  }
}
