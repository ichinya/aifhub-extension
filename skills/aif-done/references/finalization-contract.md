# Finalization Contract

Read `skills/shared/TOOLS.md` from the AIFHub extension root before choosing artifact paths or lifecycle instructions.

Reference for the `aif-done` skill and `aifhub-done-finalizer` agents.

## OpenSpec-native mode

### Entry Conditions

- The effective mode from `skills/shared/TOOLS.md` is OpenSpec (for example, `aifhub.tools.openspec: true`).
- Exactly one active change or explicit `<change-id>` is selected.
- Effective OpenSpec policy is resolved through `scripts/openspec-policy.mjs`.
- QA evidence exists under `.ai-factory/qa/<change-id>/`.
- Verification evidence clearly records final PASS or PASS-with-notes for this change.
- The latest final fenced `aif-gate-result` block in `verify.md` is valid JSON with `"gate": "verify"` and `status` of `pass` or `warn`.
- `.ai-factory/qa/<change-id>/coverage.json` exists, is current, and has coverage status `pass` or policy-accepted `warn`.
- Generated OpenSpec rules satisfy `requireGeneratedRulesForDone`.
- Durable rules gate evidence, normally `.ai-factory/qa/<change-id>/rules.md`, satisfies `requireRulesPassForDone`.
- Warning-only rules, coverage, and OpenSpec status evidence is accepted only when the matching `allowWarnOnDone` flag is true.
- OpenSpec-native `/aif-done` refuses unverified changes.
- Missing, invalid, or failed verify gate results refuse finalization and require `/aif-verify` or `/aif-fix`.
- Missing, invalid, stale, or failed coverage refuses finalization and requires `/aif-verify`.
- Missing, invalid, stale, failed, or disallowed warning rules gate evidence refuses finalization when policy requires rules pass.
- `Code verification: PENDING` is ambiguous and must refuse finalization.
- Dirty workspace state is empty, or explicit dirty-state recording is enabled through `ai-factory aifhub-done-finalizer --change <change-id> --record-dirty-state --json`.

### Canonical Context

Read:

```text
openspec/specs/**
openspec/changes/<change-id>/proposal.md
openspec/changes/<change-id>/design.md
openspec/changes/<change-id>/tasks.md
openspec/changes/<change-id>/specs/**/spec.md
.ai-factory/rules/generated/openspec-merged-<change-id>.md
.ai-factory/rules/generated/openspec-change-<change-id>.md
.ai-factory/rules/generated/openspec-base.md
.ai-factory/state/<change-id>/
.ai-factory/qa/<change-id>/
.ai-factory/qa/<change-id>/coverage.json
.ai-factory/qa/<change-id>/rules.md
```

### Archive Policy

The installed executable route is `ai-factory aifhub-done-finalizer --change <change-id> --json`. It resolves the extension-local `scripts/openspec-done-finalizer.mjs` implementation module and must not require a consumer-root copy or an internal installed-path command. Archive lifecycle mutation inside the extension must happen through `archiveOpenSpecChange(changeId, options)` from `scripts/openspec-runner.mjs` and never through custom folder movement or direct `openspec/specs` edits.

Omitting `--change` delegates to the active-change resolver: exactly one resolvable active change may be selected, while missing or ambiguous scope exits with code `2` before finalization. Automation must always pass an explicit `--change <change-id>`.

Normal installed finalization:

```bash
ai-factory aifhub-done-finalizer --change <change-id> --json
```

Docs/tooling-only archival uses `--skip-specs`:

```bash
ai-factory aifhub-done-finalizer --change <change-id> --skip-specs --json
```

The extension-local implementation maps those commands to `openspec archive <change-id> --yes` or `openspec archive <change-id> --yes --skip-specs --no-color`. `--skip-specs` still writes final QA evidence and final summaries. Missing or unsupported OpenSpec CLI fails when archive is required. `/aif-verify` does not archive. Public finalization rejects `--force`, `--no-validate`, `--skip-archive`, `--dry-run`, `--summary-only`, and unknown options before calling the finalizer API.

Dirty workspace state is blocking by default. Inspect with `git status --short`; commit or stash unrelated changes, or rerun `ai-factory aifhub-done-finalizer --change <change-id> --record-dirty-state --json` to record dirty state in final QA evidence before archive. For docs/tooling-only changes, combine the public flags as `ai-factory aifhub-done-finalizer --change <change-id> --skip-specs --record-dirty-state --json`.

OpenSpec-native mode does not use legacy `.ai-factory/specs` archive.

### Roadmap Lifecycle Co-Ownership

- After successful OpenSpec archive, `/aif-done` co-owns only the marker-delimited `OpenSpec Change Lifecycle` block in the configured project-relative roadmap; `/aif-roadmap` remains the owner of the full roadmap audit and reconciliation.
- The finalizer uses the canonical pre-archive `## Roadmap Linkage` fields and a project-relative final evidence path to insert or update one local `finalized` row. Explicit `none` linkage produces the local outcome `skipped` without changing the roadmap.
- A readiness, verification, artifact-contract, dirty-tree, or archive failure must not update the roadmap or create a `finalized` row.
- Normal output reports the local roadmap lifecycle outcome `updated`, `skipped`, or `handoff` separately from external GitHub issue, pull request, and milestone state.
- Local finalization must not claim that a GitHub issue is closed or a pull request is merged.
- If a post-archive roadmap update cannot be completed safely, preserve the successful archive and final evidence, return `handoff` with the exact `/aif-roadmap check` guidance, and must not roll back the successful archive or fabricate a `finalized` row.

### Final Evidence

Write:

```text
.ai-factory/qa/<change-id>/done.md
.ai-factory/qa/<change-id>/openspec-archive.json
.ai-factory/qa/<change-id>/raw/openspec-archive.stdout
.ai-factory/qa/<change-id>/raw/openspec-archive.stderr
.ai-factory/state/<change-id>/final-summary.md
```

Do not write runtime-only files into `openspec/changes/<change-id>/`.

### Output

Report selected `change-id`, effective policy summary, verification status, coverage matrix status, rules gate status, dirty working tree state, QA evidence path, `.ai-factory/qa/<change-id>/` final evidence path, `.ai-factory/state/<change-id>/` final summary path, canonical artifacts inspected, post-archive generated rules state, archive result, bounded OpenSpec command/source, `--skip-specs` state, commit draft, PR draft, compact evolution proposals, and next steps including `/aif-commit` and any exact `/aif-evolve` owner handoff for separately requested or policy-required evolution.

Command exit codes are `0` for successful or policy-accepted warning finalization, `1` for a resolved blocking failure, and `2` for invalid arguments, unresolved or ambiguous scope, or an unexpected command failure.

After successful finalization:

1. Report the automatic generated-rules refresh. Preserve archive success if refresh fails and recommend `/aif-mode sync --all` only for that failure.
2. Recommend `/aif-commit` as the next AI Factory command.
3. Present compact evolution proposals when durable learning evidence exists; do not start optional learning. Separately requested or policy-required evolution follows its owner workflow or an exact handoff.
4. Do not create commits automatically.
5. Do not create PRs automatically.
6. `/aif-done` does not replace `/aif-commit`.

## Legacy AI Factory-only mode

### Marker-first legacy ultra contract

Legacy mode must classify the normalized project-relative entrypoint before classic companion discovery or any write. A valid marker-bearing AI Factory 2.18 ultra plan is one atomic upstream bundle rooted at `<entrypoint>/index.md`; it is not a folder-only classic plan and must not be migrated or paired with `<plan-id>.md`.

For `ultra-valid`, `/aif-verify <entrypoint>` is the only receipt writer. After upstream verification produces exactly one final valid `aif-gate-result`, it writes:

```text
.ai-factory/state/legacy-ultra-verification/<entrypoint-digest>.json
```

The receipt schema is:

```json
{
  "schemaVersion": 1,
  "entrypoint": ".ai-factory/plans/<plan-id>/index.md",
  "entrypointDigest": "<lowercase SHA256>",
  "bundleDigest": "<lowercase SHA256>",
  "sourceRevision": { "kind": "git-head", "value": "<HEAD>" },
  "worktreeDigest": "<lowercase SHA256>",
  "verifiedAt": "<ISO-8601 timestamp>",
  "sourceCommand": "/aif-verify .ai-factory/plans/<plan-id>/index.md",
  "gateOutcome": { "gate": "verify", "status": "pass", "blockers": [], "affected_files": [], "suggested_next": null }
}
```

`sourceRevision.kind` is `git-head` in a Git workspace and `manual-build-id` only for a non-Git workspace with an explicit bounded build id. The stored `gateOutcome` is the exact structured final upstream gate and may record `pass`, `warn`, or `fail`; only exact `pass` is finalization-ready.

#### Binding algorithm

- Normalize a directory or `index.md` input to one safe project-relative `<bundle>/index.md`. `entrypointDigest` is SHA256 of that normalized UTF-8 string without an added newline.
- Build the bundle manifest from `index.md` plus its direct validated `phase-*.md` files, sorted by normalized project-relative path. Each JSONL row is `[path,type,sha]`; files hash current bytes, symlinks hash their link target, and the manifest ends with one newline. `bundleDigest` is SHA256 of the full manifest bytes.
- In Git, obtain candidates only with `git ls-files --cached --others --exclude-standard -z`, resolve the revision with `git rev-parse --verify HEAD`, normalize and sort paths, and hash the same JSONL row format. A deleted tracked path remains a row `[path,"missing",null]`.
- Exclude `.git/**`, `.ai-factory/state/**`, `.ai-factory/qa/**`, `.ai-factory/rules/generated/**`, and the ultra bundle itself from the worktree manifest. This prevents the receipt and derived evidence from invalidating themselves while binding all tracked and non-ignored untracked code/content outside the bundle.
- In a non-Git workspace, deterministically enumerate non-excluded files and bind them to the caller-supplied `manual-build-id`.
- `worktreeDigest` is SHA256 of the sorted worktree JSONL manifest bytes. Do not use mtimes, directory iteration order, conversational state, or recency.

#### `/aif-done` decision

`/aif-done` calls `evaluateLegacyUltraVerificationReceipt()` and recomputes every binding. A missing/invalid receipt, wrong entrypoint, stale bundle, wrong `HEAD` or manual build id, stale worktree, non-`pass` gate, or any binding failure returns exactly `/aif-verify <entrypoint>`. A current exact PASS receipt returns exactly `/aif-archive <entrypoint>`.

This branch is read-only: `/aif-done` returns the handoff but does not execute it and does not write the bundle, a classic companion, OpenSpec artifacts, `status.yaml`, QA evidence, final summaries, specs archives/indexes, or receipts. `ultra-invalid` and `collision` fail closed without classic fallback.

### Classic entry conditions

- `status.yaml` exists in the active plan folder.
- `verification.verdict` is `pass` or `pass-with-notes`.
- No uncommitted changes outside plan scope (user must confirm if present).

### Classic archival structure

```text
.ai-factory/specs/<plan-id>/
  |- plan.md          # companion plan file archived from .ai-factory/plans/<plan-id>.md
  |- spec.md          # implementation summary (if applicable)
  |- task.md          # completed task checklist
  |- verify.md        # verification findings
  `- ...              # other plan-folder artifacts (excluding status.yaml execution metadata)
```

If the archive directory already exists from an earlier `/aif-done` run or legacy `/aif-verify` auto-archive behavior, treat finalization as a refresh pass and update the archived artifacts instead of failing.

## Specs Index Format

`.ai-factory/specs/index.yaml`:

```yaml
specs:
  - id: <plan-id>
    title: "<plan title>"
    archived_at: <ISO timestamp>
    verification: pass|pass-with-notes
    source_branch: <branch name or null>
```

## Commit Message Format

Conventional commit based on plan scope:

```text
<type>(<scope>): <summary>

<body — what was implemented, referencing plan artifacts>
```

- `type` inferred from plan title/context (feat, fix, refactor, docs, chore).
- `scope` from plan-id or plan title.
- `body` summarizes key implementation points from the plan.

## PR Summary Format

```markdown
## Summary
- <bullet points from plan scope>

## Plan Reference
- Plan: `<plan-id>`
- Verification: <verdict>

## Test Plan
- [ ] <suggested verification steps based on plan scope>
```

## Governance and Evolution Follow-ups

### Required governance follow-ups

Apply only when the verified plan contains evidence:

| Evidence | Finalization Action |
|----------|--------------------|
| Roadmap milestone referenced and completed | Update roadmap through the roadmap owner or return an exact `/aif-roadmap` handoff |
| New architecture pattern or module introduced | Update architecture through the architecture owner or return an exact `/aif-architecture` handoff |
| New coding rules or conventions established | Update the project rules owner path or return an exact rules handoff |

Never invent governance changes without plan evidence. If the current runtime cannot safely perform the owning update, return the exact next command/instruction instead of silently skipping it.

### Optional learning

After successful OpenSpec-native or classic legacy finalization, present compact evolution proposals backed by existing durable learning evidence in the normal response. Optional evolution never blocks verified finalization. Never run `/aif-evolve` as part of finalization. No learning evidence means no artificial learning backlog or required evolution step.

Do not dispatch an evolution intake worker for optional learning. Compact evolution proposals are output only: do not call aifhub-evolution propose or apply, write skill-context or rules, or update patch cursors. This restriction concerns optional learning; required evidence-backed governance updates retain their existing owner-safe paths, exact handoffs, and gate evidence.

An integrated-finalization request alone does not authorize evolution. Explicit user-requested evolution or an applicable mandatory project policy requires a separately authorized evolution owner workflow when supported, or an exact owner handoff when execution is unavailable. The parent may continue that separate workflow after finalization. Preserve upstream approval semantics and exact proposal_digest binding for evolution writes.

Each compact proposal includes the proposed improvement, evidence reference, owner/target, and exact next command when needed. Use `/aif-evolve @.ai-factory/qa/<change-id>` for existing post-archive OpenSpec evidence or `/aif-evolve <plan-id>` for classic legacy evidence, replacing placeholders with the exact selected scope; never guess a scope.

Do not append proposals to the exact marked legacy ultra handoff. That read-only receipt branch keeps its existing exact-output contract.

OpenSpec-native `/aif-done` prepares commit and PR drafts only. It does not create commits, does not create PRs, and does not replace `/aif-commit`.

## Status Update on Finalization

```yaml
status: done
verification:
  verdict: <preserved from verify>
finalization:
  archived_at: <ISO timestamp>
  archive_path: .ai-factory/specs/<plan-id>/
  commit_message_draft: |
    <draft>
  pr_summary_draft: |
    <draft>
  governance_updates:
    roadmap: <updated|handoff|skip>
    rules: <updated|handoff|skip>
    architecture: <updated|handoff|skip>
  evolve_action: <proposed|handoff|skip>
```

For classic legacy status only: `proposed` means compact proposals were presented; `handoff` means an exact evolution owner handoff was returned; `skip` means no evolution follow-up was needed. Historical `ran` and `suggested` values remain readable: `ran` records separately authorized execution that actually succeeded, and `suggested` records historical proposals or a handoff. Do not rewrite history as a new execution. This field does not authorize evolution and is not part of the OpenSpec finalizer JSON contract.

## Error Handling

| Condition | Behavior |
|-----------|----------|
| No active plan found | Stop with guidance to select a plan |
| Verification not run / verdict missing | Stop, suggest `/aif-verify` |
| Verification failed (`fail`) | Stop, suggest `/aif-fix` then `/aif-verify` |
| Coverage missing, stale, invalid, or failed | Stop, suggest `/aif-verify` |
| Generated rules missing or stale when required | Stop, suggest `/aif-mode sync --change <change-id>` |
| The only blocking check is `rules_gate` due to missing, stale or invalid required evidence after verification | If available, run the scoped read-only audit, persist its result and repeat readiness in the same invocation. Continue only on policy-accepted evidence and successful readiness. |
| Audit or writer unavailable, failing result, disallowed warning or another blocker | Stop and report the readiness command and reason exactly. Never force archive. |
| Workspace dirty outside plan scope | Stop, ask user to confirm |
| Archive already exists | Refresh archive/spec/index outputs; do not fail |
| `gh` not available | Output manual PR instructions instead of failing |
| Specs directory missing | Create `.ai-factory/specs/` and `index.yaml` |
## Ownership Boundary

| Artifact | Owner | This Skill |
|----------|-------|------------|
| `openspec/changes/<change-id>/` | OpenSpec-native workflow | Reads before archive; OpenSpec CLI owns lifecycle mutation |
| `.ai-factory/qa/<change-id>/` | `/aif-verify` and **aif-done** | Reads verification and coverage evidence; writes `done-readiness.json`, `done.md`, `openspec-archive.json`, and raw archive output |
| `.ai-factory/state/<change-id>/` | OpenSpec-native runtime and **aif-done** | Reads traces; writes `final-summary.md` |
| `.ai-factory/state/legacy-ultra-verification/<entrypoint-digest>.json` | `/aif-verify` | **aif-done** reads and revalidates only; never writes |
| `.ai-factory/plans/<ultra-id>/index.md` and direct `phase-*.md` | upstream AI Factory ultra workflow | **aif-done** reads only for binding; returns `/aif-archive <entrypoint>` only for a current exact PASS receipt |
| `.ai-factory/specs/<plan-id>/` | **aif-done** legacy mode only | Creates or refreshes on legacy finalization |
| `.ai-factory/specs/index.yaml` | **aif-done** | Updates |
| `.ai-factory/plans/<plan-id>/status.yaml` | **aif-done** | Updates `status: done` |
| Commit/PR drafts | **aif-done** | Outputs to user |
| `.ai-factory/ROADMAP.md` | roadmap owner; **aif-done** for the managed lifecycle block | Co-owns only the marker-delimited `OpenSpec Change Lifecycle` block after successful OpenSpec archive; otherwise hand off |
| `.ai-factory/RULES.md` | project rules owner | Update only for durable plan-backed rules; otherwise hand off |
| `.ai-factory/ARCHITECTURE.md` | architecture owner | Update only with plan-backed evidence; otherwise hand off |

## Rules

- Never finalize a plan that has not passed verification.
- In OpenSpec-native mode, never finalize an unverified change.
- In OpenSpec-native mode, never finalize a change with missing, stale, invalid, or failed `coverage.json`.
- In OpenSpec-native mode, never treat generated rules as a substitute for durable `rules` gate evidence.
- In OpenSpec-native mode, obey `allowWarnOnDone` before accepting warning-only rules, coverage, or OpenSpec status evidence.
- In OpenSpec-native mode, archive only through `archiveOpenSpecChange`; never use custom OpenSpec archive logic.
- In installed OpenSpec-native projects, execute finalization only through `ai-factory aifhub-done-finalizer`; treat `scripts/openspec-done-finalizer.mjs`, `scripts/openspec-done-readiness.mjs`, and `scripts/openspec-runner.mjs` as extension-local implementation modules, not project-root commands.
- Reject `--force`, `--no-validate`, `--skip-archive`, `--dry-run`, `--summary-only`, and unknown finalizer options.
- In OpenSpec-native mode, never silently archive through legacy `.ai-factory/specs`.
- In legacy mode, classify marker-first. Never treat a marked ultra bundle as a classic companion plan or migrate it automatically.
- For a marked legacy ultra bundle, recompute receipt bindings on every `/aif-done` run and return only `/aif-verify <entrypoint>` or `/aif-archive <entrypoint>`; do not execute either command or write any artifact.
- Never invent governance changes without evidence from the verified plan.
- Never run `/aif-evolve` as part of finalization; evolution executes separately under its own authority, upstream approval semantics, and exact proposal_digest binding.
- When governance updates belong to another owner, use the owning path or return an exact handoff instead of silently skipping the change.
- Keep `/aif-done` roadmap writes confined to the marker-delimited `OpenSpec Change Lifecycle` block after successful OpenSpec archive; never infer external GitHub closure from local finalization.
- Never auto-create a PR — always present drafts for user approval.
- Never create commits from `/aif-done`; hand commit creation to `/aif-commit` or the user's normal git workflow.
- If `gh` is unavailable, provide manual instructions instead of failing.
- Keep direct archival writes bounded to the plan status, specs directory, and specs index.
- Do not reintroduce `/aif-done` as the canonical upstream workflow step, and do not present `/aif-done` as replacing `/aif-commit`.

## Example Requests

- "Finalize this plan."
- "Archive the verified plan."
- "Prepare commit and PR summary."
- "/aif-done"
