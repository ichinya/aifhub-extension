# Optional Context7 documentation

Use Context7 only as optional supporting documentation for current library and API questions. Keep conclusions source-grounded in direct repository evidence and canonical project artifacts. Missing access, runtime support or reviewed notes means degraded context. Continue without it.

Follow the calling skill’s provider selection. When allowed, suggest manual use outside AIFHub with `npx ctx7 library <name> <query>` followed by `npx ctx7 docs <libraryId> <query>`. User-installed equivalents are `ctx7 library <name> <query>` and `ctx7 docs <libraryId> <query>`.

- If the user already configured Context7 MCP, available tools may include `resolve-library-id` plus a docs retrieval tool named `get-library-docs` or `query-docs`. Use them only as optional read-only documentation context.
- Do not install `ctx7` or `@upstash/context7-mcp`, run `ctx7`, run `ctx7 setup`, add Context7 dependencies or manifest entries, add Context7 MCP templates to `extension.json`, mutate `.mcp.json`, `.cursor/mcp.json`, `.opencode.json`, agent rules, or agent skills, or start/register Context7 MCP automatically.
- Reviewed project-wide Context7 notes belong under `.ai-factory/references/context7/`. Reviewed change-scoped Context7 notes belong under `.ai-factory/state/<change-id>/context7/`.
- Do not import raw Context7 output, MCP transcripts, API responses, setup output, or generated provider configuration into `openspec/changes/<change-id>/`, `openspec/specs/`, `.ai-factory/rules/generated/`, or `.ai-factory/qa/<change-id>/`.
- Do not persist `CONTEXT7_API_KEY`, API keys, tokens, raw authorization headers, credential helper output, private provider diagnostics, private backend diagnostics, or unreviewed sensitive output in `.ai-factory/`, `openspec/`, docs, runtime state, QA evidence, generated rules, or Context7 reference copies.
