[Предыдущая страница](context-loading-policy.md) | [К документации](README.md) | [Следующая страница](openspec-validation.md)

# OpenSpec Compatibility

OpenSpec is an optional CLI adapter for the v1 OpenSpec-native artifact protocol.

AIFHub Extension can create and consume OpenSpec-native filesystem artifacts without a local OpenSpec CLI. Validation and archive operations require a compatible CLI.

OpenSpec-native mode uses this layering:

```text
OpenSpec artifacts = canonical truth
OpenSpec CLI = validator / status / instructions / archive adapter
AIFHub skills = UX and orchestration
AI Factory = execution runtime
```

## Supported Versions

| Capability | Requirement |
|---|---|
| AI Factory extension install/use | `ai-factory >=2.11.0 <3.0.0` |
| OpenSpec-native validation/archive | OpenSpec CLI `>=1.3.1 <2.4.3` |
| OpenSpec CLI runtime | Node `>=20.19.0` |
| OpenSpec skills/commands | Not installed by this extension |

AI Factory-only workflows follow AI Factory's runtime support. OpenSpec validation/archive follows the OpenSpec CLI runtime requirement.

## Local 2.x Range Adaptation

All eight stable 2.x releases passed the local adapter checks on Windows with Node 24.13.0. The Git commits identify the source review. The npm packages were checked separately against SHA-512 integrity, SHA-1 and the contents of each tarball.

| OpenSpec | Tag commit | npm Node | Release surface |
|---|---|---|---|
| [2.0.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.0.0) | [`d12c2817`](https://github.com/Fission-AI/OpenSpec/commit/d12c2817776779e06891d68230773b3bb673b106) | `>=22.12.0` | Shared skill installation, removal of `/opsx:*` commands |
| [2.1.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.1.0) | [`8bd4b355`](https://github.com/Fission-AI/OpenSpec/commit/8bd4b3557b5bf1d231cd2f165b28f24e2d90a2a0) | `>=22.20.0` | Global skills and the npm Node 22.20 floor |
| [2.1.1](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.1.1) | [`0c737dc1`](https://github.com/Fission-AI/OpenSpec/commit/0c737dc1b543249b38b0f4716816fcf493d894dd) | `>=22.20.0` | Stricter validation and safer requirement merging on archive |
| [2.2.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.2.0) | [`f1cd852f`](https://github.com/Fission-AI/OpenSpec/commit/f1cd852f4edce22b8df9548a4df889172ca8ff25) | `>=22.20.0` | Upstream skill router |
| [2.3.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.3.0) | [`1cd87c4e`](https://github.com/Fission-AI/OpenSpec/commit/1cd87c4e811dbfe6f3bd380fe111aafa2fee017e) | `>=22.20.0` | Lifecycle actions |
| [2.4.0](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.4.0) | [`ba2f20bb`](https://github.com/Fission-AI/OpenSpec/commit/ba2f20bb44853bdd7a1147ee390c4de89c9338c5) | `>=22.20.0` | Presets and isolated store checkouts |
| [2.4.1](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.4.1) | [`28818247`](https://github.com/Fission-AI/OpenSpec/commit/288182470c89874d098609396b98ce129ff4d4ab) | `>=22.20.0` | Protection for edited global skills |
| [2.4.2](https://github.com/Fission-AI/OpenSpec/releases/tag/v2.4.2) | [`4f28a56a`](https://github.com/Fission-AI/OpenSpec/commit/4f28a56a994ddbcdd647c1639036ab8c8b6d62a6) | `>=22.20.0` | Explore references for change creation and project recovery |

For each version, `scripts/openspec-compatibility-live-smoke.mjs` checks the CLI and the local shim, strict validation, change status, spec and delta JSON, apply and archive instructions. It archives a disposable change, verifies the dated directory and both applied requirements, and compares file hashes before and after a rejected archive. Maintainers can run this script from the extension source checkout with Node, passing the installed package directory first and its npm tarball second.

OpenSpec owns installation, routing, lifecycle actions, presets and store selection. The adapter does not invoke skill installers or add lifecycle actions. These checks cover repo-local changes. They do not certify every store or preset configuration.

The reviewed baseline is 2.4.2. `versionOutdated` is true for supported older releases, false for 2.4.2 and null for unsupported versions. Prereleases and 2.4.3 remain outside the tested range.

## OpenSpec 1.17.0 Reviewed Baseline

OpenSpec `1.17.0` remains the last reviewed 1.x release. The adapter retains the supported stable CLI range `>=1.3.1 <2.4.3` and the runner Node floor `>=20.19.0`. The cumulative review covers 1.16.0, 1.16.1 and 1.17.0 (compare `v1.15.0...v1.17.0`: 32 commits, 280 files); 1.16.0 and 1.16.1 are cumulative source custody checkpoints whose replay fixtures target 1.17.0 (the full live replay run stays NOTRUN until the orchestrator receipt), so the exact npm executable matrix binds 1.17.0 only.

The npm delivery channel requires Node `>=22.12.0` for OpenSpec 1.16.0 through 2.0.0 and `>=22.20.0` for supported releases from 2.1.0 while the runner remains an `.mjs` process on Node `>=20.19.0`; on Node 20-21 hosts the compatible choices are the standalone binary channel (its own custody chain, outside the npm matrix) or staying on the compatible npm `1.15.x` line. Detection reports the npm engines as diagnostics-only `packageRequiresNode`/`packageNodeSupported` derived from the CLI version, without changing `errors[]`, `reason`, capabilities or `versionOutdated`. The marker fields are deliberately not mirrored into advisory warnings or readiness checks — read them directly from the detection result or the mode-status summary; see [the freshness guidance](#version-freshness-in-aif-analyze).

New strict surface in 1.16.x: missing WHEN/GIVEN or THEN scenario steps became per-side WARNINGs under `--strict` (1.16.0), a real requirement under an unrecognized `*Requirements`-style delta section became ERROR so non-strict validate fails and archive refuses while prose-only unknown sections keep the 1.14.2 not-carried WARNING with a succeeding archive (1.16.1), an unreadable `openspec/config.yaml` fails validate closed while other commands warn-and-carry-on (1.16.0), and closed section headings, unspaced requirement headers and inline fences gained parser fixes. See [strict checks guidance](openspec-validation.md#strict-checks-in-openspec-116x) and the [1.17.0 audit](openspec-1.17.0-audit.md). The OpenSpec 2.0 notice that command files `/opsx:*` go away while skills stay is recorded docs-only; the measured 2.x adapter coverage is documented above.

### Exact 1.17.0 Custody and Evidence Boundary

The [1.17.0 audit](openspec-1.17.0-audit.md) records the three independent Git/npm checkpoints for 1.16.0-1.17.0 (v-style release tags resolve directly to commits; scoped tags resolve elsewhere and are not custody) and the checksum-bound exact npm 1.17.0 CLI matrix: tarball sha1/sha512 verified before executing package code, installed with `--ignore-scripts` outside the checkout, SHA-256 inventory of all 449 installed files identical to the tarball, `openspec --version` = 1.17.0. npm `gitHead` is absent from the packument for all three versions, so the release `target_commitish` is the committed source pin. npm publication trails the GitHub release by ~2-3 minutes for all three releases. `version --check` and telemetry (`OPENSPEC_NO_UPDATE_CHECK`), `openspec update` from 0.12, the openspec.dev installer, zsh completion, store suggestion, Windows PS5.1 fix and safer cleanup remain upstream-owned without repo surfaces. AIFHub runner still requires Node `>=20.19.0` because it is an `.mjs` process; the npm channel floor and the standalone channel boundary are delivery-channel facts recorded in the audit, and the install channel itself is not detected.

## OpenSpec 1.15.0 Reviewed Baseline

AIFHub metadata records OpenSpec `1.15.0` as the previous reviewed upstream baseline while keeping the supported stable CLI range `>=1.3.1 <2.4.3`.

- Baseline `1.3.1` is the first supported and reviewed release.
- Reviewed stable releases: `1.3.1`, `1.4.0`, `1.4.1`, `1.5.0`, `1.6.0`, `1.7.0`, `1.8.0`, `1.9.0`, `1.10.0`, `1.11.0`, `1.12.0`, `1.13.0`, `1.13.1`, `1.13.2`, `1.14.0`, `1.14.1`, `1.14.2`, `1.14.3`, `1.15.0`, `1.16.0`, `1.16.1`, `1.17.0`.
- Reviewed prereleases: `1.6.0-beta.1`. A prerelease review does not imply production support; prerelease detection remains unavailable for production capabilities.

| Release | Channel | Adapter result | Checked AIFHub surfaces | Required adaptation |
|---|---|---|---|---|
| `1.3.1` | stable | supported baseline | version detection and existing validate/archive adapter contract | baseline |
| `1.4.0` | stable | supported | `--version`, validate JSON, status JSON, spec show JSON, apply instructions JSON, archive flags | reviewed-release metadata and no-op ownership documentation |
| `1.4.1` | stable | supported | `--version`, validate JSON, status JSON, spec show JSON, apply instructions JSON, archive flags | `openspec update` remains upstream-owned |
| `1.5.0` | stable | supported | `--version`, validate/status/show/instructions JSON including additive `root`, archive flags, store help | forward-compatible JSON regression and Stores ownership boundary |
| `1.6.0-beta.1` | prerelease | reviewed but unsupported | exact CLI validate/status/show/instructions smoke, archive flags, invalid-change archive exit | preserve stable-only production gate; no prerelease support claim |
| `1.6.0` | stable | supported | exact CLI validate/status/show/instructions JSON, archive flags, invalid-change archive exit | stable ledger advancement; beta-to-stable code diff only changes version/changelog |
| `1.7.0` | stable | supported | exact CLI native `skip_specs: true`, `openspec instructions archive --change <id> --json`, leading-digit IDs, nested spec folders, standard command smoke | native metadata reader for artifact/sync gates plus focused no-op regressions for already-compatible surfaces |
| `1.8.0` | stable | supported | exact CLI capability retirement, scenario-loss validation, nested task progress, non-TTY archive guidance, and standard command smoke | version-gated retirement planning plus fail-closed and nested-task regressions; agent targets remain upstream-owned |
| `1.9.0` | stable | supported | checksum-verified extracted CLI, strict/non-strict task numbering, arbitrary nested scenario-loss, telemetry-free JSON, rootless list/validate/schemas, invalid archive no-mutation, archive serialization, and standard command smoke | advance reviewed metadata and deterministic diagnostics/docs contracts; Command Code, schemas, skills, agents, tools, Stores, and package management remain upstream-owned |
| `1.10.0` | stable | supported | checksum-verified exact CLI version/validate/status/show/instructions matrix, Store-root specs instructions, no-spec schema scaffolding, stderr output hygiene, blocked-retirement diagnostics, and archive no-mutation | advance reviewed metadata, mirror inline task verification in AIFHub plan/refinement prompts, and preserve open envelopes, fail-closed diagnostics, native `skip_specs`, and upstream ownership |
| `1.11.0` | stable | supported | exact CLI adapter matrix, show diff, sorted batch diagnostics, strict Purpose remediation, archive rename order, schema default rollback and Antigravity shared-root fixtures | advance reviewed metadata, author meaningful new-capability Purpose, document direct accepted-spec remediation; optional commands and generated tools stay upstream-owned |
| `1.12.0` | stable | supported | checksum-bound adapter matrix, full/findings reports, strict INFO and archive refusal, I/O failure, .gitkeep and SourceCraft fixtures | advance reviewed metadata and ground planning in repository evidence; full per-change reports and archive failure semantics remain intact |
| `1.13.0` | stable | supported (historical exact-version residual) | checksum-bound matrix, apply warnings/prerequisites, repeated sections, CommonMark removal/rename, fenced archive content and wrapped retirement | surface advisory warnings, ignore fenced coverage headings, advance reviewed metadata; exact-1.13.0 show residual resolved upstream in 1.13.1 |
| `1.13.1` | stable | supported | cumulative source checkpoint; source-reviewed, executable regressions replayed on 1.15.0 | show residual resolved upstream in 1.13.1 |
| `1.13.2` | stable | supported | cumulative source checkpoint; source-reviewed, executable regressions replayed on 1.15.0 | see cumulative 1.15.0 audit |
| `1.14.0` | stable | supported | cumulative source checkpoint; source-reviewed, executable regressions replayed on 1.15.0 | see cumulative 1.15.0 audit |
| `1.14.1` | stable | supported | cumulative source checkpoint; source-reviewed, executable regressions replayed on 1.15.0 | see cumulative 1.15.0 audit |
| `1.14.2` | stable | supported | cumulative source checkpoint; source-reviewed, executable regressions replayed on 1.15.0 | see cumulative 1.15.0 audit |
| `1.14.3` | stable | supported | cumulative source checkpoint; source-reviewed, executable regressions replayed on 1.15.0 | see cumulative 1.15.0 audit |
| `1.15.0` | stable | supported reviewed baseline | cumulative source checkpoint; checksum-bound exact npm CLI matrix | see cumulative 1.15.0 audit |
| `1.16.0` | stable | supported | cumulative source checkpoint; replay fixtures target 1.17.0 (full live run NOTRUN until receipt) | npm engines >=22.12.0 channel split, scenario-step strict WARNING, config fail-closed validate, parser fixes; see cumulative 1.17.0 audit |
| `1.16.1` | stable | supported | cumulative source checkpoint; replay fixtures target 1.17.0 (full live run NOTRUN until receipt) | unrecognized delta sections ERROR with archive refusal; closed headings recognized; see cumulative 1.17.0 audit |
| `1.17.0` | stable | supported reviewed baseline | cumulative source checkpoint; checksum-bound exact npm CLI matrix | see cumulative 1.17.0 audit |

### Exact 1.15.0 Custody and Evidence Boundary

The [1.15.0 audit](openspec-1.15.0-audit.md) records seven independent Git/npm checkpoints for 1.13.1–1.15.0 and the checksum-bound exact npm 1.15.0 CLI matrix. The repeated-section show residual is resolved upstream in 1.13.1 and verified on exact 1.15.0, including additive requirement/scenario `name`. New WARNING-level diagnostics fail strict validation: unknown top-level metadata (valid `x-` extensions exempt since 1.14.2), ADDED requirement bodies over 500 characters (1.14.1; MODIFIED exempt), and text that archive would not carry into main specs (1.14.2; Purpose exempt). See [authoring guidance](openspec-validation.md#strict-warnings-in-openspec-114x). Older supported CLI retain validate/archive capabilities with advisory `versionOutdated: true`; the supported range and Node floor are unchanged.

OpenSpec 1.15.0 standalone install provides binaries and SHA256SUMS as a separate upstream distribution channel. AIFHub resolves an explicit executable, project-local `node_modules/.bin/openspec[.cmd]`, then PATH, and runs it as a process. It does not install binaries or detect install-type; `openspec version`, `openspec install` and `update --dry-run` remain upstream-owned. AIFHub runner still requires Node `>=20.19.0` because it is an `.mjs` process. Standalone binaries are outside the npm executable custody matrix.

### Exact 1.13.0 Custody and Evidence Boundary

The [1.13.0 audit](openspec-1.13.0-audit.md) records issue #198, exact Git/npm custody and executable regressions. Apply `warnings` and `missingPrerequisites` are additive: `state: ready` or `all_done` can coexist with a missing-spec warning. AIFHub preserves the full envelope and surfaces string warnings as `openspec-apply-warning` diagnostics without changing upstream state or replacing artifact validation. Coverage ignores fenced example headings while retaining repeated real sections. Exact 1.13.0 `show --deltas-only --json` omitted repeated-section deltas even though archive applied them; this residual was resolved upstream in 1.13.1 and exact 1.15.0 verifies both deltas. Canonical filesystem artifacts remain the coverage source. Generated workflows, init/update and Stores remain upstream-owned.

### Exact 1.12.0 Custody and Evidence Boundary

The [1.12.0 audit](openspec-1.12.0-audit.md) extends issue #171 at the user's request after the 1.11.0 checkpoint. It records exact tag/npm custody, report and archive-preflight semantics, source ownership, and reproducible CLI fixtures. The optional `--report findings` envelope differs from the default full report; AIFHub keeps full per-change validation. Archive blockers reported as `INFO` do not change validation's verdict even under strict mode, so successful validation does not imply archive eligibility. Diagnostics and the actual archive failure remain intact. Plan/improve now require proportional read-only grounding in the target repository before drafting implementation-dependent artifacts. Both release adaptations share one `/aif-analyze` bump to `0.14.0`.

### Exact 1.11.0 Custody and Evidence Boundary

The [1.11.0 audit](openspec-1.11.0-audit.md) records issue #171, prerequisite closure, independent Git/npm pins, the exact CLI matrix, source classification, corpus inventory and reproducible smoke command. The optional `show --diff` and `status --all` commands remain upstream-owned; existing AIFHub show arguments and per-change orchestration are unchanged. Partial batch failure exits `1` with diagnostics in the JSON envelope. Strict Purpose warnings require [bounded accepted-spec remediation](openspec-validation.md#purpose-placeholders-in-openspec-1110), preserving archived evidence.

Previous sequential checkpoint:

### Exact 1.10.0 Custody and Evidence Boundary

Git source custody and npm executable custody were verified independently:

| Chain | Pinned evidence |
|---|---|
| Git source custody | official tag [`v1.10.0`](https://github.com/Fission-AI/OpenSpec/releases/tag/v1.10.0), resolved commit `1ebddd17f40dde15dfd28289e4493c3cf05ee9df`, release publication `2026-08-19T22:33:44Z`, and official compare [`v1.9.0...v1.10.0`](https://github.com/Fission-AI/OpenSpec/compare/v1.9.0...v1.10.0) |
| npm executable custody | `@fission-ai/openspec@1.10.0`, publication `2026-08-19T22:31:32.924Z`, integrity `sha512-fuL3Rz7Jv+NnHeUM1XkbaXFo4bUdPttOWOC66/6SyfJr9rPOvGE47oBp+8XdDtPiiWZawa0Z9RDzGasetFu2eQ==`, shasum `a29f5a69038df6ab1f7be3d36645c866279f0245`, bin `openspec: ./bin/openspec.js`, and Node engine `>=20.19.0` |

The npm tarball was checksum-verified before its installed `.bin/openspec.cmd` shim, bound to the extracted `bin/openspec.js`, was run in disposable Windows fixtures. A PATH-resolved executable was not used as exact-package proof. The published package has no `preinstall`, `install`, or `postinstall` lifecycle script. Its dependency delta from `1.9.0` is confined to `@inquirer/core` (`^10.3.2` to `^11.2.1`) and `@inquirer/prompts` (`^7.10.1` to `^8.5.2`); the remaining runtime dependency names and ranges are unchanged. Context7 documentation for `/fission-ai/openspec` reflected current `main` and served only as supporting context, not a version-pinned `1.10.0` authority.

This is local exact-package compatibility evidence. It does not constitute CI verification, deployment verification, or production verification. At the 1.10.0 checkpoint, OpenSpec `1.11.0` was outside scope; its subsequent audit is recorded separately above.

### Exact 1.10.0 CLI Matrix

All commands below used the checksum-verified exact package in disposable fixtures with telemetry disabled process-locally unless the row explicitly audits the notice stream. Successful JSON rows parsed as one complete document.

| Surface | Exact result | AIFHub conclusion |
|---|---|---|
| `--version` | exit `0`, stdout `1.10.0`, empty stderr | version detection remains compatible |
| strict valid change | exit `0`; JSON keys `items`, `summary`, `version`, `root` | current strict runner argv and open envelope remain compatible |
| strict invalid change | exit `1`; parseable JSON preserved three `tasks.md` diagnostics | non-zero result remains fail-closed and raw evidence remains available |
| `status --json` | exit `0`; additive `planningHome`, `artifactPaths`, `actionContext`, and `root` fields | open-envelope parsing remains compatible |
| `show --deltas-only --json` | exit `0`; JSON keys `id`, `title`, `deltaCount`, `deltas`, `root` | show wrapper remains compatible |
| `instructions apply --json` | exit `0`; progress/tasks/state plus additive `root` | apply guidance remains compatible |
| `instructions archive --json` | exit `0`; `changeName`, `context`, `root` | archive guidance remains compatible |
| `instructions specs --json` through a declared Store | exit `0`; `planningHome.root` and `root.path` selected the Store, and both main-spec operations used `<planningHome.root>/openspec/specs/<capability-path>/spec.md` | no Store flag or resolver expansion is required in AIFHub |
| custom schema without a specs artifact | `new change` emitted native `skip_specs: true`; strict validation exited `0`; the AIFHub delta-spec check passed | existing native marker reader is compatible |
| blocked capability retirement | archive exited `1`, named bounded blocking content and `No files were changed.`, and the pre/post file inventory plus SHA-256 values were identical | finalizer remains fail-closed; no local archive fork is needed |
| telemetry notice module | first-run notice produced zero stdout writes and one stderr write | JSON/piped stdout remains clean; runner stderr preservation is sufficient |
| `schemas --json` | exit `0` and returned the built-in `spec-driven` schema | schema discovery remains upstream-owned |

### 1.10.0 Source Classification

The official compare contains 18 commits and 78 changed files. Every commit and changed file was inspected against the adapter boundary:

| Classification | Upstream concerns | AIFHub result |
|---|---|---|
| `adapter-change-required` | release/version boundary and stronger task-plan guidance | update reviewed metadata/freshness docs and require inline completion verification in `/aif-plan` plus `/aif-improve` |
| `regression-or-no-op` | stderr telemetry hygiene, Store-root specs instructions, no-spec schema scaffolding, blocked-retirement diagnostics, and existing command JSON/exit behavior | retain the runner, finalizer, and native `skip_specs` reader; add focused deterministic contracts only |
| `upstream-owned` | Zed support, `init --language`, prompt picker, feedback, custom profiles, OpenCode command generation, completion tip/package lifecycle, `openspec update`, schemas, and generated tool assets | do not copy, install, update, or manage these surfaces in AIFHub |

### 1.10.0 Release-specific Semantics

- Generated task instructions now require each checkbox to say how completion is verified through a test, command, observable behavior, or delivered artifact. Because AIFHub authors and refines canonical `tasks.md`, its plan and improve injections mirror that rule; standalone verification tasks are reserved for broader integration or system behavior spanning multiple implementation tasks.
- Specs instructions now identify main-spec reads through the response's Store-aware `planningHome.root`. AIFHub preserves the additive JSON envelope and keeps Stores upstream-owned; it does not add `--store` selection to the production resolver.
- A custom schema without a specs artifact now scaffolds `skip_specs: true`. AIFHub's existing native metadata reader accepts that marker and does not demand a delta the schema cannot produce.
- A blocked last-requirement retirement now names bounded unaccounted content. AIFHub preserves the non-zero exit plus raw stdout/stderr evidence, and failed archive remains non-mutating.
- The first-run telemetry notice moved to stderr, JSON commands remain parseable, and the published package removed install lifecycle scripts. AIFHub does not add telemetry, completion, install, or package-manager logic.
- Zed, `init --language`, prompt picker changes, custom-profile sync dependencies, OpenCode argument forwarding, feedback, update hints, generated skills/commands, and package dependency changes remain upstream-owned no-ops.

Previous `1.9.0` evidence remains part of the sequential ledger:

- Non-strict validation keeps malformed task numbering as three `tasks.md` warnings, returns exit `0`, and reports the change as valid. Strict validation preserves the same warnings, returns exit `1`, and reports the change as invalid; AIFHub verification uses strict validation and fails closed.
- Scenario-loss validation detects an arbitrary real nested `#### Edge case`, returns exit `1`, and preserves the stable `widgets/spec.md` path and omission message in QA evidence. A failing scenario-loss result cannot produce a passing verify gate or archive eligibility.
- In a root without registered Stores, `list --json` and bulk `validate --all --json` fail, while `schemas --json` succeeds and includes the built-in `spec-driven` schema. The successful schemas result is the exact `1.9.0` contract, not a false green.
- Invalid archive input returns exit `1` without changing the disposable fixture tree. Successful non-TTY archive output is ANSI-free; merged specs preserve blank lines and end with exactly one final newline.
- Generated apply guidance retains an out-of-scope work guard, and JSON command output remains parseable without a telemetry notice when telemetry is disabled process-locally.

Reviewed upstream behavior:

- OpenSpec `1.8.0` allows explicitly destructive capability retirement through `retire_capabilities: true`. AIFHub planning writes this native marker only when the selected CLI is `>=1.8.0` and the user explicitly authorizes retirement; it must not infer retirement merely from an empty resulting capability.
- OpenSpec `1.8.0` moves scenario loss detection into validation and names omitted scenarios. AIFHub already fails closed on non-zero validation and now has a regression that preserves the upstream path and diagnostic in QA evidence.
- OpenSpec `1.8.0` counts nested task progress. AIFHub's recursive task-line parser already counts indented checkboxes, with a focused regression covering that no-op compatibility result.
- The vendor-neutral agents target (`agents`), MiniMax Code, Rovo Dev CLI, opt-in Copilot cloud-agent files, and generated agent assets remain OpenSpec-owned. AIFHub does not generate or manage those targets.
- OpenSpec `1.7.0` makes `.openspec.yaml` with `skip_specs: true` the native declaration for changes without spec deltas. AIFHub honors it in the artifact contract and in `/aif-mode sync --all`; an invalid marker is sent through validation instead of being silently skipped. The older proposal reason remains the compatibility path for pre-1.7 CLIs and already-authored plans.
- OpenSpec `1.7.0` adds project context to `instructions apply|archive`; the shared runner now has an explicit regression for `openspec instructions archive --change <id> --json` while final archive mutation remains owned by the installed AIFHub finalizer wrapper.
- Change IDs with leading digits, nested spec folders, and UTF-8 BOM input are supported upstream. AIFHub's resolver already accepts numeric-leading IDs, recursive spec discovery already handles nested folders, and the pre-1.7 status rejection remains a bounded compatibility fallback only when status actually fails.
- OpenSpec `1.6.0` promotes the reviewed beta behavior to stable, including consistent resolution and task progress for nested specs and task files. The beta-to-stable source diff contains only release metadata and changelog updates, so no additional AIFHub command rewrite is required.
- OpenSpec `1.6.0-beta.1` converges validate, view, and archive resolution, and archive validation failures return a non-zero exit code. AIFHub's existing non-zero fail-closed handling remains compatible.
- The prerelease adds `/opsx:update`, Oh My Pi and Trae adapters, automatic OpenSpec CLI permission in generated skills, unified requirement parsing, archive scenario-drift fixes, and empty Store registration. Those integrations and generated skills remain upstream-owned.
- OpenSpec `1.5.0` introduces Stores in very early beta, fixes config parsing for values wrapped in JSON containers, and escapes carriage returns in generated YAML frontmatter for CRLF-authored values.
- OpenSpec `1.5.0` adds an additive `root` field to JSON command results. AIFHub parses additive fields without requiring a closed response schema, so no command or prompt rewrite is required.
- OpenSpec `1.4.1` fixes `openspec update` for projects that already have their own `workspace.yaml`.
- OpenSpec `1.4.0` includes Kimi CLI support, Mistral Vibe support, sync skills by default through `/opsx:sync`, case-insensitive requirement headers, and clearer validation hints.
- OpenSpec workspace beta view state is OpenSpec-owned and lives under `.openspec-workspace/view.yaml`.

AIFHub remains adapter-only: it does not install or manage OpenSpec skills, `/opsx:*` commands, tool integrations, agent targets, Stores, OpenSpec workspace beta state, or `openspec update`. In particular, it does not install or manage Kimi CLI or Mistral Vibe integrations; it also does not manage MiniMax Code, Rovo Dev CLI, or Zed integrations, and it does not run `openspec init --language`. The default Store, self-upgrade flow, profiles, tool command names, config parsing, and generated command/frontmatter content remain upstream-owned. AIFHub does not own OpenSpec workspace beta state and does not run or manage `openspec update`.

`openspec update` is upstream OpenSpec behavior. `/aif-mode sync` compiles AIFHub generated rules and requests OpenSpec validate/status through the adapter when configured and available.

## Опциональная Инициализация

Projects may initialize OpenSpec without tool integrations:

```bash
openspec init --tools none
```

This is optional. The extension installer does not run it.

OpenSpec skills and slash commands are not installed by this extension.

This initialization is for user projects. The `aifhub-extension` package repository does not ship root `openspec/` or root `.ai-factory/rules/generated/` content; generated rules are derived in user projects and safe to regenerate. OpenSpec examples in this repo belong only under fixture paths, and extension behavior requirements are validated by prompt contracts and tests instead of committed root OpenSpec specs.

## Artifact Protocol Profiles

The selected `aifhub.tools.openspec` owns its active config profile. Legacy AI Factory-only mode does not add OpenSpec settings or OpenSpec runtime paths:

```yaml
aifhub:
  tools:
    openspec: false
    hlv: false
    lekalo: false
paths:
  context: CONTEXT.md
  plans: .ai-factory/plans
  specs: .ai-factory/specs
  rules: .ai-factory/rules

utilities:
  context_tools:
    enabled: []
  graphify:
    enabled: false
    uv_check: uv --version
    install: uv tool install graphifyy
    activate: graphify install
    report_command: graphify .
  codegraph:
    enabled: false
    command: codegraph
    status: codegraph status
    init: codegraph init .
    index: codegraph index --quiet .
    query: codegraph query --path . --limit 10 --json
    purge: codegraph uninit --force .
```

OpenSpec-native mode adds the OpenSpec settings and runtime path profile shown below.

## OpenSpec-Native Config

OpenSpec-native mode is selected through `.ai-factory/config.yaml`:

```yaml
aifhub:
  tools:
    openspec: true
    hlv: false
    lekalo: false
  openspec:
    root: openspec
    installSkills: false
    validateOnPlan: true
    validateOnImprove: true
    validateOnVerify: true
    statusOnVerify: true
    archiveOnDone: true
    useInstructionsApply: true
    compileRulesOnSync: true
    validateOnSync: true
    requireCliForPlan: false
    requireCliForImprove: false
    requireCliForVerify: false
    requireCliForDone: true
    requireGeneratedRulesForVerify: false
    requireGeneratedRulesForDone: true
    requireRulesPassForVerify: false
    requireRulesPassForDone: true
    requireSpecCoverageForVerify: false
    requireSpecCoverageForDone: true
    allowWarnOnDone:
      rules: false
      coverage: false
      openspecStatus: true

paths:
  context: CONTEXT.md
  plans: openspec/changes
  specs: openspec/specs
  state: .ai-factory/state
  qa: .ai-factory/qa
  generated_rules: .ai-factory/rules/generated

utilities:
  graphify:
    enabled: false
    uv_check: uv --version
    install: uv tool install graphifyy
    activate: graphify install
    report_command: graphify .
```

`paths.context` is protocol-neutral and defaults to `CONTEXT.md`. Both profiles render the default or preserve a custom project-relative value; neither profile requires, creates, validates, or imports the optional glossary file. `/aif-analyze` owns opt-in creation and patch updates, while all other commands are read-only consumers.

`installSkills: false` задан намеренно. AIFHub Extension использует OpenSpec artifacts и `scripts/openspec-runner.mjs` как optional CLI adapter, а не OpenSpec-installed skills или slash commands.

Секция `utilities` protocol-neutral. Она хранит только optional tool preferences. `utilities.context_tools.enabled` хранит user-accepted provider ids из `/aif-analyze`; follow-on skills вызывают `ai-factory aifhub-memory-tools select --from-project --command <skill> --json` и используют только `selected_tools`. Graphify остается manually installed/activated/run пользователем. CodeGraph остается manual CLI-only и может использоваться `/aif-explore` только когда выбран CLI, с purge перед завершением.

`paths.archive` is an upstream AI Factory legacy plan archive path. AIFHub documents the upstream default `.ai-factory/archive/`, but OpenSpec-native canonical archive/finalization does not use `paths.archive`; it remains under OpenSpec CLI archive behavior, accepted specs in `openspec/specs/**`, and AIFHub evidence under `.ai-factory/qa/<change-id>/` plus `.ai-factory/state/<change-id>/`.

On first bootstrap, `/aif-analyze` may create the OpenSpec marker after asking for the artifact protocol. If `.ai-factory/config.yaml` is missing and the user did not explicitly request OpenSpec-native mode, interactive runtimes ask the user to choose `legacy AI Factory-only` or `OpenSpec-native` before writing the config. Existing configs are preserved without prompting. Autonomous/subagent runs do not ask; they default to legacy AI Factory-only and report OpenSpec-native mode as an open question.

Localization preferences collected before this choice are carried as pending config values and written only after the artifact protocol is resolved.

Action toggles such as `validateOnPlan`, `validateOnImprove`, `validateOnVerify`, `statusOnVerify`, `archiveOnDone`, `compileRulesOnSync`, and `validateOnSync` decide which operations are attempted. Policy flags such as `require*` and `allowWarnOnDone` decide whether missing, stale, failed, or warning-only evidence blocks a command.

Comments after a mapping key such as `openspec: # project defaults` preserve the nested settings. With `archiveOnDone: false`, readiness reports `archive-disabled-by-policy` and the change stays active. Both readiness and finalization require a successful saved `openspec-validation.json` even if a fresh CLI check succeeds. An accepted `verify` warning stays visible as `WARN` in the final and PR summaries.

Set `DEBUG_FIX=1` for diagnostic messages on stderr when investigating policy, verification, or consumer checks.

The defaults keep planning and verification degraded-friendly while making `/aif-done` strict: verify can warn on missing CLI, generated rules, rules gate evidence, or coverage evidence; done requires current generated rules, a passing durable rules gate, current passing coverage, and archive-capable CLI unless config relaxes those requirements.

## Workflow Plan ID Policy

One explicit primary work item from structured MCP input or a canonical provider URL is an AIFHub source binding and takes precedence over ordinary new-plan allocation. The contract supports GitHub Issues, Linear, Jira, YouGile, and other MCP-backed task systems. Accepted MCP evidence supplies a provider, stable source reference, and structured human-readable external ID; titles, descriptions, branch names, labels, roadmap text, and search-result ordering are never identity evidence. Multiple linked work items keep ordinary mode-specific allocation unless the request explicitly designates one item as primary.

OpenSpec-native mode uses OpenSpec `change-id` values and ignores AI Factory `workflow.plan_id_format` for canonical artifact names. Ordinary unlinked new plans derive a slug-like change ID. A source-bound plan derives `<normalized-external-id>-<request-slug>`: GitHub `156` can write `openspec/changes/156-fix-login-timeout/`, Linear `ENG-431` can write `openspec/changes/eng-431-fix-login-timeout/`, and Jira `PROJ-77` can write `openspec/changes/proj-77-refresh-token/`. This override remains independent of `workflow.plan_id_format`.

Only a source-bound proposal persists one exact `## AIFHub Source Binding` with `Provider`, `Primary source`, `External ID`, and `Branch`; ordinary proposals omit the whole reserved section. `Primary source` is distinct from the comma-separated `Roadmap Linkage.Issues`: secondary links and equal external IDs never satisfy a collision check across another provider, tenant, or repository. `Branch` stores the exact attached creation branch or `none`; downstream active-change resolution checks one exact binding before ordinary branch-to-slug variants. When multiple valid bindings intentionally name the same branch, the current pointer may select one of those exact candidates; unrelated invalid bindings are warnings and are excluded from slug matching. The change ID must begin with the normalized external ID and contain a non-empty request slug.

Legacy AI Factory-only mode follows upstream `workflow.plan_id_format`. Slug mode uses the same `<normalized-external-id>-<request-slug>` identifier. Sequential mode preserves the four-digit consumer prefix: a decimal external ID in `1..9999` occupies the prefix (`0156_fix-login-timeout`), while an alphanumeric or out-of-range key keeps an allocated ordinal and begins the semantic stem (`0042_PROJ-77-refresh-token`). Classic plans synchronize double-quoted `source_binding.provider`, `source_binding.primary_source`, `source_binding.external_id`, and `source_binding.branch` values in companion `status.yaml` and validate the Markdown/YAML pair together after creation or explicit rebind; the reader tolerates consistent deeper indentation and single-quoted scalars. Marked ultra keeps the Markdown binding only in upstream-owned `index.md`.

Source-bound identity remains fail-closed. Before allocating a path, planning reuses exactly one active artifact with the same full `Primary source`, even if its original slug differs. An unbound, malformed, unsynchronized, or differently bound occupant returns `source-plan-id-collision` without overwrite or loss of the external-ID prefix. `HANDOFF_BRANCH_PREPARED=1` retains upstream precedence and disables the legacy sequential compatibility prefix, but the semantic stem remains external-ID-prefixed.

When legacy AI Factory-only mode uses `sequential`, upstream `/aif-archive` excludes archived files under `paths.archive/plans/` from active plan discovery and from the next sequential number calculation. OpenSpec-native `change-id` directories remain non-sequential and are not renamed to `NNNN_` plan files.

In short: explicit primary MCP work items use their readable external ID plus request slug, full source identity prevents cross-provider collisions, archived legacy plans are excluded from active plan discovery and ordinary sequential numbering, and unlinked OpenSpec-native changes remain ordinary `openspec/changes/<change-id>/` directories.

## AIFHub Wrapper Behavior

| AIFHub command | OpenSpec CLI feature |
|---|---|
| `/aif-analyze` | optional `openspec init --tools none` guidance or filesystem skeleton |
| `/aif-plan full` | `openspec validate <change>` when `validateOnPlan` is enabled; CLI absence blocks only when `requireCliForPlan` is true |
| `/aif-improve` | `openspec validate <change>` when `validateOnImprove` is enabled; CLI absence blocks only when `requireCliForImprove` is true |
| `/aif-implement` | `openspec instructions apply --change <id>` when `useInstructionsApply` is enabled and CLI is available |
| `/aif-verify` | `openspec validate`, optional `openspec status` evidence, policy-derived diagnostics, coverage, and final `aif-gate-result` with `"gate": "verify"` |
| `/aif-rules-check` | Upstream rules gate plus AIFHub generated-rules overlay for OpenSpec specs/deltas |
| `/aif-roadmap check` | Local lifecycle reconciliation plus optional current GitHub phase evidence; no OpenSpec CLI mutation |
| `/aif-done` | AIFHub artifact contract check, then `openspec archive <change> --yes` when archive is required, then one bounded linked-roadmap transition |
| `/aif-commit` | Read-only local lifecycle and optional GitHub freshness gate before the upstream git commit flow |
| `/aif-mode sync` | generated-rule compile plus validate/status according to sync flags; generated-rule compilation may call `openspec show <item> --json` through `scripts/openspec-rules-compiler.mjs` and `showOpenSpecItem()` |
| `/aif-mode doctor` | CLI, Node, active change, effective policy, generated rules, latest verify gate, rules gate, coverage, AIFHub artifact contract, and archive readiness diagnostics |

Do not route users to OpenSpec slash commands such as `/opsx:propose`, `/opsx:apply`, or `/opsx:archive`.

## Roadmap Linkage and Lifecycle Compatibility

OpenSpec-native proposals use one standardized `## Roadmap Linkage` section with `Issues`, `Milestone`, `Roadmap item/slice`, and `Rationale`. Values come from explicit user or canonical planning input; unavailable assignments remain explicit `none` and are not inferred from GitHub titles, labels, branches, or unrelated roadmap text. A linked active change is registered as local `planned` by `/aif-roadmap check`.

The configured roadmap may contain one marker-bounded local table:

```markdown
<!-- aifhub:roadmap-change-lifecycle:start -->
## OpenSpec Change Lifecycle
...
<!-- aifhub:roadmap-change-lifecycle:end -->
```

The table stores only local `planned` and `finalized` states. `/aif-roadmap` owns the complete roadmap and managed-block reconciliation. `/aif-done` co-owns only one linked transition to `finalized`, and only after successful OpenSpec archive; failed readiness, verification, artifact-contract, dirty-tree, or archive paths do not write the roadmap. If archive succeeds but the marker-bounded update fails, finalization reports archive success plus a roadmap `handoff`, does not roll back archive, and returns `/aif-roadmap check`.

`/aif-commit` reads this local lifecycle state but never writes it. Durable successful finalization with a missing or non-`finalized` linked row is deterministic local drift and blocks commit before the upstream proposal; user confirmation cannot bypass it. Missing, partial, or later-changing GitHub evidence is external drift and remains warning-only by default.

GitHub open/closed/merged state stays outside the managed block. A post-merge `/aif-roadmap check` refreshes current issue, PR, and milestone evidence while retaining the evidence-backed local `finalized` row. Remote merge or closure never becomes local finalization proof, and credentials or private authentication diagnostics are never persisted in roadmap output.

## AI Factory 2.12 Optional Artifact Audit Bridge

AI Factory 2.12+ provides an optional read-only artifact audit command that can inspect OpenSpec and AIFHub runtime evidence together:

```bash
ai-factory audit-artifacts openspec .ai-factory/qa .ai-factory/state --json
```

This audit bridge is diagnostic-only for AIFHub Extension. It may supplement `/aif-mode doctor` output when available, but it is not mandatory, not archive-blocking, and not a replacement for AIFHub generated rules, coverage, rules gate, verify gate, or OpenSpec archive readiness checks.

## AI Factory 2.13 Commit Plan and Distillation

AI Factory 2.13+ owns generic active plan `## Commit Plan` grouping in `/aif-commit`. AIFHub must not duplicate parent grouping logic. The AIFHub `aif-commit` injection remains a read-only roadmap/GitHub freshness overlay, and `/aif-commit` remains the only commit owner.

In OpenSpec-native mode, an active `openspec/changes/<change-id>/tasks.md` file may be the plan source that contains `## Commit Plan`. If no active change/plan resolves, AIFHub keeps upstream staged-diff behavior. When upstream detects the plan, AIFHub must preserve the upstream grouping prompt and options such as `Follow Commit Plan`, `Commit everything together`, and `Adjust grouping`.

AI Factory 2.13+ includes `/aif-distillation`. It is an upstream utility skill for turning books, docs, folders, or URLs into reusable Agent Skills. It is not an AIFHub lifecycle stage, does not create OpenSpec changes, and must not write `openspec/changes/**`, `openspec/specs/**`, `.ai-factory/qa/**`, or `.ai-factory/rules/generated/**`. It writes generated skill packages to the current agent skills directory.

Examples:

```text
/aif-distillation docs/memory-tools-research --name aifhub-memory-tool-selection
/aif-distillation docs/context-providers.md --name aifhub-context-providers
```

## Upstream Project-Context Utilities

Upstream `/aif-architecture`, `/aif-docs`, `/aif-qa`, and `/aif-roadmap` remain project-context utilities with AIFHub guardrails. They are not required per-change OpenSpec lifecycle gates.

- `/aif-architecture` owns project-level architecture context generation at `paths.architecture`, plus the architecture pointer in resolved `paths.description` and the architecture row in root `AGENTS.md`.
- `/aif-docs` owns the root `README.md`, the resolved `paths.docs` directory, generated docs site output when explicitly requested, and the Documentation section in `AGENTS.md`.
- `/aif-qa` owns upstream manual QA artifacts under `paths.qa/<branch-slug>/`, including `change-summary.md`, `test-plan.md`, and `test-cases.md`.
- `/aif-roadmap` owns only the configured roadmap artifact, `.ai-factory/ROADMAP.md` by default.

These utilities must not create or mutate `openspec/changes/**`, `openspec/specs/**`, `.ai-factory/state/**`, `.ai-factory/rules/generated/**`, or AIFHub verification/finalization evidence under `.ai-factory/qa/<change-id>/`. `/aif-qa` may use the same configured `paths.qa` root as AIFHub, but upstream manual QA artifacts use branch slugs while `/aif-verify` and `/aif-done` evidence use OpenSpec `change-id` directories.

### Branch-scoped QA design and execution

Upstream `/aif-qa` writes `change-summary.md`, `test-plan.md`, and `test-cases.md` under `paths.qa/<branch-slug>/`; `/aif-qa-check` executes those cases and writes `qa-check.md` in the same directory. Both derive a collision-resistant `<safe-prefix>-<hash8>` from the original branch name.

Current QA-check results bind to `tested_revision` plus `worktree_digest` for git or `manual_build_id` outside git, and to `source_digest` plus per-case `case_digests`. Changed bindings mark affected outcomes unchecked `Stale` while preserving prior comments and evidence as history. Evidence should match the execution surface: backend tests, CLI, API, file/docs, and database-read cases are not blocked solely by missing browser automation.

AI Factory 2.19 adds upstream-owned browser replay evidence under the same branch slug: Playwright-compatible scripts at `paths.qa/<branch-slug>/browser-replay/TC-NNN.js` with replaced versions kept in `browser-replay/history/`. Each script carries its case digest, target fingerprint, and script digest, supports the `AIF_BASE_URL` placeholder, and requires one proof run before counting as current evidence; stateful replays restore preconditions and renew authorization. A bounded exploratory pass follows replay only on concrete change-risk signals, and replay failures or stale scripts are preserved rather than silently overwritten.

`agent-context.md` and `agent-history.md` may preserve only reusable non-sensitive setup facts or cross-run lessons. Production, unknown targets, destructive actions, and external side effects require explicit authorization for the current target/action. Persisted evidence replaces credentials, cookies, authorization values, tokens, one-time codes, private data, and sensitive URL parameters with `[REDACTED]`.

Branch-scoped `qa-check.md` and `browser-replay/` artifacts are not change-scoped AIFHub evidence. They cannot by themselves satisfy `/aif-verify`, `/aif-done`, `coverage.json`, rules evidence, `done-readiness.json`, `done.md`, or `openspec-archive.json`; no implicit bridge is registered.

## AI Factory 2.25 Reviewed Release

| Release | Annotated tag | Commit and npm gitHead | Consumer target |
|---|---|---|---|
| [2.24.0](https://github.com/lee-to/ai-factory/releases/tag/2.24.0) | `e2236babf540c2ed2a39cddcca2fcb56aa2f7bc7` | `cd7c4b544e456366c1d65c7f30e387797326856b` | `v224` |
| [2.25.0](https://github.com/lee-to/ai-factory/releases/tag/2.25.0) | `933adc376d331e616a7099f98c21409a0ac0d249` | `a43c06e72fe760c42475fd285daba7ee68e36a65` | `v225` |

The schema URL now names 2.25.0. Both packages retain Git blob `a3d42681f43f644c4f01d2daf80e56a01d1893aa` and the same requirement gate in `skills/aif-implement/references/IMPLEMENT-TASK.md`. The offline core test accepts separate `AIFHUB_TEST_AI_FACTORY_224_ROOT` and `AIFHUB_TEST_AI_FACTORY_225_ROOT` paths to check the published packages.

- **Installation.** 2.24 adds transformer reconciliation for ZCode. AI Factory owns generated commands, shared skill migration, architecture options and Swarm. AIFHub reads the installed skills directory from the ledger. Swarm progress cannot accept an AIFHub task or finalize a change.
- **Codex.** The installed skill uses `$aif-*` invocations. The consumer test renders expected Codex bytes from the upstream source before comparing each installed skill without its injection. Reference examples inside `aif-gate-result` fences preserve their protocol commands. Missing references, changed text and edited protocol commands fail the comparison.
- **Updates.** AI Factory rewrites `.ai-factory.json` using its supported fields. For 2.23–2.25 the smoke test saves a manual dispatch preference and a plan agent with a timeout. For the earlier targets it preserves a Codex MCP preference without launching an MCP server. It checks the preference after both updates and separately checks unknown YAML settings in `.ai-factory/config.yaml`. Keep custom settings outside the generated JSON ledger.
- **Managed agents.** The consumer compares each TOML file with its source and verifies the ledger digests using AI Factory's path and file bytes. The targeted update starts from a tracked older version. AI Factory preserves local edits even with `--force`.
- **Review and planning.** Explicit `/aif-improve +check` in Codex inherits session permissions. Configuration alone does not dispatch the validator. In 2.25, when automatic validation is unavailable, an unverified Suggestion yields a warning and an unverified Critical finding blocks review. The upstream review, risk-based test guidance, logging levels and model selection remain under AI Factory control. AIFHub keeps its own evidence and acceptance checks.

## AI Factory 2.23 Reviewed Release

Историческая проверка тега [`2.23.0`](https://github.com/lee-to/ai-factory/releases/tag/2.23.0) — **первый аннотированный тег линейки**: tag object `38190bbc253cf99bf70d612941eb9020e1b3bb3e` разыменовывается в commit `eabdfe9c8015e07ac7334bb9a66c262d94034d08`, matching the npm `ai-factory@2.23.0` `gitHead` (2.20.0/2.21.0/2.22.0 — lightweight-теги на коммитах). Range `2.22.0...2.23.0`: **8 commits and 46 changed files** (+1573/−30, per-file `git diff` на exact tag, без суммирования с 275 файлами фазы 2.22). Дата review: 2026-11-11. Ре-аудит выполнен на чистом built exact-tag дереве (`upstream-roots/ai-factory-2.23.0`, checkout = разыменованный annotated tag). Историческая фраза «Upstream already publishes tag 2.23.0, which stays out of scope» относилась к первоначальному 2.22-review и в этой фазе квалифицирована в ledger минимальной вставкой; настоящая секция — review published 2.23.0. Диапазон `>=2.11.0 <3.0.0` и ultra boundary `>=2.18.0` не изменены.

### AI Factory 2.23 surface audit

Контрактный слой дельты byte-идентичен 2.22.0 (per-blob сверка между тегами): schema blob `a3d42681f43f644c4f01d2daf80e56a01d1893aa`, `src/core/injections.ts` `7a209115ab4ae283738c43ad243c218e12559356`, `installer.ts`/`extension-ops.ts`/`skill-targets.ts`/`skills-migration.ts`/`extensions.ts`/`instruction-manifest.ts`/`instruction-inventory.ts`/`schemas/instruction-manifest.schema.json`/`completion-hook.ts`, все 13 target SKILL.md и закреплённый `skills/aif-implement/references/IMPLEMENT-TASK.md` — SAME; меняется только исполняемый install/update-путь. Фактическая дельта `package.json`: version bump, новый script `test:dispatch` и 5 keywords; `deps`/`engines`/`bin` не менялись (проверено diff'ом, не формулой).

| Material surface | Факты | Вердикт |
|---|---|---|
| `src/core/dispatch.ts` (нов., +125), `dispatch-registry.ts` (нов., +55), `src/cli/commands/dispatch.ts` (нов., +64), регистрация `ai-factory dispatch <phase>` в `cli/index.ts` | resolve фазы через пользовательский `.ai-factory.json`; spot-check на built дереве: `resolvePhaseDispatch(null,'plan')` → `{kind:'no-config'}`, CLI без конфигурации — тихий exit 0; `isDispatchPhase` экспортируется; `dist/core/dispatch.js`, `dist/cli/commands/dispatch.js`, `skills/aif-loop/references/DISPATCH.md` присутствуют | **retain/no-op** (AIFHub не объявляет `dispatch`/`phases`/`dispatchAgents`/`agents`-runtimes — тихий no-op без конфигурации; upstream phase `completed` не получает authority над AIFHub acceptance/verify/done) |
| Проектные ключи `dispatch`/`phases`/`dispatchAgents` в `.ai-factory.json` | `config.ts` (+80): `DISPATCH_PHASES`, `PhaseDispatch`, `normalizeDispatchFields` (unknown phase keys игнорируются, invalid mode → `manual` при наличии конфигурации) | **runtime no-op + docs adapter** (ключи не объявляются extension'ом; bounded-комментарий в `config-template.yaml`; upstream-owned) |
| `src/cli/commands/init.ts` (+5) | сохранение пользовательских `dispatch`/`phases`/`dispatchAgents` при re-init | **no-op** (upstream-owned; наш `.ai-factory.json` эти ключи не пишет) |
| `src/cli/commands/update.ts` (+8/−5) | `promptForNewSkills`: interactive checkbox теперь `checked: false` (ничего не добавляется по умолчанию); non-interactive skip-семантика сохранена (переформулирована) | **upstream-owned no-op с behavior-верификацией в v223** (deterministic fake-update прогоняет v223; interactive checkbox вне harness — ledger-строка без runtime-претензий) |
| `src/core/agents.ts` (+20): runtime `chatgpt` и runtime `openrouter` | два отдельных builtin-runtime (`chatgpt` `.chatgpt/skills`, `openrouter` `.openrouter/skills`, `supportsMcp: false`) | **no-op** (две отдельные строки по прецеденту Antigravity; скоуп agentFiles остаётся codex+claude) |
| `skills/aif-loop/SKILL.md` (+31/−3): Step 4.0 «Phase dispatch (optional, backwards-compatible)», `references/DISPATCH.md` (нов., +101), `manual_dispatch`, budget-поля | upstream loop internals; `manual_dispatch` — 1 hit в DISPATCH.md | **no-op upstream-owned** (aif-loop не injection target: 13 targets не содержат aif-loop; coupling `aif-loop`/`manual_dispatch`/`phase_started_epoch_seconds` в consumer-smoke и матрицах 2.20/2.22 — 0 совпадений; upstream phase dispatch ≠ worker-dispatch терминология AIFHub в `TASK-COORDINATION.md`/`REVIEW-DELEGATION.md`/`aif-done`) |
| `skills/aif-quality-setup/tests/*` → 18 `*.stub`-переименований (R100, per-blob byte-equal) + `prepare-fixture.mjs` (нов., +112), `test-quality-setup.mjs` (+163/−3) | upstream test-infra: фикстуры переименованы в `*.stub`, готовятся скриптом перед прогоном | **no-op** (upstream test-infra; **не** «новый skill 2.23» — aif-quality-setup уже в 2.22 inventory) |
| `.github/workflows/ci.yml`, `AGENTS.md`, `README.md`, `docs/*`, `scripts/test-dispatch*.{mjs,sh}`, `test-update.sh`, `cleanup-blocked-skill.py`, `package-lock.json` | upstream repo infra/docs | **no-op** |

Schema scope: локальная `schemas/extension.schema.json` остаётся byte-equal blob `a3d42681…` (upstream `$id` с moving `2.x` не перепинивается); перепинены только URL в `extension.json`, `validate-extension.mjs` и fixture. Consumer smoke: слот v223 (exact 2.23.0) рядом с историческими v218/v219/v220/v222, reference-path sentinel binding 2.22 сохраняется (contract layer byte-identical); deterministic v223-позитивы/негативы и shared `.agents/skills` маршрут покрыты, exactly-one за запуск. Opt-in core223-матрица (`AIFHUB_TEST_AI_FACTORY_223_ROOT`) на built exact-tag дереве: version/blob/byte-equality, sentinels, compose 13×3 marker-once + rendered byte-equality, rollback, migration custody — pass (9/9). Live v223 opt-in прогон (built exact-tag 2.17.0 root + локальный 2.23.0 toolchain): preflight PASS, clean-install FAIL на пред-существующем дрейфе `noncanonical-openspec-config` (наследие фазы 2.22, вне этого change), далее NOT_RUN — PASS не заявляется. Терминологическая граница: upstream cross-agent phase dispatch ≠ worker-dispatch AIFHub.

## AI Factory 2.22 Reviewed Release

Reviewed baseline: опубликованный тег [`2.22.0`](https://github.com/lee-to/ai-factory/releases/tag/2.22.0), commit `4723d0bbc3b2fae0306d9934545fdd2d193c9578`, matching the npm `ai-factory@2.22.0` `gitHead`. Полный кумулятивный range `2.20.0...2.22.0` (включая промежуточный `2.21.0`, tag/npm `gitHead` `a528cd49b214ae250fc9bda02721e48a8d8fee9a`): **144 commits and 275 changed files** (`compare` без усечения, `truncated: null`). Дата review: 2026-11-11. Ре-аудит выполнен на чистом built exact-tag дереве; предыдущий cumulative ledger 2.20/2.19/2.18 сохранён ниже и в prose `sources.ai-factory.notes`; диапазон `>=2.11.0 <3.0.0` и ultra boundary `>=2.18.0` не изменены. Upstream уже существует тег `2.23.0` — вне скоупа этого review, `compat` его покрывает.

### AI Factory 2.22 surface audit

Compare API возвращает усечённую статистику (`+0/-0 modified`) для большинства файлов — факты дельт сняты per-file `git diff` на exact tag; нулевые/отсутствующие stats ≠ unchanged.

| Material surface | Факты | Вердикт |
|---|---|---|
| `schemas/extension.schema.json` | blob `a82b8a0b…` → `a3d42681f43f644c4f01d2daf80e56a01d1893aa` (8394 bytes); дельта аддитивна: optional `toolPermissions` (Claude Code-only), optional `agents[].homeSkillsDir`; текущий extension.json валиден против новой схемы | **adapter** (byte-sync + перепин; поле в манифесте не объявляется) |
| `src/core/config.ts` (+11/−2) | `useSymlinks`, `skillSymlinks`, каталог `.windsurf/skills` | **adapter**. При обновлении Claude с `--symlinks` до материализации копий учитываем только прямые ссылки из `skillSymlinks.links` для установленного навыка на `.agents/skills/<имя>`. Сохраняем общую копию один раз. Подменённые цели блокируют обновление. |
| `src/core/extension-ops.ts` (+23) | `applyExtensionToolPermissions`/`removeExtensionToolPermissions`; `resolveSkillTargets` select-option | **no-op** (нет деклараций `toolPermissions`) |
| `src/core/extensions.ts` (+30) | парсинг/валидация `toolPermissions`, `homeSkillsDir` | **no-op** (поле не объявляется) |
| `src/core/installer.ts` (+104) | `includeRequiredSkills`, `assertRequiredSkillTargetsSafe` (required-skill safety) | **retain** (поведенческая ре-проверка через smoke/core-matrix) |
| `src/core/skill-targets.ts` (+37) | `usesSharedDevinProfile` (devin+windsurf), render context v2 | **no-op** (наш runtime-скоуп codex+claude) |
| `src/core/skills-migration.ts` (+62) | receipt-proven outdated-relaxation: outdated proofs, retained файлы, mode-conflict guard | **retain** — migration boundary: unknown/modified/linked по-прежнему fail-closed |
| `src/core/injections.ts` | blob `7a209115ab4ae283738c43ad243c218e12559356` идентичен на 2.20.0/2.21.0/2.22.0 | **no-op** (механика prepend/strip не изменилась) |
| `skills/aif/references/config-template.yaml` (+43) | writing-профиль; `workflow.fix_mode: ask`, `workflow.fix_patch: true` (defaults подтверждены на теге); `roadmap_next_mode`/`roadmap_next_capacity`; `plan_structure: classic` | **adapter** (bounded-комментарий в нашем `skills/aif-analyze/references/config-template.yaml`; ultra-гейт не меняется) |
| `skills/aif/references/update-config.mjs` (+1/−1) | регистрация `workflow.plan_structure` в config schema | **no-op** |
| `skills/aif-implement/SKILL.md` (+105/−912) + `references/IMPLEMENT-*.md` (12 файлов) | extraction references-архитектуры: consistency gate переехал в `references/IMPLEMENT-TASK.md` (1×), conflict token остался в SKILL.md (1×, `:209`) | **adapter** (path-aware sentinel binding v222: gate из закреплённого reference, conflict/byte-equality/marker на SKILL.md) |
| `skills/aif-verify/SKILL.md` (+40/−408), `skills/aif-fix/SKILL.md` (+71/−422) | extraction references; fix_mode/fix_patch defaults | **retain** (upstream-owned тела; prepend-граница не затронута) |
| `skills/aif-plan/SKILL.md` (+302/−20) | `workflow.plan_structure` (classic\|task-based), commit strategy / TDD granularity вопросы, `+coupling`, Selected roadmap scope с `/aif-roadmap-next` handoff, Runtime-aware questions | **retain** (legacy plan-creation семантика; наша OpenSpec-native planning-workflow не пересекается — решение в design) |
| `skills/aif-commit/SKILL.md` (+158/−14), `skills/aif-evolve/SKILL.md` (+205/−112), `skills/aif-improve/SKILL.md` (+54/−3), `skills/aif-explore/SKILL.md` (+30/−1), `skills/aif-review/SKILL.md` (+44/−2) | commit-стратегии, evolve ownership, вопросный контракт, sentinel-совместимые правки | **retain** (sentinels explore/review на 2.22 подтверждены: coherence/ultra/ordering по 1×, `Task` 1×, `Language: \`en\` (English)` 1×) |
| `skills/aif-roadmap/SKILL.md`, `aif-architecture/SKILL.md`, `aif-archive/SKILL.md`, `aif-rules-check/SKILL.md` (+24/0) | shared skill-context слои | **no-op** |
| Новые CLI-команды: `commands`, `instructions`, `completion-hook`, `worktree-check` | каталог проектных команд без исполнения; запись instruction composition; opt-in Claude Code Stop verifier-адаптер; диагностика worktree readiness | **no-op** (per-command ledger-строки; completion-hook — см. boundary ниже) |
| Новые upstream-скиллы: `aif-plan-overview`, `aif-quality-setup`, `aif-roadmap-next`, `aif-skills-audit` | upstream-owned | **no-copy/no-op** (коллизий имён нет; `aif-roadmap-next` ≠ наша maturity-audit-инъекция) |
| `HANDOFF`-поверхность (`mcp__handoff__*` в allowed-tools aif-plan/aif-implement/aif-fix) | upstream 2.22 | **no-op** (пересечений с нашими скриптами/инъекциями нет — grep 0 hits; в чужие проверки не «просачивается») |
| `package.json`, docs/*, `.github/*`, subagents, transformers | version bump (2.22.0), docs, infra | **no-op** |

### Workflow defaults и ownership

Runtime-aware questions: `AskUserQuestion`/`Questions` описывают интент, а не требуемое имя тулзы; разрешён только фактически exposed и permitted вопросный инструмент с его схемой, иначе plain text с нумерованными опциями. Наши `skills/shared/QUESTION-TOOL.md` и план-folder overlays остаются когерентными: QUESTION-TOOL явно уступает фактическим runtime-ограничениям («Actual runtime tool restrictions win over historical examples»), overlays в Codex Default mode предписывают plain text — строгость overlays валидна, правка текста не требуется. `workflow.plan_structure` (default `classic`), `workflow.fix_mode` (default `ask`), `workflow.fix_patch` (default `true`), `+coupling`, `/aif-roadmap-next` handoff и TDD-granularity вопросы — upstream-owned legacy plan-creation семантика; AIFHub не расширяет резолвер (`AI_FACTORY_ULTRA_MIN_VERSION = '2.18.0'` без потолка) и не объявляет новые ключи в своём шаблоне.

Instruction manifests: upstream 2.22 несёт `instruction-manifest.ts`, `instruction-inventory.ts`, `schemas/instruction-manifest.schema.json` и хранилище `.ai-factory/instruction-runs/`. Граница владения — «разделение владения механизмами и форматами», а не «отсутствие общих файлов»: инвентарь AIFHub-композиции шире инъекций (entrypoints/references), SessionBrief digest считается только от producer. Upstream manifest не получает authority над SessionBrief digest; adapter «manifest → composition digest» не реализуется. Completion-hook: opt-in Claude Code Stop verifier-адаптер — его Stop-событие не становится AIFHub accepted evidence (`aifhub.observed-check.v1` остаётся независимым producer с собственной custody); свой Stop-адаптер не ставится. Tool permissions: схема синхронизирована, поле не объявляется, `EXTENSION_TOP_LEVEL_KEYS` не расширяется.

### Implement references и migration boundary

На 2.22.0 sentinel «Run the requirement consistency gate» находится ровно 1× в `skills/aif-implement/references/IMPLEMENT-TASK.md` (0× в SKILL.md), а `ERROR [requirement-conflict]` — 1× в `skills/aif-implement/SKILL.md` (и в reference). Consumer smoke v222 читает gate из version-specific пути (`implementGateUpstreamPath`); release-sentinel bindings (gate/conflict) остаются строго в SKILL.md только для v219/v220 — v218 не входит в sentinel-map (сохранены его byte-equality/marker-проверки), негативный тест «reference не спасает отсутствующий SKILL-sentinel» сохранён. Gate вне закреплённого reference (SKILL.md, другой reference, инъекция в marker-блок потребителя), отсутствующий reference-файл и duplicate gate дают FAIL. Проверка двухсторонняя: в каждом потоке закреплённый reference проверяется также в установленном дереве потребителя (existence + byte-equality с upstream — `missing-installed-implement-gate-source`/`installed-implement-gate-bytes-changed` fail-closed), а fake installer/updater v222 прогоняют и shared `.agents/skills` маршрут (как реальный `resolveSkillTargets` 2.22: codex→`.agents/skills` при наличии `.agents/`).

Upstream миграция получила receipt-proven outdated-relaxation (доказательство outdated-состояния позволяет перенести пользовательские файлы), но unknown/modified файлы и linked entries по-прежнему блокируют preflight fail-closed; подтверждено core-матрицей 2.22. Ownership audit: `aif-analyze`/`aif-done`/`aif-mode` — не bundled имена, `replaces` отсутствует, 18 agentFiles (9 codex + 9 claude) и 13 injection targets не коллидируют; installer collision safety доказана на actual-tag матрице.

### Schema и release scope

`extension.json.$schema` перепинен к `https://raw.githubusercontent.com/lee-to/ai-factory/2.22.0/schemas/extension.schema.json`; локальная `schemas/extension.schema.json` byte-sync'нута до blob `a3d42681f43f644c4f01d2daf80e56a01d1893aa` (детерминированный git-blob sha1-ассерт в default suite, byte-equality в reviewed-target матрице). Дельта схемы аддитивна (optional `toolPermissions`, optional `agents[].homeSkillsDir`); extension version, MCP, commands, Node >=18 и зависимости не меняются.

### Закрытие deferred-карты ledger 2.20

Пять отложенных поверхностей получают явные dispositions: selective references (#199) — закрыта sentinel-переносом и reference-проверками 2.22-матрицы (собственный selected-reference routing сохранён); instruction manifests (#190) — retain (граница владения выше); tool permissions (#198/#208) — no-op; question contract (#195/#210) — coherence review выполнен, правка текста не требуется (вопросный контракт когерентен); aif-skills-audit (#188) — retain no-op. Неопределённые follow-up не создаются. Lekalo adapter (готов), OpenSpec 1.14–1.15 и hlv v1.1.0 — отдельные follow-up issues вне этого change.

Отдельная offline core matrix для 2.22 запускается без CLI/network: тест `scripts/ai-factory-2-22-core-contract.test.mjs` с переменной `AIFHUB_TEST_AI_FACTORY_222_ROOT=<built-exact-tag-tree>` (runtime — `node --test`). Она проверяет реальный `composeInstalledExtensionSkills` (13 инъекций × 3 прохода, marker-once, byte-equality rendered baseline без нормализации), strip roots, rollback injection-only targets, migration blockers и наличие/байты upstream references implement references-архитектуры. Историческая 2.20-матрица (`scripts/ai-factory-2-20-core-contract.test.mjs`, `AIFHUB_TEST_AI_FACTORY_220_ROOT`) сохранена как meaningful regression и больше не сравнивает живую локальную схему — byte-equality принадлежит reviewed-target матрице 2.22. Smoke v222 использует version-specific reference-path sentinels; строгие release sentinels (consistency gate/conflict) читают SKILL.md только для v219/v220 — v218 не имеет release-sentinel binding (как и прежде, для него сохранены byte-equality/marker-проверки). Live smoke opt-in выполнен в этом change: preflight и clean-install init/extension-add PASS, затем FAIL на пред-существующих дрейфах live-ассертов, не связанных с 2.22 (PASS не заявляется); deterministic fixtures не доказывают live install, CI или production. См. [Usage](usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke).

## AI Factory 2.20 Reviewed Release

Reviewed baseline: опубликованный тег `2.20.0`, commit `c38ff6ffe183ccf39b01774be892fcf64d9169c1`, matching the npm `ai-factory@2.20.0` `gitHead`. Полный range `2.19.0...2.20.0`: **64 commits and 124 changed files**. Дата review: 2026-10-30. Предыдущий cumulative ledger 2.19/2.18 сохранён ниже и в prose `sources.ai-factory.notes`; диапазон `>=2.11.0 <3.0.0` и ultra boundary `>=2.18.0` не изменены.

### AI Factory 2.20 surface audit

| Material surface | Факты | Вердикт |
|---|---|---|
| `src/core/skill-targets.ts` (нов., 191) | `resolveSkillTargets` группирует по physical skillsDir; codex→`.agents/skills` при наличии `.agents/`; nested/linked/outside-project reject; `usesSharedCodexProfile` (codex/codex-app/universal) | **adapter** (smoke пути из ledger; docs про миграцию) |
| `src/core/skills-migration.ts` (нов., 787) | `withSkillProjectLock`, `prepareSkillTargets`, `preflightSkillMigration`, journal+recovery; доказательство ownership каждого файла «including injections or unknown files»; linked entries reject до каноникализации | **adapter** (пере-доказать сохранность маркеров; неизвестные файлы блокируют миграцию fail-closed) |
| `src/core/installer.ts` (+511/−47) | shared skills в lifecycle ops, rollback preserve, `aif-loop` selection fix, `renderContext`, `installSkills` once-per-physical-target | **adapter** (поведенческая ре-проверка через temp-tree+smoke; манифест не менять) |
| `src/core/extension-ops.ts` (+108/−38) | `withSkillProjectLock` на commit; `collectSkillOwners` (no duplicate basename; bundled name только через `replaces`); `assertNoConfiguredRuntimeOrphans`, `assertNoAgentFileConflicts`; rollback захватывает replaces+skills+**injection targets**; rollback-failure сохраняет backup; возвращает `customSkillInstalls` | **adapter** (ownership-аудит: наши aif-analyze/aif-done/aif-mode — не bundled имена, конфликтов нет; `replaces` отсутствует) |
| `src/core/injections.ts` (+2/−2) | `stripInjectionsByExtensionName` сканирует `agent.skillsDir`+`configDir/workflows`+`configDir/rules` (был весь configDir); `applySingleExtensionInjections` — один проход на **группу** shared target | **retain** для контента инъекций; **adapter** через тесты кардинальности marker=1 на новом флоу |
| `src/core/transformer.ts` (+26/−20) | удалён `simplifyFrontmatter`; universal→CodexTransformer на shared dir; antigravity identity→'default'; `getTransformer(agentId, targets)` | **no-op** (upstream-рендер; наши agentFiles — сырые .toml/.md) |
| `src/core/template.ts` (+5/−4) | `home_skills_dir` для `.codex`/`.agents`; `~/{{skills_dir}}` pre-replace | **no-op** |
| `src/core/config.ts` (+41/−23) | `ManagedSkillState` +`renderContextHash`/`rawInstalledHash`; `AGENT_IDS` import | **no-op** для smoke (managedSkills не ассертим), зафиксировать форму ledger |
| `src/core/agents.ts` (+11/−7) | antigravity: `configDir: '.agents'`, `skillsDir: '.agents/skills'`, `agentsDir`, MCP, `.md` | **no-op** (наш runtime-скоуп codex+claude) |
| `src/utils/fs.ts` (+27) | `removeEmptyDirBottomUp` | **no-op** |
| `src/cli/commands/init.ts` (+116/−22) | `recoverSkillMigration`; `removeOwnedSkills` с surviving-consumers; Zero-Data-Loss для modified/untracked native files; `composeInstalledExtensionSkills` вместо per-agent `applyExtensionInjections` | **adapter** (init re-apply теперь compose → инвариант marker-once пере-доказывается) |
| `src/cli/commands/update.ts` (+40/−12) | lock+`prepareSkillTargets`; grouped `updateSkills`; refreshed-replacement retention; `composeInstalledExtensionSkills`; `skill-not-selected` reason | **adapter** (тот же инвариант; reason codes расширены) |
| `src/cli/commands/upgrade.ts` (+508/−16) | 1.0 flat migration, cross-agent skill-loss защита, YAML metadata protection | **retain no-op** (upgrade сознательно вне нашего harness — задокументировано `usage.md`) |
| `src/cli/commands/extension.ts` (+15) | add/remove/update под `withSkillProjectLock`; `prepareSkillTargets` на remove/update | **adapter** (путь `extension update aifhub-extension --force` сохранён; наш post-update Commander-hook незатронут) |
| `skills/aif-plan/SKILL.md` (+26/−27) | `workflow.plan_mode`, `resolved_mode`, leading fast/full/ultra > config > `ask`; Handoff non-interactive резолвит config до fast-fallback; hypothesis-cards consumption в research | **adapter** (гейт на resolved ultra, не только token) |
| `skills/aif-explore/SKILL.md` (+34/−12) | `workflow.explore_mode`, новый leading `regular` token, hypothesis cards (opt-in), Coherence Gate теперь включает saved-card checks при enabled | **adapter** (гейт на resolved ultra + `regular` token; cards upstream-owned) |
| `skills/aif-explore/references/PROJECT-HYPOTHESES.md`, `RETRY-HYPOTHESIS.md` (нов.), `ULTRA-RESEARCH-FORMAT.md` (+6/−1) | hypothesis card template, retry-пример | **retain** (upstream-owned; наш `## Confirmed brief` — отдельная секция, коексистит; сохранить ordering-клаузу) |
| `skills/aif-improve/SKILL.md` (+7/−5) + CHECK-MODE/LIST-MODE | `workflow.improve_check`, `--no-check`, `check_enabled` | **retain** (наша инъекция `aif-improve-plan-folder.md` не имеет +check-логики — проверено `:1-202`) |
| `skills/aif-review/SKILL.md` (+111/−14) | coverage-first findings, `(confidence: low|medium)` маркеры, **auto-`+check` dispatch по маркерам**, `review-validator` agent (tool-allowlist boundary — только Claude; на Codex auto-dispatch НЕ запускается → `review-validation-failed` gate), PR-SOURCE pinned evidence (SHA-pinned tree, `Bash(node *)`), `Review Sources` секция, taxonomy таблица | **retain** для инъекции (наши read-only/provider boundaries не конфликтуют; PR-mode pinned-tree — upstream-owned); **adapter** для smoke sentinel + docs о `review-validation-failed` |
| `skills/aif-review/references/*` (PR-SOURCE.md нов. +61, pr-source.mjs +194, CHECK-MODE +62/−18, VALIDATOR +48/−8, SEVERITY +6) | upstream-owned | **retain no-op** |
| `skills/aif/SKILL.md` (+1) + `references/config-template.yaml` (+15) + `update-config.mjs` (+1/−1) | managed keys `workflow.{explore_mode,plan_mode,improve_check}`; backfill defaults `regular/ask/false` при rerun | **adapter** (наш `skills/aif-analyze/references/config-template.yaml:107-124` не упоминает новые ключи — добавить документирующий комментарий per spec «omitted upstream optional … resolve through defaults») |
| `skills/aif-distillation` (+10), `aif-reference` (+8) | hypothesis handoffs в `/aif-explore` | **retain no-op** |
| `skills/aif-skill-generator/scripts/{cleanup-blocked-skill.py,security-scan.py}` | upstream helper scripts генератора скиллов | **retain no-op** (upstream-owned; AIFHub не потребляет) |
| `skills/{aif-implement,aif-verify,aif-fix,aif-archive,aif-commit,aif-evolve,aif-roadmap,aif-rules-check,aif-architecture,aif-warmup,aif-qa-check}` | blob SHA идентичны 2.19.0 (проверено per-file) | **no-op** |
| `skills/*/tests/*.yaml` (мн., −1 строка) | ai-tester 1.2 compat | **no-op** (в репо нет `.ai-tester.yaml`; `.ai-tester-tools` пуст) |
| `subagents/antigravity/agents/*` (10 нов.), `subagents/{claude,codex}/agents/review-validator.{md,toml}` | antigravity 2.0 native agents; upstream review-validator | **no-op** (наши `aifhub-*` цели не коллидируют; upstream review-validator ≠ наш fresh-context-review — разные механизмы) |
| `transformers/antigravity.ts` (+510/−66), e2e | Antigravity 2.0 | **no-op** для extension; зафиксировать как reviewed surface |
| `schemas/extension.schema.json` | blob SHA `a82b8a0b` одинаков на 2.19.0 и 2.20.0 | **no-op** по контенту; **adapter** = пин URL |
| `package.json` | version bump, test-scripts, knip ignore; Node `>=18`, bin, deps неизменны | **no-op** |
| `plugin.json` (нов.) | agent-plugins.org manifest | **no-op** (upstream distribution) |
| `docs/*` (extensions +13, configuration +134, config-reference +33, research +53, subagents +38, workflow +26, plan-files +12, skills +28, getting-started +10) | Shared Skill Targets секция, codex dirs + workflow defaults, hypothesis docs | **adapter** (наши docs: migration boundary, workflow defaults, review-validation-failed, hypothesis cards upstream-owned) |
| `.github/ai-review/*`, `.ai-tester.yaml`, `AGENTS.md`, `.gitignore`, `scripts/test-*`, `scripts/simulate-*`, `docs/superpowers/*` | upstream repo infra | **no-op** |

### Workflow defaults и ownership

Leading plan `fast|full|ultra` или explore `regular|ultra` побеждает config. Без токена `workflow.plan_mode` = `ask|fast|full|ultra` (default `ask`), `workflow.explore_mode` = `regular|ultra` (default `regular`). Invalid config даёт bounded WARN и default. Interactive ask задаёт full/fast; Handoff non-interactive config разрешается до fast fallback. Любой resolved ultra, включая config-only, проходит provenance-aware version gate до записи; missing/malformed/prerelease/<2.18.0/matched CLI mismatch — fail-closed no-write. Leading `regular` отменяет configured ultra и возвращает regular save prompt. Поздние mode words остаются частью request/topic.

`workflow.improve_check` (default false), `--no-check`, hypothesis cards (`PROJECT-HYPOTHESES.md`, opt-in), upstream review auto-`+check`, SHA-pinned PR tree и `review-validator` остаются upstream-owned. Наш отдельный `## Confirmed brief` вне Active Summary перед `## Sessions` коексистит с cards и не меняет coherence-before-bundle-integrity ordering. На Codex auto-validator не имеет Claude tool-allowlist boundary: review с confidence markers может завершиться `review-validation-failed`, blocking gate и `suggested_next: null`. Это не успех проверки и не повод обходить gate. `aifhub-fresh-context-review` использует отдельный export-package механизм; upstream validator его не заменяет.

### Shared Codex migration boundary

AI Factory 2.20.0 при наличии каталога `.agents/` переносит Codex skills из `.codex/skills` в `.agents/skills`; codex/codex-app/universal могут разделять physical target. Истина для consumer — ledger `.ai-factory.json`, `agents[].skillsDir`, а не имя runtime. AIFHub не реализует миграцию и не меняет bootstrap target: это docs-only boundary; smoke читает ledger. Upstream preflight требует ownership каждого файла, включая injections; unknown/modified файлы и linked entries блокируют migration fail-closed. Post-update prompt preservation остаётся отдельным слоем и не разрешает обход migration blocker. Rollback сохраняет injection targets; при rollback-failure upstream сохраняет backup.

Ownership audit: `aif-analyze`, `aif-done`, `aif-mode` не bundled имена; `replaces` отсутствует; targets `aifhub-*` не коллидируют с upstream agents. `assertNoAgentFileConflicts`, `collectSkillOwners`, `assertNoConfiguredRuntimeOrphans` не требуют изменения manifest. Configured codex/claude runtime entries сохраняются.

### Schema и release scope

`extension.json.$schema` pinned к `https://raw.githubusercontent.com/lee-to/ai-factory/2.20.0/schemas/extension.schema.json`. Blob `a82b8a0b834df2047e71857476f72ed66c6472d7` byte-identical 2.19.0: локальная схема и её `$id` остаются неизменными. Floating `2.x` уже имеет другую схему; pin обновляется отдельным осознанным sync, не moving target. Extension version, MCP, commands, Node >=18 и зависимости не меняются.

На этапе адаптации HLV Lekalo v1.0.0/v1.1.0 уже публиковал workflow + `lekalo install prompt` и LPAC-sandbox, а extension сохранял stub до отдельного адаптера. Теперь [Lekalo 1.2.0 adapter](validation-providers.md) реализует exact workflow-provider@0.8.0 для read-only операций; prompt installation и native/LPAC execution остаются upstream-owned. См. [custody audit](lekalo-1.2.0-audit.md).

### Deferred post-#199 — следующий отдельный change после релиз-тега

Ветка 2.x на момент research опережает тег на 72 commits и не является acceptance target. Deferred карта: PR #199 selective references (перенос sentinel gate в IMPLEMENT-TASK.md с сохранением count/tail/marker strength); #190 instruction manifests (digest follow-up); #195 runtime question contract (coherence review); #198 scoped tool permissions (canonical upstream + overlay review); #188 aif-skills-audit (не копировать); #187 requirement modality; #186/#192/#193/#194/#196/#197 technical writing/improve validator/security/evolve regression/API compatibility/evolve ownership. Lekalo adapter, OpenSpec 1.14–1.15 и hlv v1.1.0 — отдельные follow-up issues, номера не назначаются этим change. В текущем scope нет новых AIFHub copies upstream skills/references и нет адаптации Antigravity, ai-tester 1.2 или plugin.json.

Smoke v220 использует тот же строгий SKILL.md sentinel set, что v219; installed upstream tail byte-equal и marker pair exactly 1. Live smoke — opt-in, без запуска NOTRUN; deterministic fixtures не доказывают live install, CI или production. См. [Usage](usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke).

Отдельная offline core matrix запускается без CLI/network: тест `scripts/ai-factory-2-20-core-contract.test.mjs` с переменной `AIFHUB_TEST_AI_FACTORY_220_ROOT=<built-exact-tag-tree>` (runtime — `node --test`). Она проверяет реальный `composeInstalledExtensionSkills`, shared targets, rollback, strip roots и migration blockers. Upstream prepend вставляется после frontmatter: matrix удаляет только известный marker block и требует точного byte equality с rendered baseline, без нормализации. Существующие raw-tail assertions consumer harness сохранены; их live-прохождение не заявляется.

## AI Factory 2.19 Reviewed Release

AIFHub reviewed the published AI Factory `2.19.0` release: Git tag `v2.19.0` at commit [`e144f95c89de0d0cb6c9b38dbe8c2907b00dc5ce`](https://github.com/lee-to/ai-factory/commit/e144f95c89de0d0cb6c9b38dbe8c2907b00dc5ce), matching the npm `ai-factory@2.19.0` `gitHead` published 2026-09-10. The `2.18.1...2.19.0` range spans 15 commits and 32 changed files; the earlier 2026-09-01 review covered the pre-release snapshot `3c1ddd4740d7b1c30d8ecb3dc80fa5e7b8d7ef5a` declaring `2.19.0`, and the release adds 8 further commits across 22 files.

The exact published-executable consumer smoke now binds a `2.19.0` target through the `v219` toolchain slot alongside the retained `2.18.1` target (`v218`); `2.17.0` remains the update source and exactly one target may be bound per run.

| Upstream 2.19 surface | Evidence and AIFHub decision |
|---|---|
| `/aif-warmup` | Upstream-owned read-only workflow. AIFHub adds no duplicate skill, command, or injection and does not turn the handoff into a lifecycle gate. |
| `warmup.paths` config | Fresh AIFHub-created configs include `warmup.paths: []`. Existing user-owned lists and nested comments are preserved through mode switches; an absent section in an existing config is not backfilled. |
| Warmup context boundary | Configured core artifacts, scoped rules and applicable `AGENTS.md` remain upstream inputs. Optional glossary/provider notes require an explicit safe `warmup.paths` entry; OpenSpec changes, QA evidence, generated rules, raw provider output and credentials are not implicit startup context. |
| Workflow transformers and hints | Upstream registers `aif-warmup` in its workflow set, wizard hint and Antigravity guidance. No AIFHub transformer fork is needed. |
| `## Requirements Reconciliation` | Exact upstream compatibility token in the plan entrypoint. AIFHub planning emits it conditionally in `proposal.md` under the upstream signal rules, improve and the plan-polishers preserve it verbatim in byte-range patching, and implement/verify/fix treat it as the committed requirement-consistency record. |
| Requirement conflict gates | AIFHub mirrors the manual-mode stop semantics: `ERROR [requirement-conflict]` stops a task without edits or `in_progress` marking and without merge/review/done signals, and `WARN`/`ERROR [requirement-ambiguity]` follows normal/strict verification. The upstream `HANDOFF_MODE` `blocked_external` subagent protocol stays upstream-owned; AIFHub packaged agents return blocked work to their parent. |
| `/aif-qa-check` browser replay | Upstream-owned `browser-replay/TC-NNN.js` scripts plus `history/` under `paths.qa/<branch-slug>/`, bound by case digest, target fingerprint, and script digest with `AIF_BASE_URL` placeholder and one-proof-run rules. Documented as branch-scoped upstream artifacts; they never satisfy AIFHub change-scoped verify, coverage, rules, done, or archive evidence. |
| Extension schema, loader, injections and MCP | Exact diff review: `schemas/extension.schema.json`, extension loading/operations, injection application, MCP core and extension CLI command files are unchanged from `2.18.1`. |
| Node, bin and dependencies | Node stays `>=18.0.0`, bin stays `ai-factory -> ./bin/ai-factory.js`, and runtime/dev dependency sets are unchanged. Only the package version changes. |
| Microsoft APM manifest | Upstream adds `apm.yml` with `type: skill` and `includes: auto`. This distributes upstream skills; it does not replace the npm CLI or the AI Factory extension install/update path needed for AIFHub commands, injections, MCP templates and agent files. AIFHub adds no speculative APM package. |

The compatibility range remains `>=2.11.0 <3.0.0`. New 2.19 behavior is version-labeled and additive; supported older runtimes simply do not provide `/aif-warmup`, the requirements reconciliation gates, browser replay evidence, or the upstream APM surface.

## AI Factory 2.18 Reviewed Baseline

The reviewed AI Factory `2.18.1` baseline is cumulative: it retains the existing AI Factory `2.13`-`2.17` compatibility facts, including config-aware project-context utilities, the full `2.17.0...2.18.0` audit (21 commits, 63 changed files), and the bounded `2.18.0...2.18.1` patch audit (2 commits, 8 changed files). AIFHub adapts only behavior that crosses its OpenSpec-native or legacy compatibility ownership boundaries; upstream-owned behavior remains upstream-owned.

### AI Factory 2.16 and 2.17 cumulative audit

| Upstream change | AIFHub outcome |
|---|---|
| Revision-bound research context | Adapt through planning/improve prompts: a committed `## Research Context` snapshot remains authoritative until an explicit rebase, while live research is used only for drift detection and rationale. |
| Branch-scoped `/aif-qa-check` | Document as an upstream QA execution utility over `paths.qa/<branch-slug>/test-cases.md`; its `qa-check.md` is not AIFHub change-scoped verify, coverage, rules, done, or archive evidence. |
| Regression-first `/aif-fix` | Adapt the OpenSpec-native fix loop to record the narrow pre-fix check, identical post-fix check, QA provenance, and fallback decision under `.ai-factory/state/<change-id>/fixes/`; `/aif-verify` remains authoritative. |
| Verbatim `## Original Request` | Adapt planning and refinement prompts so recognized control tokens are removed only from command positions and the preserved request section is not translated or regenerated. |
| QA execution-surface follow-ups | Document that browser automation is not required for backend, CLI, API, file/docs, or database-read cases when another concrete evidence surface is appropriate. |
| Collision-resistant QA branch identity | Document the shared filesystem-safe prefix plus digest contract used by `/aif-qa` and `/aif-qa-check`. |
| QA freshness and reusable memory | Document `tested_revision`, `worktree_digest` or `manual_build_id`, `source_digest`, per-case digests, stale-result invalidation, and non-sensitive `agent-context.md` / `agent-history.md`. |
| QA safety and redaction | Require explicit authorization for production, unknown-target, destructive, or external-side-effect execution and redact credentials, cookies, authorization values, tokens, one-time codes, private data, and sensitive URL parameters before persistence. |
| Custom fix-plan preservation | Reviewed upstream ownership: AIFHub adds no delete implementation; upstream resolved-path behavior preserves custom or explicitly supplied non-default `paths.fix_plan` files. |
| Plan/improve Original Request follow-ups | Fold into the same immutable-source contract across plan creation, improve, plan-polisher, implement, verify, and fix consumers. |
| Universal / Other MCP | Adapt instruction and docs only. Upstream AI Factory `2.16+` renders standard `mcpServers` settings to `.mcp.json`; the AIFHub canonical server template stays runtime-neutral. This auto-configuration is version-gated and is not promised for supported AI Factory `2.11`-`2.15` runtimes. |
| Project-evidence-backed control flow | Adapt through `aif-analyze` and its base-rules template only: emit project-specific guard-clause, early-return/continue, helper, or intentional nesting guidance only when repository evidence supports it. |
| Refined `/aif-architecture` structure | Reviewed no-op: upstream `/aif-architecture` remains the command owner and `injections/core/aif-architecture-context-boundary.md` remains boundary-only. |
| Generated-rules changes | Reviewed no-op: project-specific Control Flow detection belongs to `aif-analyze`; AIFHub does not duplicate it in the generated-rules compiler. |
| Community-extension documentation | Reviewed no-op: no AIFHub contract changes, so complete upstream community documentation bodies are not copied. |

### AI Factory 2.18 audit

| Upstream surface | Evidence and AIFHub decision |
|---|---|
| Extension schema and loader | Reviewed no-op: the tagged schema, extension loader and extension command blobs are unchanged, so AIFHub adds no manifest or loader adapter. |
| Injection and MCP runtime | Reviewed no-op: injection loading, MCP core/template behavior and public command wiring are unchanged. |
| Node, bin and dependencies | Reviewed no-op: Node remains `>=18.0.0`; package bin and runtime dependencies are unchanged. |
| Ultra planning | Adapter by artifact mode: OpenSpec-native `ultra` raises canonical `design.md`/`tasks.md` detail without `index.md`, phase files or an active marker; legacy marked bundles remain upstream-owned. |
| Ultra research | Adapter as supporting context: bundles live under the directory derived from `paths.research`; only a revision-bound selected Active Summary may influence a canonical proposal. |
| Directory archive support | Bounded adapter: OpenSpec-native plan-mutating `/aif-archive` modes stop before plan discovery and route to `/aif-done`; legacy marked ultra archive remains upstream-owned. |
| Completed-phase `/aif-loop` budget | Reviewed no-op: the upstream loop owns budget accounting, state and stop conditions; AIFHub adds no loop skill, injection or schema. |
| Privacy-gated `/aif-transfer` | Reviewed no-op: transfer keeps its sanitized in-memory registry, current-project evidence requirement, privacy checks and explicit approval; accepted evolution delegates to upstream `/aif-evolve`. AIFHub adds no transfer skill or injection. |
| skills.sh installation documentation | Docs-only reviewed no-op: skills-only installation is not documented as providing the CLI, extension loader, MCP auto-configuration, agent files or command wrappers. |

### AI Factory 2.18.1 patch audit

| Upstream surface | Evidence and AIFHub decision |
|---|---|
| Package and documentation patch | The reviewed `2.18.0...2.18.1` range contains 2 commits across 8 files. It is prompt/docs-only apart from the package version and ultra-contract test metadata. |
| Runtime/API/schema/dependencies | Reviewed no-op: extension schema/loader, injection/MCP runtime, Node `>=18`, bin and dependencies are unchanged from the cumulative 2.18.0 audit. |
| `/aif-explore` Research Coherence Gate | Upstream-owned. AIFHub does not copy or replace its algorithm; the prepend only guarantees a non-bypass pass-through after permitted persisted regular/ultra writes, preserves optional fresh-context `Task` with mandatory direct fallback, and keeps coherence before the ultra Bundle Integrity Gate. |
| Consumer compatibility evidence | Deterministic and opt-in live orchestration bind exact `2.17.0` and `2.18.1` package/reported versions while retaining `2.18.0` as a separate stable feature boundary and preserving the public `smoke:ai-factory-2-18` command plus existing flags. |

### AI Factory 2.18 consumer ledger

| Consumer | Decision |
|---|---|
| `/aif-plan` | `adapter`: version-gated canonical ultra detail in OpenSpec-native mode; marker-first upstream handoff in legacy mode. |
| `/aif-explore` | `adapter`: regular research remains one resolved file; explicit stable-2.18 ultra research is one marked sibling bundle; on 2.18.1 every permitted persisted write continues into the upstream Research Coherence Gate before presentation/session append. |
| `/aif-improve`, `/aif-implement`, `/aif-verify`, `/aif-fix` | `adapter`: canonical OpenSpec consumption is unchanged; legacy marked ultra is classified before companion writes and handed to the matching upstream owner. |
| `/aif-archive` | `adapter`: OpenSpec-native mutation guard; read-only `list`, roadmap-only `--roadmap` and legacy archive retain upstream ownership. |
| `/aif-rules-check`, `/aif-commit`, `/aif-roadmap` | `retain`: existing AIFHub boundaries remain; no multi-file orchestration is copied. |
| `aif-analyze` | `retain`: owns AIFHub config/bootstrap only and preserves upstream and unknown user fields. |
| `aif-mode` | `adapter`: keeps OpenSpec sync ownership and preserves an explicitly captured legacy source root instead of scanning canonical changes. |
| `aif-done` | `retain`: remains the OpenSpec finalizer; a verified legacy ultra bundle receives only an upstream `/aif-archive <entrypoint>` handoff. |
| `aif-evolve` | `retain`: remains the downstream owner selected by upstream privacy-gated transfer; no transfer registry is copied. |
| `/aif-loop`, `/aif-transfer` and packaged upstream coordinators | `no-op`: remain upstream-owned; AIFHub does not export duplicate skills, injections or orchestration. |
| AIFHub namespaced agents | `adapter`: keep bounded OpenSpec roles and return exact upstream handoffs for legacy marked ultra instead of editing phase bundles. |

The metadata compatibility range remains `>=2.11.0 <3.0.0`. Behaviors introduced by newer upstream runtimes are labeled by version instead of raising the minimum without a proven hard dependency.

### Preserved earlier baseline behavior

AI Factory 2.14+ includes upstream `/aif-archive` and `paths.archive`. AIFHub treats `/aif-archive` as legacy AI Factory-only cleanup, not as OpenSpec-native finalization:

- completed legacy `paths.plans/*.md` files move to `paths.archive/plans/*.md`;
- `paths.archive` defaults to `.ai-factory/archive/`;
- `/aif-archive --roadmap` may snapshot closed roadmap milestones under `paths.archive/roadmap/`;
- archived legacy plans are excluded from active sequential plan discovery and numbering;
- `/aif-archive` must not modify `openspec/changes/**`, `openspec/specs/**`, `.ai-factory/qa/**`, `.ai-factory/state/**`, or `.ai-factory/rules/generated/**`;
- `/aif-archive` must not run `openspec archive <change-id> --yes`.

OpenSpec-native finalization remains `/aif-verify <change-id>` followed by `/aif-done <change-id>`. `/aif-done` owns OpenSpec archive/finalization evidence; `/aif-archive` owns only upstream legacy plan cleanup.

For machine-checkable ownership: `/aif-archive` must not write `openspec/changes/**`, must not write `openspec/specs/**`, must not write `.ai-factory/qa/**`, must not write `.ai-factory/state/**`, and must not write `.ai-factory/rules/generated/**`.

AI Factory 2.15+ preserves managed agent config files during update/init workflows and can offer newly available built-in skills interactively during update. This is upstream installer/update behavior only. It does not make AIFHub the owner of OpenSpec canonical artifacts, generated rules, or project-specific agent config files.

## Artifact Sync Points

Recommended sync points:

- after `/aif-plan full` or `/aif-improve`: `/aif-mode sync --change <change-id>`
- after spec/task edits during implementation or fix: `/aif-mode sync --change <change-id>`
- after `/aif-done` archive: `/aif-mode sync`

`/aif-mode sync` compiles generated rules and requests OpenSpec validation/status when configured and available. Missing OpenSpec CLI is degraded mode for sync validation, not an install failure.

When no active changes exist after archive, `/aif-mode sync` still refreshes `.ai-factory/rules/generated/openspec-base.md` and `.ai-factory/rules/generated/index.json` from `openspec/specs/**`, skips change-specific generated rules, skips change validation, writes a sync report, and returns OK.

For `/aif-mode sync --all`, selected active changes without `openspec/changes/<change-id>/specs/**/spec.md` delta specs are reported as `no-delta-specs` warnings and skipped for sync validation. Changes with delta specs are still validated/statused when the CLI is available.

Generated rules use a two-phase reconciliation contract. The authoritative active-change inventory of every safe direct-child change is distinct from the selected compilation scope; base collection and every selected collect/render/target preflight finish before the first mutation. The compiler then writes only changed outputs, atomically replaces `index.json` once through a same-directory temporary file, and performs preflighted non-recursive cleanup. A digest recheck detects concurrent active/index/managed inventory drift before commit.

Selection semantics are deterministic: `--all` rebuilds exact active membership, targeted/resolved sync preserves active siblings and prunes archived state, `ambiguous-base-only` prunes without overlay compilation, and no-active sync produces an empty `changes` list. Malformed index rebuild requires prepared complete active coverage or an empty active inventory; parseable unsafe path metadata always blocks mutation.

Cleanup recognizes only direct regular `openspec-change-<safe-id>.md`, `openspec-merged-<safe-id>.md`, and `openspec-rules-trace-<safe-id>.json` files under canonical `.ai-factory/rules/generated/`. It never follows raw index paths and preserves unknown files plus managed-name directory/symlink/reparse collisions, which remain non-green. Dry-run and real results expose sorted project-relative operations, total/truncation metadata, and at most 200 public details while retaining the complete internal plan. A semantically identical rerun is byte-stable; failures after mutation begins report `partial`, and the normal bounded failure report remains allowed.

`status` and `doctor` audit membership across the full active inventory. The existing 50-change limit applies only to trace/hash inspection, not orphan or missing-membership detection. Orphan index entries/files, missing active membership/files, malformed index data, and managed-name collisions cannot produce a generated-rules PASS; benign unknown children do not affect state.

## Гейт Rules

`/aif-rules-check` is read-only. It uses AIFHub generated rules in OpenSpec-native mode and returns a machine-readable `aif-gate-result` with `gate: "rules"`.

When done policy requires a rules gate pass, save durable rules evidence under `.ai-factory/qa/<change-id>/rules.md` with the final fenced `aif-gate-result` block. Generated rules being present and current is a separate readiness signal; it does not satisfy `requireRulesPassForVerify` or `requireRulesPassForDone`.

Generated rules are compiled as markdown plus provenance JSON:

```text
.ai-factory/rules/generated/openspec-base.md
.ai-factory/rules/generated/openspec-change-<change-id>.md
.ai-factory/rules/generated/openspec-merged-<change-id>.md
.ai-factory/rules/generated/openspec-rules-trace-<change-id>.json
.ai-factory/rules/generated/index.json
```

Generated-rule failures must cite trace-backed `source.path` and `source.requirement`. The trace also records output hashes for generated markdown so status/doctor can detect manual edits to generated rule text. Missing or invalid trace metadata is warning-only and should be fixed with sync; it is not enough on its own for a generated-rule `FAIL`.

If generated rules are missing or stale, run:

```text
/aif-mode sync --change <change-id>
/aif-rules-check
```

## Mode Controller

`/aif-mode` is the extension-owned controller for artifact protocol changes:

```text
/aif-mode status
/aif-mode openspec
/aif-mode ai-factory
/aif-mode sync
/aif-mode doctor
```

`/aif-mode openspec` ensures:

```text
openspec/config.yaml
openspec/specs/
openspec/changes/
.ai-factory/state/
.ai-factory/qa/
.ai-factory/rules/generated/
```

It does not install OpenSpec skills or commands. If legacy plans exist, it reports migration commands and only runs migration when explicitly approved.

`/aif-mode ai-factory` switches the config marker and legacy paths back to `.ai-factory/plans`, `.ai-factory/specs`, and `.ai-factory/rules`. It does not delete `openspec/`.

## OpenSpec-Native Planning

`/aif-plan full` remains the public planning entrypoint. In OpenSpec-native mode it creates:

```text
openspec/changes/<change-id>/
  proposal.md
  design.md
  tasks.md
  specs/<capability>/spec.md
```

It does not create `.ai-factory/plans/<id>.md` or `.ai-factory/plans/<id>/task.md` in OpenSpec-native mode. Missing or unsupported OpenSpec CLI is degraded validation, not planning failure.

## CLI Resolution

Every shared-runner operation resolves one OpenSpec executable with this precedence:

1. Explicit non-empty extension API `options.command`.
2. Project-local `node_modules/.bin/openspec` (`node_modules/.bin/openspec.cmd` on Windows).
3. Global `openspec` from `PATH`.

The resolver does not search parent projects, invoke `npx`, download packages, or auto-install OpenSpec. Once an explicit or project-local candidate is selected it is authoritative; unsupported versions and execution failures do not silently fall through to another installation. Windows `.cmd`/`.bat` candidates use the bounded `ComSpec` route, while native POSIX executables use direct execution.

Diagnostics separate the internal executable from a safe display value. Project-local and in-project explicit paths are project-relative; external explicit paths are reduced to a bounded identifier. Neither human nor JSON output exposes `PATH`, environment values, or private absolute project paths.

## Capability Shape

`scripts/openspec-runner.mjs` exposes capability detection with this stable minimum:

```yaml
openspec:
  available: boolean
  canValidate: boolean
  canArchive: boolean
  version: string | null
  supportedRange: ">=1.3.1 <2.4.3"
  latestReviewedVersion: "2.4.2"
  versionOutdated: boolean | null
  requiresNode: ">=20.19.0"
```

The current runner also reports operational detail fields:

```yaml
openspec:
  nodeVersion: string
  nodeSupported: boolean
  packageRequiresNode: ">=22.12.0" | ">=22.20.0" | null
  packageNodeSupported: boolean | null
  versionSupported: boolean
  command: string
  commandSource: "explicit" | "project-local" | "path"
  reason: string | null
  errors:
    - code: string
      message: string
```

Commands should treat the stable minimum as the contract and the operational detail fields as diagnostics.

## Version Freshness in `/aif-analyze`

`/aif-analyze` reads the installed-project `openspecCli` result from `ai-factory aifhub-mode status --json`. When a selected CLI is compatible but older than the latest reviewed stable version, bootstrap remains available and the skill emits a non-blocking update recommendation. `versionOutdated` is `null` when the CLI version is missing or unsupported, so freshness never replaces the existing degraded reason.

The recommendation follows the selected user-owned source: update the project dependency for `project-local`, the existing PATH/global installation for `path`, or the caller-owned executable for `explicit`. Do not guess a package manager, and do not install, update, replace, or re-resolve OpenSpec automatically. A supported version equal to or newer than `latestReviewedVersion` does not receive an update or downgrade recommendation.

For npm the minimum Node version is `22.12.0` for OpenSpec 1.16.0 through 2.0.0 and `22.20.0` for supported releases from 2.1.0. Detection reports this as diagnostics-only `packageRequiresNode` and `packageNodeSupported`, derived from the CLI version rather than from the installed package manifest; the delivery channel itself is not detected (`commandSource` identifies the selected CLI source, not the delivery channel), and the standalone binary does not consume npm engines. When `packageNodeSupported` is `false` on a Node 20-21 host, never recommend a plain npm update to the latest reviewed version there: use a Node version supported by the target npm release (`>=22.12.0` for the reviewed 1.17.0 or `>=22.20.0` for supported releases from 2.1.0), the standalone binary, or a compatible npm `1.15.x` release. The runner floor stays Node `>=20.19.0` because the runner is an `.mjs` process. The same runtime constraint applies when the marker fields are `null` (an installed CLI `<=1.15.x` never sets them): the npm-channel floor of the TARGET `1.16.0+` release still applies on Node 20-21 hosts, so scope an update recommendation to the bounded choices above instead of a plain npm update.

## Degraded Mode

When the OpenSpec CLI is missing or unsupported:

- extension install remains valid
- OpenSpec-native planning can still write `openspec/changes/<change-id>/`
- generated-rules and execution context may continue from filesystem artifacts
- `/aif-verify` records degraded validation unless strict config requires CLI availability
- `/aif-done` fails archive-required finalization because archive requires a compatible CLI

Filesystem-based artifact discovery, planning, and context loading continue without installing anything. Degraded mode never simulates CLI validation or archive success.

When Node is below `>=20.19.0`, the CLI is treated as unavailable for validate/archive capabilities even if an `openspec` command exists.

When `detectOpenSpec()` reports `reason: unsupported-version`, update or reinstall OpenSpec CLI to `>=1.3.1 <2.4.3`. This remains degraded capability for bootstrap and planning unless a command-specific policy requires CLI availability.

## Prompt Assets and Runtime Integration

OpenSpec-native prompt assets are mode-gated. They keep canonical changes under `openspec/changes/<change-id>/`, read generated rules as derived guidance, and write runtime state or QA evidence under `.ai-factory/state/<change-id>/` and `.ai-factory/qa/<change-id>/`.

Scoped runtime integrations are already documented in the active prompt assets: #31 covers implementation/fix runtime state alignment, #32 covers verify validate/status runtime behavior, and done finalization covers archive/finalizer integration.

## Validation and Archive

Inside the extension, the shared runner performs validation with:

```bash
openspec validate <change-id> --type change --strict --json --no-interactive --no-color
```

Inside the extension, status evidence uses:

```bash
openspec status --change <change-id> --json --no-color
```

Installed projects invoke archive-required finalization through:

```bash
ai-factory aifhub-done-finalizer --change <change-id> --json
```

Omitting `--change` delegates to the active-change resolver: exactly one resolvable active change may be selected, while missing or ambiguous scope exits with code `2` before finalization. Automation should always pass an explicit `--change <change-id>`.

The wrapper returns exit `0` for success or policy-accepted warning, `1` for a resolved blocker, and `2` for invalid arguments, unresolved/ambiguous scope, or unexpected command failure. It rejects bypass flags and emits only bounded human/JSON fields. The extension-local runner then uses:

```bash
openspec archive <change-id> --yes --no-color
```

`ai-factory aifhub-done-finalizer --change <change-id> --skip-specs --json` adds `--skip-specs` for docs/tooling-only changes. Do not execute `scripts/openspec-done-finalizer.mjs` or other `scripts/openspec-*.mjs` modules from a consumer root or internal installed-extension path; they are extension-local implementation modules.

AIFHub artifact contract validation is a separate read-only layer over the CLI adapter. It checks workflow ownership, runtime evidence placement, generated-rule freshness, and pre-archive verification evidence. See [OpenSpec Artifact Validation](openspec-validation.md).

### Archived-wide Validation Is Advisory

OpenSpec `1.9.0` exposes `openspec validate --archived`. AIFHub may run it as a separate informational snapshot, but its exit code and counts do not participate in the release acceptance PASS boolean. It is absent from mandatory `package.json` validation scripts, tracked CI definitions, `validateOpenSpecChange()` argv, `/aif-verify`, and `/aif-done`; an advisory invocation must never be chained into a mandatory gate through the same exit-status pipeline.

The local pre-implementation advisory snapshot reported `26/28` archived changes valid because two historical archives still contain incomplete task lists. Those historical records are not rewritten by the `1.9.0` compatibility change. Authoritative acceptance remains strict current-change/all-active OpenSpec validation, repository validation/tests, and AIFHub lifecycle gates.

## See Also

- [Usage](usage.md)
- [Context Loading Policy](context-loading-policy.md)
- [OpenSpec Artifact Validation](openspec-validation.md)
- [Active Change Resolver](active-change-resolver.md)
- [ADR 0001](adr/0001-openspec-native-artifact-protocol.md)
- [ADR 0002: Optional Project Glossary](adr/0002-optional-project-context-glossary.md)
