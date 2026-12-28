# Citeste preturile de pe acest PC si urca istoricul pe GitHub.
# eMAG refuza cererile venite de pe serverele GitHub Actions, deci actualizarea se face de aici
# (manual sau din Task Scheduler).
#
# Codul de iesire spune ce s-a intamplat:
#    0  totul a fost citit, salvat si urcat
#    1  unele cautari au esuat (restul e salvat si urcat)
#    2  eMAG a blocat cererile (nu mai incerca azi)
#   10  alta actualizare ruleaza deja
#   11  git pull/rebase a esuat sau un rebase/merge e in curs (nu s-a citit nimic)
#   12  commit sau push esuat (datele citite raman pe acest PC)
#   13  un fisier din data/ nu e JSON valid (nu s-a salvat nimic in git)
#   14  scraperul nu a pornit, s-a oprit neasteptat sau nu a citit nimic (cod 1 fara nicio schimbare in data/)
#   15  eroare neasteptata in acest script
#
# logs\last-run.txt (citit de daily.ps1) primeste "<zi> reusit|partial|blocat cod=N HH:mm" la codurile 0/1/2 si
# "<zi> nepublicat ..." cand citirea s-a facut, dar datele nu au ajuns pe GitHub (in ziua aceea eMAG nu mai e citit).
param(
    [int]$Specs = -1,              # cate pagini de specificatii per cautare; -1 = valoarea din config.json
    [string]$Account = 'IGEduard', # contul GitHub (din `gh auth`) folosit la push
    [switch]$NoScrape              # nu mai citeste eMAG: doar salveaza si urca ce e deja citit (dupa un push esuat)
)
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$logDir = Join-Path $root 'logs'
$cred = @('-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential')
$inv = [System.Globalization.CultureInfo]::InvariantCulture

# Ora Romaniei (Europe/Bucharest), ca ziua sa fie aceeasi cu cea din scraper si din pagina.
function Get-RoNow {
    try { return [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, 'GTB Standard Time') }
    catch { return Get-Date }
}

function Get-CodeText([int]$c) {
    switch ($c) {
        0 { return 'reusit' }
        1 { return 'partial: unele cautari au esuat, restul e salvat' }
        2 { return 'blocat de eMAG: nu mai incerca azi' }
        10 { return 'o actualizare ruleaza deja' }
        11 { return 'eroare git la pull/rebase: nu s-a citit nimic' }
        12 { return 'eroare git la commit/push: datele citite au ramas pe acest PC' }
        13 { return 'fisier de date invalid: nu s-a salvat nimic in git' }
        14 { return 'scraperul nu a pornit, s-a oprit neasteptat sau nu a citit nimic' }
        default { return 'eroare neasteptata' }
    }
}

# Numele starii git care ne opreste (rebase sau merge neterminat), sau '' daca e liber.
function Get-GitBusy([string]$gitDir) {
    foreach ($name in 'rebase-merge', 'rebase-apply', 'MERGE_HEAD') {
        if (Test-Path (Join-Path $gitDir $name)) { return $name }
    }
    return ''
}

# Verifica fisierele JSON primite ca argumente; scrie cate o linie pentru fiecare fisier stricat.
$checkJson = @'
import json, sys
def nope(x):
    raise ValueError('valoare nepermisa in JSON: ' + x)
bad = 0
for f in sys.argv[1:]:
    try:
        with open(f, encoding='utf-8') as h:
            json.load(h, parse_constant=nope)
    except Exception as e:
        bad += 1
        print('  JSON invalid: ' + f + ' (' + ascii(str(e))[1:-1][:160] + ')')
sys.exit(1 if bad else 0)
'@

# Tot lucrul propriu-zis. Rezultatul ramane in $script:code (iesirea comenzilor merge direct pe ecran / in log).
function Invoke-Update {
    $script:code = 15
    $script:blocked = $false
    if (-not $NoScrape -and -not (Test-Path 'tracker\scrape.py')) {
        Write-Host 'Eroare: lipseste tracker\scrape.py.'
        $script:code = 14; return
    }

    # --- starea depozitului ---
    $gitDir = git rev-parse --git-dir
    if ($LASTEXITCODE -ne 0 -or -not $gitDir) {
        Write-Host 'Eroare git: folderul nu este un depozit git (git rev-parse a esuat).'
        $script:code = 11; return
    }
    $busy = Get-GitBusy $gitDir
    if ($busy) {
        Write-Host "Eroare git: un rebase sau merge este neterminat ($busy). Termina-l sau anuleaza-l (git rebase --abort / git merge --abort), apoi porneste din nou. Nu am citit nimic."
        $script:code = 11; return
    }

    $token = $null
    try { $token = gh auth token --user $Account } catch { }
    if ($token) { $env:GH_TOKEN = $token }
    else { Write-Host "Atentie: nu am primit un token GitHub pentru contul $Account (gh auth token). Push-ul poate esua." }

    # --- aducem ce e nou pe GitHub ---
    git @cred pull --rebase --autostash
    $pull = $LASTEXITCODE
    if ($pull -ne 0) {
        if (Get-GitBusy $gitDir) {
            git rebase --abort
            if ($LASTEXITCODE -eq 0) { Write-Host 'Rebase-ul inceput de pull a fost anulat; fisierele sunt ca inainte.' }
            else { Write-Host 'Atentie: nu am putut anula rebase-ul (git rebase --abort a esuat). Trebuie rezolvat de mana.' }
            Write-Host 'Commit-urile de pe acest PC nu se potrivesc cu cele de pe GitHub (conflict). Trebuie impacate de mana; pana atunci actualizarea se opreste aici de fiecare data.'
        }
        Write-Host "Eroare git: git pull --rebase a esuat (cod $pull). Nu am citit preturile si nu am salvat nimic."
        $script:code = 11; return
    }
    $unmerged = @(git ls-files --unmerged)
    if ($LASTEXITCODE -ne 0 -or $unmerged.Count -gt 0) {
        Write-Host 'Eroare git: dupa pull au ramas fisiere in conflict (modificarile tale locale nu se potrivesc cu ce e pe GitHub; ele sunt pastrate si in git stash). Rezolva conflictul, apoi porneste din nou. Nu am citit nimic.'
        $script:code = 11; return
    }

    # --- citirea preturilor ---
    $sc = 0
    if ($NoScrape) {
        Write-Host 'Fara citire de pe eMAG: doar salvez si urc ce a fost deja citit.'
    } else {
        $scrape = @('tracker/scrape.py')
        if ($Specs -ge 0) { $scrape += @('--specs', $Specs) }
        try {
            python @scrape
            $sc = $LASTEXITCODE
        } catch {
            Write-Host "Eroare: nu am putut porni python ($($_.Exception.Message))."
            $script:code = 14; return
        }
        $script:blocked = ($sc -eq 2)   # eMAG a blocat: orice ar urma, azi nu mai citim (vezi stampila de la sfarsit)
        if ($sc -in 0, 2) { Write-Host "Citirea s-a incheiat cu codul $sc ($(Get-CodeText $sc))." }
        elseif ($sc -eq 1) { Write-Host 'Citirea s-a incheiat cu codul 1 (unele cautari au esuat).' }
        else { Write-Host "Atentie: scraperul s-a oprit neasteptat (cod $sc). Salvez doar ce este valid." }
    }

    # --- verificam fisierele schimbate inainte sa ajunga in git ---
    $changed = @(git -c core.quotepath=off diff --name-only --diff-filter=ACMR HEAD -- data)
    $c1 = $LASTEXITCODE
    $changed += @(git -c core.quotepath=off ls-files --others --exclude-standard -- data)
    if ($c1 -ne 0 -or $LASTEXITCODE -ne 0) {
        Write-Host 'Eroare git: nu am putut afla ce fisiere din data/ s-au schimbat. Nu am salvat nimic in git.'
        $script:code = 12
        if ($sc -notin 0, 1, 2) { $script:code = 14 }
        return
    }
    $dataChanged = ($changed.Count -gt 0)   # rularea aceasta a lasat ceva nou in data/ ?
    $json = @($changed | Where-Object { $_ -like '*.json' } | Sort-Object -Unique)
    if ($json.Count -gt 0) {
        python -c $checkJson @json
        if ($LASTEXITCODE -ne 0) {
            Write-Host 'Eroare: cel putin un fisier din data/ nu este JSON valid (vezi mai sus). Nu am salvat nimic in git si nu am modificat fisierul; el va fi rescris la urmatoarea citire reusita.'
            $script:code = 13; return
        }
    }

    # --- commit doar pentru data/ (orice altceva ai pregatit tu cu git add ramane neatins) ---
    $published = $true
    $committed = $false
    git add data
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'Eroare git: git add data a esuat. Datele citite raman pe acest PC.'
        $published = $false
    } else {
        git diff --cached --quiet -- data
        $diff = $LASTEXITCODE
        if ($diff -eq 0) {
            Write-Host 'Nimic nou de salvat in data/.'
        } elseif ($diff -eq 1) {
            $dataChanged = $true
            git commit -m ("Preturi " + (Get-RoNow).ToString('yyyy-MM-dd HH:mm', $inv)) -- data
            if ($LASTEXITCODE -ne 0) {
                Write-Host 'Eroare git: git commit a esuat. Datele citite raman pe acest PC, nesalvate in git.'
                $published = $false
            } else {
                $committed = $true
            }
        } else {
            Write-Host "Eroare git: git diff a esuat (cod $diff). Datele citite raman pe acest PC."
            $published = $false
        }
    }

    # --- push; daca GitHub s-a miscat intre timp, mai aducem o data si reincercam ---
    # Urcam ori de cate ori exista pe acest PC un commit cu date care nu e pe GitHub, nu doar cand am salvat acum
    # (altfel un commit ramas de la un push esuat ar astepta pana la urmatoarea schimbare de pret).
    $needPush = ($committed -or $NoScrape)
    $ahead = git rev-list --count '@{u}..HEAD' -- data 2>$null
    if ($LASTEXITCODE -eq 0 -and "$ahead" -match '^\d+$') { $needPush = ([int]"$ahead" -gt 0) }
    if ($published -and $needPush) {
        git @cred push
        if ($LASTEXITCODE -ne 0) {
            Write-Host 'Push refuzat; aduc din nou schimbarile de pe GitHub si mai incerc o data.'
            $diverged = $false
            git @cred pull --rebase --autostash
            if ($LASTEXITCODE -ne 0) {
                if (Get-GitBusy $gitDir) {
                    $diverged = $true
                    git rebase --abort
                    if ($LASTEXITCODE -ne 0) { Write-Host 'Atentie: nu am putut anula rebase-ul (git rebase --abort a esuat). Trebuie rezolvat de mana.' }
                }
                $published = $false
            } else {
                git @cred push
                if ($LASTEXITCODE -ne 0) { $published = $false }
            }
            if ($diverged) {
                Write-Host 'Eroare git: datele salvate pe acest PC si cele de pe GitHub s-au schimbat diferit (conflict), deci nu pot fi urcate automat. Trebuie impacate de mana (git pull --rebase in folderul proiectului); pana atunci nicio actualizare nu mai citeste preturile.'
            } elseif (-not $published) {
                Write-Host 'Eroare git: push-ul a esuat. Datele sunt salvate in git pe acest PC, dar nu au ajuns pe GitHub; vor fi urcate la urmatoarea actualizare reusita.'
            }
        }
    }

    if ($sc -notin 0, 1, 2) { $script:code = 14 }
    elseif ($sc -eq 1 -and -not $dataChanged) {
        # Cod 1 fara nicio schimbare in data/ = nicio cautare nu a fost citita (sau scraperul a cazut): nu e "partial".
        Write-Host 'Scraperul a intors codul 1, dar nu a schimbat nimic in data/: nicio cautare nu a fost citita. Socotesc citirea esuata.'
        $script:code = 14
    }
    elseif (-not $published) { $script:code = 12 }
    else { $script:code = $sc }
}

# Stampila "facut azi": o citeste daily.ps1 ca sa nu repete (sau, la blocat / nepublicat, sa nu mai citeasca eMAG azi).
function Write-Stamp {
    $state = ''
    if ($script:code -in 0, 1, 2) { $state = @('reusit', 'partial', 'blocat')[$script:code] }
    elseif ($script:code -eq 12 -or $script:blocked) { $state = 'nepublicat' }   # citit, dar neurcat: data viitoare doar urcam
    if (-not $state) { return }
    $path = Join-Path $logDir 'last-run.txt'
    $tries = ''
    if ($state -eq 'nepublicat' -and (Test-Path $path)) {
        # pastram numarul de incercari de azi tinut de daily.ps1
        $old = ('' + (Get-Content $path -TotalCount 1)).Trim()
        if ($old.StartsWith($startDay + ' ') -and $old -match 'incercari=(\d+)') { $tries = " incercari=$($Matches[1])" }
    }
    $line = '{0} {1}{2} cod={3} {4}' -f $startDay, $state, $tries, $script:code, (Get-RoNow).ToString('HH:mm', $inv)
    Set-Content -Path $path -Value $line -Encoding ascii
}

$script:code = 15
$script:blocked = $false
$startDay = (Get-RoNow).ToString('yyyy-MM-dd', $inv)
$lockFile = $null
try {
    New-Item -ItemType Directory -Force $logDir | Out-Null
    # Un singur update.ps1 odata: rularea zilnica ascunsa si dublu-click-ul nu au voie sa mearga impreuna.
    try {
        $lockFile = [System.IO.File]::Open((Join-Path $logDir 'update.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    } catch [System.IO.IOException] {
        $lockFile = $null
        $script:code = 10
    }
    if ($lockFile) {
        try {
            Invoke-Update
        } catch {
            Write-Host "Eroare neasteptata in update.ps1: $($_.Exception.Message)"
            $script:code = 15
        }
        Write-Stamp
    }
} catch {
    Write-Host "Eroare neasteptata in update.ps1: $($_.Exception.Message)"
    $script:code = 15
} finally {
    if ($lockFile) { $lockFile.Close() }
}

if ($script:code -eq 10) { Write-Host 'O actualizare ruleaza deja (probabil cea zilnica, ascunsa). Nu pornesc inca una.' }
Write-Host "Rezultat: cod $($script:code) - $(Get-CodeText $script:code)."
exit $script:code
