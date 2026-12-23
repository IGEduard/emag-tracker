# Pornit de Task Scheduler la 15 minute dupa logare / deblocare.
# Ruleaza actualizarea cel mult o data pe zi si scrie ce a facut in logs\update.log.
$root = Split-Path $PSScriptRoot -Parent
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$stamp = Join-Path $logDir 'last-run.txt'
$log = Join-Path $logDir 'update.log'
$today = Get-Date -Format 'yyyy-MM-dd'

if ((Test-Path $stamp) -and ((Get-Content $stamp -TotalCount 1) -eq $today)) { exit 0 }   # azi a rulat deja
Set-Content -Path $stamp -Value $today -Encoding ascii

"==== $(Get-Date -Format 'yyyy-MM-dd HH:mm') pornit" | Out-File $log -Encoding utf8
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'update.ps1') *>> $log
"==== $(Get-Date -Format 'yyyy-MM-dd HH:mm') terminat (cod $LASTEXITCODE)" | Out-File $log -Append -Encoding utf8
