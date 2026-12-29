# AIFHub Extension

AIFHub Extension adds an OpenSpec-native artifact protocol to the AI Factory CLI user experience.

The v1 workflow keeps AI Factory commands as the user-facing path and uses OpenSpec artifacts as the canonical source of truth for specs and changes:

```text
AI Factory UX + OpenSpec artifact protocol
```

## What This Extension Does

- Keeps `/aif-analyze`, `/aif-plan`, `/aif-explore`, `/aif-improve`, `/aif-implement`, `/aif-rules-check`, `/aif-review`, `/aif-security-checklist`, `/aif-verify`, `/aif-fix`, `/aif-done`, `/aif-commit`, `/aif-evolve`, and `/aif-mode` as the public command vocabulary.
- Sharpens `/aif-explore` requests through dependency-aware decision rounds: project facts stay assistant-owned and read-only, user-owned decisions are asked by prerequisite frontier with recommendations, and an empty blocked or cyclic frontier never counts as completion. An explicit authorized read-only request that settles all five brief dimensions is the confirmed brief: present the derived brief once as a non-blocking notice and continue without a second confirmation. Reuse valid confirmation only for the exact scope; material scope/risk/tradeoff changes reopen only affected decisions. Every other request still waits for explicit user confirmation unless already covered by valid exact confirmation. Non-interactive runs require exact parent-forwarded confirmation or a parent-forwarded user-supplied settled read-only brief; assignments and assumptions never create approval. This grants no new implementation, credential, environment-inspection, outside-project, optional-provider, publication, or persistence authority.
- Adds optional read-only research delegation and comparison of materially different interfaces to explore/plan/improve. The coordinating parent reconciles source-bound findings; small tasks stay direct and existing confirmation/artifact rules remain in force. See [mattpocock adaptation](docs/mattpocock-adaptation.md) for the implemented scope.
- Supports bounded parallel implementation in host-managed Git worktrees through the existing execution helper: exact worker baselines, serial file integration, combined checks, durable recovery and closure before task progress. See [isolated execution](docs/isolated-execution.md) for host prerequisites and limits.
- Adds an optional WorkspaceTrustGate for native agent/IDE configuration inventory and external approval before execution, delivery, reload, or isolated worker startup. The gate is read-only, honest about unavailable enforcement, redacts secrets and leaves unopted workflows unchanged. See [workspace trust](docs/workspace-trust-gate.md).
- Strengthens task design, difficult-bug reproduction, observable-interface tests, architecture assessment and focused review support through conditional shared guidance. Existing commands retain task identity, write scope, retry limits and one combined review verdict.
- In OpenSpec-native mode, writes canonical change artifacts under `openspec/changes/<change-id>/` and accepted specs under `openspec/specs/`.
- Keeps AI Factory runtime state, verification evidence, finalization evidence, and generated rules outside canonical OpenSpec changes.
- Creates local `.gitignore` files in runtime directories during setup and writes, including configured paths; preserves existing ignore rules and keeps plans/specifications available to Git.
- Prototypes [SDD profiles and SessionBrief (P0)](docs/sdd-profiles.md) for OpenSpec: planning depth stays separate from required gates, `ai-factory aifhub-session-brief` compiles exact source revisions into runtime context, and implementation traces bind the consumed digest. [ADR 0004](docs/adr/0004-sdd-profiles-and-session-brief.md) describes the prototype; [ADR 0005](docs/adr/0005-ai-factory-plan-methodologies.md) defines the revised AI Factory plan ownership across methodologies and optional tools, which still needs runtime integration.
- Requests OpenSpec validation, status, instructions, and archive through the AIFHub wrapper and `scripts/openspec-runner.mjs` when a compatible CLI is available.
- Preserves legacy AI Factory-only plan folders as compatibility and migration input only.
- Publishes namespaced Codex CLI and Claude agent files through the extension manifest for explicit user or orchestrator invocation.
- Publishes an optional `aifhub` MCP server whose settings are rendered by AI Factory per runtime.
- Ships an optional, opt-in context optimization service (`ai-factory aifhub-context-dedup` and MCP dedup tools) with `off | aifhub | sqz` modes. AIFHub serves unchanged same-session reads as a short replay, always returns protected validation artifacts in full, and invokes `sqz` only when the user explicitly supplies that third-party utility.
- Documents upstream project-context utilities such as `/aif-architecture`, `/aif-roadmap`, `/aif-docs`, `/aif-qa`, `/aif-archive`, and `/aif-distillation` with AIFHub write-boundary guardrails.
- Supports an optional protocol-neutral project glossary at `paths.context` (`CONTEXT.md` by default) for consistent prose terminology.
- Supports durable project review guidance at `reviews.policy_file` (`REVIEW.md` at the project root by default), consumed read-only by `/aif-review` and AIFHub review sidecars.
- Resolves human-readable response language as `language.ui` → current conversation → English only when indeterminate, without using OS locale or changing exact machine-output contracts. See [Usage](docs/usage.md#prompt-language-resolution).
- Does not install OpenSpec skills or slash commands.
- Supports composable opt-in HLV validation alongside either artifact protocol, with independent `tools.openspec`, `tools.hlv` and `tools.lekalo` booleans, required checks by default, optional warning policy and revision-bound QA evidence; includes a read-only Lekalo semantic model adapter pinned to exact CLI 1.2.0. See [Validation Providers](docs/validation-providers.md).

## Quick Start

From an AI Factory project, install AIFHub through the upstream CLI.

```bash
ai-factory extension add https://github.com/ichinya/aifhub-extension.git
```

For an existing installation, run `ai-factory update` from the project root to refresh the managed skills and extensions.

Bootstrap project context:

```text
/aif-analyze
```

Inspect or switch artifact mode:

```text
/aif-mode status
/aif-mode openspec
/aif-mode sync
```

For a config that still uses `aifhub.artifactProtocol`, preview the format migration with `ai-factory aifhub-mode migrate-config`. Apply only the revision returned for the current project. [Preview, apply, and rollback](docs/usage.md#config-migration)

Confirm or request OpenSpec-native mode when bootstrapping a v1 OpenSpec workflow. Enable optional tools in the config:

```yaml
aifhub:
  tools:
    openspec: true
    hlv: false
    lekalo: false
```

On first bootstrap, when `.ai-factory/config.yaml` is missing and you did not explicitly ask for OpenSpec-native mode, `/aif-analyze` asks which artifact protocol to use: `openspec: false` or `openspec: true`; HLV and Lekalo are independent switches. Existing configs are preserved without that question. If the run is autonomous and cannot ask, it defaults to legacy AI Factory-only and reports OpenSpec-native mode as an open question.

Enabled tools get missing project scaffolding during bootstrap and mode sync. After editing switches directly, run `ai-factory aifhub-mode init --json` (`--dry-run` previews). Existing HLV projects at root `project.yaml` or `.hlv/project.yaml` are reused unchanged; an uninitialized existing repository uses HLV 1.1.0 adopt mode. See [initialization and preservation](docs/validation-providers.md#lifecycle).

Create and refine a change:

```text
/aif-plan full "add OAuth login"
/aif-improve add-oauth-login
/aif-mode sync --change add-oauth-login
```

Implement, check optional gates, verify, fix if needed, finalize, sync, commit, and optionally evolve as a separately authorized owner workflow:

```text
/aif-implement add-oauth-login
/aif-mode sync --change add-oauth-login
/aif-rules-check
/aif-review
/aif-security-checklist
/aif-verify add-oauth-login
/aif-fix add-oauth-login
/aif-verify add-oauth-login
/aif-mode doctor --change add-oauth-login
/aif-done add-oauth-login
/aif-mode sync
/aif-commit
/aif-evolve
```

Finalization presents compact evolution proposals backed by existing evidence without starting optional learning. Explicitly requested or policy-required evolution uses its own owner workflow and approval rules, or an exact scoped handoff; it never runs inside `/aif-done` finalization.

Core AI Factory workflow:

```text
/aif-explore
/aif-plan full "..."
/aif-improve <change-id>
/aif-implement <change-id>
/aif-verify <change-id>
/aif-commit
/aif-evolve
```

OpenSpec validation overlay:

```text
/aif-mode sync --change <change-id>
/aif-rules-check
/aif-review
/aif-security-checklist
/aif-mode doctor --change <change-id>
/aif-done <change-id>
```

`/aif-done` finalizes the OpenSpec lifecycle. It archives the accepted OpenSpec change through the OpenSpec CLI when archive is required and writes final evidence under `.ai-factory/qa/<change-id>/` plus final summaries under `.ai-factory/state/<change-id>/`.

Installed projects can run the same bounded finalizer directly through the stable extension command:

```bash
ai-factory aifhub-done-finalizer --change <change-id> --json
```

Omitting `--change` delegates to the active-change resolver: exactly one resolvable active change may be selected, while missing or ambiguous scope exits with code `2` before finalization. Automation should always pass an explicit `--change <change-id>`.

Add `--skip-specs` only for docs/tooling-only work. The wrapper returns exit `0` after successful or policy-accepted warning finalization, `1` for a resolved readiness/archive blocker, and `2` for invalid arguments, unresolved or ambiguous scope, or an unexpected command failure. Do not run extension-internal `scripts/openspec-done-finalizer.mjs` from the project root or through an installed-extension path.

A dirty workspace is blocking by default before `/aif-done`. Inspect with `git status --short`; commit or stash unrelated changes, or rerun `ai-factory aifhub-done-finalizer --change <change-id> --record-dirty-state --json` when the current dirty state should be recorded in final QA evidence before archive.

It does not replace `/aif-commit`. After `/aif-done`, run `/aif-commit` or your normal git workflow to commit implementation changes, OpenSpec archive/spec changes, QA evidence, and final summaries.

### Optional Project Glossary

`/aif-analyze` can create or patch an optional `paths.context` glossary after explicit opt-in. Other commands consume it read-only for prose terminology; source/tests, OpenSpec requirements, rules, architecture decisions, identifiers, and QA facts remain authoritative. Missing `CONTEXT.md` never blocks a workflow. See [Context Loading Policy](docs/context-loading-policy.md) and [ADR 0002](docs/adr/0002-optional-project-context-glossary.md).

### Project Review Policy

`/aif-analyze` registers `reviews.policy_file` and creates a missing safe scaffold at root `REVIEW.md` by default. Scaffold and review consumers share `ai-factory aifhub-review-policy`: it requires canonical containment, rejects symlink/Windows junction components, and blocks managed files plus canonical/generated/runtime/QA roots before any policy I/O. Existing policy is preserved during ordinary bootstrap. `/aif-review` and the AIFHub review sidecars consume it read-only as additional guidance; it cannot suppress material findings or replace project rules, tests, verification, finalization, or human approval. Individual review comments, replies, resolution state, target revisions, provider state, and receipts stay out of this durable file. See [Project Review Policy](docs/review-policy.md) and [ADR 0003](docs/adr/0003-durable-project-review-policy.md).

The config also records the aif-analyze skill version under `analyze.skill_version`. Before patching an existing config, `/aif-analyze` runs the read-only deterministic diff `ai-factory aifhub-analyze-config-diff --json`, which compares the config against the extension's required-keys manifest, reports what would be added and why, and takes a fast path when the config is already up to date.

### AI Factory 2.25 Reviewed Release

Current reviewed AI Factory baseline is `2.25.0`. The [compatibility notes](docs/openspec-compatibility.md#ai-factory-225-reviewed-release) cover 2.24.0 and 2.25.0, installed Codex invocations and the boundary between upstream Swarm and AIFHub task acceptance.

### AI Factory 2.23 Reviewed Release

The earlier AI Factory baseline was `2.23.0` (8 commits and 46 changed files since 2.22.0; first annotated tag of the line: tag object `38190bbc253cf99bf70d612941eb9020e1b3bb3e` dereferences to commit `eabdfe9c8015e07ac7334bb9a66c262d94034d08` = npm `gitHead`). The contract layer is byte-identical to 2.22.0 (schema blob `a3d42681…` unchanged; only the schema URLs were re-pinned), so this review covers the executable install/update path: opt-in upstream cross-agent phase dispatch (`ai-factory dispatch <phase>`, project `dispatch`/`phases`/`dispatchAgents` keys) stays a runtime no-op without configuration (`resolvePhaseDispatch` returns `no-config`, the CLI exits 0 silently), the new `chatgpt`/`openrouter` runtimes stay outside the AIFHub codex+claude scope, `init` preserving user dispatch keys and `update` defaulting its interactive checkbox to unchecked are upstream-owned, and `aif-loop` Step 4.0/`DISPATCH.md`/`manual_dispatch` remain upstream loop internals that receive no AIFHub authority. Consumer smoke adds exact v223 with the same reference-path sentinel binding, and the opt-in core223 matrix (env `AIFHUB_TEST_AI_FACTORY_223_ROOT`) passes on a built exact-tag tree; deterministic evidence does not prove live install. See [2.23 surface audit](docs/openspec-compatibility.md#ai-factory-223-reviewed-release) and [workflow defaults / v223 smoke](docs/usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke). Compat `>=2.11.0 <3.0.0` and extension version are unchanged; live smoke remains opt-in, and the executed live v223 run is reported honestly as FAIL on the pre-existing live-assert drift, not PASS.

### AI Factory 2.22 Reviewed Release

Current reviewed AI Factory baseline is `2.22.0` (144 commits and 275 changed files cumulatively since 2.20.0, including 2.21.0; tag `4723d0bbc3b2fae0306d9934545fdd2d193c9578` = npm `gitHead`). The extension schema is byte-synced to the 2.22.0 blob (`a3d42681…`, additive `toolPermissions`/`homeSkillsDir` fields), the consumer smoke adds exact v222 with a version-specific reference-path sentinel binding, and the cumulative surface audit records adapter/retain/no-op dispositions including four new upstream skills and four new CLI commands. See [2.22 surface audit and closed deferred map](docs/openspec-compatibility.md#ai-factory-222-reviewed-release) and [workflow defaults / v222 smoke](docs/usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke). Compat `>=2.11.0 <3.0.0` and extension version are unchanged; live smoke remains opt-in.

### AI Factory 2.20 Reviewed Release

Current reviewed AI Factory baseline is `2.20.0` (64 commits and 124 changed files since 2.19.0; tag `c38ff6ffe183ccf39b01774be892fcf64d9169c1`). Resolved workflow defaults pass the ultra version gate; leading explore `regular` overrides configured ultra. Consumer smoke adds exact v220 alongside v218/v219 and resolves shared Codex `.agents/skills` through the installation ledger. See [2.20 surface audit and deferred map](docs/openspec-compatibility.md#ai-factory-220-reviewed-release) and [workflow defaults / v220 smoke](docs/usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke). Compat `>=2.11.0 <3.0.0` and extension version are unchanged; live smoke remains opt-in.

### AI Factory 2.19 Reviewed Release

AIFHub is source-reviewed against the published AI Factory `2.19.0` release — Git tag `v2.19.0` at commit [`e144f95c89de0d0cb6c9b38dbe8c2907b00dc5ce`](https://github.com/lee-to/ai-factory/commit/e144f95c89de0d0cb6c9b38dbe8c2907b00dc5ce), matching the npm `ai-factory@2.19.0` `gitHead` — while retaining the compatibility range `>=2.11.0 <3.0.0`. The earlier 2026-09-01 review covered the pre-release snapshot `3c1ddd4740d7b1c30d8ecb3dc80fa5e7b8d7ef5a` declaring `2.19.0`; the published release adds 8 further commits across 22 files, for a `2.18.1...2.19.0` range of 15 commits and 32 changed files. The consumer smoke now binds an exact published `2.19.0` executable through the `--v219-*` toolchain slot alongside retained `2.18.1` coverage.

The 2.19 delta is additive for AIFHub:

- `/aif-warmup` remains an upstream-owned, read-only session handoff. AIFHub ships no duplicate skill, command, or injection. Fresh AIFHub-created configs include `warmup.paths: []`; existing user-owned lists are preserved through mode switches and are never backfilled when absent.
- The upstream root `apm.yml` is a skills distribution surface. It does not replace the npm-installed AI Factory CLI or `ai-factory extension add/update` path required for AIFHub injections, wrapper commands, MCP templates, and managed agent files; AIFHub therefore adds no speculative APM package.
- `## Requirements Reconciliation` is an exact upstream compatibility token. AIFHub planning emits it conditionally in `proposal.md`, refinement preserves it verbatim, and implement/verify/fix treat it as the committed requirement-consistency record. AIFHub mirrors the conflict-stop semantics (`ERROR [requirement-conflict]`, `WARN`/`ERROR [requirement-ambiguity]`); the upstream `HANDOFF_MODE` `blocked_external` subagent protocol stays upstream-owned.
- `/aif-qa-check` gains upstream-owned browser replay evidence under `paths.qa/<branch-slug>/browser-replay/` (`TC-NNN.js` scripts plus `history/`), bound by case/target/script digests with a one-proof-run rule. These branch-scoped artifacts never satisfy AIFHub change-scoped verify, coverage, rules, done, or archive evidence.
- The extension schema/loader, injection and MCP contracts, Node `>=18`, bin entrypoint, and dependency sets are unchanged, so no runtime adapter or compatibility-range increase is required.

The cumulative `2.16`/`2.17` behavior and `2.18.1` executable baseline remain supported, while the `2.18` line retains only bounded artifact/profile adapters:

- Planning preserves explicit input as immutable `## Original Request`; research-backed plans use a revision-bound `## Research Context` and report `WARN [research-drift]` instead of silently rebasing scope. See [Usage](docs/usage.md) and [Context Loading Policy](docs/context-loading-policy.md).
- Planning from one explicit primary MCP work item supports GitHub, Linear, Jira, YouGile, and other providers, and uses its readable provider ID as the plan prefix: `156`, `ENG-431`, `PROJ-77`, and generic opaque-ID fallbacks become IDs such as `156-fix-login`, `eng-431-fix-login`, `proj-77-refresh-token`, or `yougile-a1b2c3d4-refresh-token`. Source-bound plans persist provider, full primary source, external ID, and creation branch separately from secondary roadmap links; ordinary plans omit that reserved section. The resolver checks one exact binding before slug matching, uses the current pointer to disambiguate several plans intentionally created on the same branch, and contains unrelated malformed bindings to warnings. Ambiguous multi-item input keeps ordinary allocation unless one item is explicitly primary, and collisions fail closed. See [OpenSpec Compatibility](docs/openspec-compatibility.md).
- Behavior-changing implementation uses a bounded RED -> GREEN -> REFACTOR evidence cycle when a useful automated check is required and available; docs-only/no-test fallbacks are explicit instead of fabricated. Post-verify fixes add root-cause evidence, one falsifiable hypothesis, a minimal experiment, and the same targeted regression check before and after the edit. Review checks plan/spec compliance before code quality. All of this remains supporting runtime evidence; `/aif-verify` stays authoritative. See [Superpowers Adaptation](docs/superpowers-adaptation.md).
- `/aif-qa-check` consumes branch-scoped `test-cases.md` and writes branch-scoped `qa-check.md` plus upstream-owned `browser-replay/` scripts and history; these do not satisfy AIFHub verify, coverage, done, or archive gates. See [OpenSpec Compatibility](docs/openspec-compatibility.md).
- AI Factory `2.16+` Universal / Other MCP rendering uses `.mcp.json` with `mcpServers`; older compatible runtimes are not promised this rendering. See [AIFHub MCP](docs/aifhub-mcp.md).
- `aif-analyze` may add a project-specific `Control Flow` base rule only when repository evidence supports it. Generated OpenSpec rules remain a separate derived layer.
- OpenSpec-native `ultra` planning is available only with a resolved AI Factory version `>=2.18.0`; it increases detail inside canonical `proposal.md`, `design.md`, `tasks.md`, and delta specs without creating `index.md`, `phase-*`, or `<!-- aif:plan-mode:ultra -->` under `openspec/changes/**`.
- Legacy classic pairs keep their companion workflow. A valid marked legacy ultra bundle is classified marker-first and handed to the matching upstream `/aif-improve`, `/aif-implement`, `/aif-verify`, `/aif-fix`, or `/aif-archive` owner without AIFHub companion writes.
- Regular research remains the single resolved `paths.research` file. Explicit AI Factory 2.18 ultra research is supporting context under `<parent(paths.research)>/research/<slug>/`, with marked `INDEX.md`, `RESEARCH.md`, and evidence-gated C4/ADR/graph files; it is never canonical OpenSpec content.
- AI Factory `2.18.1` keeps the new upstream-owned Research Coherence Gate inside `/aif-explore`. After a permitted persisted regular or ultra write, the AIFHub prepend passes through to that gate before presentation/session append; optional fresh-context `Task` delegation may fall back to the same direct read-only checks, and ultra coherence runs before the Bundle Integrity Gate.
- After upstream verification of a marked legacy ultra bundle, only `/aif-verify` may record a revision-bound receipt under `.ai-factory/state/legacy-ultra-verification/`. `/aif-done` and packaged agents re-evaluate its bundle, revision, worktree, entrypoint, and exact `pass` gate before returning `/aif-archive <entrypoint>`; every missing, stale, wrong, or non-pass receipt returns `/aif-verify <entrypoint>`.
- The OpenSpec-native `/aif-archive` guard routes plan-mutating targets to `/aif-done <change-id>` before plan discovery while retaining upstream read-only `list` and bounded roadmap-only behavior. Legacy classic and marked ultra archive behavior stays upstream-owned.
- The reviewed `2.17.0...2.18.0` runtime surface keeps the extension schema/loader, injection/MCP APIs, Node `>=18`, bin, and dependencies unchanged. The cumulative `2.18.0...2.18.1` patch is prompt/docs-only apart from package/test metadata and does not change that runtime/API conclusion. Completed-phase `/aif-loop`, privacy-gated `/aif-transfer`, and skills.sh documentation are explicit reviewed no-ops; AIFHub ships no duplicate loop/transfer skill or injection.

The full tag audit, ownership ledger, and reviewed no-ops are recorded in [OpenSpec Compatibility](docs/openspec-compatibility.md): upstream architecture refinements remain upstream-owned, generated-rules compilation is not duplicated, community-extension docs are not copied, and legacy custom fix-plan cleanup remains upstream-owned.

Before updating AI Factory or switching extension sources, compare local skill files with the registered source and preserve custom files outside managed directories. An update can replace local edits. See [gate output and rule routing](docs/usage.md#aif-rules-check) for the installed workflow.

AI Factory 2.13+ owns generic active plan `## Commit Plan` grouping in `/aif-commit`. AIFHub must not duplicate that grouping logic, and `/aif-commit` remains the only commit owner; `/aif-done` finalizes OpenSpec lifecycle evidence but does not create git commits.

The AIFHub `aif-commit` injection is only a read-only roadmap/GitHub freshness overlay. In OpenSpec-native mode, if an active OpenSpec change is available, commit planning should use `openspec/changes/<change-id>/tasks.md` as the source that may contain `## Commit Plan`. If no active change/plan resolves, keep upstream staged-diff behavior.

AI Factory 2.13+ includes `/aif-distillation`. It is an upstream utility skill for turning books, docs, folders, or URLs into reusable Agent Skills. It is not an AIFHub lifecycle stage, does not create OpenSpec changes, and must not write `openspec/changes/**`, `openspec/specs/**`, `.ai-factory/qa/**`, or `.ai-factory/rules/generated/**`. It writes generated skill packages to the current agent skills directory.

Upstream project-context utilities remain available with AIFHub guardrails. `/aif-architecture` writes project-level architecture context at `paths.architecture` plus limited pointers in `paths.description` and root `AGENTS.md`. `/aif-docs` writes the root `README.md`, the configured `paths.docs` directory, and documentation entries in `AGENTS.md`. `/aif-qa` writes upstream manual QA artifacts under `paths.qa/<branch-slug>/`, distinct from AIFHub verification/finalization evidence under `.ai-factory/qa/<change-id>/`. These commands are not required per-change OpenSpec lifecycle gates and must not create canonical OpenSpec changes/specs, generated rules, or AIFHub runtime evidence.

AI Factory 2.14+ includes upstream `/aif-archive` and `paths.archive`, with default archive root `.ai-factory/archive/`. In legacy mode it owns classic plan cleanup and, in 2.18, marked ultra bundle archive. In OpenSpec-native mode the AIFHub prepend guard stops every plan-mutating target before plan discovery and returns `/aif-done <change-id>`; read-only `list` and bounded roadmap-only snapshots remain upstream submodes. `/aif-archive` never becomes an alias for `openspec archive` and must not write OpenSpec canonical, QA, state, or generated-rule artifacts.

AI Factory 2.15+ preserves managed agent config files during update/init workflows and can offer newly available built-in skills interactively during update. AIFHub documents this as upstream installer/update behavior only; it does not make AIFHub the owner of OpenSpec canonical artifacts, generated rules, or project-specific agent config files.

Useful AIFHub source examples:

```text
/aif-distillation docs/memory-tools-research --name aifhub-memory-tool-selection
/aif-distillation docs/context-providers.md --name aifhub-context-providers
```

Validation gates:

- Optional before verify in relaxed/manual workflow.
- Required before `/aif-done` when done policy requires durable gate evidence.

- `/aif-rules-check` - read-only rules compliance.
- `/aif-review` - read-only code review.
- `/aif-security-checklist` - read-only security gate.
- `/aif-mode doctor` - mode/config/artifact readiness.
- `/aif-mode sync` - derived artifact refresh and OpenSpec validation/status when available.

## Bug Fix Workflows

OpenSpec-native mode has two distinct bug-fix workflows.

### Workflow A: New Bug Report

A new bug report starts as planned OpenSpec work:

```text
/aif-plan full "fix <bug description>"
/aif-improve <change-id>
/aif-mode sync --change <change-id>
/aif-implement <change-id>
/aif-rules-check                  # optional
/aif-verify <change-id>
/aif-done <change-id>
/aif-mode sync
/aif-commit
```

- A bug fix is still an OpenSpec change when it changes product or workflow behavior.
- Create delta specs when behavior changes.
- Docs/tooling-only bug fixes may omit delta specs only when the proposal explains why no product or workflow behavior changes.
- Missing OpenSpec CLI means degraded validation, not planning failure.
- No OpenSpec-native bug-fix path creates `.ai-factory/plans/<id>/`.

### Workflow B: Fix After Failed Verification

`/aif-fix` is for findings inside an existing active OpenSpec change:

```text
/aif-verify <change-id> -> fail
/aif-fix <change-id>
/aif-mode sync --change <change-id>     # optional if canonical artifacts changed
/aif-rules-check                        # optional
/aif-verify <change-id>
```

- `/aif-fix` requires existing QA evidence or selected findings.
- `/aif-fix` does not create a new OpenSpec change.
- `/aif-fix` writes fix traces under `.ai-factory/state/<change-id>/fixes/`.
- `/aif-fix` does not write QA verdicts.
- `/aif-fix` does not archive.
- `/aif-fix` routes back to `/aif-verify <change-id>`.
- No OpenSpec-native bug-fix path creates `.ai-factory/plans/<id>/`.

## Artifact Layout

OpenSpec-native v1 uses this ownership model in user projects:

```text
REVIEW.md                         # default durable project review policy

openspec/
  specs/
    <capability>/spec.md
  changes/
    <change-id>/
      proposal.md
      design.md
      tasks.md
      specs/
        <capability>/spec.md

.ai-factory/
  state/
    <change-id>/
      implementation/
      fixes/
      final-summary.md
      migration-report.md
  qa/
    <change-id>/
      verify.md
      coverage.json
      openspec-validation.json
      openspec-status.json
      openspec-archive.json
      done.md
      raw/
  rules/
    generated/
      openspec-base.md
      openspec-change-<change-id>.md
      openspec-merged-<change-id>.md
      openspec-rules-trace-<change-id>.json
      index.json
```

| Path | Ownership |
|---|---|
| `openspec/specs` | Canonical current behavior |
| `openspec/changes` | Canonical proposed changes |
| `.ai-factory/state` | Runtime execution traces and summaries |
| `.ai-factory/qa` | Verification and finalization evidence |
| `.ai-factory/rules/generated` | Derived rules, safe to regenerate |
| `.ai-factory/plans` | Legacy compatibility and migration input only |
| `REVIEW.md` or configured `reviews.policy_file` | Durable review-only project guidance |

The `aifhub-extension` package repository stays artifact-light. Root `openspec/`, `.ai-factory/state/`, `.ai-factory/qa/`, `.ai-factory/plans/`, and `.ai-factory/rules/generated/` are created in user projects and are not shipped as extension package content. Root `.ai-factory/rules/generated/` is derived and safe to regenerate. OpenSpec examples in this repo belong only under fixture paths such as `test/fixtures/` or `scripts/fixtures/`; extension behavior requirements are validated by prompt contracts and tests, not by committed root OpenSpec specs.

## Manifest And Metadata

`extension.json` is the strict upstream AI Factory extension manifest. It declares:

```json
"$schema": "https://raw.githubusercontent.com/lee-to/ai-factory/2.x/schemas/extension.schema.json"
```

AIFHub-owned metadata lives in `aifhub-extension.json` and is validated by `schemas/aifhub-extension.schema.json`. This keeps private fields such as `compat` and `sources` out of the upstream manifest while preserving local compatibility and provenance checks.

## OpenSpec Compatibility

OpenSpec is optional for extension install and AI Factory-only workflows.

| Capability | Requirement |
|---|---|
| AI Factory extension install/use | `ai-factory >=2.11.0 <3.0.0` from `aifhub-extension.json -> compat.ai-factory` |
| OpenSpec-native validation/archive | OpenSpec CLI `>=1.3.1 <2.4.3` |
| OpenSpec CLI runtime | Node `>=20.19.0` (runner `.mjs` process; the npm delivery channel itself requires Node `>=22.12.0` for OpenSpec 1.16.0 through 2.0.0 and `>=22.20.0` for supported releases from 2.1.0) |
| OpenSpec skills/commands | Not installed by this extension |

The reviewed OpenSpec baseline is OpenSpec `2.4.2`, reviewed cumulatively from baseline `1.3.1` and including prerelease `1.6.0-beta.1`, while the compatible stable CLI range remains `>=1.3.1 <2.4.3`. The [local 2.x checks](docs/openspec-compatibility.md#local-2x-range-adaptation) cover all eight stable 2.x npm packages through 2.4.2. The npm delivery channel requires Node `>=22.12.0` for OpenSpec 1.16.0 through 2.0.0 and `>=22.20.0` for supported releases from 2.1.0, while the runner itself remains an `.mjs` process on Node `>=20.19.0`; on Node 20-21 hosts the compatible choices are the standalone binary channel (its own custody chain, outside the npm matrix) or staying on the compatible npm `1.15.x` line. See [OpenSpec Compatibility](docs/openspec-compatibility.md) for the reviewed-release ledger, exact CLI matrix, and adapter-only ownership notes.

OpenSpec `validate --archived` is advisory-only. It is not part of package validation scripts, tracked CI, the shared runner's current-change validation argv, `/aif-verify`, `/aif-done`, or the release acceptance PASS boolean. The [1.17.0 audit](docs/openspec-1.17.0-audit.md) adds the cumulative 1.16.0-1.17.0 custody checkpoints, the npm Node `>=22.12.0` channel split, the 1.16.x strict classes and the documented >500-character strict-warning debt. The [1.15.0 audit](docs/openspec-1.15.0-audit.md) adds seven cumulative custody checkpoints, strict-warning fixtures, resolved-in-1.13.1 show completeness and standalone docs-only boundaries. The [1.13.0 audit](docs/openspec-1.13.0-audit.md) covers apply warnings, repeated sections, fenced coverage and archive preservation. The [1.12.0 audit](docs/openspec-1.12.0-audit.md) adds findings reports, advisory archive preflight and repository-grounded planning. The [1.11.0 audit](docs/openspec-1.11.0-audit.md) covers optional diff/batch reads, strict Purpose remediation, archive rename ordering, schema rollback, and Antigravity shared-root migration; those optional commands and generated tools remain upstream-owned.

When the OpenSpec CLI is missing or unsupported, OpenSpec-aware commands report degraded validate/archive capabilities. Planning and filesystem-based context loading can continue, but archive-required `/aif-done` fails until a compatible CLI is available.

For each OpenSpec operation, the shared resolver selects exactly one CLI source in this order: an explicit non-empty extension API `options.command`, project-local `node_modules/.bin/openspec` (`openspec.cmd` on Windows), then `openspec` from `PATH`. An explicit or project-local selection is authoritative: a failure never silently falls through to another installation. AIFHub does not use `npx`, search parent projects, download, or auto-install OpenSpec. Diagnostics expose only the bounded command plus `explicit`, `project-local`, or `path` source.

The OpenSpec adapter checks strict validation, status, show, instructions and archiving in disposable projects. A rejected archive must leave every file unchanged.

If the OpenSpec CLI is present but outside `>=1.3.1 <2.4.3`, update or reinstall the CLI before relying on validation/archive. The bootstrap still reports this as degraded capability rather than an install failure.

OpenSpec CLI integration is adapter-only: users keep calling `/aif-plan`, `/aif-improve`, `/aif-implement`, `/aif-verify`, `/aif-done`, and `/aif-mode`; the extension never installs OpenSpec command skills.

OpenSpec can be initialized without tool integrations:

```bash
openspec init --tools none
```

That command is optional and is not run by the extension installer.

See [OpenSpec Compatibility](docs/openspec-compatibility.md) for supported versions, capability flags, and degraded-mode behavior.

## Legacy Migration

Existing `.ai-factory/plans` artifacts are legacy AI Factory-only records. Migrate them explicitly before using the OpenSpec-native flow for that work:

```bash
ai-factory aifhub-migrate-legacy-plans --list
ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run
ai-factory aifhub-migrate-legacy-plans <change-id>
```

Migration applies only to classic plan shapes. Valid `<!-- aif:plan-mode:ultra -->` bundles remain upstream-owned and are reported as skipped; malformed ultra-like shapes and classic/ultra collisions fail closed. When mode switching leaves unresolved legacy work, AIFHub records the safe project-relative source root in `.ai-factory/state/legacy-plan-source.json`; later discovery uses that captured root (or explicit `--legacy-source <dir>`) and rejects roots that overlap canonical `openspec/changes`.

The migration writes canonical artifacts under `openspec/changes/<change-id>/`, preserves runtime material under `.ai-factory/state/<change-id>/`, preserves QA material under `.ai-factory/qa/<change-id>/`, and never silently deletes legacy source files.

See [Legacy Plan Migration](docs/legacy-plan-migration.md) for collision modes, validation behavior, and the full artifact map.

## Mode Switching

`/aif-mode` is the extension-owned mode controller:

```text
/aif-mode status
/aif-mode openspec
/aif-mode ai-factory
/aif-mode sync
/aif-mode doctor
```

Switching to OpenSpec-native mode updates `.ai-factory/config.yaml`, ensures `openspec/config.yaml`, `openspec/specs/`, `openspec/changes/`, `.ai-factory/state/`, `.ai-factory/qa/`, and `.ai-factory/rules/generated/`, detects legacy plans, compiles generated rules, validates changes when a compatible CLI is available, and writes a report under `.ai-factory/state/mode-switches/`.

Generated-rule sync reconciles the complete active OpenSpec inventory separately from the selected compilation scope. It prepares the whole batch before mutation, prunes only exact compiler-owned direct-child overlays for archived changes, preserves unknown files, and reports bounded project-relative `remove`/`would-remove` operations. `status` and `doctor` stay non-green for orphan membership, missing active entries, malformed index data, or managed-name collisions until sync succeeds.

Switching to AI Factory-only mode updates the legacy path profile and preserves `openspec/`. Use `--export-openspec` only when compatibility legacy artifacts are needed from OpenSpec changes.

## Troubleshooting

| Symptom | Action |
|---|---|
| OpenSpec CLI missing | Continue in degraded mode for planning or install a compatible `openspec` CLI before validation/archive-required finalization. |
| Node too old | Use Node `>=20.19.0` for OpenSpec validation/archive (runner process); updating the npm-channel CLI requires Node `>=22.12.0` for 1.16.0 through 2.0.0 and `>=22.20.0` for supported releases from 2.1.0 — on Node 20-21 hosts use the standalone binary channel or stay on the compatible npm `1.15.x` line. |
| Invalid delta spec | Fix `openspec/changes/<change-id>/specs/**/spec.md`, then rerun `/aif-verify <change-id>`. |
| Ambiguous active change | Pass an explicit `<change-id>` or update `.ai-factory/state/current.yaml`. |
| Missing or stale generated rules | Regenerate derived rules from OpenSpec specs before relying on rules guidance. |
| Orphaned generated rules after archive | Run `/aif-mode sync` (or `--all` for a full active sweep); inspect `generated-rules-invalid` before retrying if unsafe metadata or a managed-name collision blocks cleanup. |
| Missing or stale coverage | Rerun `/aif-verify <change-id>` to refresh `.ai-factory/qa/<change-id>/coverage.json` before `/aif-done`. |
| Dirty working tree before `/aif-done` | Inspect with `git status --short`; commit or stash unrelated changes, or rerun `ai-factory aifhub-done-finalizer --change <change-id> --record-dirty-state --json` to record the dirty workspace in final QA evidence before archive. |

## Documentation

| Guide | Description |
|---|---|
| [Documentation Index](docs/README.md) | Reading order and docs map |
| [Usage](docs/usage.md) | Full command flow, AI Factory 2.19 session warmup, read/write boundaries, upstream project-context utilities, examples, and troubleshooting |
| [Superpowers Adaptation](docs/superpowers-adaptation.md) | Test quality, bounded readiness, task conflict preflight, explicit batches, debugging, and scoped re-review |
| [Superpowers Skill Evaluation](docs/superpowers-skill-evaluation.md) | Seven reliability directions, 234 observed trials, preserved experimental variants, and the decision to retain baseline instructions |
| [Superpowers Follow-up Research](docs/superpowers-follow-up-research.md) | Upstream recheck, five implemented adaptations, issue ownership, and research-model tool execution |
| [Context Providers](docs/context-providers.md) | Optional Graphify and Context7 provider guidance, reviewed-note paths, degraded behavior, and user-owned setup boundaries |
| [Skill Providers](docs/skill-providers.md) | Ponytail exact-source evaluation, implementation-only experiment policy, safety/OpenSpec boundaries, and promotion criteria |
| [Safety Providers](docs/safety-providers.md) | Optional dcg pre-execution guard guidance, manual user-owned setup, allowed probes, degraded behavior, and strict hook/config boundaries |
| [Token Providers](docs/token-providers.md) | RTK pinned evaluation, raw evidence bypasses, local storage risks, user-owned controls, and reject/defer decision |
| [Memory Tool Recommendations](docs/memory-tool-recommendations.md) | Local metadata-driven optional memory/context tool recommendations and installed wrapper commands |
| [Context Loading Policy](docs/context-loading-policy.md) | Consumer context, AI Factory 2.19 upstream warmup, Optional Project Glossary, optional provider context, GitHub-aware roadmap evidence, command ownership, upstream utility boundaries, and legacy boundaries |
| [Project Review Policy](docs/review-policy.md) | Configurable root-default `REVIEW.md`, scaffold ownership, safe review consumption, precedence, and session-state boundary |
| [Docs Readability Policy](docs/readability-policy.md) | Opt-in non-blocking readability diagnostics: pinned RU/EN profile, source-bound report, closed-enum outcomes, composite invalidation, writer guards, and advisory isolation |
| [Requirement Lint Policy](docs/requirement-lint-policy.md) | Opt-in advisory requirement ambiguity lint for plan/improve: four closed finding types, exact source refs, clarifying questions without answers, honest run/coverage outcomes, and state-only writer guards |
| [Claim Evidence Policy](docs/claim-evidence-policy.md) | Opt-in advisory claim-source evidence check on research/review: deterministic structural outcomes over raw bytes, DI semantic stage with an honest not_run, hooks-preview/explicit-write custody, compound roll-up, and QA namespace isolation |
| [Trace Link Suggestions Policy](docs/trace-link-suggestions-policy.md) | Opt-in advisory producer of requirement-symbol-scenario/test link suggestions on review/improve: closed typed graph, exact-ref checks resolved before emit, custody trace reader with honest not_run outcomes, hooks-preview/explicit-write custody, and QA namespace isolation |
| [Context Selection Overlay Policy](docs/context-selection-overlay-policy.md) | Opt-in advisory consumer-side selection layer over the exact baseline SessionBrief on review/implement: verbatim protected minimum, closed status model with separate scores, suspected-only conflicts, fail-closed measured-byte budget, honest fallbacks, hash-strict staleness, hooks-preview/explicit-write custody, and QA namespace isolation |
| [Workspace Trust Gate](docs/workspace-trust-gate.md) | Opt-in read-only native agent/IDE configuration inventory, external approval binding, strict/advisory enforcement honesty, helper custody, drift invalidation, redacted atomic receipts, and QA namespace isolation |
| [OpenSpec Compatibility](docs/openspec-compatibility.md) | Optional CLI adapter policy, exact-tagged OpenSpec `2.4.2` reviewed baseline from `1.3.1` (cumulative `1.16.x` npm-channel split and diagnostics-only npm-engine marking; prior `1.15.0` baseline retained), pinned AI Factory `2.25.0` release, AI Factory 2.18 classic/ultra planning, research, verification, archive and ownership matrix, reviewed no-ops, and capability flags |
| [OpenSpec Artifact Validation](docs/openspec-validation.md) | Read-only AIFHub contract validator for OpenSpec-native artifacts |
| [OpenSpec Coverage Matrix](docs/spec-coverage.md) | Requirement-to-code coverage artifact and verify/done policy |
| [Legacy Plan Migration](docs/legacy-plan-migration.md) | Explicit migration from legacy plans to OpenSpec-native changes |
| [Active Change Resolver](docs/active-change-resolver.md) | Active change selection and runtime paths |
| [ADR 0001](docs/adr/0001-openspec-native-artifact-protocol.md) | v1 artifact ownership decision |
| [ADR 0002: Optional Project Glossary](docs/adr/0002-optional-project-context-glossary.md) | Configurable `CONTEXT.md`, lexical authority, and deferred OKF |
| [ADR 0003: Durable Project Review Policy](docs/adr/0003-durable-project-review-policy.md) | Review policy namespace, ownership, authority, and durable-policy boundary |
| [AIFHub MCP](docs/aifhub-mcp.md) | Optional MCP server tools, runtime-specific settings shapes, and AI Factory 2.16+ Universal / Other rendering |
| [Codex Agents](docs/codex-agents.md) | Namespaced Codex CLI agent files |
| [Claude Agents](docs/claude-agents.md) | Namespaced Claude agent files |
| [Prime Agent Runtime Evaluation](docs/runtime-research/prime-agent/README.md) | Issue #148: deferred runtime adoption, pinned source/kernel evidence and compatibility blockers |
| [Agent Plugins 1.0 Compatibility Research](docs/agent-plugins-research/README.md) | Issue #200: verified two-skill research subset, explicit exclusions, bounded references, and native project-bound MCP probes; product export pending |
| [Persistent Workflow Mechanics](docs/workflow-mechanics.md) | Canonical task sources, sealed batches, interruption recovery, persistent fix budgets and reversible skill-context evolution |

## Validation

Run the local checks:

```bash
npm run validate
npm test
```

`npm run validate` checks the upstream `extension.json` manifest, AIFHub metadata in `aifhub-extension.json`, Codex/Claude agent schemas, and markdown links under `docs/`, `injections/`, and `skills/`. Root `README.md` links should be checked manually when edited.

## Update Behavior

- The published AI Factory `2.19.0` release (tag `v2.19.0`, npm `ai-factory@2.19.0`) is an accepted update target alongside `2.18.1`; the consumer smoke binds exactly one published-executable target per run through the `--v218-*` or `--v219-*` toolchain slots.
- `ai-factory update --force` is the global exact `2.17.0`-to-target project refresh used by the consumer contract (`2.17.0` remains the update source for both `2.18.1` and `2.19.0` targets): it refreshes selected built-in skills and managed extensions, then reapplies injections. Stable `2.18.0` remains the ultra/transfer feature boundary.
- `ai-factory extension update aifhub-extension --force` is the exact targeted refresh and must not be treated as evidence that unrelated extensions were updated.
- An installed AIFHub post-update handler automatically runs the fresh `aifhub-mode init --json` implementation after AIFHub is actually refreshed by `ai-factory update`, `ai-factory extension update`, or the targeted update above. This initializes enabled tools and missing runtime `.gitignore` files. Unchanged/skipped refreshes and updates targeting other extensions do not initialize AIFHub; a nonzero updater exit prevents initialization, and initialization failure makes the overall command fail. Executable coverage uses AI Factory 2.18.1 or 2.19.0.
- First transition from a build without the handler still needs one `ai-factory aifhub-mode init --json`: AI Factory loads extension commands before replacing their files, so a newly downloaded handler cannot run inside that first update process. Subsequent refreshes run initialization automatically. Initial `extension add` remains followed by the existing `/aif-analyze` setup workflow.
- `ai-factory upgrade` is the v1-to-v2 skill-name migration command; it is not the `2.17.0`-to-target update path.
- `npm test` includes an offline deterministic consumer harness with an injected exact `2.17.0` source executor and a selectable `2.18.1`/`2.19.0` target executor while retaining the public 2.18 smoke command and flag names. `npm run smoke:ai-factory-2-18 -- <explicit local toolchain arguments>` is a separate opt-in live driver: missing prerequisites are `NOT_RUN`, it never downloads a toolchain, and local success is not release, deployment, registry, or end-user migration proof.
- `ai-factory extension remove aifhub-extension` returns the workflow to upstream AI Factory behavior.

## License

MIT

## Coordination and review notes

Coordination mechanics (JSON/digest/version propagation, receipts/ACK, status collection, and supported waits) run on the helper/direct path. The execution form and its reason stay in the existing assignment notes; a review sidecar requires its own concrete question, and required independent roles are preserved. See [workflow mechanics](docs/workflow-mechanics.md).
