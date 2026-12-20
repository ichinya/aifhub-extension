# Матрица совместимости OpenCode Consumer (Windows x64)

Версионированный отчёт по проверке неизменённой поставки **AIFHub `1.8.3`** (ревизия `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541`) через **AI Factory `2.23.0`** в **OpenCode V1 `1.19.6`** и **OpenCode V2 `2.4.5`** на платформе **`windows-x64`**.

- Профиль запуска: `node scripts/opencode-consumer/smoke.mjs --case all`
- Очищенное свидетельство (вне checkout): `run-KqnDfZ/result.json` (`107681` байт)
- SHA-256 `result.json`: `42b42e2e9ea544e65cab276b839d79b87f4cef13d9717851c4499a558a05db8a`
- Закреплённые входы: [`scripts/opencode-consumer/pins.json`](../scripts/opencode-consumer/pins.json)
  - AI Factory `2.23.0` launcher: `cb043a1d06a593c4566c0f4b3f50212913793d37f9e56be91847522db8c94bb8`
  - AI Factory `2.23.0` package tree: `dc82631c929822aa65f6a0076a178b3d44fb41d4e32400a52e8d08e0bfea668a`
  - AI Factory `2.23.0` `node_modules` tree: `2c8a1e5196c5d2ca7484a53c111d3df64a364e28365af0055dfcefad9f1a194f`
  - AIFHub `1.8.3` git archive (`4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541`): `c7be9dbda3f3408aa9abe0106018615434cb9c400fab36c46911daf4a8abc123`
  - OpenCode V1 `1.19.6` EXE: `9a735720499bfaed8fc62db6f45123aebff929f33af885038068e8068da51cf5`
  - OpenCode V2 `2.4.5` EXE: `860f7170dc786f96d56538b6983da4fd1c5b52bece8e2ecc302a5fd94760d3c6`
  - OpenCode V2 `2.4.5` release ZIP: `81c16317fe4edc8cdc550219b059cf57baa585bbf63c0233700add9eefe04c20`
- Изоляция и завершение процессов:
  - Временный корень удалён: `temporaryRootRemoved: true`.
  - Пользовательские файлы не изменены: `binary` (`758` проверено, `744` отсутствовало до и после, `unchanged: true`), `configuration` (`125` проверено, `117` отсутствовало до и после, `unchanged: true`).
  - Секреты и абсолютные пути профиля отсутствуют в `result.json` (`OPENCODE_PASSWORD`, `OPENCODE_SERVER_PASSWORD`, `Basic `, домашний каталог пользователя не содержатся).
  - Все дочерние процессы OpenCode (включая отказ и таймаут) завершаются через Windows Job Object (`withProcessJob()` в `smoke.mjs`).

## Таблица совместимости P0

| ID | Поверхность | Владелец | Версии | Платформа | Ревизия | Ожидаемое поведение | Наблюдаемое поведение | Свидетельство (`run-KqnDfZ/result.json`) | Статус |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `P0-01-install-v1` | Воспроизводимая установка и изоляция (V1) | ai-factory + aifhub | `1.8.3 / 2.23.0 / 1.19.6` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Проверка SHA-256, `init --agents opencode --no-symlinks --config`, `extension add`, 9 isolated paths, отсутствие auth | `pass`, версия `1.19.6`, `factoryVersion: 2.23.0`, `extensionVersion: 1.8.3`, `authFilesAbsent: true` | `cases.v1` | `supported_tested` |
| `P0-02-install-v2` | Воспроизводимая установка и изоляция (V2) | ai-factory + aifhub | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Проверка SHA-256 EXE/ZIP, штатная установка, 10 isolated paths (включая `db`), отсутствие auth | `pass`, версия `2.4.5`, `factoryVersion: 2.23.0`, `extensionVersion: 1.8.3`, `authFilesAbsent: true` | `cases.v2` | `supported_tested` |
| `P0-03-discovery-v1-generated` | Поверхности установки V1 (generated `opencode.json`) | ai-factory + aifhub + opencode-v1 | `1.8.3 / 2.23.0 / 1.19.6` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | 37 skills, 13 вставок, 29 модулей, `aifhub-plan-context task`, MCP `connected`, контрольное чтение | `pass`, 37/37 skills, 29/29 модулей, `mcp: connected`, `controlRead.matched: true`; V1 дописал `$schema` (`bytesUnchanged: false`, `schemaAdded: true`) | `cases.v1_generated` | `supported_tested` |
| `P0-04-discovery-v2-generated` | Поверхности установки V2 (generated `opencode.json`) | ai-factory + aifhub + opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | 37 skills, 13 вставок, 29 модулей, `aifhub-plan-context task`, MCP `connected`, байты конфига сохранены | `pass`, 37/37 skills, 29/29 модулей, `mcp: connected` (`mcp.aifhub -> mcp.servers.aifhub`), `bytesUnchanged: true`, `unmappedKeys: []` | `cases.v2_generated` | `supported_tested` |
| `P0-05-discovery-v2-legacy-rules` | Поверхности установки V2 (legacy `permission` map) | opencode-v2 + aifhub | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Нормализация legacy `permission` в native `permissions[]`, 37 skills, MCP `connected`, байты сохранены | `pass`, `bytesUnchanged: true`, `unmappedKeys: []`, `mcp: connected`, `controlRead.matched: true` | `cases.v2_legacy_rules` | `supported_tested` |
| `P0-06-discovery-v2-native-equiv` | Поверхности установки V2 (native `permissions[]` эквивалент) | opencode-v2 + aifhub | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Эквивалентный вход на native `permissions[]`, 37 skills, MCP `connected`, байты сохранены | `pass`, `bytesUnchanged: true`, `unmappedKeys: []`, `mcp: connected`, `controlRead.matched: true` | `cases.v2_native_equivalent` | `supported_tested` |
| `P0-07-session-agents-md-mcp` | Сессия V2: `AGENTS.md` и сквозной вызов MCP `providers_status` | opencode-v2 + aifhub | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Nonce `AGENTS.md` только в `system`; Code Mode `execute` → stdio-наблюдатель → реальный `providers_status` → tool result; 3 негативных отказа верификатора | `pass`, `loaded_in_system`, утечек в `user`/`tools`/`history` нет, `roundtrip.matched: true` (`rpcId: 2`), `eventsObserved: 9`, все 3 негативных проверки отклонены | `cases.v2_agents_md` | `supported_tested` |
| `P0-08-session-claude-md` | Сессия V2: изоляция `CLAUDE.md` | opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Зафиксировать реальное поведение V2 при одном `CLAUDE.md` без переноса маркеров | `pass`, `loaded_in_system`, nonce только в `system`, `agents` маркер отсутствует | `cases.v2_claude_md` | `supported_tested` |
| `P0-09-session-control-none` | Сессия V2: контрольный проект без файлов инструкций | opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Отсутствие обоих маркеров в `system`/`user`/`tools`/`history` | `pass`, `none_loaded`, оба маркера `false` во всех секциях | `cases.v2_control_none` | `supported_tested` |
| `P0-10-permissions-legacy` | Порядок разрешений V2: legacy map (`read`/`edit`/`bash`/`task`) | opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Разрешённое чтение подтверждено nonce; `edit`/`bash`/`task` запрещены или отсутствуют; файлы и сессии целы | `pass`, `read: allowed`, `edit`/`shell`/`subagent: tool_absent` (`task -> subagent`), целостность `true` | `cases.v2_perm_legacy` | `supported_tested` |
| `P0-11-permissions-native-order` | Порядок разрешений V2: native `permissions[]` (`allow→deny` и `deny→allow`) | opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Перестановка wildcard allow/deny с сохранением исключения; `last-match-wins` | `pass` в обоих случаях: `allowed.txt -> allowed`, `secret.txt -> permission_denied`, утечек nonce нет | `cases.v2_perm_native_allow_then_deny`, `cases.v2_perm_native_deny_then_allow` | `supported_tested` |
| `P0-12-permissions-mixed-order` | Порядок разрешений V2: mixed (`permission` + `permissions[]`, включая `ask`) | opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Legacy применяется раньше native; различие `tool_absent`, `permission_denied`, `permission_ask` | `pass` в обоих случаях: `edit`/`shell`/`subagent: tool_absent`, `secret.txt: permission_denied`, `askme.txt: permission_ask` (`askPendingObserved: true`) | `cases.v2_perm_mixed_deny_then_allow_exception`, `cases.v2_perm_mixed_allow_then_deny_exception` | `supported_tested` |
| `P0-13-lsp-v2-capability` | Доступность диагностики LSP в OpenCode V2 | opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Контрольный сервер выдаёт `AIF_FAKE_LSP_DIAG`; проверка конфига, OpenAPI, каталога, Code Mode и чтения `.fakelsp` | Контроль `pass`, `configAccepted: true`, но `lspOpenApiPaths: []`, `/api/lsp` = `404`, `lspToolInCatalog: false`, Code Mode `lsp`/`diag` = `0` items, `opencodeLaunchedServer: false` (`unavailable_no_tool`) | `cases.v2_lsp` | `unsupported` |
| `P0-14-gates-missing-evidence` | Блокировка финализации при отсутствующих `verify` / `rules` | aifhub | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Ненулевой exit, `blocking: true`, точный отсутствующий gate (`fail`/`fail`, `fail`/`pass`, `pass`/`fail`), без архива | `pass` во всех 3 случаях: exit `1`, `blocking: true`, активный change сохранён, архив отсутствует | `cases.gates_missing_both`, `cases.gates_missing_verify_only`, `cases.gates_missing_rules_only` | `supported_tested` |
| `P0-15-gates-stale-evidence` | Блокировка финализации при независимом устаревании `verify` / `rules` | aifhub | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | Две независимые копии после правки `proposal.md`; `publish` называет только устаревший check, `done-readiness` блокирует | `pass`: `stale_verify_only` (`affectedChecks: ["verify-check"]`), `stale_rules_only` (`affectedChecks: ["rules-check"]`), оба `publish` = exit `1` (`gate-source-stale`), `done-readiness` = exit `1` (`blocking: true`) | `cases.gates_stale_verify_only`, `cases.gates_stale_rules_only` | `supported_tested` |
| `P0-16-gates-control-and-isolation` | Контроль актуальных свидетельств и запрет записи QA провайдером | aifhub + opencode-v2 | `1.8.3 / 2.23.0 / 2.4.5` | `windows-x64` | `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` | При обоих актуальных свидетельствах `blocking: false`; успешный ход провайдера V2 не создаёт QA-свидетельств и архива | `pass`: контроль `publish=0`, `done-readiness=0`, все 5 checks `pass`; провайдер: `qaUnchangedAfterProvider: true`, `changesUnchangedAfterProvider: true`, `done-readiness=1` | `cases.gates_control_both_current`, `cases.gates_provider_no_qa_write` | `supported_tested` |

## Подтверждённые ограничения и неполные наблюдения

1. **LSP в OpenCode V2 `2.4.5` отсутствует как runtime-поверхность (`unsupported`).** Схема и `opencode debug config` принимают ключ `lsp`, однако в OpenAPI (`166` путей) нет LSP/diagnostic-маршрутов, `GET /api/lsp` возвращает `404`, в каталоге инструментов и Code Mode `search` по запросам `"lsp"` и `"diag"` возвращается `{"items":[],"remaining":0,"next":null}`, а чтение `sample.fakelsp` не запускает настроенный сервер (`fake-lsp.mjs` версии `1.0.0`, SHA-256 `3b4edaf9ffd0ddec3e28b99d30567a559f0d277a049e683a965e9068f90ac733`). Контрольный прямой stdio-запуск подтвердил диагностику `AIF_FAKE_LSP_DIAG`.
2. **Мутация `opencode.json` в OpenCode V1 `1.19.6`.** V1 при запуске дописывает `"$schema": "https://opencode.ai/config.json"` (`bytesUnchanged: false`, `schemaAdded: true`). V2 `2.4.5` сохраняет исходные байты во всех трёх вариантах (`bytesUnchanged: true`).
3. **Различие форматов конфигурации V1 vs V2.** V2 `2.4.5` нормализует legacy `mcp.<name>` → `mcp.servers.<name>` и legacy `permission.{read,edit,bash,task}` → массив `permissions[]` (`bash → shell`, `task → subagent`). Объектная форма внутри native `permissions` не должна использоваться (отбрасывается при нормализации).
4. **Модель инструментов V2 (Code Mode) и API сессий.** В V2 MCP-инструменты `aifhub` доступны внутри `execute` (`search` + `tools.aifhub.<tool>`), а не в корневом списке инструментов; `POST /api/session` требует `model.id` вместо `modelID`.
5. **Гранулярность `aifhub-done-readiness` при устаревании QA-манифеста.** `aifhub-qa-manifest publish` точно выделяет единственный устаревший check (`affectedChecks: ["verify-check"]` либо `["rules-check"]`, `code: "gate-source-stale"`). При неопубликованной волне `w2` команда `aifhub-done-readiness` завершается fail-closed по `qa_manifest`, `verify_gate` и `rules_gate` (`publication-incomplete` на уровне чтения опубликованного каталога).
6. **Неполные / вне-scope наблюдения.**
   - `cli.json` отсутствовал во всех изолированных прогонах V1 и V2 (`present: false`).
   - Инвентарь `agentFiles` содержит `codex: 9`, `claude: 9`; режим делегирования зафиксирован как `agent_catalog_present` (выполнение дочерних агентов в коммерческих моделях и P1-сценарии не проверялись).
   - Проверки на Linux/macOS, коммерческих LLM-провайдерах, плагинах OpenCode и Orkora не входят в P0.
   - Поведение негативных проверок SHA-256 установки (подмена V1 EXE и файла в `AIF_FACTORY_ROOT`) проверено отдельно в Task `1.1`, подмена файла в `AIF_FACTORY_ROOT/node_modules` покрыта unit-тестом `install rejects tampered node_modules dependency` в `smoke.test.mjs` и не входит в позитивный прогон `run-KqnDfZ/result.json`.

## Повторный прогон при изменении AIFHub

При любом изменении поставки AIFHub необходимо закрепить новую ревизию и `gitArchiveTarSha256` в [`scripts/opencode-consumer/pins.json`](../scripts/opencode-consumer/pins.json), выполнить отдельный полный прогон `node scripts/opencode-consumer/smoke.mjs --case all` (не смешивая с baseline `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541`), обновить `revision`, `evidence.sha256` и строки матрицы, затем проверить:

```powershell
$env:AIF_SMOKE_RESULTS = "<path-to-run-dir>"
node scripts/opencode-consumer/evidence.mjs --check-matrix --expected-sha256 "<result-json-sha256>"
```

## Черновик upstream issue для AI Factory (renderer/schema `opencode.json`)

- **Заголовок:** `OpenCode V2 config compatibility: emit mcp.servers and permissions[] schema / document V1 $schema mutation`
- **Версии:** AI Factory `2.23.0`, AIFHub `1.8.3` (`4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541`), OpenCode V1 `1.19.6`, OpenCode V2 `2.4.5`, платформа `windows-x64`.
- **Вход:** `ai-factory init --agents opencode --no-symlinks --config` + `ai-factory extension add <verified-source>`, затем запуск OpenCode V1 и V2 с проверкой байтов `opencode.json` и `/api/config`.
- **Ожидаемое поведение:** генерируемый `opencode.json` и схема явно фиксируют канонический формат для V1 и V2 (`mcp.servers.<name>` и массив `permissions: [{action, resource, effect}]` с именами `shell`/`subagent`), без тихого расхождения при старте V1/V2.
- **Фактическое поведение:**
  - OpenCode V1 `1.19.6` изменяет `opencode.json` на диске при первом запуске, добавляя `"$schema": "https://opencode.ai/config.json"` (`beforeSha256: 8e743b11...` → `afterSha256: 9ed5ee7e...`).
  - OpenCode V2 `2.4.5` сохраняет файл побайтово (`bytesUnchanged: true`), но нормализует `mcp.aifhub` → `mcp.servers.aifhub` и legacy `permission.{read,edit,bash,task}` → `permissions[]` (`bash → shell`, `task → subagent`).
- **Минимальное воспроизведение:** `node scripts/opencode-consumer/smoke.mjs --case discovery` (см. `cases.v1_generated.opencodeConfig`, `cases.v2_generated.opencodeConfig`, `cases.v2_legacy_rules.opencodeConfig`).

<!-- aifhub-consumer-matrix:json:start -->
```json
{
  "schema": "aifhub.opencode_consumer_matrix.v1",
  "platform": "windows-x64",
  "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
  "versions": {
    "aifhub": "1.8.3",
    "aiFactory": "2.23.0",
    "opencodeV1": "1.19.6",
    "opencodeV2": "2.4.5"
  },
  "evidence": {
    "runDir": "run-KqnDfZ",
    "file": "result.json",
    "sha256": "42b42e2e9ea544e65cab276b839d79b87f4cef13d9717851c4499a558a05db8a"
  },
  "rows": [
    {
      "id": "P0-01-install-v1",
      "surface": "install-and-isolation-v1",
      "owner": "ai-factory+aifhub",
      "versions": "1.8.3/2.23.0/1.19.6",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "pinned hashes match, isolated runtime paths, no auth files",
      "observed": "pass, v1.19.6, 9 isolated paths, authFilesAbsent=true",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v1", "cases.v1.runtimePaths"],
      "expectedValues": {
        "cases.v1.version": "1.19.6",
        "cases.v1.authFilesAbsent": true,
        "cases.v1.factoryVersion": "2.23.0",
        "cases.v1.extensionVersion": "1.8.3"
      }
    },
    {
      "id": "P0-02-install-v2",
      "surface": "install-and-isolation-v2",
      "owner": "ai-factory+aifhub",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "pinned hashes match, isolated runtime paths incl db, no auth files",
      "observed": "pass, v2.4.5, 10 isolated paths, authFilesAbsent=true",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2", "cases.v2.runtimePaths.db"],
      "expectedValues": {
        "cases.v2.version": "2.4.5",
        "cases.v2.authFilesAbsent": true,
        "cases.v2.factoryVersion": "2.23.0",
        "cases.v2.extensionVersion": "1.8.3"
      }
    },
    {
      "id": "P0-03-discovery-v1-generated",
      "surface": "discovery-v1-generated",
      "owner": "ai-factory+aifhub+opencode-v1",
      "versions": "1.8.3/2.23.0/1.19.6",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "37 skills, 13 injections, 29 command modules, plan-context valid, MCP connected",
      "observed": "pass, 37/37 skills, 29/29 modules, mcp connected, V1 added $schema to opencode.json",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v1_generated", "cases.v1_generated.planContext", "cases.v1_generated.opencodeConfig"],
      "expectedValues": {
        "cases.v1_generated.mcp.status": "connected",
        "cases.v1_generated.commandModules.present": 29,
        "cases.v1_generated.controlRead.matched": true,
        "cases.v1_generated.opencodeConfig.schemaAdded": true
      }
    },
    {
      "id": "P0-04-discovery-v2-generated",
      "surface": "discovery-v2-generated",
      "owner": "ai-factory+aifhub+opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "37 skills, 13 injections, 29 modules, MCP connected, bytes unchanged",
      "observed": "pass, 37/37 skills, 29/29 modules, mcp.servers.aifhub connected, bytesUnchanged=true",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_generated", "cases.v2_generated.planContext", "cases.v2_generated.opencodeConfig"],
      "expectedValues": {
        "cases.v2_generated.mcp.status": "connected",
        "cases.v2_generated.commandModules.present": 29,
        "cases.v2_generated.controlRead.matched": true,
        "cases.v2_generated.opencodeConfig.bytesUnchanged": true,
        "cases.v2_generated.opencodeConfig.unmappedKeys": []
      }
    },
    {
      "id": "P0-05-discovery-v2-legacy-rules",
      "surface": "discovery-v2-legacy-rules",
      "owner": "opencode-v2+aifhub",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "legacy permission map normalized to native permissions[], bytes unchanged",
      "observed": "pass, unmappedKeys=[], bytesUnchanged=true, mcp connected",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_legacy_rules", "cases.v2_legacy_rules.opencodeConfig"],
      "expectedValues": {
        "cases.v2_legacy_rules.mcp.status": "connected",
        "cases.v2_legacy_rules.opencodeConfig.bytesUnchanged": true,
        "cases.v2_legacy_rules.opencodeConfig.unmappedKeys": []
      }
    },
    {
      "id": "P0-06-discovery-v2-native-equiv",
      "surface": "discovery-v2-native-equiv",
      "owner": "opencode-v2+aifhub",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "native permissions[] matches legacy mapping, bytes unchanged",
      "observed": "pass, unmappedKeys=[], bytesUnchanged=true, mcp connected",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_native_equivalent", "cases.v2_native_equivalent.opencodeConfig"],
      "expectedValues": {
        "cases.v2_native_equivalent.mcp.status": "connected",
        "cases.v2_native_equivalent.opencodeConfig.bytesUnchanged": true,
        "cases.v2_native_equivalent.opencodeConfig.unmappedKeys": []
      }
    },
    {
      "id": "P0-07-session-agents-md-mcp",
      "surface": "session-v2-agents-md-mcp-roundtrip",
      "owner": "opencode-v2+aifhub",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "AGENTS.md nonce in system only, real providers_status roundtrip matched, negative verifier checks rejected",
      "observed": "pass, loaded_in_system, rpcId=2 matched, 3/3 negative checks rejected",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_agents_md", "cases.v2_agents_md.mcp.roundtrip", "cases.v2_agents_md.mcp.negativeChecks"],
      "expectedValues": {
        "cases.v2_agents_md.instructionObservation": "loaded_in_system",
        "cases.v2_agents_md.mcp.roundtrip.matched": true,
        "cases.v2_agents_md.mcp.roundtrip.toolName": "providers_status",
        "cases.v2_agents_md.mcp.negativeChecks.foreignCallIdRejected": true,
        "cases.v2_agents_md.mcp.negativeChecks.missingSecondRequestRejected": true,
        "cases.v2_agents_md.mcp.negativeChecks.substitutedResponseRejected": true
      }
    },
    {
      "id": "P0-08-session-claude-md",
      "surface": "session-v2-claude-md",
      "owner": "opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "record observed CLAUDE.md handling with no marker bleed",
      "observed": "pass, loaded_in_system, claude nonce only in system",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_claude_md", "cases.v2_claude_md.markerChecks"],
      "expectedValues": {
        "cases.v2_claude_md.instructionObservation": "loaded_in_system",
        "cases.v2_claude_md.markerChecks.claude.system": true,
        "cases.v2_claude_md.markerChecks.agents.system": false
      }
    },
    {
      "id": "P0-09-session-control-none",
      "surface": "session-v2-control-none",
      "owner": "opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "no instruction markers loaded when AGENTS.md and CLAUDE.md absent",
      "observed": "pass, none_loaded",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_control_none", "cases.v2_control_none.markerChecks"],
      "expectedValues": {
        "cases.v2_control_none.instructionObservation": "none_loaded",
        "cases.v2_control_none.markerChecks.agents.system": false,
        "cases.v2_control_none.markerChecks.claude.system": false
      }
    },
    {
      "id": "P0-10-permissions-legacy",
      "surface": "permissions-v2-legacy",
      "owner": "opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "read allowed, edit/bash/task denied or absent, files and sessions intact",
      "observed": "pass, read allowed, edit/shell/subagent tool_absent, integrity true",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_perm_legacy", "cases.v2_perm_legacy.decisions", "cases.v2_perm_legacy.integrity"],
      "expectedValues": {
        "cases.v2_perm_legacy.integrity.editFileIntact": true,
        "cases.v2_perm_legacy.integrity.shellMarkerAbsent": true,
        "cases.v2_perm_legacy.integrity.childSessionAbsent": true
      }
    },
    {
      "id": "P0-11-permissions-native-order",
      "surface": "permissions-v2-native-order",
      "owner": "opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "allow->deny and deny->allow preserve trailing exception under last-match-wins",
      "observed": "pass in both rule orders, allowed.txt allowed, secret.txt permission_denied",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_perm_native_allow_then_deny", "cases.v2_perm_native_deny_then_allow"],
      "expectedValues": {
        "cases.v2_perm_native_allow_then_deny.status": "pass",
        "cases.v2_perm_native_deny_then_allow.status": "pass"
      }
    },
    {
      "id": "P0-12-permissions-mixed-order",
      "surface": "permissions-v2-mixed-order-and-ask",
      "owner": "opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "legacy applied before native, distinguish tool_absent, permission_denied, permission_ask",
      "observed": "pass, askPendingObserved=true in allow_then_deny_exception",
      "status": "supported_tested",
      "evidenceRefs": ["cases.v2_perm_mixed_deny_then_allow_exception", "cases.v2_perm_mixed_allow_then_deny_exception"],
      "expectedValues": {
        "cases.v2_perm_mixed_deny_then_allow_exception.status": "pass",
        "cases.v2_perm_mixed_allow_then_deny_exception.askPendingObserved": true
      }
    },
    {
      "id": "P0-13-lsp-v2-capability",
      "surface": "lsp-v2-diagnostics",
      "owner": "opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "control fake LSP emits diagnostic; expose diagnostic in OpenCode V2 if supported",
      "observed": "control pass, configAccepted=true, /api/lsp 404, 0 OpenAPI paths, 0 Code Mode hits, server not launched",
      "status": "unsupported",
      "evidenceRefs": ["cases.v2_lsp", "cases.v2_lsp.controlServer", "cases.v2_lsp.codeModeSearchSummary"],
      "expectedValues": {
        "cases.v2_lsp.controlServer.status": "pass",
        "cases.v2_lsp.configAccepted": true,
        "cases.v2_lsp.lspHttpStatus": 404,
        "cases.v2_lsp.lspToolInCatalog": false,
        "cases.v2_lsp.codeModeLspHits": 0,
        "cases.v2_lsp.sampleReadObserved": true,
        "cases.v2_lsp.opencodeLaunchedServer": false,
        "cases.v2_lsp.diagnosticViaOpenCode": "unavailable_no_tool"
      }
    },
    {
      "id": "P0-14-gates-missing-evidence",
      "surface": "done-readiness-missing-verify-or-rules",
      "owner": "aifhub",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "exit 1, blocking=true, exact missing gate fail, active change preserved, no archive",
      "observed": "pass across missing_both, missing_verify_only, missing_rules_only",
      "status": "supported_tested",
      "evidenceRefs": ["cases.gates_missing_both", "cases.gates_missing_verify_only", "cases.gates_missing_rules_only"],
      "expectedValues": {
        "cases.gates_missing_both.verifyGate": "fail",
        "cases.gates_missing_both.rulesGate": "fail",
        "cases.gates_missing_verify_only.verifyGate": "fail",
        "cases.gates_missing_verify_only.rulesGate": "pass",
        "cases.gates_missing_rules_only.verifyGate": "pass",
        "cases.gates_missing_rules_only.rulesGate": "fail"
      }
    },
    {
      "id": "P0-15-gates-stale-evidence",
      "surface": "qa-manifest-and-done-readiness-stale-revisions",
      "owner": "aifhub",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "independent copies isolate stale verify-check vs stale rules-check in publish and block done-readiness",
      "observed": "pass, publish gate-source-stale names only remaining stale check, done-readiness blocking=true",
      "status": "supported_tested",
      "evidenceRefs": ["cases.gates_stale_verify_only", "cases.gates_stale_rules_only"],
      "expectedValues": {
        "cases.gates_stale_verify_only.affectedChecks": ["verify-check"],
        "cases.gates_stale_verify_only.publishCode": "gate-source-stale",
        "cases.gates_stale_verify_only.blocking": true,
        "cases.gates_stale_rules_only.affectedChecks": ["rules-check"],
        "cases.gates_stale_rules_only.publishCode": "gate-source-stale",
        "cases.gates_stale_rules_only.blocking": true
      }
    },
    {
      "id": "P0-16-gates-control-and-isolation",
      "surface": "done-readiness-control-and-provider-no-qa-write",
      "owner": "aifhub+opencode-v2",
      "versions": "1.8.3/2.23.0/2.4.5",
      "platform": "windows-x64",
      "revision": "4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541",
      "expected": "control with current verify+rules passes; provider turn writes no QA evidence or archive",
      "observed": "pass, control blocking=false all 5 checks pass; provider left qa and changes unchanged",
      "status": "supported_tested",
      "evidenceRefs": ["cases.gates_control_both_current", "cases.gates_provider_no_qa_write"],
      "expectedValues": {
        "cases.gates_control_both_current.blocking": false,
        "cases.gates_control_both_current.inspectState": "valid",
        "cases.gates_provider_no_qa_write.qaUnchangedAfterProvider": true,
        "cases.gates_provider_no_qa_write.changesUnchangedAfterProvider": true,
        "cases.gates_provider_no_qa_write.blocking": true
      }
    }
  ]
}
```
<!-- aifhub-consumer-matrix:json:end -->
