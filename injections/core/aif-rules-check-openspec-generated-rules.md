## AIFHub Rules Check OpenSpec-native Override

Read `.ai-factory/extensions/aifhub-extension/skills/shared/TOOLS.md` first.
In a verified AIFHub source checkout use `skills/shared/TOOLS.md`.

Apply this block before the upstream `aif-rules-check` body. When this guidance conflicts with the base skill text, this block wins.

Follow `skills/shared/LANGUAGE-POLICY.md` before writing.

The shared language policy overrides upstream UI defaults.

### AIFHub gate output

Use the machine output rules in `skills/shared/TOOLS.md` for this gate in both modes.

Example for a rule that needs clarification.

```aif-gate-result
{"schema_version":1,"gate":"rules","status":"warn","blocking":false,"blockers":[],"affected_files":[],"suggested_next":{"command":"/aif-rules","reason":"Rules are missing or ambiguous for the changed scope."}}
```

### Goal

Use the upstream `/aif-rules-check` read-only gate as the command owner, while adding AIFHub OpenSpec-native generated rules and artifact ownership rules.

### Mode Detection

Before resolving rule sources, read `.ai-factory/config.yaml` when it exists.

- Apply the effective mode in `skills/shared/TOOLS.md` before path selection.

### OpenSpec-native mode

When OpenSpec-native mode is active, `/aif-rules-check` is read-only and checks changed files against canonical OpenSpec context plus generated rules.

Read canonical OpenSpec artifacts only as context:

- `openspec/specs/**`
- `openspec/changes/<change-id>/proposal.md`
- `openspec/changes/<change-id>/design.md`
- `openspec/changes/<change-id>/tasks.md`
- `openspec/changes/<change-id>/specs/**/spec.md`

Load these sources in order. Canonical requirements govern generated guidance. When project rules conflict, a relevant `rules.<area>` overrides `rules.base`, which overrides `paths.rules_file`. Use a default only for an absent key. Report missing configured files without substituting defaults.

1. `.ai-factory/rules/generated/openspec-merged-<change-id>.md`
2. `.ai-factory/rules/generated/openspec-change-<change-id>.md`
3. `.ai-factory/rules/generated/openspec-base.md`
4. The resolved `paths.rules_file`, default `.ai-factory/RULES.md`
5. The resolved `rules.base`, default `.ai-factory/rules/base.md`
6. Relevant named `rules.<area>` files from config, only when they clearly match the checked scope

OpenSpec-native mode does not require plan-local `rules.md`. Ignore plan-local `rules.md` unless the run is explicitly in Legacy AI Factory-only mode.

Load generated trace metadata when present:

- `.ai-factory/rules/generated/openspec-rules-trace-<change-id>.json`
- `.ai-factory/rules/generated/index.json`

Use trace metadata only as provenance for generated rules. Generated markdown remains the readable rule guidance; canonical OpenSpec artifacts remain the source of truth.

Generated-rule `FAIL` findings require trace-backed source evidence:

- cite `source.path`
- cite `source.requirement`
- keep the cited source aligned with `.ai-factory/rules/generated/openspec-rules-trace-<change-id>.json`

If generated rules or generated trace metadata are missing, stale, or invalid, return `WARN`, report which generated rules and trace files are present, missing, stale, or invalid, and ask the caller to regenerate rules through the compiler-owning workflow: `/aif-mode sync --change <change-id>`, then rerun `/aif-rules-check`. This gate must not regenerate or edit generated rules.

When generated trace metadata is missing or invalid, possible generated-rule findings are capped at `WARN`. Do not return final `status: "fail"` solely for a generated-rule finding unless that finding includes trace-backed `source.path` and `source.requirement`.

Runtime state and QA evidence are external context only:

- Name `.ai-factory/state/<change-id>/` as the runtime state path when useful.
- Name `.ai-factory/qa/<change-id>/` as the QA evidence path when useful.
- When strict done policy needs durable rules evidence, name `.ai-factory/qa/<change-id>/rules.md` as the expected storage location for the final rules `aif-gate-result`, but keep this gate read-only.
- Do not write runtime state, QA evidence, generated rules, rule artifacts, source files, or canonical OpenSpec artifacts.

The final response must still follow the upstream rules-check output contract and end with exactly one final machine-readable `aif-gate-result` fenced JSON block. Use `"gate": "rules"` and lowercase JSON `status`: `pass`, `warn`, or `fail`.

The final `aif-gate-result` block keeps `suggested_next` `null` when `status` is `pass`: the next-step routing below is prose guidance and MUST NOT be encoded into the machine-readable `suggested_next` field.

Next-step routing is one-way with terminal states and wins over any upstream next-step suggestion that would loop this gate with `/aif-verify`:

- When this gate passes and `/aif-verify <change-id>` has not already passed for the current change state, the suggested next step is `/aif-verify <change-id>`.
- When this gate passes and `/aif-verify <change-id>` has already passed for the current change state, the suggested next step is `/aif-done <change-id>`; do not suggest another `/aif-verify` run.
- For missing, stale or invalid generated material, follow the regeneration route above. For a confirmed implementation violation of a current rule, suggest `/aif-fix` with the finding. For an ambiguous project rule, suggest `/aif-rules` for clarification. Keep independent findings visible and do not suggest `/aif-verify` as remediation for a failing rules gate.
- Do not suggest rerunning this gate after it has already passed for the current change state.

Determine whether `/aif-verify <change-id>` has already passed using the current final `aif-gate-result` block in `.ai-factory/qa/<change-id>/verify.md`. A valid completed `pass` or `warn` counts as already verified if the receipt is current for the change. Reject stale evidence and reports with a pending, blocked, or failed code or validation result. A completed warning receipt does not require another verify run.

### Legacy AI Factory-only mode

When OpenSpec-native mode is not active, do not add OpenSpec generated-rule requirements. Follow the upstream `/aif-rules-check` behavior for `.ai-factory/RULES.md`, `rules.base`, named `rules.<area>`, optional plan context, changed files, and the final `aif-gate-result` block.
