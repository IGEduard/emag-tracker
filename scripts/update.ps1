# Citeste preturile de pe acest PC si urca istoricul pe GitHub.
# eMAG refuza cererile venite de pe serverele GitHub Actions, deci actualizarea se face de aici
# (manual sau din Task Scheduler).
param(
    [int]$Specs = -1,              # cate pagini de specificatii per cautare; -1 = valoarea din config.json
    [string]$Account = 'IGEduard'  # contul GitHub (din `gh auth`) folosit la push
)
Set-Location (Split-Path $PSScriptRoot -Parent)

$token = gh auth token --user $Account
if ($token) { $env:GH_TOKEN = $token }
$cred = @('-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential')

git @cred pull --rebase --autostash
$scrape = @('tracker/scrape.py')
if ($Specs -ge 0) { $scrape += @('--specs', $Specs) }
python @scrape

git add data
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    git commit -m ("Preturi " + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
    git @cred push
} else {
    Write-Host 'Nimic de salvat.'
}
