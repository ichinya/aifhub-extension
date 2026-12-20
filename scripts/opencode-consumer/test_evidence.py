"""Unit tests for evidence.py matrix verification."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest

import evidence


def make_sample_pins():
    return {
        "platform": "windows-x64",
        "aiFactory": {
            "version": "2.23.0",
            "launcherSha256": "a" * 64,
            "packageTreeSha256": "b" * 64,
            "nodeModulesTreeSha256": "1" * 64,
        },
        "aifhub": {
            "version": "1.8.3",
            "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
            "gitArchiveTarSha256": "c" * 64,
        },
        "opencode": {
            "v1": {"version": "1.19.6", "exeSha256": "d" * 64},
            "v2": {"version": "2.4.5", "exeSha256": "e" * 64, "releaseZipSha256": "f" * 64},
        },
    }


def make_sample_result(pins):
    return {
        "case": "all",
        "status": "pass",
        "phase": "complete",
        "completedSteps": list(evidence.REQUIRED_STEPS),
        "extensionRevision": pins["aifhub"]["revision"],
        "temporaryRootRemoved": True,
        "sha256": {
            "v1Exe": "d" * 64,
            "v2Exe": "e" * 64,
            "v2ReleaseZip": "f" * 64,
            "factoryLauncher": "a" * 64,
            "factoryPackage": "b" * 64,
            "factoryDependencies": "1" * 64,
            "extensionArchive": "c" * 64,
        },
        "userFiles": {
            "binary": {"checked": 1, "unchanged": True},
            "configuration": {"checked": 1, "unchanged": True},
        },
        "cases": {
            "v1": {"status": "pass"},
            "v2": {"status": "pass"},
            "v1_generated": {"status": "pass"},
            "v2_generated": {"status": "pass"},
            "v2_legacy_rules": {"status": "pass"},
            "v2_native_equivalent": {"status": "pass"},
            "v2_agents_md": {"status": "pass"},
            "v2_claude_md": {"status": "pass"},
            "v2_control_none": {"status": "pass"},
            "v2_perm_legacy": {"status": "pass"},
            "v2_perm_native_allow_then_deny": {"status": "pass"},
            "v2_perm_native_deny_then_allow": {"status": "pass"},
            "v2_perm_mixed_deny_then_allow_exception": {"status": "pass"},
            "v2_perm_mixed_allow_then_deny_exception": {"status": "pass"},
            "v2_lsp": {"status": "pass", "diagnosticViaOpenCode": "unavailable_no_tool"},
            "gates_missing_both": {"status": "pass"},
            "gates_missing_verify_only": {"status": "pass"},
            "gates_missing_rules_only": {"status": "pass"},
            "gates_stale_verify_only": {"status": "pass"},
            "gates_stale_rules_only": {"status": "pass"},
            "gates_control_both_current": {"status": "pass"},
            "gates_provider_no_qa_write": {"status": "pass"},
        },
    }


def make_sample_matrix(pins, result_sha, override_row=None):
    mapping = {
        "P0-01-install-v1": ("cases.v1", "supported_tested"),
        "P0-02-install-v2": ("cases.v2", "supported_tested"),
        "P0-03-discovery-v1-generated": ("cases.v1_generated", "supported_tested"),
        "P0-04-discovery-v2-generated": ("cases.v2_generated", "supported_tested"),
        "P0-05-discovery-v2-legacy-rules": ("cases.v2_legacy_rules", "supported_tested"),
        "P0-06-discovery-v2-native-equiv": ("cases.v2_native_equivalent", "supported_tested"),
        "P0-07-session-agents-md-mcp": ("cases.v2_agents_md", "supported_tested"),
        "P0-08-session-claude-md": ("cases.v2_claude_md", "supported_tested"),
        "P0-09-session-control-none": ("cases.v2_control_none", "supported_tested"),
        "P0-10-permissions-legacy": ("cases.v2_perm_legacy", "supported_tested"),
        "P0-11-permissions-native-order": ("cases.v2_perm_native_allow_then_deny", "supported_tested"),
        "P0-12-permissions-mixed-order": ("cases.v2_perm_mixed_deny_then_allow_exception", "supported_tested"),
        "P0-13-lsp-v2-capability": ("cases.v2_lsp", "unsupported"),
        "P0-14-gates-missing-evidence": ("cases.gates_missing_both", "supported_tested"),
        "P0-15-gates-stale-evidence": ("cases.gates_stale_verify_only", "supported_tested"),
        "P0-16-gates-control-and-isolation": ("cases.gates_control_both_current", "supported_tested"),
    }
    rows = []
    table_lines = ["| ID | Surface | Status |", "| --- | --- | --- |"]
    for rid, (ref, status) in mapping.items():
        row = {
            "id": rid,
            "surface": "test",
            "owner": "aifhub",
            "versions": "1.8.3 / 2.23.0 / 1.19.6 / 2.4.5",
            "platform": pins["platform"],
            "revision": pins["aifhub"]["revision"],
            "expected": "ok",
            "observed": "ok",
            "status": status,
            "evidenceRefs": [ref],
        }
        if override_row and override_row["id"] == rid:
            row.update(override_row)
        rows.append(row)
        table_lines.append(f"| `{row['id']}` | {row['surface']} | `{row['status']}` |")
    payload = {
        "platform": pins["platform"],
        "revision": pins["aifhub"]["revision"],
        "evidence": {"sha256": result_sha},
        "rows": rows,
    }
    return (
        "# Matrix\n\n"
        + "\n".join(table_lines)
        + "\n\n"
        + evidence.JSON_START
        + "\n```json\n"
        + json.dumps(payload, indent=2)
        + "\n```\n"
        + evidence.JSON_END
        + "\n"
    )


class EvidenceVerifierTest(unittest.TestCase):
    def _write_bundle(self, tmp, pins, result, matrix_override=None, pinned_sha_override=None):
        root = Path(tmp)
        pins_path = root / "pins.json"
        pins_path.write_text(json.dumps(pins), encoding="utf-8")
        res_dir = root / "run-1"
        res_dir.mkdir()
        raw = (json.dumps(result) + "\n").encode("utf-8")
        (res_dir / "result.json").write_bytes(raw)
        sha = hashlib.sha256(raw).hexdigest()
        matrix_path = root / "matrix.md"
        matrix_path.write_text(
            make_sample_matrix(pins, pinned_sha_override or sha, override_row=matrix_override),
            encoding="utf-8",
        )
        return matrix_path, res_dir, pins_path, sha

    def test_valid_bundle_passes(self):
        pins = make_sample_pins()
        with tempfile.TemporaryDirectory() as tmp:
            matrix, res_dir, pins_path, sha = self._write_bundle(tmp, pins, make_sample_result(pins))
            out = evidence.verify_matrix(matrix, res_dir, pins_path=pins_path, expected_sha256=sha)
            self.assertTrue(out["ok"])
            self.assertEqual(out["rowsVerified"], len(evidence.REQUIRED_ROW_IDS))

    def test_swapped_result_sha_fails(self):
        pins = make_sample_pins()
        with tempfile.TemporaryDirectory() as tmp:
            matrix, res_dir, pins_path, _ = self._write_bundle(
                tmp, pins, make_sample_result(pins), pinned_sha_override="0" * 64
            )
            with self.assertRaisesRegex(evidence.EvidenceError, "SHA-256 mismatch"):
                evidence.verify_matrix(matrix, res_dir, pins_path=pins_path)

    def test_missing_evidence_event_fails(self):
        pins = make_sample_pins()
        with tempfile.TemporaryDirectory() as tmp:
            matrix, res_dir, pins_path, sha = self._write_bundle(
                tmp,
                pins,
                make_sample_result(pins),
                matrix_override={"id": "P0-01-install-v1", "evidenceRefs": ["cases.v1.missingEvent"]},
            )
            with self.assertRaisesRegex(evidence.EvidenceError, "missing evidence event"):
                evidence.verify_matrix(matrix, res_dir, pins_path=pins_path, expected_sha256=sha)

    def test_supported_tested_rejects_incomplete_or_blocked_case(self):
        pins = make_sample_pins()
        res = make_sample_result(pins)
        res["cases"]["v2_lsp"]["status"] = "blocked"
        with tempfile.TemporaryDirectory() as tmp:
            matrix, res_dir, pins_path, sha = self._write_bundle(
                tmp,
                pins,
                res,
                matrix_override={"id": "P0-13-lsp-v2-capability", "status": "supported_tested"},
            )
            with self.assertRaisesRegex(evidence.EvidenceError, "non-pass event"):
                evidence.verify_matrix(matrix, res_dir, pins_path=pins_path, expected_sha256=sha)

    def test_partial_run_case_not_all_fails(self):
        pins = make_sample_pins()
        res = make_sample_result(pins)
        res["case"] = "gates"
        with tempfile.TemporaryDirectory() as tmp:
            matrix, res_dir, pins_path, sha = self._write_bundle(tmp, pins, res)
            with self.assertRaisesRegex(evidence.EvidenceError, "case must be 'all'"):
                evidence.verify_matrix(matrix, res_dir, pins_path=pins_path, expected_sha256=sha)


if __name__ == "__main__":
    unittest.main()
