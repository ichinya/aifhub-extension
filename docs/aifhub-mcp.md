[Back to Documentation](README.md) | [Back to README](../README.md)

# AIFHub MCP

AIFHub Extension publishes one optional MCP server through `extension.json -> mcpServers`:

```json
{
  "key": "aifhub",
  "template": {
    "command": "ai-factory",
    "args": ["aifhub-mcp"]
  }
}
```

The server runs over stdio through the extension command `ai-factory aifhub-mcp`.

Start it from the project root, or set `AIFHUB_PROJECT_ROOT` to an absolute project path in the MCP server environment. The command resolves the environment override or startup `cwd` once, then threads that fixed root through every tool call.

## Tools

The MCP client normally shows these with the server namespace:

| Tool | Purpose |
|---|---|
| `aifhub.search_skills` | Search the skills catalog through an installed, non-project skills CLI. |
| `aifhub.install_skill` | Prepare a scanned skills install handoff; MCP never executes installation. |
| `aifhub.run_skill_tests` | Dry-run or execute a fixed local test entrypoint inside the project root after `confirm: true`. |
| `aifhub.propose_skill_improvement` | Return a structured improvement proposal without editing files. |
| `aifhub.read_file_deduplicated` | Read a project file once per session; identical repeat reads return a replay summary instead of the content. |
| `aifhub.context_dedup_status` | Report session totals: reads, dedup hits, observed/served bytes, net saved bytes, estimated saved tokens. |
| `aifhub.context_dedup_purge` | Preview deletion of this MCP connection ledger; delete it only with `confirm: true`. |
| `aifhub.providers_status` | Report the normalized status of configured validation and semantic model providers. |

## Runtime Formats

The manifest stores one canonical stdio command template. AI Factory `2.16+` renders that template into the format required by each selected runtime. The Universal / Other target writes standard `mcpServers` configuration to `.mcp.json`; this version-gated rendering behavior is not promised for AI Factory `2.11`-`2.15`.

### Universal / Other (`.mcp.json`)

In AI Factory `2.16+`, Universal / Other and standard MCP clients such as Claude Code, Cursor, Roo Code, Kilo Code, and Qwen Code use `.mcp.json` with `mcpServers`:

```json
{
  "mcpServers": {
    "aifhub": {
      "command": "ai-factory",
      "args": ["aifhub-mcp"]
    }
  }
}
```

### OpenCode

OpenCode uses the `mcp` container, `type: "local"`, and a command array:

```json
{
  "mcp": {
    "aifhub": {
      "type": "local",
      "command": ["ai-factory", "aifhub-mcp"]
    }
  }
}
```

### GitHub Copilot

GitHub Copilot uses the VS Code MCP shape with `servers` and `type: "stdio"`:

```json
{
  "servers": {
    "aifhub": {
      "type": "stdio",
      "command": "ai-factory",
      "args": ["aifhub-mcp"]
    }
  }
}
```

## Safety Notes

Set `AIFHUB_MCP_DEBUG=1` in the MCP server environment to diagnose process launches, environment filtering, skill loading and refused file reads. The server writes `[FIX:sec-mcp-boundary]` events to stderr with operation names, counts, outcomes or refusal codes. This logging is off by default. Unset the variable and restart the server after troubleshooting.

`aifhub.install_skill` is preparation-only. Even with `confirm: true`, it returns the installed-CLI command plus an explicit handoff to the AIF acquisition workflow; external installs must complete `security-scan.py` before use and `cleanup-blocked-skill.py` after a blocked result. MCP does not run `npx`, download a skills CLI, or treat project-local executables as trusted.

`aifhub.run_skill_tests` is dry-run by default. With `confirm: true`, it accepts only a project-contained `package.json` `scripts.test` (`npm test`) or `scripts/test.mjs` (the current Node executable). Arbitrary commands and out-of-root `skillPath` values are rejected. Process execution is shell-free, bounded to 1 MiB of model-visible output per stream, uses the same filtered environment allowlist as the shared no-shell transport, excludes PATH entries inside the project, and redacts private-key or high-confidence token material before returning output. On Windows the boundary canonicalizes case-variant `PATH`, `COMSPEC`, `SystemRoot`, and `WINDIR` keys; `.cmd`/`.bat` execution is allowed only through an existing `cmd.exe` resolved outside the project, and `SystemRoot`/`WINDIR` values must likewise resolve outside the project. Project-controlled or non-`cmd.exe` system values fail closed before process creation.

`aifhub.propose_skill_improvement` returns proposal text only. It does not edit skill files, generated rules, runtime state, QA evidence, or canonical OpenSpec artifacts.

`aifhub.read_file_deduplicated` never rewrites files and never optimizes protected validation artifacts such as `openspec/specs/**`, `openspec/changes/**`, `coverage.json`, `done-readiness.json`, `aif-gate-result*`, and generated-rules traces. It refuses credential-bearing paths (for example real `.env` files, credential stores, and private-key material) and files containing high-confidence key patterns; `.env.example`, `.env.sample`, and `.env.template` remain readable. `aifhub.contextDedup.mode` selects `off`, built-in `aifhub`, or an installed user-owned `sqz`; legacy `enabled: true|false` remains read-compatible as `aifhub|off`. Reads are capped at 1 MiB, diagnostics are returned separately from file content, and each MCP server process owns a fresh session ledger.

MCP callers cannot select another `sessionId` or purge all ledgers. `aifhub.context_dedup_status` omits internal session/path values and reports net accounting with the invariant `observedBytes = servedBytes + savedBytes`. `aifhub.context_dedup_purge` is dry-run by default and deletes only the current MCP connection ledger after `confirm: true`. CLI retains explicit `--session` and `--all` operations for user-owned local lifecycle. See [Session Context Dedup](context-dedup.md).

`aifhub.providers_status` is read-only. It accepts only the `status` and `doctor` phases and never runs validation gates, provider initialization, provider-owned sync, or evidence writes; mutating phases stay on the explicit `ai-factory aifhub-providers` CLI. The returned payload is normalized provider evidence only — diagnostic codes, severities, gate summaries, tool/contract versions and provenance — with no raw streams, project paths, or project content. See [Validation Providers](validation-providers.md).

`mode: sqz` requires a separately installed third-party executable and always emits a bounded readiness/ownership warning. AIFHub does not auto-download it or run `sqz init`; runtime execution uses fixed `compress --no-cache` args, `shell: false`, bounded timeout/output and an allowlisted child environment containing only executable lookup/platform temp/locale keys plus session-owned home directories. Unknown credentials, cloud, proxy and runtime variables are not inherited. Exact repeats use the connection-scoped AIFHub ledger. Missing/failing `sqz` or unexpected state-dependent provider output serves the original content and does not expose raw stderr. The third-party CLI may still write user-owned statistics under `~/.sqz`; MCP purge does not own that state.

## See Also

- [Usage](usage.md)
- [Session Context Dedup](context-dedup.md)
- [OpenSpec Compatibility](openspec-compatibility.md)
- [Codex Agents](codex-agents.md)
- [Claude Agents](claude-agents.md)
