/**
 * Validate the versioned OpenCode consumer compatibility matrix against one full smoke result.json.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
export const DEFAULT_MATRIX = path.join(REPO, 'docs', 'opencode-consumer-compatibility.md');
export const DEFAULT_PINS = path.join(HERE, 'pins.json');
export const ALLOWED_STATUSES = new Set([
  'supported_tested',
  'documented_only',
  'unsupported',
  'not_applicable',
  'blocked'
]);
export const REQUIRED_STEPS = ['install', 'discovery', 'session', 'permissions', 'lsp', 'gates'];
export const REQUIRED_SHA_KEYS = [
  ['v1Exe', ['opencode', 'v1', 'exeSha256']],
  ['v2Exe', ['opencode', 'v2', 'exeSha256']],
  ['v2ReleaseZip', ['opencode', 'v2', 'releaseZipSha256']],
  ['factoryLauncher', ['aiFactory', 'launcherSha256']],
  ['factoryPackage', ['aiFactory', 'packageTreeSha256']],
  ['factoryDependencies', ['aiFactory', 'nodeModulesTreeSha256']],
  ['extensionArchive', ['aifhub', 'gitArchiveTarSha256']]
];
export const REQUIRED_ROW_IDS = [
  'P0-01-install-v1',
  'P0-02-install-v2',
  'P0-03-discovery-v1-generated',
  'P0-04-discovery-v2-generated',
  'P0-05-discovery-v2-legacy-rules',
  'P0-06-discovery-v2-native-equiv',
  'P0-07-session-agents-md-mcp',
  'P0-08-session-claude-md',
  'P0-09-session-control-none',
  'P0-10-permissions-legacy',
  'P0-11-permissions-native-order',
  'P0-12-permissions-mixed-order',
  'P0-13-lsp-v2-capability',
  'P0-14-gates-missing-evidence',
  'P0-15-gates-stale-evidence',
  'P0-16-gates-control-and-isolation'
];
export const JSON_START = '<!-- aifhub-consumer-matrix:json:start -->';
export const JSON_END = '<!-- aifhub-consumer-matrix:json:end -->';
const HEX64 = /^[a-f0-9]{64}$/;
const MISSING = Symbol('missing');

export class EvidenceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EvidenceError';
  }
}

function assertEvidence(condition, message) {
  if (!condition) throw new EvidenceError(message);
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function lookupPath(obj, dotted) {
  let current = obj;
  for (const part of dotted.split('.')) {
    if (current && typeof current === 'object' && !Array.isArray(current) && Object.prototype.hasOwnProperty.call(current, part)) {
      current = current[part];
    } else if (Array.isArray(current) && /^\d+$/.test(part) && Number(part) < current.length) {
      current = current[Number(part)];
    } else {
      return MISSING;
    }
  }
  return current;
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

function deepEqual(a, b) {
  return JSON.stringify(sortKeysDeep(a)) === JSON.stringify(sortKeysDeep(b));
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseMatrix(markdownText) {
  const start = markdownText.indexOf(JSON_START);
  const end = markdownText.indexOf(JSON_END);
  assertEvidence(start !== -1 && end !== -1 && end > start, 'matrix JSON markers missing or malformed');
  assertEvidence(markdownText.indexOf(JSON_START, start + JSON_START.length) === -1, 'duplicate matrix JSON start marker');
  let block = markdownText.slice(start + JSON_START.length, end).trim();
  block = block.replace(/^```json\s*/, '').replace(/\s*```$/, '');
  let matrix;
  try {
    matrix = JSON.parse(block);
  } catch (error) {
    throw new EvidenceError(`invalid matrix JSON block: ${error.message}`);
  }
  assertEvidence(matrix && typeof matrix === 'object' && !Array.isArray(matrix), 'matrix JSON root must be an object');
  return matrix;
}

export function verifyMatrix(matrixPath, resultsDir, { pinsPath = DEFAULT_PINS, expectedSha256 = null } = {}) {
  assertEvidence(fs.existsSync(matrixPath) && fs.statSync(matrixPath).isFile(), `matrix file not found: ${matrixPath}`);
  assertEvidence(fs.existsSync(pinsPath) && fs.statSync(pinsPath).isFile(), `pins file not found: ${pinsPath}`);
  assertEvidence(Boolean(resultsDir && String(resultsDir).trim() !== ''), 'missing AIF_SMOKE_RESULTS');
  const resultsPath = path.resolve(resultsDir);
  const resultFile = path.join(resultsPath, 'result.json');
  assertEvidence(fs.existsSync(resultFile) && fs.statSync(resultFile).isFile(), `result.json not found in ${resultsPath}`);

  const markdown = fs.readFileSync(matrixPath, 'utf8');
  const matrix = parseMatrix(markdown);
  const pins = JSON.parse(fs.readFileSync(pinsPath, 'utf8'));
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const actualSha = sha256File(resultFile);

  const evidenceMeta = matrix.evidence || {};
  const pinnedSha = evidenceMeta.sha256;
  assertEvidence(typeof pinnedSha === 'string' && HEX64.test(pinnedSha), 'matrix evidence.sha256 missing or invalid');
  if (expectedSha256 !== null && expectedSha256 !== undefined) {
    const exp = String(expectedSha256).trim().toLowerCase();
    assertEvidence(HEX64.test(exp), 'expected SHA-256 must be 64 lowercase hex chars');
    assertEvidence(actualSha === exp, `result.json SHA-256 mismatch against expected Verify hash (${actualSha} != ${exp})`);
  }
  assertEvidence(actualSha === pinnedSha, `result.json SHA-256 mismatch against matrix pin (${actualSha} != ${pinnedSha})`);

  assertEvidence(result.case === 'all', `result.json case must be 'all', got ${JSON.stringify(result.case)}`);
  assertEvidence(
    result.status === 'pass' && result.phase === 'complete',
    `result.json is not a completed pass (status=${JSON.stringify(result.status)}, phase=${JSON.stringify(result.phase)})`
  );
  assertEvidence(
    deepEqual(result.completedSteps, REQUIRED_STEPS),
    `result.json completedSteps mismatch: ${JSON.stringify(result.completedSteps)}`
  );
  assertEvidence(result.temporaryRootRemoved === true, 'temporaryRootRemoved must be true');
  assertEvidence(!result.userFilesChangedInEarlierStep, 'userFilesChangedInEarlierStep is set');
  const userFiles = result.userFiles;
  assertEvidence(userFiles && typeof userFiles === 'object' && !Array.isArray(userFiles) && Object.keys(userFiles).length > 0, 'userFiles summary missing');
  for (const [groupName, group] of Object.entries(userFiles)) {
    assertEvidence(group && typeof group === 'object' && group.unchanged === true, `userFiles.${groupName} not unchanged`);
  }

  const expectedRev = pins.aifhub.revision;
  assertEvidence(matrix.revision === expectedRev, 'matrix revision mismatch with pins.json');
  assertEvidence(result.extensionRevision === expectedRev, 'result.json extensionRevision mismatch with pins.json');
  assertEvidence(matrix.platform === pins.platform, 'matrix platform mismatch with pins.json');

  const shaMap = result.sha256 || {};
  for (const [resultKey, pinPath] of REQUIRED_SHA_KEYS) {
    let node = pins;
    for (const part of pinPath) node = node[part];
    assertEvidence(shaMap[resultKey] === node, `result.json sha256.${resultKey} mismatch with pins.json`);
  }

  const rows = matrix.rows;
  assertEvidence(Array.isArray(rows) && rows.length > 0, 'matrix rows must be a non-empty list');
  const seenIds = new Set();
  for (const row of rows) {
    assertEvidence(row && typeof row === 'object' && !Array.isArray(row), 'matrix row must be an object');
    const rowId = row.id;
    assertEvidence(typeof rowId === 'string' && rowId.length > 0 && !seenIds.has(rowId), `invalid or duplicate row id: ${JSON.stringify(rowId)}`);
    seenIds.add(rowId);
    for (const field of ['surface', 'owner', 'versions', 'platform', 'revision', 'expected', 'observed', 'status', 'evidenceRefs']) {
      assertEvidence(Object.prototype.hasOwnProperty.call(row, field) && row[field] !== null && row[field] !== '', `row ${rowId}: missing field ${field}`);
    }
    assertEvidence(row.revision === expectedRev, `row ${rowId}: revision mismatch`);
    assertEvidence(row.platform === pins.platform, `row ${rowId}: platform mismatch`);
    const status = row.status;
    assertEvidence(ALLOWED_STATUSES.has(status), `row ${rowId}: invalid status ${JSON.stringify(status)}`);
    const refs = row.evidenceRefs;
    assertEvidence(Array.isArray(refs), `row ${rowId}: evidenceRefs must be a list`);

    const tablePattern = new RegExp(`^\\|\\s*\`?${escapeRegExp(rowId)}\`?\\s*\\|.*\\|\\s*\`${escapeRegExp(status)}\`\\s*\\|$`, 'm');
    assertEvidence(tablePattern.test(markdown), `row ${rowId}: Markdown table entry with status \`${status}\` missing`);

    if (status === 'supported_tested') {
      assertEvidence(refs.length > 0, `row ${rowId}: supported_tested requires non-empty evidenceRefs`);
    }
    for (const ref of refs) {
      assertEvidence(typeof ref === 'string' && ref.trim().length > 0, `row ${rowId}: empty evidenceRef`);
      const val = lookupPath(result, ref);
      assertEvidence(val !== MISSING, `row ${rowId}: missing evidence event ${ref}`);
      if (status === 'supported_tested') {
        if (val && typeof val === 'object' && !Array.isArray(val) && Object.prototype.hasOwnProperty.call(val, 'status')) {
          assertEvidence(
            val.status === 'pass',
            `row ${rowId}: supported_tested cannot reference non-pass event ${ref} (status=${JSON.stringify(val.status)})`
          );
        }
        if (ref.startsWith('cases.')) {
          const caseKey = ref.split('.', 3)[1];
          const caseObj = lookupPath(result, `cases.${caseKey}`);
          assertEvidence(
            caseObj && typeof caseObj === 'object' && caseObj.status === 'pass',
            `row ${rowId}: supported_tested case ${caseKey} is not pass`
          );
        }
      }
    }

    const expectedValues = row.expectedValues || {};
    assertEvidence(expectedValues && typeof expectedValues === 'object' && !Array.isArray(expectedValues), `row ${rowId}: expectedValues must be an object`);
    for (const [dotted, expectedVal] of Object.entries(expectedValues)) {
      const actualVal = lookupPath(result, dotted);
      assertEvidence(actualVal !== MISSING, `row ${rowId}: missing expectedValues path ${dotted}`);
      assertEvidence(
        deepEqual(actualVal, expectedVal),
        `row ${rowId}: ${dotted} expected ${JSON.stringify(expectedVal)}, got ${JSON.stringify(actualVal)}`
      );
    }
  }

  const missingRequired = REQUIRED_ROW_IDS.filter((rid) => !seenIds.has(rid));
  assertEvidence(missingRequired.length === 0, `missing required P0 rows: ${missingRequired.join(', ')}`);

  return {
    ok: true,
    matrix: String(matrixPath),
    resultFile: String(resultFile),
    sha256: actualSha,
    revision: expectedRev,
    rowsVerified: rows.length,
    supportedTested: rows.filter((r) => r.status === 'supported_tested').length,
    unsupported: rows.filter((r) => r.status === 'unsupported').length
  };
}

function parseArgs(argv) {
  const opts = {
    checkMatrix: false,
    matrix: DEFAULT_MATRIX,
    pins: DEFAULT_PINS,
    expectedSha256: process.env.AIF_SMOKE_RESULT_SHA256 ?? null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check-matrix') {
      opts.checkMatrix = true;
    } else if (arg === '--matrix') {
      opts.matrix = argv[++i];
    } else if (arg.startsWith('--matrix=')) {
      opts.matrix = arg.slice('--matrix='.length);
    } else if (arg === '--pins') {
      opts.pins = argv[++i];
    } else if (arg.startsWith('--pins=')) {
      opts.pins = arg.slice('--pins='.length);
    } else if (arg === '--expected-sha256') {
      opts.expectedSha256 = argv[++i];
    } else if (arg.startsWith('--expected-sha256=')) {
      opts.expectedSha256 = arg.slice('--expected-sha256='.length);
    } else {
      throw new EvidenceError(`unexpected argument: ${arg}`);
    }
  }
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (!opts.checkMatrix) {
      process.stderr.write('usage: node scripts/opencode-consumer/evidence.mjs --check-matrix [--matrix <path>] [--pins <path>] [--expected-sha256 <hex>]\n');
      return 2;
    }
    const summary = verifyMatrix(opts.matrix, process.env.AIF_SMOKE_RESULTS, {
      pinsPath: opts.pins,
      expectedSha256: opts.expectedSha256
    });
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return 0;
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
