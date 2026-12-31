# Optional tools and artifact ownership

AI Factory remains the workflow base. Resolve `.ai-factory/config.yaml` before choosing artifact paths:

```yaml
aifhub:
  tools:
    openspec: false
    hlv: false
    lekalo: false
```

Resolve the effective mode once, before target discovery, legacy plan checks or writes. An explicit `aifhub.tools` mapping wins, including `tools: {}`. Within it only `openspec: true` selects OpenSpec. False or omission selects AI Factory-only. Only when the entire mapping is absent does `aifhub.artifactProtocol: openspec` select OpenSpec. Missing config defaults to AI Factory-only outside first bootstrap. Invalid switches (including quoted booleans) stop resolution. A supplied file path never switches modes.

Each switch is an independent, unquoted boolean. Omitted tools default to false. Use `ai-factory aifhub-mode status --json` for the resolved tools and artifact paths. Malformed switches block the workflow; installed binaries or existing directories never enable a tool.

| OpenSpec | HLV | Active artifacts |
| --- | --- | --- |
| false | false | AI Factory plans and specifications under `.ai-factory/plans` and `.ai-factory/specs` |
| true | false | OpenSpec changes and specifications under `openspec/changes` and `openspec/specs` |
| false | true | AI Factory plans/specifications plus HLV contracts and traceability |
| true | true | OpenSpec changes/specifications plus HLV contracts and traceability |

AI Factory project context, execution state and QA evidence remain under `.ai-factory` in every combination. HLV keeps its project layout (`project.yaml` or adopt `.hlv/project.yaml`); provider checks write only derived evidence under `.ai-factory/qa/<id>/providers/`. HLV contracts supplement the selected requirements and execution artifacts; they do not replace OpenSpec specifications or AI Factory plans.

After persisting enabled tool choices, run `ai-factory aifhub-mode init --json` during bootstrap, or before the first artifact-writing workflow when a selected tool has not been initialized. Enabling a tool authorizes creation of its missing project scaffolding. `init --dry-run --json` previews those writes. Mode switches and artifact sync also perform this idempotent initialization. Status, doctor and validation evidence reads never initialize projects.

With OpenSpec enabled, create missing `openspec/config.yaml` (default `schema: spec-driven`), `openspec/specs/` and `openspec/changes/`, preserving existing config and artifacts. With HLV enabled, inspect both root `project.yaml` and `.hlv/project.yaml` first. An existing root HLV project is valid without `.hlv/`: reuse its configured paths, contracts and milestones unchanged. Reuse an existing adopted layout the same way. Never run `hlv init` again on either existing layout, because native reinit updates managed files. If both markers exist or a partial/unsafe layout is found, report a configuration error instead of guessing.

When neither HLV marker exists, initialization invokes the installed HLV 1.1.0 `init --adopt` in the existing repository. Native adopt keeps source in place, creates `.hlv/`, creates missing `HLV.md`, `AGENTS.md` and shared `.agents/skills/` entries, and appends `.hlv/index/` to `.gitignore` if absent. It uses the standard gate profile and native initial milestone/feature defaults. Missing or unsupported HLV is an explicit setup failure; do not install or upgrade binaries automatically. Initialization is scaffolding, not validation PASS. With Lekalo enabled, reuse a valid lekalo/project.yaml; otherwise exact CLI 1.2.0 and workflow-provider@0.8.0 initialize missing scaffolding using lekalo init --adopt --project . (cwd bound to the project root). Partial layouts and conflicts cause refusal. Dry-run launches no commands; install prompt is never invoked.

`lekalo: true` enables an independent semantic model layer with exact CLI 1.2.0 and workflow-provider@0.8.0. The adapter runs read-only status/doctor/validate/readiness/trace and implement impact/context; validate always uses --no-cache, and reports normalize ready/degraded/blocked before gates. Trace input stays under .ai-factory/traces/. Generate, drift, sync, prompt installation, trace collection and native gates remain unsupported.

With `openspec: false`, do not create, select, validate, compile, or archive OpenSpec artifacts. With `hlv: false` or `lekalo: false`, do not invoke that provider or create new provider evidence. Disabling a tool preserves existing canonical files and evidence. Never remove or convert files merely because a boolean changed. Explicit migration/export remains a separate operation.

Only when `aifhub.tools` is absent do provider checks use the legacy per-provider `enable` flag. With an explicit mapping, omitted providers default to false even if previously enabled. New and updated configurations use the boolean mapping. `/aif-mode openspec` and `/aif-mode ai-factory` set only `tools.openspec` to true or false, preserve HLV/Lekalo choices, and reconcile the selected paths. Advanced OpenSpec settings remain under `aifhub.openspec`; provider limits and required/optional policy remain under `aifhub.providers`.

## Routing shared by skill overrides

Resolve paths beginning with `skills/` from the same extension root as this file. When config is missing outside bootstrap, report that no OpenSpec-native protocol was detected if the response permits prose. Preserve exact handoffs.

Use shared vocabulary consistently: `OpenSpec-native mode`, `canonical OpenSpec change`, `active change`, `change-id`, `base specs`, `delta specs`, `generated rules`, `runtime state`, `QA evidence`, and `legacy AI Factory-only mode`.

### Accepted spec inventory

Before selecting or changing a capability, inventory accepted specs under `openspec/specs/**`, separately from active changes. Reuse each existing capability's exact path, including nested directories. Read relevant accepted specs in full, including scenarios, before deciding what is covered. If using the optional CLI, `openspec list --specs` inventories specs. Plain `openspec list` inventories changes and cannot substitute for it. Filesystem discovery remains sufficient when the CLI is unavailable. This does not add Store selection or initialization authority.

### Legacy classification safeguards

For `ultra-invalid` or `collision`, stop before any write. Return only `shape`, safe project-relative `entrypoint` and classifier `code`. For `classic-pair` or `classic-folder-only` continue with the calling skill’s companion rules. Ignore unrelated directories.

For a valid ultra handoff, diagnostics may include only `shape`, safe project-relative `entrypoint`, and `handoff`. Never include marker bodies, phase contents, request/research bodies, credentials, raw stdout, or raw stderr.

## Machine output for AIFHub gates

Keep upstream audit criteria and read-only boundaries. The following JSON rules take precedence over conflicting upstream examples, including linked report templates. They apply whenever a final `aif-gate-result` is requested. Exact handoffs and list-only responses stay unchanged.

Use the gate-specific examples in the AIFHub block as the authoritative rendering of upstream templates. Emit exactly one final block with actual evidence. Preserve upstream fields except for the following routing rules. A commit suggestion on success and a validator failure with `command: null` both map to `suggested_next: null`. Translate a client’s `$aif-` prefix to `/aif-` only for allowed remediation commands. Leave blocker summaries, file paths and human prose intact.

- Preserve the actual gate, status, blockers, provenance and affected files. Only `fail` is blocking. Keep the validation failure reason in the blocker summary even if no command is appropriate.
- For `pass`, set `suggested_next` to JSON `null`. Put forward steps such as commit or finalization only in prose.
- For `warn` or `fail`, use JSON `null` if no supported remediation applies. Otherwise supply both a nonempty `reason` and a nonempty `command` from the row below. Use the literal slash prefix even if the client renders interactive commands with a dollar sign. Never encode a null command inside an object.

| Gate | Permitted remediation commands |
| --- | --- |
| verify | `/aif-fix`, `/aif-verify` |
| review | `/aif-fix`, `/aif-review` |
| security | `/aif-fix`, `/aif-security-checklist` |
| rules | `/aif-rules`, `/aif-rules-check`, `/aif-fix`, `/aif-mode` |
