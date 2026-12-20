"""Validate the versioned OpenCode consumer compatibility matrix against one full smoke result.json."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys


REPO = Path(__file__).resolve().parents[2]
DEFAULT_MATRIX = REPO / "docs" / "opencode-consumer-compatibility.md"
DEFAULT_PINS = Path(__file__).resolve().with_name("pins.json")
ALLOWED_STATUSES = frozenset({"supported_tested", "documented_only", "unsupported", "not_applicable", "blocked"})
REQUIRED_STEPS = ["install", "discovery", "session", "permissions", "lsp", "gates"]
REQUIRED_SHA_KEYS = (
    ("v1Exe", ("opencode", "v1", "exeSha256")),
    ("v2Exe", ("opencode", "v2", "exeSha256")),
    ("v2ReleaseZip", ("opencode", "v2", "releaseZipSha256")),
    ("factoryLauncher", ("aiFactory", "launcherSha256")),
    ("factoryPackage", ("aiFactory", "packageTreeSha256")),
    ("factoryDependencies", ("aiFactory", "nodeModulesTreeSha256")),
    ("extensionArchive", ("aifhub", "gitArchiveTarSha256")),
)
REQUIRED_ROW_IDS = (
    "P0-01-install-v1",
    "P0-02-install-v2",
    "P0-03-discovery-v1-generated",
    "P0-04-discovery-v2-generated",
    "P0-05-discovery-v2-legacy-rules",
    "P0-06-discovery-v2-native-equiv",
    "P0-07-session-agents-md-mcp",
    "P0-08-session-claude-md",
    "P0-09-session-control-none",
    "P0-10-permissions-legacy",
    "P0-11-permissions-native-order",
    "P0-12-permissions-mixed-order",
    "P0-13-lsp-v2-capability",
    "P0-14-gates-missing-evidence",
    "P0-15-gates-stale-evidence",
    "P0-16-gates-control-and-isolation",
)
JSON_START = "<!-- aifhub-consumer-matrix:json:start -->"
JSON_END = "<!-- aifhub-consumer-matrix:json:end -->"
HEX64 = re.compile(r"^[a-f0-9]{64}$")
_MISSING = object()


class EvidenceError(RuntimeError):
    """Controlled matrix or evidence validation failure."""


def require(condition, message):
    if not condition:
        raise EvidenceError(message)


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def lookup_path(obj, dotted):
    current = obj
    for part in dotted.split("."):
        if isinstance(current, dict) and part in current:
            current = current[part]
        elif isinstance(current, list) and part.isdigit() and int(part) < len(current):
            current = current[int(part)]
        else:
            return _MISSING
    return current


def parse_matrix(markdown_text):
    start = markdown_text.find(JSON_START)
    end = markdown_text.find(JSON_END)
    require(start != -1 and end != -1 and end > start, "matrix JSON markers missing or malformed")
    require(markdown_text.find(JSON_START, start + len(JSON_START)) == -1, "duplicate matrix JSON start marker")
    block = markdown_text[start + len(JSON_START):end].strip()
    block = re.sub(r"^```json\s*", "", block)
    block = re.sub(r"\s*```$", "", block)
    try:
        matrix = json.loads(block)
    except ValueError as error:
        raise EvidenceError(f"invalid matrix JSON block: {error}") from error
    require(isinstance(matrix, dict), "matrix JSON root must be an object")
    return matrix


def verify_matrix(matrix_path, results_dir, pins_path=DEFAULT_PINS, expected_sha256=None):
    require(matrix_path.is_file(), f"matrix file not found: {matrix_path}")
    require(pins_path.is_file(), f"pins file not found: {pins_path}")
    require(results_dir is not None and str(results_dir).strip() != "", "missing AIF_SMOKE_RESULTS")
    results_path = Path(results_dir).resolve()
    result_file = results_path / "result.json"
    require(result_file.is_file(), f"result.json not found in {results_path}")

    markdown = matrix_path.read_text(encoding="utf-8")
    matrix = parse_matrix(markdown)
    pins = json.loads(pins_path.read_text(encoding="utf-8"))
    result = json.loads(result_file.read_text(encoding="utf-8"))
    actual_sha = sha256_file(result_file)

    evidence_meta = matrix.get("evidence") or {}
    pinned_sha = evidence_meta.get("sha256")
    require(isinstance(pinned_sha, str) and HEX64.match(pinned_sha), "matrix evidence.sha256 missing or invalid")
    if expected_sha256 is not None:
        exp = expected_sha256.strip().lower()
        require(HEX64.match(exp), "expected SHA-256 must be 64 lowercase hex chars")
        require(actual_sha == exp, f"result.json SHA-256 mismatch against expected Verify hash ({actual_sha} != {exp})")
    require(actual_sha == pinned_sha, f"result.json SHA-256 mismatch against matrix pin ({actual_sha} != {pinned_sha})")

    require(result.get("case") == "all", f"result.json case must be 'all', got {result.get('case')!r}")
    require(result.get("status") == "pass" and result.get("phase") == "complete",
            f"result.json is not a completed pass (status={result.get('status')!r}, phase={result.get('phase')!r})")
    require(result.get("completedSteps") == REQUIRED_STEPS,
            f"result.json completedSteps mismatch: {result.get('completedSteps')!r}")
    require(result.get("temporaryRootRemoved") is True, "temporaryRootRemoved must be true")
    require(not result.get("userFilesChangedInEarlierStep"), "userFilesChangedInEarlierStep is set")
    user_files = result.get("userFiles")
    require(isinstance(user_files, dict) and bool(user_files), "userFiles summary missing")
    for group_name, group in user_files.items():
        require(isinstance(group, dict) and group.get("unchanged") is True, f"userFiles.{group_name} not unchanged")

    expected_rev = pins["aifhub"]["revision"]
    require(matrix.get("revision") == expected_rev, "matrix revision mismatch with pins.json")
    require(result.get("extensionRevision") == expected_rev, "result.json extensionRevision mismatch with pins.json")
    require(matrix.get("platform") == pins["platform"], "matrix platform mismatch with pins.json")

    sha_map = result.get("sha256") or {}
    for result_key, pin_path in REQUIRED_SHA_KEYS:
        node = pins
        for part in pin_path:
            node = node[part]
        require(sha_map.get(result_key) == node, f"result.json sha256.{result_key} mismatch with pins.json")

    rows = matrix.get("rows")
    require(isinstance(rows, list) and len(rows) > 0, "matrix rows must be a non-empty list")
    seen_ids = set()
    for row in rows:
        require(isinstance(row, dict), "matrix row must be an object")
        row_id = row.get("id")
        require(isinstance(row_id, str) and row_id and row_id not in seen_ids, f"invalid or duplicate row id: {row_id!r}")
        seen_ids.add(row_id)
        for field in ("surface", "owner", "versions", "platform", "revision", "expected", "observed", "status", "evidenceRefs"):
            require(field in row and row[field] not in (None, ""), f"row {row_id}: missing field {field}")
        require(row["revision"] == expected_rev, f"row {row_id}: revision mismatch")
        require(row["platform"] == pins["platform"], f"row {row_id}: platform mismatch")
        status = row["status"]
        require(status in ALLOWED_STATUSES, f"row {row_id}: invalid status {status!r}")
        refs = row["evidenceRefs"]
        require(isinstance(refs, list), f"row {row_id}: evidenceRefs must be a list")

        # Cross-check Markdown table includes exact row ID and status token.
        table_pattern = re.compile(rf"^\|\s*`?{re.escape(row_id)}`?\s*\|.*\|\s*`{re.escape(status)}`\s*\|$", re.MULTILINE)
        require(table_pattern.search(markdown) is not None,
                f"row {row_id}: Markdown table entry with status `{status}` missing")

        if status == "supported_tested":
            require(len(refs) > 0, f"row {row_id}: supported_tested requires non-empty evidenceRefs")
        for ref in refs:
            require(isinstance(ref, str) and ref.strip(), f"row {row_id}: empty evidenceRef")
            val = lookup_path(result, ref)
            require(val is not _MISSING, f"row {row_id}: missing evidence event {ref}")
            if status == "supported_tested":
                if isinstance(val, dict) and "status" in val:
                    require(val["status"] == "pass",
                            f"row {row_id}: supported_tested cannot reference non-pass event {ref} (status={val['status']!r})")
                if ref.startswith("cases."):
                    case_key = ref.split(".", 2)[1]
                    case_obj = lookup_path(result, f"cases.{case_key}")
                    require(isinstance(case_obj, dict) and case_obj.get("status") == "pass",
                            f"row {row_id}: supported_tested case {case_key} is not pass")

        expected_values = row.get("expectedValues") or {}
        require(isinstance(expected_values, dict), f"row {row_id}: expectedValues must be an object")
        for dotted, expected_val in expected_values.items():
            actual_val = lookup_path(result, dotted)
            require(actual_val is not _MISSING, f"row {row_id}: missing expectedValues path {dotted}")
            require(actual_val == expected_val,
                    f"row {row_id}: {dotted} expected {expected_val!r}, got {actual_val!r}")

    missing_required = [rid for rid in REQUIRED_ROW_IDS if rid not in seen_ids]
    require(not missing_required, f"missing required P0 rows: {', '.join(missing_required)}")

    return {
        "ok": True,
        "matrix": str(matrix_path),
        "resultFile": str(result_file),
        "sha256": actual_sha,
        "revision": expected_rev,
        "rowsVerified": len(rows),
        "supportedTested": sum(1 for r in rows if r["status"] == "supported_tested"),
        "unsupported": sum(1 for r in rows if r["status"] == "unsupported"),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check-matrix", action="store_true", help="Validate matrix against AIF_SMOKE_RESULTS/result.json")
    parser.add_argument("--matrix", default=str(DEFAULT_MATRIX), help="Path to compatibility matrix Markdown")
    parser.add_argument("--pins", default=str(DEFAULT_PINS), help="Path to pins.json")
    parser.add_argument("--expected-sha256", default=os.environ.get("AIF_SMOKE_RESULT_SHA256"),
                        help="Expected SHA-256 of result.json supplied by Verify")
    args = parser.parse_args(argv)
    if not args.check_matrix:
        parser.error("specify --check-matrix")
    try:
        summary = verify_matrix(
            Path(args.matrix),
            os.environ.get("AIF_SMOKE_RESULTS"),
            pins_path=Path(args.pins),
            expected_sha256=args.expected_sha256,
        )
    except (EvidenceError, OSError, ValueError, KeyError) as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return 1
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
