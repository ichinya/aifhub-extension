[К документации](README.md)

# Workspace Trust Gate

`aifhub-workspace-trust` — opt-in read-only gate для native agent/IDE workspace configuration. Он инвентаризирует уже существующие hooks, MCP servers, IDE tasks, credential helpers, dispatch overrides, provider executables, plugins и permission rules, отделяет их от instruction-only файлов и позволяет внешнему host/orchestrator принять или отклонить допуск до dispatch/reload.

Gate не является системой разрешений, sandbox, malware scanner или заменой host-native approval UI. Он не запускает найденные команды, не устанавливает пакеты, не выполняет MCP discovery, не вызывает hooks и не читает сеть. В strict-профиле решение опирается на внешне проверенную identity helper и на approval, переданный вызывающей стороной; extension не создаёт второй local approval store.

## Архитектура И AgentConfigurationIntegrityPolicy

Архитектура разделена на четыре изолированных слоя:

| Слой | Ответственность | Граница |
|---|---|---|
| bounded inspector | читает и хэширует источники/executable targets, строит `workspace_trust_inventory.v1` | только локальные файлы из closed matrix; без `child_process`, network, discovery или package manager |
| policy/decision evaluator | нормализует `aifhub.agent_configuration_integrity_policy.v1`, проверяет custody, capability и external approval, строит `workspace_trust_decision.v1` | не исполняет найденную конфигурацию и не считает approval самостоятельно |
| consumption verifier | повторно сравнивает approved inventory/digest перед dispatch/reload и строит `workspace_trust_consumption.v1` | optional redacted receipt, никогда не approval store |
| CLI/integration adapters | expose `inspect`, `evaluate`, `verify-consumed`, `handoff` и opt-in execution/delivery/isolation checkpoints | адаптеры передают входные данные, но не расширяют trust decision |

`AgentConfigurationIntegrityPolicy` — версионируемый closed-schema input. Основные поля: `schema`, `profile`, `require_pre_bootstrap_enforcement`, `runtime` (`id`, `version`, `transport`, `reload_mode`), `scan_scopes`, `agreed_formats`, `allowed_external_executables`, `scoped_roots`, `max_files` и `max_total_bytes`. Unknown keys отклоняются схемой. `allowed_external_executables` не превращает внешний binary в trusted automatically: это explicit allowlist binding для inventory resolution, а owner approval всё равно обязателен в strict mode. Binding выполняется по canonical `realpath`; inspector сам измеряет байты executable через bounded/no-symlink/no-hardlink read. `binary_sha256` из policy используется только как cross-check measured bytes и никогда не копируется в inventory как наблюдение. Bare PATH command не считается pinned по одному `id` allowlist entry: без точного canonical executable target он остаётся `unresolved`.

## Модель Допуска

1. Inspector читает согласованные конфиги через bounded file descriptor path без следования symlink/junction и без hardlink targets.
2. Inventory получает deterministic `config_set_digest` из raw SHA-256 источников, precedence order, triggers, target hashes, instruction-only entries, policy digest, source revision и workspace scope.
3. Host/orchestrator показывает redacted inventory владельцу вне недоверенного workspace и передаёт approval обратно как input.
4. Gate сравнивает approval с `workspace_scope_id`, runtime id/version, source scopes, branch/head, optional profile revision и `config_set_digest`.
5. Перед `execution_start`, `reload`, `delivery_prepare` или `isolation_preflight` интеграция может повторно проверить digest. Изменение источника, referenced script, precedence, branch/head или helper custody делает допуск `stale`/blocked.

`instruction_composition_status: verified` не является обходом gate. Verified instructions описывают текст инструкций, а не право запускать executable configuration.

## Быстрый Старт CLI

Из installed project используйте wrapper:

```bash
ai-factory aifhub-workspace-trust inspect --workspace . --json
ai-factory aifhub-workspace-trust evaluate --workspace . --profile advisory --hook-installed false --json
```

Strict evaluation требует внешне проверенный helper digest и approval. Иллюстративный вызов с файлами, созданными внешним host:

```bash
ai-factory aifhub-workspace-trust evaluate \
  --workspace . \
  --policy trust-policy.json \
  --profile strict \
  --approval approval.json \
  --hook-installed true \
  --expected-helper-digest <sha256-helper-mjs> \
  --json
```

Повторная проверка перед dispatch/reload использует сохранённый внешне redacted inventory как `expected`:

```bash
ai-factory aifhub-workspace-trust verify-consumed \
  --workspace . \
  --policy trust-policy.json \
  --profile strict \
  --approval approval.json \
  --expected expected-inventory.json \
  --checkpoint pre_dispatch \
  --hook-installed true \
  --expected-helper-digest <sha256-helper-mjs> \
  --write \
  --json
```

Handoff объединяет inventory, decision и optional consumption в один redacted JSON объект:

```bash
ai-factory aifhub-workspace-trust handoff \
  --workspace . \
  --policy trust-policy.json \
  --profile strict \
  --approval approval.json \
  --expected expected-inventory.json \
  --hook-installed true \
  --expected-helper-digest <sha256-helper-mjs> \
  --json
```

`--input input.json` может передать те же поля одним объектом: `policy`, `approval`, `expected`, `capability`, `expectedHelperDigest`, `expectedManifestDigest`, `expectedConfigSetDigest` и `checkpoint`. Повторные CLI flags отклоняются как `duplicate_argument`; неизвестные flags — как `unknown_argument`.

Exit contract:

| Action | Exit 0 | Exit 1 | Exit 2 |
|---|---|---|---|
| `inspect` | inventory построен, включая honest `incomplete`/`unsupported` | blocked filesystem/custody error | invalid input/internal contract error |
| `evaluate` | admitted или advisory report | strict decision not admitted/blocked | invalid arguments/input |
| `verify-consumed` | consumption admitted | consumption stale/not admitted/blocked | invalid arguments/input |
| `handoff` | admitted или non-strict report | strict effective admission not admitted/blocked (`consumption`, когда она present, иначе `decision`) | invalid arguments/input |

## Approval Принадлежит Внешнему Host

Approval — caller-supplied binding, а не файл, который extension ищет или хранит самостоятельно. Минимальная форма:

```json
{
  "approval_id": "host-approval-2026-12-26-01",
  "workspace_scope_id": "<64 hex from inventory>",
  "config_set_digest": "<64 hex from inventory>",
  "runtime_id": "host-runtime-id",
  "runtime_version": "host-runtime-version",
  "head": "<approved git head or null>",
  "branch": "<approved branch or null>",
  "source_scopes": ["project", "local"],
  "issued_at": "2026-12-26T00:00:00.000Z"
}
```

`profile_revision` optional. Если host передаёт его, gate сравнивает значение с текущей policy revision/digest. Approval для другого workspace, другого `config_set_digest`, другого runtime, другого набора scopes или другой ветки не авторизует текущий запуск.

Для точных `drift_reasons` на повторной проверке host должен вне workspace сохранить redacted inventory, который владелец approved, и передать его как `expected`. Если передан только `expected_config_set_digest`, gate честно блокирует drift, но может классифицировать его только обобщённо как `config_bytes_changed`.

## Strict И Advisory

| Profile | Назначение | Поведение |
|---|---|---|
| `strict` | blocking admission для host-integrated execution/delivery/isolation | требует externally verified helper custody, complete inventory, available enforcement и exact external approval; отказ даёт blocked/non-admitted decision и exit 1 в CLI |
| `advisory` | audit/report без обещания blocking protection | может вернуть `unapproved`, `unsupported`, `incomplete` или `unavailable`; CLI сохраняет exit 0 для честного advisory report |

`strict` не становится admitted только потому, что найденная конфигурация benign. Без `approval` статус остаётся `unapproved`. Без доступного pre-bootstrap enforcement статус `unavailable`. Без externally verified helper digest статус `blocked` с `workspace-trust-helper-unverified`.

`--profile strict` и другие explicit CLI overrides имеют приоритет над значениями в `--policy`. Это часть binding: изменение profile меняет `policy_digest`, поэтому approval должен быть выпущен для inventory, построенного с той же эффективной policy. CLI exit decision использует effective profile после merge `--input`/`--policy`/flags: strict denial не может вернуть success только потому, что strict был задан в policy/input без повторного `--profile strict`. Для `handoff` admission тоже effective: если consumption receipt присутствует, exit смотрит на `consumption.admitted`, а не только на base `decision.admitted`.

## Native Capability Matrix

Хост передаёт фактические параметры запуска в `capability`. Перед допуском и при повторной проверке gate сверяет `runtime`, `version`, `transport` и `reload_mode` с политикой. Для пропущенных полей используются значения политики. Если хост сообщил другое значение, действующее одобрение получает статус `stale` с причиной `workspace-trust-runtime-mismatch`. Сверьте политику с параметрами запуска и заново получите одобрение для новой конфигурации.

| Capability axis | Честная квалификация |
|---|---|
| `interactive` + `hook_installed` | возможен `host_hook` до bootstrap |
| Защищённое представление конфигурации | Для `approved_config_view` нужны `protected_config_view: true` и `hook_installed: true`. В режиме `live-reload` также требуется `live_reload_interception: true`. Без перехвата результатом будет `unavailable`. |
| `headless` | по умолчанию `headless_setting_sources_isolation: false`; только явное host evidence может установить `true` |
| `sdk` | Хост должен подтвердить установку перехватчика. Транспорт сам по себе не гарантирует проверку. |
| `cli-dispatch` | обычно не имеет pre-bootstrap hook, если host не передал доказанную capability |
| `restart` reload | допуск должен быть проверен до restart; restart сам не пересматривает уже загруженную конфигурацию |
| `live-reload` | `unavailable`, пока host не подтвердил `live_reload_interception` |
| `trust_prompt_auto_confirm` | всегда `false`; попытка включить hidden trust confirmation отклоняется как invalid capability |

AIFHub не регистрирует hooks, не меняет IDE/agent settings и не auto-confirms native trust prompts. Установка, update и removal host hooks остаются user-owned/host-owned operations вне этого extension.

Live host qualification в v1 — `NOTRUN`: gate не запускает real Claude/Codex/OpenCode/VS Code/Cursor hook и не проверяет host UI автоматически. Значения capability являются explicit attestation вызывающего host/orchestrator. Если такое evidence отсутствует, соответствующее поле остаётся `false`, а enforcement — `unavailable`; это честнее, чем simulated success. Acceptance tests используют только benign fake loader и проверяют decision contract, не реальный host hook.

## Inventory, Formats И Drift

В `aifhub.contextDedup.sqz` поддерживается только поле `command` с непустой строкой. В режиме `mode: sqz` без явной команды инспектор учитывает стандартную команду `sqz`. Если обнаружены незакрытые кавычки, повтор ключа, неизвестное поле SQZ или неверный тип команды, инвентаризация возвращает `unsupported` с кодом `invalid-context-dedup-sqz-config`. Исправьте YAML до повторной проверки.

В v1 поддерживаются closed subsets:

- `.ai-factory.json` и `.ai-factory/config.yaml`;
- Claude `.mcp.json`, `.claude/settings.json`, `.claude/settings.local.json`;
- Codex `.codex/config.toml`, `.agents/mcp_config.json`, `.codex/agents/*.toml`;
- OpenCode `opencode.json` V1 (`mcp.<id>`) и V2 (`mcp.servers.<id>`);
- VS Code `.vscode/mcp.json` и `.vscode/tasks.json`;
- Cursor `.cursor/mcp.json`;
- instruction-only `AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `.cursorrules`, `.cursor/rules/*.md`.

`SOURCE_FORMAT_MATRIX` фиксирует для каждого format id runtime, candidate path или bounded directory glob, category (`executable_trigger`/`instruction_only`) и допустимые scopes. Canonical scan order — `managed`, `user`, `parent`, `project`, `local`; фактический `precedence_order` содержит только найденные источники в детерминированном порядке. Managed/user/parent roots не угадываются из home: caller передаёт bounded `scoped_roots` descriptors с labels, а serialized output использует redacted `<managed-root:label>`/`<user-root:label>`/`<parent-root:label>` references. Неизвестные critical keys, duplicate JSON, JSONC comments, unsupported TOML array-of-tables, dynamic shell targets, opaque package-manager launchers (даже если среди args есть literal local script — сам launcher/package/interpreter всё равно unpinned) и unpinned external executables не считаются clean.

Target binding использует effective execution context, а не только базовую директорию source file: relative MCP script args разрешаются через literal server `cwd` внутри inspected root, а VS Code tasks используют override для текущей host platform (`windows`/`osx`/`linux`) до base fallback, при этом platform `options.env` merged по ключам с base env, как в VS Code, а opaque task types outside literal `process`/`shell` execution, custom `options.shell`, unknown execution-affecting task keys или unsupported top-level execution context рядом с `tasks[]` делают binding unprovable; simple literal `process`/`shell` tasks остаются measurable только в bounded token alphabet без whitespace/quoting ambiguity, потому что shell metacharacters и expansion уже переводят target в `dynamic`/`unresolved`. Interpreter preload/module flags (`-r`, `--require`, `--import`, `-m`), leading loader/mode options, loader-affecting env keys (`PATH`, `NODE_OPTIONS`, `COMSPEC`, `SystemRoot`/`SYSTEMROOT`, preload и shell variables), opaque `envFile`, Windows `%VAR%`/`!VAR!`/`$env:` expansion и shell tilde/glob/brace expansion не позволяют доказать один precise executable target и поэтому дают `unresolved`/`dynamic`, а не hash неправильного или incomplete file. Relative executable target в `managed`/`user`/`parent` scoped config также остаётся `unresolved`: у такого источника нет одной unambiguous host execution cwd, поэтому gate не приписывает approval байтам из scoped root или project root наугад. Runtime-active SQZ inventory повторяет indentation/default semantics фактического `context-dedup` parser: implicit `sqz` в активном `mode: sqz` инвентаризируется, но как bare PATH executable остаётся unresolved до explicit canonical binding.

При явном пути к интерпретатору, например `./bin/node scripts/worker.mjs`, инспектор отдельно измеряет бинарный файл и скрипт. Изменение любого из них отменяет прежнее одобрение. Для абсолютного пути действует список разрешённых внешних исполняемых файлов. Непроверяемая зависимость блокирует строгий допуск.

В секции `[agents.<name>]` Codex путь `config_file` проверяется относительно корня источника. Указанный TOML проходит тот же разбор, что и файлы из `.codex/agents/`, включая проверку вложенных MCP-команд. Один путь учитывается один раз. Отсутствие обязательного файла блокирует допуск. Необязательные отсутствующие пути не расходуют `max_files`. При повторном наблюдении неизменной неполной конфигурации сохраняется `incomplete`.

OpenCode hashing строго byte-exact. Добавление или изменение `$schema` в `opencode.json` меняет raw SHA-256 и инвалидирует прежний approval. Это intentional behavior для OpenCode V1; approved V2 shape также хэшируется byte-exact.

Instruction-only файлы могут описывать setup, hooks или MCP, но само их содержимое не создаёт executable grant. Они входят в `instruction_only` с SHA-256 и provenance metadata, а не в `triggers`.

Drift reasons являются closed vocabulary: `config_bytes_changed`, `referenced_target_changed`, `new_local_source`, `parent_source_changed`, `user_or_managed_source_changed`, `precedence_changed`, `branch_or_head_changed`, `unsafe_filesystem_entry`, `unsupported_or_incomplete_added`, `helper_custody_changed` и `policy_changed`.

## Custody Helper

Bootstrap paradox нельзя решить изнутри недоверенного workspace. Поэтому strict mode требует, чтобы caller/host передал `expected_helper_digest`, полученный из trusted installed distribution вне writable workspace. Если фактический digest helper отличается или проверяемая workspace-копия `.ai-factory/extensions/aifhub-extension/scripts/workspace-trust-gate.mjs` подменена, custody становится `workspace-compromised` и допуск blocked.

`expected_manifest_digest` optional и дополнительно связывает installed `extension.json`. Это не заменяет release provenance и не расширяет `HELPER_MODULES` само по себе.

## Redacted Receipts И QA Namespace

`verify-consumed --write` сохраняет только redacted consumption receipt:

```text
.ai-factory/state/<change-id>/workspace-trust/<receipt-id>.json
.ai-factory/state/workspace-trust/<receipt-id>.json
```

Первая форма используется при `--change <change-id>`, вторая — project-scoped. Writes атомарные через unique temporary file и rename. Symlink/junction, hardlink, non-directory path и unsafe existing target отклоняются до записи.

По умолчанию имя имеет вид `receipt-<checkpoint>-<первые 16 символов decision_digest>.json`. Разные контрольные точки сохраняются раздельно. Явный `receiptId` задаёт имя без изменений. QA исключает обе формы служебных путей для всех изменений. Попытка объявить такой путь входом QA даёт `self-referential-input`.

В отчёте инвентаризации абсолютный корень рабочего дерева и его канонический путь заменяются на `<workspace-root>`, в том числе в аргументах команд. Значения переменных окружения, секреты и домашние каталоги скрыты.

## Execution, Delivery И Isolation Integration

Integration opt-in. Если caller не передал `workspace_trust`, existing execution, delivery и isolation paths не загружают gate и не получают новых required полей. Unopted records опускают `workspace_trust_digest` и `workspace_trust_status`.

При opt-in точки допуска:

- execution `start`/`batch-start` — checkpoint `execution_start` до durable publication;
- execution `resume` и delivery admission — checkpoint `reload` до reload/dispatch;
- delivery prepare — checkpoint `delivery_prepare` до create/send request;
- для изолированных исполнителей предусмотрены отдельные точки `isolation_preflight`, `isolation_start` и `isolation_resume`.

Caller передаёт `{ policy, approval?, capability?, expected? }` через `workspace_trust`. Trusted host должен хранить approved redacted inventory вне workspace, если требуются точные drift reasons. Внутри execution record сохраняется только digest/status binding, не approval и не второй approval store.

Для нескольких рабочих деревьев хост передаёт `workspace_trust.by_task` с ключами `task_id` при каждой проверке группы. У каждого задания свои `approval` и необязательный `expected`. Политика и параметры проверки остаются общими. Корень берётся из проверенного назначения. Пропущенное задание или подмена одобрений блокирует строгий допуск.

После отказа в доверии повторите подготовку с тем же UUID и действующим строгим одобрением. Если запрос уже подготовлен, можно продолжить через отправку или восстановление. Сохраняются исходное содержимое, проверка идентичности и требование явного повтора после предыдущей попытки отправки.

## Что Gate Не Делает

- не исполняет, не устанавливает и не обновляет native agent/IDE hooks, MCP servers, plugins, package managers или discovery commands;
- не доверяет repo-supplied executable, even when inventory marks it benign;
- не скрывает отсутствие host hook и не делает advisory mode безопасным blocking mode;
- не считает `AGENTS.md`/`CLAUDE.md`/`SKILL.md` executable permission;
- не хранит owner approval локально и не использует `.ai-factory/state` как approval store;
- не доказывает, что approved executable безопасен сам по себе; он только связывает explicit external approval с точной configuration revision;
- не заменяет `/aif-security-checklist`, review, verification или host sandboxing.

## Troubleshooting

По умолчанию инспектор пишет предупреждения и ошибки в `stderr` (`LOG_LEVEL=warn`). Для подробной диагностики задайте `LOG_LEVEL=debug` на время запуска. Допустимы также `verbose`, `info`, `standard`, `warning`, `error` и `silent`. Незнакомое значение вызывает ошибку `invalid-log-level`.

Для диагностики отказа при доставке задайте `AIFHUB_HOST_DELIVERY_DEBUG=1` в окружении процесса доставки. В `stderr` появится запись `[FIX:sec-delivery-inspect]` с кодом ошибки, этапом проверки и признаками `inspect` и `persisted`. Переключатель независим от `LOG_LEVEL` и по умолчанию выключен. После диагностики удалите переменную из окружения.

Чтобы проверить допуск изолированных исполнителей, задайте `AIFHUB_ISOLATION_DEBUG=1` в окружении процесса, который запускает или возобновляет группу. После проверки всех рабочих деревьев в `stderr` появится запись `[FIX:326] isolation trust`. Поле `tasks` показывает общее число назначений, а `denied` — сколько проверок завершилось исключением. Нулевое значение `denied` само по себе не подтверждает строгий допуск. Вывод по умолчанию выключен и не зависит от `LOG_LEVEL`. После диагностики удалите переменную из окружения.

| Symptom | Meaning | Action |
|---|---|---|
| `workspace-trust-helper-unverified` | strict вызван без externally verified helper digest | host должен проверить installed helper вне workspace и передать точный digest |
| `workspace-trust-compromised` | helper или installed extension copy в проверяемой workspace не совпадает с trusted digest | остановить dispatch, проверить installation provenance и workspace diff |
| `workspace-trust-unapproved` | external approval отсутствует | владелец/host должен рассмотреть redacted inventory и явно выдать approval вне extension |
| `workspace-trust-scope-mismatch` | approval принадлежит другому workspace scope | выдать отдельный approval для текущего workspace |
| `workspace-trust-stale-config` | config set изменился после approval | повторно inspect, показать diff/drift владельцу и получить новый approval |
| `workspace-trust-enforcement-unavailable` | strict не имеет pre-bootstrap enforcement | не запускать strict-integrated path; использовать advisory report или host с доказанным hook/view |
| `unsupported-toml-array-table`, `duplicate_json_key`, `invalid_json` | closed parser не может safely represent source | не считать source clean; упростить config в supported v1 subset и повторно approve |

## См. Также

- [Persistent Workflow Mechanics](workflow-mechanics.md)
- [Isolated Execution](isolated-execution.md)
- [Host Delivery](host-delivery.md)
- [OpenSpec Artifact Validation](openspec-validation.md)
- [Safety Providers](safety-providers.md)
