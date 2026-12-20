/**
 * Unit tests for scripts/opencode-consumer/evidence.mjs matrix verification.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  EvidenceError,
  JSON_END,
  JSON_START,
  REQUIRED_ROW_IDS,
  REQUIRED_STEPS,
  verifyMatrix
} from './evidence.mjs';

function makeSamplePins() {
  return {
    platform: 'windows-x64',
    aiFactory: {
      version: '2.23.0',
      launcherSha256: 'a'.repeat(64),
      packageTreeSha256: 'b'.repeat(64),
      nodeModulesTreeSha256: '1'.repeat(64)
    },
    aifhub: {
      version: '1.8.3',
      revision: '4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541',
      gitArchiveTarSha256: 'c'.repeat(64)
    },
    opencode: {
      v1: { version: '1.19.6', exeSha256: 'd'.repeat(64) },
      v2: { version: '2.4.5', exeSha256: 'e'.repeat(64), releaseZipSha256: 'f'.repeat(64) }
    }
  };
}

function makeSampleResult(pins) {
  return {
    case: 'all',
    status: 'pass',
    phase: 'complete',
    completedSteps: [...REQUIRED_STEPS],
    extensionRevision: pins.aifhub.revision,
    temporaryRootRemoved: true,
    sha256: {
      v1Exe: 'd'.repeat(64),
      v2Exe: 'e'.repeat(64),
      v2ReleaseZip: 'f'.repeat(64),
      factoryLauncher: 'a'.repeat(64),
      factoryPackage: 'b'.repeat(64),
      factoryDependencies: '1'.repeat(64),
      extensionArchive: 'c'.repeat(64)
    },
    userFiles: {
      binary: { checked: 1, unchanged: true },
      configuration: { checked: 1, unchanged: true }
    },
    cases: {
      v1: { status: 'pass' },
      v2: { status: 'pass' },
      v1_generated: { status: 'pass' },
      v2_generated: { status: 'pass' },
      v2_legacy_rules: { status: 'pass' },
      v2_native_equivalent: { status: 'pass' },
      v2_agents_md: { status: 'pass' },
      v2_claude_md: { status: 'pass' },
      v2_control_none: { status: 'pass' },
      v2_perm_legacy: { status: 'pass' },
      v2_perm_native_allow_then_deny: { status: 'pass' },
      v2_perm_native_deny_then_allow: { status: 'pass' },
      v2_perm_mixed_deny_then_allow_exception: { status: 'pass' },
      v2_perm_mixed_allow_then_deny_exception: { status: 'pass' },
      v2_lsp: { status: 'pass', diagnosticViaOpenCode: 'unavailable_no_tool' },
      gates_missing_both: { status: 'pass' },
      gates_missing_verify_only: { status: 'pass' },
      gates_missing_rules_only: { status: 'pass' },
      gates_stale_verify_only: { status: 'pass' },
      gates_stale_rules_only: { status: 'pass' },
      gates_control_both_current: { status: 'pass' },
      gates_provider_no_qa_write: { status: 'pass' }
    }
  };
}

function makeSampleMatrix(pins, resultSha, overrideRow = null) {
  const mapping = {
    'P0-01-install-v1': ['cases.v1', 'supported_tested'],
    'P0-02-install-v2': ['cases.v2', 'supported_tested'],
    'P0-03-discovery-v1-generated': ['cases.v1_generated', 'supported_tested'],
    'P0-04-discovery-v2-generated': ['cases.v2_generated', 'supported_tested'],
    'P0-05-discovery-v2-legacy-rules': ['cases.v2_legacy_rules', 'supported_tested'],
    'P0-06-discovery-v2-native-equiv': ['cases.v2_native_equivalent', 'supported_tested'],
    'P0-07-session-agents-md-mcp': ['cases.v2_agents_md', 'supported_tested'],
    'P0-08-session-claude-md': ['cases.v2_claude_md', 'supported_tested'],
    'P0-09-session-control-none': ['cases.v2_control_none', 'supported_tested'],
    'P0-10-permissions-legacy': ['cases.v2_perm_legacy', 'supported_tested'],
    'P0-11-permissions-native-order': ['cases.v2_perm_native_allow_then_deny', 'supported_tested'],
    'P0-12-permissions-mixed-order': ['cases.v2_perm_mixed_deny_then_allow_exception', 'supported_tested'],
    'P0-13-lsp-v2-capability': ['cases.v2_lsp', 'unsupported'],
    'P0-14-gates-missing-evidence': ['cases.gates_missing_both', 'supported_tested'],
    'P0-15-gates-stale-evidence': ['cases.gates_stale_verify_only', 'supported_tested'],
    'P0-16-gates-control-and-isolation': ['cases.gates_control_both_current', 'supported_tested']
  };
  const rows = [];
  const tableLines = ['| ID | Surface | Status |', '| --- | --- | --- |'];
  for (const [rid, [ref, status]] of Object.entries(mapping)) {
    const row = {
      id: rid,
      surface: 'test',
      owner: 'aifhub',
      versions: '1.8.3 / 2.23.0 / 1.19.6 / 2.4.5',
      platform: pins.platform,
      revision: pins.aifhub.revision,
      expected: 'ok',
      observed: 'ok',
      status,
      evidenceRefs: [ref]
    };
    if (overrideRow && overrideRow.id === rid) {
      Object.assign(row, overrideRow);
    }
    rows.push(row);
    tableLines.push(`| \`${row.id}\` | ${row.surface} | \`${row.status}\` |`);
  }
  const payload = {
    platform: pins.platform,
    revision: pins.aifhub.revision,
    evidence: { sha256: resultSha },
    rows
  };
  return (
    '# Matrix\n\n' +
    tableLines.join('\n') +
    '\n\n' +
    JSON_START +
    '\n```json\n' +
    JSON.stringify(payload, null, 2) +
    '\n```\n' +
    JSON_END +
    '\n'
  );
}

function withBundle(pins, result, { matrixOverride = null, pinnedShaOverride = null } = {}, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aif-evidence-test-'));
  try {
    const pinsPath = path.join(root, 'pins.json');
    fs.writeFileSync(pinsPath, JSON.stringify(pins), 'utf8');
    const resDir = path.join(root, 'run-1');
    fs.mkdirSync(resDir);
    const raw = Buffer.from(`${JSON.stringify(result)}\n`, 'utf8');
    fs.writeFileSync(path.join(resDir, 'result.json'), raw);
    const sha = createHash('sha256').update(raw).digest('hex');
    const matrixPath = path.join(root, 'matrix.md');
    fs.writeFileSync(
      matrixPath,
      makeSampleMatrix(pins, pinnedShaOverride || sha, matrixOverride),
      'utf8'
    );
    fn({ matrixPath, resDir, pinsPath, sha });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('EvidenceVerifierTest', () => {
  it('accepts a valid matrix and full smoke bundle', () => {
    const pins = makeSamplePins();
    withBundle(pins, makeSampleResult(pins), {}, ({ matrixPath, resDir, pinsPath, sha }) => {
      const out = verifyMatrix(matrixPath, resDir, { pinsPath, expectedSha256: sha });
      assert.equal(out.ok, true);
      assert.equal(out.rowsVerified, REQUIRED_ROW_IDS.length);
    });
  });

  it('rejects a swapped result.json SHA-256', () => {
    const pins = makeSamplePins();
    withBundle(pins, makeSampleResult(pins), { pinnedShaOverride: '0'.repeat(64) }, ({ matrixPath, resDir, pinsPath }) => {
      assert.throws(() => verifyMatrix(matrixPath, resDir, { pinsPath }), (err) => {
        assert.ok(err instanceof EvidenceError);
        assert.match(err.message, /SHA-256 mismatch/);
        return true;
      });
    });
  });

  it('rejects a missing evidence event reference', () => {
    const pins = makeSamplePins();
    withBundle(
      pins,
      makeSampleResult(pins),
      { matrixOverride: { id: 'P0-01-install-v1', evidenceRefs: ['cases.v1.missingEvent'] } },
      ({ matrixPath, resDir, pinsPath, sha }) => {
        assert.throws(() => verifyMatrix(matrixPath, resDir, { pinsPath, expectedSha256: sha }), (err) => {
          assert.ok(err instanceof EvidenceError);
          assert.match(err.message, /missing evidence event/);
          return true;
        });
      }
    );
  });

  it('rejects supported_tested pointing at a non-pass case', () => {
    const pins = makeSamplePins();
    const res = makeSampleResult(pins);
    res.cases.v2_lsp.status = 'blocked';
    withBundle(
      pins,
      res,
      { matrixOverride: { id: 'P0-13-lsp-v2-capability', status: 'supported_tested' } },
      ({ matrixPath, resDir, pinsPath, sha }) => {
        assert.throws(() => verifyMatrix(matrixPath, resDir, { pinsPath, expectedSha256: sha }), (err) => {
          assert.ok(err instanceof EvidenceError);
          assert.match(err.message, /non-pass event/);
          return true;
        });
      }
    );
  });

  it('rejects partial runs where case is not all', () => {
    const pins = makeSamplePins();
    const res = makeSampleResult(pins);
    res.case = 'gates';
    withBundle(pins, res, {}, ({ matrixPath, resDir, pinsPath, sha }) => {
      assert.throws(() => verifyMatrix(matrixPath, resDir, { pinsPath, expectedSha256: sha }), (err) => {
        assert.ok(err instanceof EvidenceError);
        assert.match(err.message, /case must be 'all'/);
        return true;
      });
    });
  });
});
