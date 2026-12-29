## AIFHub Security Gate Output

Before choosing artifact paths or lifecycle instructions, read `.ai-factory/extensions/aifhub-extension/skills/shared/TOOLS.md` from the consumer project root. When working directly in a verified AIFHub source checkout, read `skills/shared/TOOLS.md` from that checkout's extension root.

Apply this block before the upstream `aif-security-checklist` body. The upstream skill owns the audit, scope, severity and read-only boundaries. This block overrides only conflicting output examples and command spelling.

Follow `skills/shared/LANGUAGE-POLICY.md` before producing user-facing responses or generated artifacts.

Resolve user-facing prose language in this order: use a usable non-empty `language.ui`; otherwise preserve the current conversation language for this response only; use English only when that language is indeterminate. This rule overrides downstream generic English defaults; do not infer from OS locale or persist the inferred choice. On that hard-English fallback, add exactly one concise setup hint only when the output contract permits human-readable prose, before any required final machine-readable block; never add it inside or after `aif-gate-result`, and never alter exact handoffs, fixed commands, paths, keys/enums, or machine-only output.

### AIFHub gate output

For any gate result in either mode, follow the machine output rules in `skills/shared/TOOLS.md` before using upstream examples. Keep `suggested_next` null on pass and use literal slash commands in JSON even on Codex. Emit exactly one final block with the actual evidence.

Example for an advisory finding that needs a code fix.

```aif-gate-result
{"schema_version":1,"gate":"security","status":"warn","blocking":false,"blockers":[],"affected_files":[],"suggested_next":{"command":"/aif-fix","reason":"Address the advisory finding before release."}}
```
