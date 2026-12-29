[Previous Page](openspec-validation.md) | [Back to Documentation](README.md) | [Next Page](legacy-plan-migration.md)

# OpenSpec Coverage Matrix

`scripts/openspec-coverage-matrix.mjs` builds a deterministic coverage artifact for OpenSpec-native verification:

```text
OpenSpec requirement -> task -> implementation evidence -> tests -> rules gate
```

The matrix is runtime QA evidence. It is written to `.ai-factory/qa/<change-id>/coverage.json` and never into `openspec/changes/<change-id>/`.

## Usage

Build and write coverage for one change:

```bash
ai-factory aifhub-coverage --change <change-id> --write --json
```

Policy can be selected explicitly:

```bash
ai-factory aifhub-coverage --change <change-id> --policy strict --write --json
ai-factory aifhub-coverage --change <change-id> --policy normal --write --json
```

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Coverage status is `pass` or `warn` |
| `1` | Coverage status is `fail` |
| `2` | Invalid arguments or unresolved change |

## JSON Contract

The output shape is stable:

```json
{
  "schema_version": 1,
  "change_id": "add-oauth-login",
  "status": "pass",
  "blocking": false,
  "policy": {
    "mode": "strict",
    "missing_requirement": "fail"
  },
  "requirements": [
    {
      "id": "auth.login-success",
      "source": "openspec/changes/add-oauth-login/specs/auth/spec.md",
      "status": "covered",
      "tasks": ["1.1", "1.2"],
      "implementation_evidence": [
        "src/auth/login.ts",
        "src/auth/session.ts"
      ],
      "test_evidence": [
        "tests/auth/login.test.ts"
      ],
      "rules_gate": "pass"
    }
  ],
  "summary": {
    "covered": 1,
    "partial": 0,
    "missing": 0,
    "not_applicable": 0
  },
  "sources": [
    {
      "path": "openspec/changes/add-oauth-login/specs/auth/spec.md",
      "sha256": "..."
    }
  ],
  "stale": false
}
```

Requirement `status` is one of `covered`, `partial`, `missing`, or `not-applicable`. Top-level `status` is `pass`, `warn`, or `fail`.

## Policy

The default policy follows `workflow.verify_mode` from `.ai-factory/config.yaml`; missing config falls back to `normal`.

| Condition | Strict | Normal |
|---|---|---|
| Missing requirement coverage | `fail` | `warn` |
| Partial requirement coverage | `warn` | `warn` |
| Rules gate failure | `fail` | `fail` |
| Stale coverage artifact | finalization failure | finalization failure |

`/aif-verify` writes `coverage.json` and includes the coverage summary in `verify.md`. Missing requirement coverage makes the final verify gate `fail` in strict mode and `warn` in normal mode.

`/aif-mode doctor --change <change-id>` reads the latest coverage artifact and reports missing, stale, failed, warning, or passing coverage diagnostics.

`/aif-done` requires current coverage according to effective OpenSpec policy. By default `requireSpecCoverageForDone: true` and `allowWarnOnDone.coverage: false`, so done refuses missing, invalid, stale, failed, and warning-only coverage. Set `allowWarnOnDone.coverage: true` only when warning coverage is acceptable for finalization.

## Evidence Sources

Give each task an ID and keep its requirement name, implementation path and applicable test path on the checkbox line in `tasks.md`. The matcher uses keywords and paths on that line. Indented notes may supply additional evidence but do not associate it with the task. Changing only the checkbox state does not create links. Review actual behavior separately, especially when multiple requirements share a task.

The matrix uses:

- OpenSpec delta requirements from `openspec/changes/<change-id>/specs/**/spec.md`
- task checklist entries from `openspec/changes/<change-id>/tasks.md`
- implementation and fix traces under `.ai-factory/state/<change-id>/`
- generated rules state from `.ai-factory/rules/generated/`
- optional existing verification evidence under `.ai-factory/qa/<change-id>/verify.md`

Implementation evidence is extracted from explicit path references in those sources. It includes source files, active prompt source assets, and root-level or nested tooling/config files such as `composer.json`, `testo.php`, `.github/workflows/tests.yml`, `*.toml`, and `*.xml` when they are directly referenced. Test paths are recorded as `test_evidence`; docs paths, canonical OpenSpec artifacts, and `.ai-factory` runtime/QA artifacts are not counted as implementation evidence.

Coverage includes a `rules_gate` field, but finalization policy still treats durable rules gate evidence separately. A passing generated-rules state or coverage-inferred rules status does not replace `.ai-factory/qa/<change-id>/rules.md` when `requireRulesPassForDone` is true.

Each material source gets a SHA-256 fingerprint. If any fingerprint changes, the matrix is stale and `/aif-done` requires rerunning `/aif-verify <change-id>`.

## See Also

- [Usage](usage.md)
- [OpenSpec Artifact Validation](openspec-validation.md)
- [OpenSpec Compatibility](openspec-compatibility.md)
- [Active Change Resolver](active-change-resolver.md)
