# Smoke установки AIFHub для OpenCode

`--case install` воспроизводит штатную установку AIFHub 1.8.3 из ревизии
`4c1c4ec5ca73d8cfcdd5f6285eb50b0e89ca5541` через AI Factory 2.23.0.
Для OpenCode 1.19.6 и 2.4.5 smoke создаёт отдельные временные Git-проекты.
В каждом проверяет версию CLI, фактические каталоги профиля до и после
установки, отсутствие файлов авторизации, проектный `opencode.json` и
регистрацию расширения. Установленный `extension.json` побайтово сверяется
с манифестом из проверенного архива. [Исходный протокол #208](https://github.com/ichinya/aifhub-extension/issues/208#issuecomment-7460102243)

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
| `AIF_SMOKE_RESULTS` | Родительский каталог результатов вне checkout |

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
  `AIF_FACTORY_ROOT` и с копией перед её запуском. Внешние npm-зависимости
  из добавленного при установке `node_modules` находятся за пределами этого
  дайджеста. Они копируются в изолированное окружение с пакетом. Junctions,
  symlinks и другие reparse points внутри этой установки отклоняются.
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
