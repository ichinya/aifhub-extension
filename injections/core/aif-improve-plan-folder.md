## AIFHub Improve OpenSpec-native Override

Before choosing artifact paths or lifecycle instructions, read `.ai-factory/extensions/aifhub-extension/skills/shared/TOOLS.md` from the consumer project root. When working directly in a verified AIFHub source checkout, read `skills/shared/TOOLS.md` from that checkout's extension root.

Apply this block before the upstream `aif-improve` body. When any rule below conflicts with the base skill text, this block wins.

Follow `skills/shared/LANGUAGE-POLICY.md` before producing user-facing responses or generated artifacts.

Resolve user-facing prose language in this order: use a usable non-empty `language.ui`; otherwise preserve the current conversation language for this response only; use English only when that language is indeterminate. This rule overrides downstream generic English defaults; do not infer from OS locale or persist the inferred choice. On that hard-English fallback, add exactly one concise setup hint only when the output contract permits human-readable prose, before any required final machine-readable block; never add it inside or after `aif-gate-result`, and never alter exact handoffs, fixed commands, paths, keys/enums, or machine-only output.

### Goal

Use the built-in `/aif-improve` skill as the canonical refinement command for both OpenSpec-native changes and the extension's legacy companion plan workflow.

### Skill-Context Resolution

Read skill-context in this order:

1. `.ai-factory/skill-context/aif-improve/SKILL.md`
2. `.ai-factory/skill-context/aif-improve-plus/SKILL.md` as legacy compatibility fallback

If both exist, `aif-improve` wins.

### Mode Detection

Before resolving a target, read `.ai-factory/config.yaml` when it exists.

- Use the effective mode from `skills/shared/TOOLS.md` before selecting paths. Stop on invalid switches. An explicit path may scope a read but cannot activate a disabled workflow.
- If the config is missing, continue with Legacy AI Factory-only mode and state that no OpenSpec-native protocol was detected.

For `--list` in OpenSpec-native mode, enumerate active change IDs and their task paths under the configured changes root, excluding `archive/` and unsafe entries. This is read-only. Report an empty list or a read error explicitly. Stop before single-target resolution, legacy plan discovery, questions, delegation or refinement. Legacy listing stays with the upstream list procedure.

### Legacy ultra marker-first boundary

In Legacy AI Factory-only mode, classify the normalized project-relative plan entrypoint with `classifyLegacyPlanShape()` from `scripts/legacy-plan-migration.mjs` before folder-only detection, companion discovery, plan-file creation, refinement, or any `status.yaml` write. Marker validation is first; known companion filenames are considered only after the classifier returns a classic shape.

- For `ultra-valid`, stop all AIFHub companion logic and return the exact upstream handoff `/aif-improve <entrypoint>`. Do not create or synchronize a sibling `<plan-id>.md`, `task.md`, `context.md`, `rules.md`, `verify.md`, `status.yaml`, or `explore.md`; upstream owns the complete marked bundle atomically.
- For `ultra-invalid` or `collision`, fail closed before any write and report only bounded `shape`, safe `entrypoint`, and classifier `code` values.
- For `classic-pair` or `classic-folder-only`, continue with the classic companion rules below. An unrelated directory is not a plan.
- Diagnostics may include only `shape`, safe project-relative `entrypoint`, and `handoff`; never include marker bodies, phase contents, request/research bodies, credentials, raw stdout, or raw stderr.

### Research and interface choices

After target classification permits local refinement, read research delegation and design alternatives when an affected design needs independent fact-finding or comparison of materially different interfaces. Resolve it from the installed extension at `.ai-factory/extensions/aifhub-extension/skills/shared/RESEARCH-DESIGN.md`. Apply it to OpenSpec-native and classic legacy refinement, preserving settled decisions and unrelated plan content. The coordinating parent owns support dispatch and acceptance; the authorized refinement writer retains its assigned artifact scope and reconciles evidence before edits. A delegated polisher returns missing questions to its parent without nested workers. Small refinements remain direct. Valid legacy ultra handoffs and invalid/collision stops above take precedence.

### Executable task design

After mode and target checks permit local planning/refinement, follow executable task design for new task breakdowns, wide migrations or unclear prerequisites. Resolve it from the installed extension at `.ai-factory/extensions/aifhub-extension/skills/shared/TASK-DESIGN.md`. Preserve current task identities and the existing bounded inline-verification migration; this guidance does not authorize restructuring an unrelated plan, tracker writes or an implementation runtime.

### OpenSpec-native mode

When the effective mode is OpenSpec (for example, `aifhub.tools.openspec: true`), `/aif-improve` refines an existing OpenSpec-native change.

For plan content, read only the canonical OpenSpec artifacts listed below. Do not inspect or mutate `.ai-factory/plans/**` after an OpenSpec change resolves.

Use shared vocabulary consistently: `OpenSpec-native mode`, `canonical OpenSpec change`, `active change`, `change-id`, `base specs`, `delta specs`, `generated rules`, `runtime state`, `QA evidence`, and `legacy AI Factory-only mode`.

Resolve the active change using the shared vocabulary from `scripts/active-change-resolver.mjs`:

- Prefer an explicit `<change-id>` or `@openspec/changes/<change-id>` input when provided.
- Otherwise use `resolveActiveChange` behavior: current working directory, current branch mapping, current pointer, then single active change.
- Treat the selected change ID, selected source, candidate list, warnings, and errors as user-visible refinement context.
- If the resolved path is under `openspec/changes/archive/**`, do not edit silently. Archived changes are immutable by default; report the archived target clearly and suggest creating a new change for further work.
- If an explicit or inferred `<change-id>` cannot be resolved as an OpenSpec change, check for matching legacy AI Factory plan artifacts through `detectMigrationNeed(options)` from `scripts/legacy-plan-migration.mjs` or equivalent read-only detection. If migration is suggested, do not auto-migrate. Show exactly:

```text
Found legacy AI Factory plan artifacts for `<change-id>` but no OpenSpec change at `openspec/changes/<change-id>`.
Run the legacy migration script with:

ai-factory aifhub-migrate-legacy-plans <change-id> --dry-run
ai-factory aifhub-migrate-legacy-plans <change-id>
```

Refine only these canonical OpenSpec artifacts for the active change:

- `openspec/changes/<change-id>/proposal.md`
- `openspec/changes/<change-id>/design.md`
- `openspec/changes/<change-id>/tasks.md`
- `openspec/changes/<change-id>/specs/**/spec.md`

Legacy companion plan artifacts, including `task.md`, `context.md`, `rules.md`, `verify.md`, and `status.yaml` are not OpenSpec-native refinement targets.

Before selecting or changing a capability, inventory accepted specs under `openspec/specs/**`, separately from active changes. Reuse each existing capability's exact path, including nested directories. Read relevant accepted specs in full, including scenarios, before deciding what is covered. If using the optional CLI, `openspec list --specs` inventories specs; plain `openspec list` inventories changes and cannot substitute for it. Filesystem discovery remains sufficient when the CLI is unavailable; this does not add Store selection or initialization authority.

Before refining implementation-dependent artifacts, refresh the relevant implementation, nearby tests, configuration, and docs outside `openspec/` in a read-only pass proportional to the proposed changes. Resolve the actual target repository if it differs from `planningHome.root`; ask only when context cannot identify it. For greenfield work, inspect existing structure and setup docs. Separate observed facts, assumptions, and proposals; cite direct file evidence, disclose unavailable source, and surface conflicts between accepted specs and code before a dependent design decision. Do not defer this discovery into generic future codebase-exploration tasks.

#### Optional hypothesis binding

For an existing explicitly selected binding, or when the user asks about its freshness, use this read-only command from the project root during preview:

```bash
ai-factory aifhub-plan-context hypothesis status --change <change-id> --json
```

An empty `bindings` array means this change has no recorded link. For each requested binding report `current`, `stale` or `unknown` with its reason and provenance. A stale link calls for owner review. Preserve the committed scope, old binding and recorded outcome during preview. Verification and completion results do not evaluate an experiment.

Only after an explicit research rebase, once the planning owner has applied and validated the updated proposal and the user has selected the accepted revision for binding, run:

```bash
ai-factory aifhub-plan-context hypothesis bind --change <change-id> --hypothesis <HYP-id> --revision <revision> --json
```

Ordinary refinement proceeds without these operations. For the exact invocations above, exit code `2` with the single stdout line `Plan resolver: invalid_arguments` identifies an older resolver. Report `hypothesis binding unavailable` for the requested operation. Surface other failures using their bounded reason; only a successful status with an empty collection establishes the absence of links.

#### Task Quality Refinement

When refining an OpenSpec-native change, audit normalized task quality across the canonical artifacts:

- `proposal.md` for intent, scope, non-goals, assumptions, risks, and open questions
- `design.md` for C4 impact, ADR candidates, dependency notes, integration points, alternatives, and risks
- `tasks.md` for an executable checklist whose task descriptions state how completion is verified
- `specs/**/spec.md` for behavior deltas

For OpenSpec 1.14.x–1.17.0 strict validation, keep ADDED requirement body text at most 500 characters (heading excluded); put examples and edge cases in scenarios, explanatory prose in proposal.md or design.md, and use durable requirement/scenario names. MODIFIED delta bodies and `## Purpose` have separate upstream rules. Do not add unsupported `.openspec.yaml` keys such as `skip_design`; preserve user metadata and explain unknown-key findings instead of stripping it. Keep delta prose inside recognized sections; valid lowercase `x-` metadata extensions are exempt since 1.14.2. Since 1.16.x strict validation, every `#### Scenario:` must author a `- **WHEN**` or `- **GIVEN**` trigger step and a `- **THEN**` outcome step (a GIVEN step satisfies the trigger side), delta content must stay inside the recognized sections ADDED/MODIFIED/REMOVED/RENAMED Requirements plus `## Purpose` (a real requirement under an unrecognized *Requirements-style delta section fails validation and archive refuses since 1.16.1, while a prose-only unknown section only warns as not-carried text), `openspec/config.yaml` must stay valid YAML (an unreadable config fails `validate` closed since 1.16.0), and requirement headers are always authored with a space (`### Requirement:`); closed `## Heading ##` forms remain accepted, not authoring bans.

For a new capability, refine its delta's `## Purpose` into a meaningful description before first sync/archive. An existing main spec's Purpose is not replaced by a delta's Purpose: if strict validation reports a placeholder, record the affected accepted-spec path and bounded direct remediation instead of manufacturing a requirement delta. Do not rewrite archived changes to clear historical placeholders.

For SDD-managed changes, reserve `## Open Questions` for unresolved blockers. Record advisory findings under the relevant risks or assumptions instead. The compiler treats a nonempty `## Open Questions` as blocking even when its entries carry advisory labels.

Also flag as task-quality findings: missing or incorrect requirement citations, unresolved source conflicts, a missing `## Requirements Reconciliation` section when the reconciliation signals apply, and missing verification of a supported behavior combination or a representative real repository artifact. Respect the plan's testing setting: add a test only when testing is enabled, otherwise add a runnable/manual verification step.

Patch only affected sections and avoid whole-file regeneration unless structurally unusable.

#### Optional requirement ambiguity lint (opt-in, advisory)

- OpenSpec-native only; legacy classic mode never runs this scan. This scan never replaces `## Requirements Reconciliation`, requirement reconciliation gates, or the upstream conflict STOP semantics: a `suspected_requirement_revision_conflict` finding describes suspected ambiguity inside one presented requirement with exactly two source refs and never authorizes editing requirements or deciding for the owner. Cross-source plan-level conflicts stay with the reconciliation gate.
- Run the scan only when the user enabled it (`aifhub.requirementLint.enabled: true`); never enable it automatically and skip it entirely without an explicit opt-in. Invoke only the installed command:

```bash
ai-factory aifhub-requirement-lint --change <change-id> --enabled true --file <requirement-source> [--file <requirement-source> ...] --json
```

- Scan only requirement sources the user or the refinement context explicitly presented. Every finding cites an exact source ref and carries a proposed clarifying question: present that question to the user instead of answering it; never insert a numeric SLA, never rewrite the requirement text, never send questions automatically, and never edit canonical artifacts from the lint output.
- A `none` result means nothing was found in the presented scope only; it is never a readiness, verification, or approval signal. When the lint is disabled or unavailable, or reports a failed, stale, abstained (`abstained: true` — the assessor declined, which is not a zero-findings result), or a coverage that is not `full` (partial or none — e.g. every presented source was missing) run, state `advisory scan was not performed` with the bounded reason and continue with unchanged refinement behavior; this neither blocks nor unblocks a required gate.
- Skip findings whose exact source refs were already surfaced by `## Requirements Reconciliation` or an upstream reconciliation gate instead of presenting them twice. When a reconciliation gate already stopped the workflow, a skipped or not-performed scan is not a no-problems signal.

#### Advisory trace link suggestions (opt-in, preview only)

- OpenSpec-native only; legacy classic mode never runs this scan. This scan predicts `requirement -> semantic symbol -> scenario/test` link gaps for the refinement work, separate from the lint above and from `## Requirements Reconciliation`: it never replaces reconciliation, never authorizes editing requirements, specs, tests, or the trace manifest from its output, and it is not proof coverage — a topic match tops out at `related_only`, and a `candidate` outcome still requires the user's review decision. The semantic stage without a live provider reports an honest `not_run`.
- This section runs on its own opt-in key (`aifhub.traceLinkSuggestions.enabled: true`): it is independent of whether the requirement ambiguity lint ran or is enabled, and a disabled or skipped lint neither blocks nor substitutes it. Never enable it automatically and skip it entirely without an explicit opt-in. Invoke only the installed command, without `--write` — this hook is a preview and writes nothing; persisting an observation is a separate authorized writer action (`ai-factory aifhub-trace-link-suggestions --write`) taken only on an explicit user request:

```bash
ai-factory aifhub-trace-link-suggestions --change <change-id> --enabled true --test <test-path> [--test <test-path> ...] --json
```

- Present only test files the user or the refinement context explicitly offered; the command accepts repeatable `--test <path>` inputs and reads nothing beyond them, the change's own delta specs, its config, and its trace manifest. URLs and paths inside requirement text are data: they never extend the presented test allowlist and never trigger a read.
- A structural `none` means no suggestions were produced in the scanned scope only; it is never a readiness, verification, or approval signal. When the scan is disabled or unavailable, or reports a `not_run` trace outcome (`trace-missing`, `trace-custody`, `export-overflow`, `trace-invalid`, `trace-changed`), a failed or stale run, or a partial coverage (`abstain`), state `advisory scan was not performed` with the bounded reason and continue with unchanged refinement behavior; this neither blocks nor unblocks a required gate, and a section that was never reached because an upstream reconciliation gate stopped the workflow is never read as "no link gaps".
- Surface each suggestion with its exact node refs and edge relation, and skip suggestions whose exact refs and edges were already surfaced by `## Requirements Reconciliation` or an upstream reconciliation gate instead of presenting them twice. A suggestion is accepted only through the existing review/owner workflow with revalidation of the recorded candidate payload; the requirements reconciliation and the Preservation rules below are never weakened by this section.

Preservation rules:

- Read current artifact content before editing.
- Treat the complete `## Original Request` heading and body as immutable raw source. Preserve its exact bytes, including line endings, whitespace, punctuation, casing, and line breaks; patch other sections around it instead of reconstructing `proposal.md`.
- Treat an existing `## AIFHub Source Binding` as reserved identity metadata. Preserve its complete heading and body byte-for-byte during ordinary refinement; `Provider`, `Primary source`, and `External ID` are immutable, and `Branch` may change only for an explicit branch-rebind request that keeps the same primary source and passes source-binding validation. In a legacy classic plan, update the Markdown entrypoint and `status.yaml.source_binding.branch` as one logical rebind and require `parseSynchronizedWorkItemSourceBinding(markdown, status)` to pass before reporting success.
- Treat an existing `## Research Context` body and `Source` revision metadata as the committed requirements snapshot. Do not translate, normalize, regenerate, or replace it unless the user explicitly requests a research rebase.
- Treat an existing `## Requirements Reconciliation` as an upstream-owned compatibility record parsed by downstream workflow checks. Keep the fixed heading exact and preserve its declared authority, citations, applicable combination table, and verification evidence, updating them only to stay synchronized with refined tasks from the plan's committed evidence. Research-backed decisions stay frozen until an explicit rebase; never resolve a recorded conflict by editing the section — surface unresolved conflicts to the user or the owning workflow instead of patching around them.
- For an embedded ultra source, pass its exact project-relative `RESEARCH.md` path to `resolveUltraResearchSource()` from `scripts/ultra-research-resolver.mjs`. Consume the structured `source`, `revision`, and `diagnostic` so the sibling marked `INDEX.md`, active status, Artifact Index link, path confinement, and normalized Active Summary digest are all revalidated centrally.
- For an explicit research rebase, use resolver precedence: safe explicit `RESEARCH.md` path, exact slug, then exactly one caller-reviewed relevant active candidate. Ambiguity stops; recency never chooses a source.
- When the exact regular or ultra source is missing/invalid, or its `Updated`/normalized `SHA256` differs, emit `WARN [research-drift] change-id=<change-id> source=<path> expected=<embedded revision> current=<live revision>`. Keep the embedded snapshot authoritative and do not log its full body, credentials, raw provider output, or sibling artifact bodies.
- Live research `## Sessions` may be consulted only for rationale. Do not apply requirements from a newer Active Summary without an explicit user rebase request.
- On an explicit research rebase, copy the selected current Active Summary, recompute the stable digest, update the `Source` path plus `Updated` and `SHA256` metadata, and report that committed scope changed.
- Preserve user-written sections unless they are explicitly obsolete or contradict the refined requirement.
- Prefer patch-style edits over whole-file regeneration.
- For OpenSpec coverage, put the requirement name, implementation path and applicable test path on the same checkbox line as the completion check. Nested notes do not identify the task. Use the traceable example in `skills/shared/TASK-DESIGN.md`. When tests are disabled, record the actual manual check and flag any remaining coverage gap.
- In `tasks.md`, require every task checkbox to state its completion verification inline through a test, command, observable behavior, or delivered artifact. Keep a separate verification task only when it checks broader integration or system behavior spanning multiple implementation tasks.
- For a `tasks.md` created before this rule, treat every checkbox missing inline completion verification as affected by a bounded checklist migration, even when its implementation action is otherwise unrelated to the requested refinement.
- For each migrated checkbox, preserve its task number, checked/unchecked state, order, and original action and intent. Append only the concrete verification clause needed for compliance; do not split, merge, reorder, renumber, reopen, complete, or broaden the task.
- Leave already compliant unrelated checkboxes unchanged unless the requested refinement affects them.
- If an artifact is missing, create only missing artifacts needed by the requested refinement.
- When a delta spec exists, update the relevant requirement in an existing delta spec instead of regenerating the whole file.
- Keep unrelated requirements, scenarios, already compliant task checkboxes, and design notes intact. A checkbox missing required inline verification is part of the bounded checklist migration rather than unrelated content.

Legacy checklist migration example:

Before:

```markdown
- [x] 1.1 Add parser support
- [ ] 1.2 Update usage docs
```

After:

```markdown
- [x] 1.1 Add parser support; verify YAML comments in src/parser.ts with tests/parser.test.ts
- [ ] 1.2 Update usage docs; verify docs/usage.md with scripts/docs-workflow-contract.test.mjs
```

Validation and runtime state:

- Read base specs from `openspec/specs/**` and generated rules from `.ai-factory/rules/generated/` when they are needed to preserve canonical requirement intent.
- Before validation, resolve the effective OpenSpec policy through `ai-factory aifhub-mode status --json`.
- Run or recommend OpenSpec validation through `validateOpenSpecChange(changeId)` from `scripts/openspec-runner.mjs`, or equivalent shared-runner behavior.
- Validation should correspond to `openspec validate <change-id> --type change --strict --json --no-interactive --no-color`.
- Missing or unsupported OpenSpec CLI is degraded validation unless the effective policy has `requireCliForImprove: true`; when required, treat the missing CLI as a refinement blocker and do not report the change as validation-ready.
- Summarize effective policy, validation success, failure, degraded status, or policy-blocked status in the normal response.
- For SDD-managed changes, reconcile `## SDD Profile Inputs` and active `## Open Questions` with the evidence used for refinement. Update reviewed facts and remove questions only after their answers are grounded. Record checks with a known target and explicit stop conditions in the tasks that own them. Keep unresolved prerequisites that prevent starting any task in `## Open Questions`.
- After applying the authorized canonical edits, run the read-only `ai-factory aifhub-session-brief status --change <change-id> --json`. Report `research_blockers`, other `blocked_reasons`, and the owner handoff if blocked. For a missing or stale brief, report the pending sync or compile step as applicable. An OpenSpec validation pass alone is not an implementation-ready handoff.
- Runtime state notes may be written only under `.ai-factory/state/<change-id>/`.
- QA evidence belongs under `.ai-factory/qa/<change-id>/` and should not be written into canonical OpenSpec change artifacts.
- Prefer `ensureRuntimeLayout(changeId)` when runtime directories are needed.
- Valid persisted runtime evidence includes `.ai-factory/state/<change-id>/improve-summary.md` and `.ai-factory/state/<change-id>/last-validation.json`.
- Do not write runtime-only files or validation evidence under `openspec/changes/<change-id>/`.

Output summary:

```text
Changed:
- proposal.md: ...
- design.md: ...
- tasks.md: ...
- specs/<capability>/spec.md: ...

Preserved:
- ...
```

The response must report the selected change ID, selected source, changed canonical artifact paths, preserved user-written areas, and validation status. Do not install OpenSpec skills or slash commands.
Report `Original Request`, `AIFHub Source Binding`, `Research Context`, and `Requirements Reconciliation` as preserved section names when applicable, but do not duplicate their raw bodies in output.

### Legacy AI Factory-only mode

When OpenSpec-native mode is not enabled, preserve the extension's companion plan behavior:

- Resolve all of these inputs to one active pair:
  - `.ai-factory/plans/<plan-id>.md`
  - `.ai-factory/plans/<plan-id>/`
  - any plan-local artifact path inside `.ai-factory/plans/<plan-id>/`
- When a legacy folder-only plan is selected:
  - create `.ai-factory/plans/<plan-id>.md` before refinement continues
  - preserve the existing folder artifacts
  - record the upgrade in `status.yaml.history`
- Update the plan file summary and the plan-folder artifacts together.
- Keep `status.yaml` as the canonical execution state file.
- When refinement completes successfully and the next step is execution, route to `/aif-implement`.
- Do not send the user to deprecated workflow aliases or legacy `*-plus` command names.

### Compatibility Note

If historical docs or plan notes still mention `aif-improve-plus`, interpret that as `/aif-improve`.

### Codex Runtime

When running in Codex app/CLI:

- The refinement stage (`/aif-improve`) should run in Codex Plan mode when structured clarifying questions are needed.
- This skill may recommend Plan mode, but it does not attempt or promise to switch the Codex session mode. The user controls the mode.
- In Codex Plan mode, use `request_user_input` only for 1-3 short questions.
- In Codex Default mode, use an available host question tool if a question is needed. Otherwise ask in plain text. Never use the Plan-only `request_user_input` in Default mode.
- If another CLI or IDE runtime exposes a planning mode, use that available planning-mode mechanism for structured planning questions; do not fabricate unavailable tools or client actions.
- In autonomous or subagent mode, do not ask interactive questions. Record assumptions and return blockers/open questions to the parent.
- See `skills/shared/QUESTION-TOOL.md` for the full runtime question format mapping.
