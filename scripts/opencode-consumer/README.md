# Consumer-smoke стенд AIFHub для OpenCode

`scripts/opencode-consumer/smoke.py` воспроизводит штатную установку и проверяет
поверхности AIFHub `1.8.3` из ревизии `4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541`
через AI Factory `2.23.0` в OpenCode `1.19.6` (V1) и `2.4.5` (V2) на Windows x64.
Для каждой версии и сценария создаются отдельные временные Git-проекты.
Проверяются версии CLI, фактические каталоги профиля до и после установки,
отсутствие файлов авторизации, проектный `opencode.json`, регистрация расширения
и побайтовая сверка `extension.json` с архивом из проверенной ревизии.
[Исходный протокол #208](https://github.com/ichinya/aifhub-extension/issues/208#issuecomment-7460102243)

## Входы

Нужны Windows x64, Python 3.10+ x64, Node.js и Git. Из каждого релиза
OpenCode нужен EXE из `opencode-windows-x64.zip`. Для V2 сохраните также
исходный ZIP для проверки SHA-256. [OpenCode 1.19.6](https://github.com/anomalyco/opencode/releases/tag/v1.19.6), [OpenCode 2.4.5](https://github.com/anomalyco/opencode/releases/tag/v2.4.5)

| Переменная | Значение |
|---|---|
| `OPENCODE_V1_EXE` | Извлечённый `opencode.exe` версии 1.19.6 |
| `OPENCODE_V2_EXE` | Извлечённый `opencode.exe` версии 2.4.5 |
| `OPENCODE_V2_ZIP` | Исходный release ZIP версии 2.4.5. По умолчанию используется `opencode-windows-x64.zip` рядом с V2 EXE |
| `AIF_FACTORY_ROOT` | Корень установленного npm-пакета `ai-factory@2.23.0` с `package.json`, `bin/ai-factory.js` и его npm-зависимостями во вложенном `node_modules` |
| `AIF_SMOKE_RESULTS` | Для `smoke.py`: родительский каталог результатов вне checkout. Для `evidence.py --check-matrix`: каталог конкретного запуска `run-*` с файлом `result.json` |
| `AIF_SMOKE_RESULT_SHA256` | Опционально для `evidence.py --check-matrix` (значение по умолчанию для `--expected-sha256`): ожидаемый SHA-256 файла `result.json`, переданный Verify |
| `LOG_LEVEL` | Опционально для `smoke.py`: уровень логирования (`DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`; по умолчанию `INFO`) |

Внутри изолированных прогонов стенд сам выставляет эфемерные переменные
`OPENCODE_SERVER_PASSWORD`, `OPENCODE_PASSWORD` (пароль loopback-сервера V2,
никогда не записывается в отчёт) и `AIF_FAKE_LSP_MARKER` (служебный маркер
запуска `fake-lsp.mjs`). При снятии отпечатков пользовательского состояния
`smoke.py` также только читает (без изменения) существующие переопределения
хоста `OPENCODE_TEST_HOME`, `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG`,
`OPENCODE_TUI_CONFIG` и `OPENCODE_DB`.

Запускайте из корня репозитория. Убедитесь, что `python --version` находит
Python в текущем PowerShell. Если Python уже установлен, добавьте каталог
с `python.exe` в `$env:Path` текущего процесса. Пример для PowerShell.
Если нужна отдельная установка AI Factory для smoke, задайте временный npm
prefix под каталогом входных файлов.

```powershell
npm.cmd install --global --prefix C:\smoke-inputs\npm --cache C:\smoke-inputs\npm-cache --ignore-scripts --no-audit --no-fund ai-factory@2.23.0
$env:OPENCODE_V1_EXE = 'C:\smoke-inputs\1.19.6\opencode.exe'
$env:OPENCODE_V2_EXE = 'C:\smoke-inputs\2.4.5\opencode.exe'
$env:OPENCODE_V2_ZIP = 'C:\smoke-inputs\2.4.5\opencode-windows-x64.zip'
$env:AIF_FACTORY_ROOT = 'C:\smoke-inputs\npm\node_modules\ai-factory'
$env:AIF_SMOKE_RESULTS = 'C:\smoke-results\opencode-consumer'
python scripts/opencode-consumer/smoke.py --case install
```

### Режимы CLI и проверка матрицы

- `smoke.py --case <list|all>` принимает `all` либо список шагов через запятую
  из `install`, `discovery`, `session`, `permissions`, `lsp`, `gates`:
  - `install` — штатная установка V1/V2, проверка pins, путей и отсутствия auth.
  - `discovery` — 4 проекта (`v1_generated`, `v2_generated`, `v2_legacy_rules`,
    `v2_native_equivalent`), 37 skills, 13 вставок, 29 модулей,
    `aifhub-plan-context task`, MCP `connected` и сохранность байтов конфига.
  - `session` — 3 проекта V2 (`AGENTS.md`, `CLAUDE.md`, контроль), проверка
    происхождения инструкций, сквозного вызова MCP `providers_status` через
    stdio-наблюдатель и 3 негативных проверок верификатора.
  - `permissions` — 5 сценариев V2 (`legacy`, два порядка `native`, два
    сценария `mixed`, включая `ask` и проверку целостности файлов/сессий).
  - `lsp` — контрольный запуск детерминированного `fake-lsp.mjs` (`1.0.0`) и
    проверка LSP-поверхности OpenCode V2 (API, каталог, Code Mode `search`,
    чтение `sample.fakelsp`).
  - `gates` — 7 проверок `aifhub-qa-manifest` / `aifhub-done-readiness` на
    копиях `test/fixtures/openspec-valid-change/`, включая изоляцию провайдера V2.
  - `all` — полный последовательный прогон всех 6 шагов в один `run-*/result.json`
    (`case: "all"`, `completedSteps`).
- Проверка матрицы совместимости по одному полному запуску (`AIF_SMOKE_RESULTS`
  указывает на сам каталог `run-*`):

```powershell
$env:AIF_SMOKE_RESULTS = 'C:\smoke-results\opencode-consumer\run-<id>'
$env:AIF_SMOKE_RESULT_SHA256 = '<sha256-of-result-json>'
python -B scripts/opencode-consumer/evidence.py --check-matrix
```

  Опции `evidence.py`: `--check-matrix` (обязателен), `--matrix <path>`
  (по умолчанию `docs/opencode-consumer-compatibility.md`), `--pins <path>`
  (по умолчанию `scripts/opencode-consumer/pins.json`), `--expected-sha256 <hex>`
  (переопределяет `AIF_SMOKE_RESULT_SHA256`).
- Автономные unit-тесты (без бинарников OpenCode, покрывают `smoke.py` и
  `evidence.py`):

```powershell
python -B -m unittest discover -s scripts/opencode-consumer -p "test_*.py" -v
```

Для подробных сообщений о шагах задайте `LOG_LEVEL=DEBUG`. Каждый запуск
создаёт `run-*/result.json` с отдельными результатами V1 и V2. Пропущенный
вход, расхождение SHA-256 или версии, ошибка команды либо изменение
отслеживаемого файла дают ненулевой exit code. Для проверки отказа
передайте в `OPENCODE_V1_EXE` отдельную копию EXE с изменённым байтом.
В результате ожидаются `phase: validate_inputs`, ошибка SHA-256 и пустой
`cases`. Аналогичный результат ожидается, если изменить файл опубликованного
пакета AI Factory в отдельной копии `AIF_FACTORY_ROOT`, оставив launcher
побайтово идентичным.

## Происхождение pins

- SHA-256 EXE, ZIP V2 и launcher AI Factory взяты из протокола #208.
- `npmTarballSha256` фиксирует опубликованный tarball AI Factory. Дайджест
  `packageTreeSha256` получен из всех файлов этого tarball. Снимите префикс
  `package/`, отсортируйте относительные пути и для каждого файла добавьте
  строку `<sha256><два пробела><путь с / и без префикса><LF>`. SHA-256
  полученного UTF-8 списка сверяется с полной поставкой в
  `AIF_FACTORY_ROOT` и с копией перед её запуском. Установленные npm-зависимости
  в `AIF_FACTORY_ROOT/node_modules` закрепляются отдельным дайджестом
  `nodeModulesTreeSha256` (в том же формате `<sha256><два пробела><путь><LF>`
  относительно `node_modules/`), который сверяется до и после копирования во
  временное окружение. При обновлении транзитивных npm-зависимостей стенд
  завершается отказом до запуска CLI; требуется явный пересмотр и обновление
  `nodeModulesTreeSha256`. Junctions, symlinks и другие reparse points внутри
  пакета и `node_modules` отклоняются.
  [Опубликованный tarball AI Factory 2.23.0](https://registry.npmjs.org/ai-factory/-/ai-factory-2.23.0.tgz)
- SHA-256 архива AIFHub покрывает несжатый результат `git archive` для
  точной ревизии. Команда для независимой сверки указана ниже. Для
  установки используется распакованный проверенный архив.

```powershell
git -c core.attributesFile=NUL -c core.autocrlf=false -c tar.umask=0002 archive --format=tar -o C:/smoke-inputs/aifhub.tar 4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541
Get-FileHash C:/smoke-inputs/aifhub.tar -Algorithm SHA256
```

## Изоляция

Smoke использует отдельные HOME, USERPROFILE, APPDATA, LOCALAPPDATA, XDG,
PATH и рабочие каталоги для каждой версии. На PATH первым стоит каталог
со сверенным `opencode.exe` текущего сценария. Перед установкой проверяется
вызов `ai-factory.cmd` из временного PATH. `opencode debug paths`
подтверждает каталоги до и после установки, а для V2 также путь к базе
данных. Дочерние процессы получают
переменные из allowlist и настройки временного профиля. Автообновление,
установка дополнительных компонентов и sharing выключены. Проектный
`opencode.json` создаёт AI Factory. Режим установки выполняет только
локальные команды, поэтому сессии, провайдеры и серверы ему не нужны.
Дочерние процессы помещаются в Windows Job Object и завершаются при
выходе команды, ошибке или таймауте. Вывод команды читается из временного
файла после завершения дерева процессов, поэтому дочерний процесс,
удерживающий stdout, не вызывает ложный таймаут. Временный корень удаляется. В
`result.json` результаты проверки пользовательских файлов представлены
статусами и счётчиками. Smoke проверяет CLI на PATH, desktop CLI и бинарники
в каталогах данных и кэша, а также `cli.json`, конфигурацию провайдеров и MCP,
файлы авторизации и базу OpenCode. Отпечатки вычисляются в памяти и
сравниваются в том числе для изначально отсутствовавших файлов.
