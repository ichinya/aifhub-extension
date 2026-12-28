[К README](../README.md) | [Следующая страница](usage.md)

# Документация

- [Аудит хранения артефактов](artifact-storage-audit.md) — текущие пути и владельцы, воспроизведённые расхождения, целевая карта хранения и правила Git/архивирования.
- [AI Factory plans across methodologies](adr/0005-ai-factory-plan-methodologies.md) — архитектура владения планами и адаптеров: classic/OpenSpec SessionBrief реализован, дальнейшие provider-интеграции имеют отдельные границы приёмки.
- [SDD profiles and SessionBrief (P0)](sdd-profiles.md) — глубина planning, независимые quality gates, compiler/status и точный digest implementation context для classic/OpenSpec; [native classic contract](classic-session-brief.md), [ADR 0004](adr/0004-sdd-profiles-and-session-brief.md).
- [Workflow exchange exports (P2)](workflow-exchange.md) — versioned registry/bundle/evaluation exports для кросс-проектных consumers (aifhub#29, orkora#229), lineage vocabulary, evidence classes и privacy boundaries.
- [Runner metrics collector (#230, этап 1)](runner-metrics.md) — read-only агрегация delivery snapshots, run-записей и opt-in QA-результатов в один `aifhub.runner_metrics.v1`: CLI-контракт, семантика unknown/zero, две дедупликации, record-span оговорки и граница невмешательства.
- [Workspace Trust Gate](workspace-trust-gate.md) — opt-in read-only inventory и external-approval допуск native agent/IDE configuration: strict/advisory, honest capability, helper custody, exact drift, redacted receipts и QA namespace.

Эта документация описывает workflow AIFHub Extension v1:

```text
AI Factory UX + OpenSpec artifact protocol
```

OpenSpec-native artifacts в `openspec/` являются canonical. AI Factory artifacts в `.ai-factory/` хранят runtime state, QA evidence, generated rules и legacy migration input.

OpenSpec CLI features вызываются через AIFHub wrappers и `scripts/openspec-runner.mjs`; OpenSpec skills или slash commands extension не устанавливает.

## AI Factory 2.25 reviewed baseline

[AI Factory 2.24.0 and 2.25.0](openspec-compatibility.md#ai-factory-225-reviewed-release) covers the schema and Codex consumer checks. The [OpenSpec 2.x matrix](openspec-compatibility.md#local-2x-range-adaptation) covers eight stable packages through 2.4.2.

## AI Factory 2.23 reviewed baseline

[2.23 release ledger](openspec-compatibility.md#ai-factory-223-reviewed-release): кумулятивная адаптация после 2.22 (v222) — слот v223 (exact 2.23.0) с тем же reference-path sentinel binding (контрактный слой 2.22.0→2.23.0 byte-идентичен), schema URL перепинены без смены blob `a3d42681…`, dispatch boundary (retain/no-op: без конфигурации тихий no-op exit 0), runtime'ы `chatgpt`/`openrouter` вне скоупа codex+claude, opt-in update checkbox upstream-owned. Исторический [2.22 ledger](openspec-compatibility.md#ai-factory-222-reviewed-release) сохраняет path-aware v222 reference-path sentinels рядом с v218/v219/v220 слотами, закрытие deferred-карты ledger 2.20 и ownership новых upstream-скиллов/CLI-команд; [2.20 ledger](openspec-compatibility.md#ai-factory-220-reviewed-release) сохраняет resolved workflow defaults и deferred post-#199 карту. [Usage](usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke) содержит opt-in live flags.

## AI Factory 2.22 reviewed baseline

[2.22 release ledger](openspec-compatibility.md#ai-factory-222-reviewed-release): кумулятивная адаптация после 2.20 (v220) — path-aware v222 reference-path sentinels рядом с историческими v218/v219/v220 слотами, schema pin 2.22.0 blob `a3d42681…`, закрытие deferred-карты ledger 2.20, ownership четырёх новых upstream-скиллов и четырёх новых CLI-команд. Исторический [2.20 ledger](openspec-compatibility.md#ai-factory-220-reviewed-release) сохраняет resolved workflow defaults, shared Codex ledger paths, upstream review-validation-failed boundary и deferred post-#199 карту. [Usage](usage.md#ai-factory-220-workflow-defaults-and-consumer-smoke) содержит opt-in live flags.

## Порядок Чтения

1. [Project README](../README.md) - landing page, quick start, artifact layout, compatibility summary, migration summary и troubleshooting summary.
2. [Usage](usage.md) - полный command flow, AI Factory 2.19 session warmup, `/aif-mode` switching and sync, AI Factory 2.18 mode matrix, regular/ultra research, classic/marked-ultra verification and archive boundaries, upstream project utilities, rules/review/security gates, finalization tail, update-not-upgrade guidance, deterministic/live consumer smoke, troubleshooting и examples.
3. [Адаптация идей Superpowers](superpowers-adaptation.md) - bounded RED/GREEN/REFACTOR, systematic debugging, two-pass review и ownership boundaries без второго workflow stack.
4. [Context Providers](context-providers.md) - optional Graphify context, CodeGraph manual CLI context, Context7 documentation provider guidance, T-Search reject/defer boundary, reviewed-note paths, degraded behavior и user-owned setup boundaries.
5. [Skill Providers](skill-providers.md) - Ponytail evaluation, implementation-only experiment policy, safety/OpenSpec boundaries и promotion benchmark.
6. [Safety Providers](safety-providers.md) - optional dcg pre-execution guard, manual install references, allowed probes, degraded behavior и strict user-owned setup/hook boundaries.
7. [Memory Tool Recommendations](memory-tool-recommendations.md) - local metadata-driven optional tool recommendations и installed wrapper commands.
8. [Session Context Dedup](context-dedup.md) - optional `off | aifhub | sqz` context optimization, protected artifacts, ledger paths, external-tool consent, CLI и MCP surface.
9. [Context Loading Policy](context-loading-policy.md) - Base Context, AI Factory 2.19 upstream warmup boundary, optional project glossary, review policy, optional Graphify/CodeGraph/Context7 guidance, T-Search reject/defer boundary, GitHub-aware roadmap evidence, ownership boundaries, generated rules, quality gates, parent-owned commit grouping, upstream architecture/docs/QA/archive/distillation utilities, commit handoff и legacy path rules.
10. [Project Review Policy](review-policy.md) - configurable root-default `REVIEW.md`, scaffold ownership, review-only consumers, precedence, path safety и policy/session-state boundary.
11. [Docs Readability Policy](readability-policy.md) - opt-in non-blocking readability diagnostics, pinned RU/EN profile, source-bound report schema, closed-enum outcomes, composite invalidation, state-only writer guards и advisory-изоляция от verification/finalization.
12. [Requirement Lint Policy](requirement-lint-policy.md) - opt-in advisory линтер неоднозначных требований для plan/improve: четыре closed finding types, точные source refs, уточняющие вопросы без ответов, честные run/coverage исходы, state-only writer guards и отказ кастомных state-корней.
13. [Claim Evidence Policy](claim-evidence-policy.md) - opt-in advisory claim↔source проверка предъявленных пар на research/review: детерминированная структурная стадия по raw bytes, DI-семантика с честным not_run, custody «hooks preview / explicit `--write` persists», compound roll-up и QA-изоляция namespace.
14. [Trace Link Suggestions Policy](trace-link-suggestions-policy.md) - opt-in advisory producer предложений связей требование → символ → сценарий/тест для review/improve: закрытый typed graph узлов/рёбер, exact-ref checks с резолюцией до emit, custody-ридер trace-манифеста с честными not_run, «hooks preview / explicit `--write` persists» и QA-изоляция namespace.
15. [Context Selection Overlay Policy](context-selection-overlay-policy.md) - opt-in advisory AI-слой отбора supporting-кандидатов поверх exact baseline SessionBrief для review/implement: protected minimum verbatim без подмены, закрытая статусная модель с раздельными оценками, конфликты только suspected без подавления, fail-closed бюджет в измеренных байтах, честные fallback, stale по hash, verify-level пиннинг, «hooks preview / explicit `--write` persists» и QA-изоляция namespace.
16. [Decision Corrections Policy](decision-corrections-policy.md) - opt-in project-scoped store подтверждённых коррекций AI-оценок (DecisionCorrectionFixture): immutable fixture-версии с точными байтами, digest-bound preview→save, dedup по logical identity, статусы + ambiguity-маркер, привязка к evolution-транзакциям без расширения их контракта, локальный structural replay с честной оговоркой, held-out иммунитет, writer-гарды и QA-изоляция namespace.
17. [Workspace Trust Gate](workspace-trust-gate.md) - opt-in read-only inventory native agent/IDE configuration, external approval без второго store, honest enforcement capability, externally verified helper custody, exact drift invalidation, redacted receipts и QA namespace.
18. [OpenSpec Compatibility](openspec-compatibility.md) - optional CLI adapter support, exact-tagged OpenSpec 2.4.2 reviewed baseline from 1.3.1 (cumulative 1.16.0/1.16.1/1.17.0 с npm-каналом Node >=22.12.0 и diagnostics-only `packageRequiresNode`/`packageNodeSupported`), prior exact-tagged OpenSpec 1.15.0 baseline, tracked Git/npm custody and CLI matrix, pinned AI Factory 2.25.0 release plus selectable 2.18.1/2.19.0 published-executable smoke targets, requirements reconciliation gates, browser-replay write scope, cumulative 2.18 classic/ultra plan and research contracts, upstream coherence ownership, revision-bound receipt, archive guard, ownership/no-op ledger, artifact sync points, rules gate, Node requirements, validation policy flags и degraded mode.
19. [OpenSpec Artifact Validation](openspec-validation.md) - AIFHub contract validator поверх OpenSpec CLI validation.
20. [OpenSpec Coverage Matrix](spec-coverage.md) - requirement-to-task-to-code coverage evidence и verify/done policy.
21. [Legacy Plan Migration](legacy-plan-migration.md) - если существующие `.ai-factory/plans` artifacts нужно перенести в OpenSpec-native changes.
22. [Active Change Resolver](active-change-resolver.md) - active change selection, runtime paths, current pointer behavior и ambiguity diagnostics.
23. [Handoff Validation Profile](handoff-validation-profile.md) - read-only orchestration summary contract.
24. [ADR 0001](adr/0001-openspec-native-artifact-protocol.md) - v1 artifact ownership decision.
25. [ADR 0002: Optional Project Glossary](adr/0002-optional-project-context-glossary.md) - protocol-neutral glossary ownership, lexical authority and deferred OKF decision.
26. [ADR 0003: Durable Project Review Policy](adr/0003-durable-project-review-policy.md) - review-policy namespace, ownership, authority and session-state separation.

Остальные runtime-specific guides являются supporting references:

- [AIFHub MCP](aifhub-mcp.md)
- [Codex Agents](codex-agents.md)
- [Claude Agents](claude-agents.md)
- [Prime Agent Runtime Evaluation](runtime-research/prime-agent/README.md) — issue #148, deferred adoption, pinned source/kernel probes and remaining runtime-contract requirements.
- [Research по Memory Tools](memory-tools-research/README.md)
- [Исследование совместимости с Agent Plugins 1.0](agent-plugins-research/README.md) — issue #200, проверенный прототип двухskill subset, ограниченные references и native MCP project binding.
- [Codex Plan Mode](codex-plan-mode.md)
- [Handoff Naming](handoff.md)
- [Handoff Validation Profile](handoff-validation-profile.md)

## Guides

| Guide | Назначение |
|---|---|
| [Validation Providers](validation-providers.md) | Composable HLV/Lekalo validation, independent tool switches and artifact selection, required/optional policy, revision-bound evidence, read-only doctor and Lekalo semantic impact/context |
| [Workspace Trust Gate](workspace-trust-gate.md) | Opt-in read-only native config inventory, external approval binding, strict/advisory decisions, honest capability matrix, helper custody, drift invalidation, redacted atomic receipts and QA namespace isolation |
| [Prime Agent Runtime Evaluation](runtime-research/prime-agent/README.md) | Runtime adoption deferred: mutable harness roles, permission boundary, admission-only delegation, distribution constraints and reproducible source/kernel probes |
| [Исследование совместимости с Agent Plugins 1.0](agent-plugins-research/README.md) | Исправленный двухskill subset: 27 файлов, явные exclusions, schema/validator checks и положительные/отрицательные MCP project-binding probes |
| [Persistent Workflow Mechanics](workflow-mechanics.md) | Canonical task sources, sealed batches, interruption recovery, persistent fix budgets and reversible skill-context evolution |
| [Usage](usage.md) | Полный OpenSpec-native command flow, AI Factory 2.19 session warmup, AI Factory 2.18 mode/profile matrix, regular/ultra research, revision-bound legacy-ultra receipt, archive/update boundaries, optional providers, gates, finalization tail и examples |
| [Адаптация идей Superpowers](superpowers-adaptation.md) | Качество тестов, bounded readiness, проверка конфликтов задач, явные batches, debugging и scoped re-review |
| [Проверка надёжности скиллов](superpowers-skill-evaluation.md) | Семь направлений #141, 39 сценариев, наблюдаемая загрузка и отдельная квалификация моделей |
| [Адаптация mattpocock](mattpocock-adaptation.md) | Делегирование исследований, task design, диагностика, тестирование интерфейсов, архитектурный поиск, specialist review и изолированное исполнение |
| [Isolated Execution](isolated-execution.md) | Independent tasks in host-managed worktrees, serial integration, combined verification and resumable file transfers |
| [Isolated Host Smoke](isolated-host-smoke.md) | Real Orca workers, partial checkpoint, observed cancellation, recovery, integration and verification evidence |
| [Skill Workflow Evaluation](skill-workflow-evaluation.md) | Five paired instruction scenarios with withheld graders, source hashes and explicit observation limits |
| [Superpowers Follow-up Research](superpowers-follow-up-research.md) | Проверка upstream на 2026-09-05, пять реализованных адаптаций для #141, границы #168 и возможности исследовательских моделей |
| [Context Providers](context-providers.md) | Optional Graphify context, CodeGraph manual CLI context, Context7 provider guidance и T-Search reject/defer boundary, reviewed-note paths, degraded behavior, credential safety и user-owned setup boundaries |
| [Skill Providers](skill-providers.md) | Ponytail exact-source evaluation, `manual_experiment_only` decision, implementation-only scope, safety/OpenSpec boundaries и promotion benchmark |
| [Ponytail Pi A/B Scenarios](skill-providers-research/ponytail-pi-ab/README.md) | Reproducible paired Pi proxy и [144-row multi-model results](skill-providers-research/ponytail-pi-ab/results.md) на disposable exact-commit TypeScript, Go и Laravel copies с hidden graders |
| [Ponytail Lifecycle Pi A/B](skill-providers-research/ponytail-lifecycle-ab/README.md) | Paired lifecycle-command proxy для `/aif-review`, `/aif-security-checklist`, `/aif-verify` и `/aif-fix` и [32-row la/ornith results](skill-providers-research/ponytail-lifecycle-ab/results.md) на seeded real-project дефектах с canonical OpenSpec-артефактами и hidden graders |
| [Safety Providers](safety-providers.md) | Optional dcg pre-execution guard, manual user-owned setup, allowed probes, degraded behavior, hook/config boundaries и artifact safety |
| [Token Providers](token-providers.md) | RTK `reject_defer`, raw evidence bypasses, local-storage controls и [reproducible evaluation](token-providers-research/rtk/README.md) |
| [Memory Tool Recommendations](memory-tool-recommendations.md) | Local metadata-driven optional memory/context tool recommendations и installed wrapper commands |
| [Session Context Dedup](context-dedup.md) | Optional `off | aifhub | sqz` context optimization: decision table, protected artifacts, ledger/purge paths, external-tool consent, CLI и MCP surface |
| [Context Loading Policy](context-loading-policy.md) | Runtime context, AI Factory 2.19 upstream warmup, Optional Project Glossary, review policy, optional Graphify/CodeGraph/Context7 context, T-Search reject/defer boundary, GitHub-aware roadmap evidence, ownership, gates, commit handoff, upstream `/aif-architecture`, `/aif-docs`, `/aif-qa`, `/aif-archive` and `/aif-distillation` boundaries и legacy boundaries |
| [Project Review Policy](review-policy.md) | Configurable `reviews.policy_file`, root `REVIEW.md` default, scaffold lifecycle, safe read-only review consumption и policy/session-state boundary |
| [Docs Readability Policy](readability-policy.md) | Opt-in non-blocking readability diagnostics: pinned RU/EN profile, source-bound report schema, closed-enum outcomes, composite invalidation, state-only writer guards и advisory-изоляция |
| [Requirement Lint Policy](requirement-lint-policy.md) | Opt-in advisory линтер неоднозначных требований для plan/improve: четыре closed finding types, точные source refs, вопросы без ответов, честные run/coverage исходы и state-only writer guards |
| [Claim Evidence Policy](claim-evidence-policy.md) | Opt-in advisory claim↔source проверка на research/review: structural исходы по raw bytes, DI-семантика с честным not_run, custody «hooks preview / explicit `--write` persists», compound roll-up и QA-изоляция |
| [Trace Link Suggestions Policy](trace-link-suggestions-policy.md) | Opt-in advisory producer предложений связей на review/improve: closed typed graph узлов/рёбер, exact-ref checks с резолюцией до emit, custody-ридер trace с честными not_run, «hooks preview / explicit `--write` persists» и QA-изоляция |
| [Context Selection Overlay Policy](context-selection-overlay-policy.md) | Opt-in advisory AI-слой отбора supporting-кандидатов поверх exact baseline SessionBrief: protected minimum verbatim, закрытая статусная модель, конфликты только suspected, fail-closed бюджет, честные fallback, stale по hash и QA-изоляция |
| [Decision Corrections Policy](decision-corrections-policy.md) | Opt-in project-scoped store подтверждённых коррекций AI-оценок: immutable fixture-версии, digest-bound preview→save, dedup по logical identity, evolution-привязка, structural replay с честной оговоркой, held-out иммунитет и QA-изоляция |
| [OpenSpec Compatibility](openspec-compatibility.md) | CLI adapter policy, exact-tagged OpenSpec 2.4.2 reviewed baseline from 1.3.1 (cumulative 1.16.x с npm-каналом Node >=22.12.0 и diagnostics-only npm-engine маркировкой), prior OpenSpec 1.15.0 baseline, tracked Git/npm custody and CLI matrix, AI Factory 2.19.0 pinned release and selectable 2.18.1/2.19.0 executable smoke targets, requirements reconciliation and browser-replay boundaries, cumulative 2.18 plan/research/archive adapters, upstream coherence ownership, exact consumer ownership/no-ops, validation policy flags, sync points, rules gate, version support и degraded mode |
| [OpenSpec Artifact Validation](openspec-validation.md) | Read-only AIFHub contract validator для canonical artifacts, runtime evidence, QA и generated rules |
| [OpenSpec Coverage Matrix](spec-coverage.md) | Requirement-to-task-to-code coverage evidence, policy, staleness и integration points |
| [Legacy Plan Migration](legacy-plan-migration.md) | Explicit migration commands и artifact mapping |
| [Active Change Resolver](active-change-resolver.md) | Active change selection и runtime paths |
| [Handoff Validation Profile](handoff-validation-profile.md) | Read-only validation summary contract для Handoff orchestration |
| [Workflow Exchange Exports](workflow-exchange.md) | Registry-facing profile metadata, revision-bound change bundles и anonymized evaluation records для aifhub#29/orkora#229 |
| [ADR 0001](adr/0001-openspec-native-artifact-protocol.md) | Canonical OpenSpec и AI Factory runtime state contract |
| [ADR 0002: Optional Project Glossary](adr/0002-optional-project-context-glossary.md) | Configurable `CONTEXT.md`, `/aif-analyze` ownership, read-only consumers и deferred OKF |
| [ADR 0003: Durable Project Review Policy](adr/0003-durable-project-review-policy.md) | Configurable `REVIEW.md`, review-only authority, path safety и durable-policy boundary |
| [AIFHub MCP](aifhub-mcp.md) | Optional MCP server tools, runtime-specific config shapes и AI Factory 2.16+ Universal / Other `.mcp.json` rendering |
| [Codex Agents](codex-agents.md) | Namespaced Codex subagents и invocation contract |
| [Claude Agents](claude-agents.md) | Namespaced Claude subagents и install target |
| [Research по Memory Tools](memory-tools-research/README.md) | Результаты проверки local memory/retrieval кандидатов для optional context providers |
| [T-Search Research](memory-tools-research/t-search.md) | Exact model/harness identity, compound deployment shape, authorized reduced local pilot, privacy/freshness boundary и `reject_defer` decision для issue #147 |
| [T-Search Benchmark Results](memory-tools-research/t-search-benchmark-results.md) | Static harness checks, exact Q4 live run, 6/6 synthetic pairs, `pilot_negative` tradeoff и remaining external-index evidence |
| [AI Tester Matrix Для Memory Tools](memory-tools-research/ai-tester-matrix.md) | Paired `rg` baseline и optional-tool matrix для dimension-aware recommendation metadata |
| [CodeGraph Benchmark Results](memory-tools-research/codegraph-benchmark-results.md) | Видимые paired `rg`/CodeGraph test rows, token traces и 47-profile matrix summary |
| [TencentDB Agent Memory Research](memory-tools-research/tencentdb-agent-memory.md) | Static review + screening issue #201: OpenClaw/Hermes-only поверхность, npm `postinstall` патчит host runtime, `conditional_external_runtime_only` metadata gate |
| [TencentDB Agent Memory Benchmark Results](memory-tools-research/tencentdb-agent-memory-benchmark-results.md) | Paired pi + OmniRoute runs (6 проектов, FTS/embeddings): устойчиво только research-follow-up средних/больших en-репо; малые проекты и narrow-после-broad — убыток |
| [AI Tester Token Matrices](memory-tools-research/ai-tester-token-matrices.md) | Таблицы по skill с реальными `ai-tester` input/output/cache token traces и `NOT_RUN` строками |
| [Codex Plan Mode](codex-plan-mode.md) | Codex mode и question-format guidance |
| [Handoff Naming](handoff.md) | Stage vocabulary versus public CLI commands |

## Границы

Этот набор docs покрывает:

- OpenSpec-native v1 workflow
- artifact mode switching и sync через `/aif-mode`
- command reads, writes и forbidden writes
- optional Graphify context provider guidance
- optional CodeGraph manual CLI context provider guidance
- optional Context7 documentation provider guidance
- optional skill-provider evaluation и implementation-only Ponytail experiment boundary
- optional dcg safety provider guidance with user-owned install and hook boundaries
- optional local memory/retrieval candidate research
- T-Search agentic retrieval `reject_defer` boundary and re-evaluation requirements
- optional session-scoped read deduplication
- configurable durable `REVIEW.md` policy and its review-session state boundary
- optional rules, review и security gates
- bounded Superpowers-inspired implementation, debugging и two-pass review discipline без plugin/bootstrap ownership
- verification, fix, done, post-archive sync, commit и evolve handoff
- Historical pinned AI Factory 2.19.0 release with upstream-owned `/aif-warmup`, user-owned `warmup.paths`, Microsoft APM skills-only distribution boundary, verbatim `## Requirements Reconciliation` preservation and mirrored requirement-conflict stop semantics, upstream-owned `browser-replay/` QA artifacts, and unchanged extension/runtime contracts
- AI Factory 2.18.1 and 2.19.0 published-executable smoke targets, including the upstream-owned Research Coherence Gate, immutable Original Request, canonical ultra depth in OpenSpec-native mode, marker-first legacy classic/ultra routing, regular/ultra research, revision-bound legacy-ultra verification receipt, OpenSpec-native archive guard, update-not-upgrade semantics, exact namespaced-agent handoffs, and explicit `/aif-loop`/`/aif-transfer` no-ops
- upstream `/aif-architecture`, `/aif-docs`, and `/aif-qa` project-context utility boundaries; they are not required per-change OpenSpec lifecycle gates
- AI Factory 2.13+ parent-owned `/aif-commit` `## Commit Plan` grouping
- upstream `/aif-distillation` utility skill boundaries; it is not an AIFHub lifecycle stage and writes generated skill packages to the current agent skills directory
- OpenSpec 2.4.2 reviewed baseline from 1.3.1, including `1.6.0-beta.1` и cumulative 1.16.0/1.16.1/1.17.0: npm-канал Node >=22.12.0 при runner floor >=20.19.0, diagnostics-only `packageRequiresNode`/`packageNodeSupported`, scenario-step strict WARNING, unrecognized *Requirements-секции с реальным требованием — ERROR с archive refusal (prose-only неизвестные секции — WARNING not-carried), config fail-closed validate, parser-фиксы closed headings/unspaced headers/inline fences; prior OpenSpec 1.15.0 baseline сохраняет exact Git/npm custody and CLI matrix, inline task verification, Store-root specs instructions, no-spec schema scaffolding, stderr output hygiene, blocked-retirement diagnostics, prior strict/non-strict task-numbering and scenario-loss semantics, advisory-only archived validation, native `skip_specs`, and adapter-only ownership boundaries for Zed, `init --language`, profiles, schemas, OpenSpec skills, `/opsx:*`, agent targets, tool integrations, Stores, workspace beta state, package management, and `openspec update`; the [1.11.0 audit](openspec-1.11.0-audit.md) adds optional diff/batch reads, strict Purpose remediation, archive rename order, schema rollback and Antigravity migration
- OpenSpec requirement coverage evidence и policy
- canonical OpenSpec artifact ownership
- AI Factory runtime state, QA evidence и generated rules
- legacy AI Factory-only compatibility и migration
- runtime-managed Codex и Claude agent files
- optional AIFHub MCP server registration и runtime-specific settings shapes

Она не описывает `.ai-factory/plans` как normal v1 artifact model. Эти paths являются только legacy compatibility и migration input.

## Локальные Проверки

Запуск:

```bash
npm run validate
npm test
```

`npm run validate` проверяет markdown links в `docs/`, `injections/` и `skills/`. Links в root `README.md` требуют manual check при изменениях.

## См. Также

- [Project README](../README.md)
- [Usage](usage.md)
- [Адаптация идей Superpowers](superpowers-adaptation.md)
- [Context Providers](context-providers.md)
- [Skill Providers](skill-providers.md)
- [Ponytail Pi A/B Scenarios](skill-providers-research/ponytail-pi-ab/README.md)
- [Ponytail Lifecycle Pi A/B](skill-providers-research/ponytail-lifecycle-ab/README.md)
- [Safety Providers](safety-providers.md)
- [Token Providers](token-providers.md)
- [Memory Tool Recommendations](memory-tool-recommendations.md)
- [Session Context Dedup](context-dedup.md)
- [Context Loading Policy](context-loading-policy.md)
- [Project Review Policy](review-policy.md)
- [OpenSpec Compatibility](openspec-compatibility.md)
- [OpenSpec Artifact Validation](openspec-validation.md)
- [OpenSpec Coverage Matrix](spec-coverage.md)
- [Legacy Plan Migration](legacy-plan-migration.md)
- [Active Change Resolver](active-change-resolver.md)
- [Handoff Validation Profile](handoff-validation-profile.md)
- [Workflow Exchange Exports](workflow-exchange.md)
- [ADR 0001](adr/0001-openspec-native-artifact-protocol.md)
- [ADR 0002: Optional Project Glossary](adr/0002-optional-project-context-glossary.md)
- [ADR 0003: Durable Project Review Policy](adr/0003-durable-project-review-policy.md)
- [AIFHub MCP](aifhub-mcp.md)
- [Research по Memory Tools](memory-tools-research/README.md)
- [T-Search Research](memory-tools-research/t-search.md)
- [T-Search Benchmark Results](memory-tools-research/t-search-benchmark-results.md)
- [AI Tester Matrix Для Memory Tools](memory-tools-research/ai-tester-matrix.md)
- [CodeGraph Benchmark Results](memory-tools-research/codegraph-benchmark-results.md)
- [AI Tester Token Matrices](memory-tools-research/ai-tester-token-matrices.md)

The [OpenSpec 1.17.0 audit](openspec-1.17.0-audit.md) records cumulative 1.16.0–1.17.0 custody (three checkpoints, npm engines >=22.12.0 channel split, checksum-bound exact npm 1.17.0 matrix), new 1.16.x strict classes, the documented >500-character strict-warning debt, and upstream-owned delivery surfaces. The [1.15.0 audit](openspec-1.15.0-audit.md) records cumulative 1.13.1–1.15.0 custody, strict-warning boundaries, show completeness resolved upstream in 1.13.1, and standalone docs-only ownership. The [1.13.0 audit](openspec-1.13.0-audit.md) records apply warnings, repeated delta sections, fenced coverage/archive preservation, and wrapped retirement. The [1.12.0 audit](openspec-1.12.0-audit.md) extends this evidence with findings reports, INFO archive preflight, repository-grounded planning, .gitkeep preservation, and SourceCraft fixtures.
