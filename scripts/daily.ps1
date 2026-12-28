# Pornit de Task Scheduler la 15 minute dupa logare / deblocare.
# Ruleaza actualizarea cel mult o data reusita pe zi si scrie ce a facut in logs\update.log.
#
# logs\last-run.txt are o singura linie: "<zi> <stare> ...", de exemplu
#   2026-12-28 reusit cod=0 09:58          (scrisa de update.ps1; la fel pentru partial si blocat)
#   2026-12-28 pornit incercari=2 10:31    (scrisa aici inainte de rulare; ramane asa daca rularea e intrerupta,
#                                           deci si o rulare oprita la jumatate se pune la numar)
#   2026-12-28 pornit incercari=2 10:31 doar-urcare   (la fel, pentru o incercare care doar urca pe GitHub)
#   2026-12-28 esuat incercari=2 cod=11 10:40
#   2026-12-28 nepublicat incercari=1 cod=12 10:05   (citit, dar neurcat: urmatoarele incercari de azi doar urca,
#                                                     nu mai citesc eMAG, orice s-ar intampla cu ele)
# Formatul vechi (doar ziua) inseamna "facut in ziua aceea".
# reusit / partial / blocat = gata pe azi. Orice altceva se reincearca la urmatoarea pornire, de cel mult 3 ori pe zi.
$root = Split-Path $PSScriptRoot -Parent
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$stamp = Join-Path $logDir 'last-run.txt'
$log = Join-Path $logDir 'update.log'
$update = Join-Path $PSScriptRoot 'update.ps1'
$maxTries = 3
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$utf8 = New-Object System.Text.UTF8Encoding $true   # cu BOM la inceputul fisierului, ca orice editor sa-l recunoasca

# Ora Romaniei (Europe/Bucharest), ca ziua sa fie aceeasi cu cea din scraper si din pagina.
function Get-RoNow {
    try { return [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'GTB Standard Time') }
    catch { return Get-Date }
}

# Starea de azi din stampila: @{ State = ''|reusit|partial|blocat|pornit|esuat|nepublicat; Tries = n;
#   NoScrape = preturile de azi sunt deja citite (sau eMAG a blocat): mai e de facut doar urcarea; Line = linia intreaga }
function Read-Stamp([string]$day) {
    $r = @{ State = ''; Tries = 0; NoScrape = $false; Line = '' }
    if (-not (Test-Path $stamp)) { return $r }
    $line = ('' + (Get-Content $stamp -TotalCount 1)).Trim()
    $r.Line = $line
    $parts = @($line -split '\s+')
    if ($parts[0] -ne $day) { return $r }
    if ($parts.Count -ge 2) { $r.State = $parts[1] } else { $r.State = 'reusit' }   # formatul vechi: doar ziua
    if ($line -match 'incercari=(\d+)') { $r.Tries = [int]$Matches[1] }
    $r.NoScrape = ($r.State -eq 'nepublicat' -or ($r.State -eq 'pornit' -and $line -match 'doar-urcare'))
    return $r
}

function Get-CodeText([int]$c) {
    switch ($c) {
        0 { return 'reusit' }
        1 { return 'partial: unele cautari au esuat, restul e salvat' }
        2 { return 'blocat de eMAG: nu mai incerc azi' }
        10 { return 'o alta actualizare rula deja: nu am facut nimic' }
        11 { return 'eroare git la pull/rebase: nu s-a citit nimic' }
        12 { return 'eroare git la commit/push: datele citite au ramas pe acest PC' }
        13 { return 'fisier de date invalid: nu s-a salvat nimic in git' }
        14 { return 'scraperul nu a pornit, s-a oprit neasteptat sau nu a citit nimic' }
        default { return 'eroare neasteptata' }
    }
}

function Add-Log([string]$text) {
    [System.IO.File]::AppendAllText($log, $text + "`r`n", $utf8)
}

# Pastreaza in log ultimele $keepRuns rulari si cel mult $maxBytes. Un log vechi, cu UTF-16 amestecat, e pus deoparte.
function Limit-Log([int]$keepRuns, [int]$maxBytes) {
    if (-not (Test-Path $log)) { return }
    $bytes = [System.IO.File]::ReadAllBytes($log)
    if ([Array]::IndexOf($bytes, [byte]0) -ge 0) {
        Move-Item -Force $log (Join-Path $logDir 'update-old.log')
        return
    }
    $text = [System.Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xFEFF)
    $before = $text.Length
    $starts = @([regex]::Matches($text, '(?m)^==== \d{4}-\d\d-\d\d \d\d:\d\d pornit') | ForEach-Object { $_.Index })
    $first = 0
    if ($starts.Count -gt $keepRuns) { $first = $starts.Count - $keepRuns }
    while ($first -lt ($starts.Count - 1) -and ($text.Length - $starts[$first]) -gt $maxBytes) { $first++ }
    if ($starts.Count -gt 0 -and $starts[$first] -gt 0) { $text = $text.Substring($starts[$first]) }
    if ($text.Length -gt $maxBytes) { $text = "[... inceputul a fost taiat ...]`r`n" + $text.Substring($text.Length - $maxBytes) }
    if ($text.Length -ne $before -or $bytes.Length -lt 3 -or $bytes[0] -ne 0xEF) {
        [System.IO.File]::WriteAllText($log, $text, $utf8)
    }
}

$today = (Get-RoNow).ToString('yyyy-MM-dd', $inv)
$retry = 'esuat', 'nepublicat', 'pornit'   # starile care se reincearca ("pornit" = rularea a fost intrerupta)
$was = Read-Stamp $today
if ($was.State -ne '' -and $was.State -notin $retry) { exit 0 }   # azi e gata (reusit / partial / blocat)
if ($was.Tries -ge $maxTries) { exit 0 }                          # destule incercari pe azi
$attempt = $was.Tries + 1

$env:GIT_TERMINAL_PROMPT = '0'       # fereastra e ascunsa: git nu are pe cine intreba de parola
$env:PYTHONIOENCODING = 'utf-8'      # textul scraperului ajunge in log ca UTF-8
$extra = ''
$note = ''
$mark = ''
if ($was.NoScrape) { $extra = ' -NoScrape'; $note = ', doar urcare pe GitHub'; $mark = ' doar-urcare' }   # preturile sunt deja citite azi

# Notam incercarea inainte de a porni: daca rularea e oprita la jumatate (PC inchis, limita de timp), tot se numara.
$mine = '{0} pornit incercari={1} {2}{3}' -f $today, $attempt, (Get-RoNow).ToString('HH:mm', $inv), $mark
Set-Content -Path $stamp -Value $mine -Encoding ascii

Limit-Log 9 300000
Add-Log ("==== {0} pornit (incercarea {1} din {2}{3})" -f (Get-RoNow).ToString('yyyy-MM-dd HH:mm', $inv), $attempt, $maxTries, $note)
# Redirectarea o face cmd, octet cu octet: asa logul ramane UTF-8 (PowerShell 5.1 l-ar scrie ca UTF-16).
cmd /s /c "powershell -NoProfile -ExecutionPolicy Bypass -File `"$update`"$extra < NUL >> `"$log`" 2>&1"
$code = $LASTEXITCODE

# update.ps1 scrie singur stampila cand a reusit; aici notam doar incercarile esuate.
$now = Read-Stamp $today
$done = ($now.State -ne '' -and $now.State -notin $retry)
if ($done) {
    $text = Get-CodeText $code
} elseif ($code -eq 10) {
    $text = Get-CodeText 10          # nu se pune la numar: a lucrat altcineva
    if ($now.Line -eq $mine) {       # punem la loc stampila dinainte, daca cealalta rulare nu a scris-o intre timp pe a ei
        if ($was.Line) { Set-Content -Path $stamp -Value $was.Line -Encoding ascii }
        else { Remove-Item -Force $stamp }
    }
} else {
    # "nepublicat" ramane lipit pe toata ziua: odata ce preturile au fost citite (sau eMAG a blocat),
    # o incercare esuata din alt motiv (de exemplu pull) nu are voie sa duca la o noua citire.
    $state = 'esuat'
    if ($code -eq 12 -or $was.NoScrape -or $now.State -eq 'nepublicat') { $state = 'nepublicat' }
    $line = '{0} {1} incercari={2} cod={3} {4}' -f $today, $state, $attempt, $code, (Get-RoNow).ToString('HH:mm', $inv)
    Set-Content -Path $stamp -Value $line -Encoding ascii
    if ($code -in 0, 1, 2) { $text = 'update.ps1 s-a oprit fara sa termine' } else { $text = Get-CodeText $code }
    if ($attempt -lt $maxTries) { $text += '; reincerc la urmatoarea pornire' } else { $text += '; a fost ultima incercare de azi' }
}
Add-Log ("==== {0} terminat: cod {1} - {2}" -f (Get-RoNow).ToString('yyyy-MM-dd HH:mm', $inv), $code, $text)
exit $code
