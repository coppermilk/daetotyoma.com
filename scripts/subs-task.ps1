# Субтитры новых роликов — автозапуск на компьютере Тёмы (планировщик Windows, раз в 30 минут).
# Делает то же, что `npm run subs -- --commit`: читает папки FilmCraft на NAS (FILMCRAFT_ROOT из .nas.env), пишет data/subtitles/,
# коммитит только эту папку. Пуш выключен: деплой идёт из main по явной команде Тёмы (добавить --push — после его решения).
# Лог — subs.log рядом (в .gitignore по *.log). Регистрация задачи — руками, команда в docs/SUBTITLES.md.
$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$log = Join-Path $repo 'subs.log'
"=== $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ===" | Out-File -FilePath $log -Append -Encoding utf8
& npm run subs -- --commit 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
exit $LASTEXITCODE
