## AIFHub Security Gate Output

Read `.ai-factory/extensions/aifhub-extension/skills/shared/TOOLS.md` first.
In a verified AIFHub source checkout use `skills/shared/TOOLS.md`.

Apply this block before the upstream `aif-security-checklist` body. The upstream skill owns the audit, scope, severity and read-only boundaries. This block overrides only conflicting output examples and command spelling.

Follow `skills/shared/LANGUAGE-POLICY.md` before writing.

The shared language policy overrides upstream UI defaults.

### AIFHub gate output

Use the machine output rules in `skills/shared/TOOLS.md` for this gate in both modes.

Example for an advisory finding that needs a code fix.

```aif-gate-result
{"schema_version":1,"gate":"security","status":"warn","blocking":false,"blockers":[],"affected_files":["src/api/session.ts"],"suggested_next":{"command":"/aif-fix","reason":"Address non-blocking security hardening findings."}}
```
