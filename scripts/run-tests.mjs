// Expand scripts/*.test.mjs in-process: cmd.exe (npm on Windows) does not expand
// shell globs, and node:test glob arguments require Node >= 21; CI runs 18.x and 20.19.x.
// TEMP is canonicalized (fs.realpath.native resolves 8.3 short names and drive casing)
// because realpath-versus-lexical custody guards reject fixtures rooted at the raw
// runner temp path. Files that temporarily mutate shared repo helpers run serially
// before the parallel wave: concurrent readers hashing the same file would observe
// the mutation window.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const canonicalTemp = await realpath(os.tmpdir()).catch(() => null);
if (canonicalTemp) { process.env.TEMP = canonicalTemp; process.env.TMP = canonicalTemp; process.env.TMPDIR = canonicalTemp; }

const directory = fileURLToPath(new URL('./', import.meta.url));
const serial = ['superpowers-skill-eval.test.mjs'];
if (process.platform === 'win32') {
  // Keep the AI Tester fixture's CLI subprocesses out of the parallel Windows test wave.
  serial.push('context-dedup-ai-tester-summary.test.mjs');
}
const names = readdirSync(directory).filter(name => name.endsWith('.test.mjs')).sort();
let status = 0;
for (const name of names.filter(name => serial.includes(name)))
  status |= spawnSync(process.execPath, ['--test', path.join(directory, name).replaceAll(path.sep, '/')], { stdio: 'inherit', windowsHide: true }).status ?? 1;
const files = names.filter(name => !serial.includes(name))
  .map(name => path.join(directory, name).replaceAll(path.sep, '/'));
// These suites start their own Git and Node processes. Using every CPU for
// simultaneous files on Windows can exhaust individual subprocess deadlines.
const capWindowsWave = process.platform === 'win32' && (os.availableParallelism?.() ?? os.cpus().length) > 5;
const concurrency = '--test-concurrency=4';
const testArgs = ['--test'];
let batchSize = files.length;
if (capWindowsWave) {
  if (spawnSync(process.execPath, [concurrency, '--version'], { windowsHide: true }).status === 0) {
    testArgs.push(concurrency);
  } else {
    // Older Node 18 builds can enforce the same ceiling through file batches.
    batchSize = 4;
  }
}
for (let start = 0; start < files.length; start += batchSize) {
  status |= spawnSync(process.execPath, [...testArgs, ...files.slice(start, start + batchSize)], { stdio: 'inherit', windowsHide: true }).status ?? 1;
}
process.exitCode = status;
