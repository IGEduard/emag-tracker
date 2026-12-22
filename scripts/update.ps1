# Citeste preturile de pe acest PC si urca istoricul pe GitHub.
# Folositor daca eMAG blocheaza serverele GitHub Actions.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
git pull --rebase --autostash
python tracker/scrape.py
git add data
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    git commit -m ("Preturi " + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
    git push
} else {
    Write-Host 'Nimic de salvat.'
}
