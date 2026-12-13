# Offline regression test for Get-PropsLines.ps1.
#
# Builds a tiny The Odds API fixture (events + one event-odds document) from
# the real slate and usage file, runs the fetcher in -FixtureDir mode, then
# feeds the CSV to Props-NFL.ps1 to prove the model picks the lines up.
#
# Usage: .\tools\Test-LinesFetch.ps1
[CmdletBinding()]
param(
    [string]$Root = ''
)

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $Root) { $Root = Split-Path -Parent $here }

$slatePath = Join-Path $Root 'data\2026-week11.json'
if (-not (Test-Path -LiteralPath $slatePath)) {
    $slatePath = Get-ChildItem -LiteralPath (Join-Path $Root 'data') -Filter *week*.json |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
$slate = Get-Content -LiteralPath $slatePath -Raw | ConvertFrom-Json
$usagePath = Join-Path $Root ('data\usage-{0}.json' -f $slate.season)
$usage = Get-Content -LiteralPath $usagePath -Raw | ConvertFrom-Json

$game = @($slate.games)[0]
$homeAbbr = [string]$game.home.abbr
$awayAbbr = [string]$game.away.abbr
$homeRoster = @($usage.teams.$homeAbbr)
$awayRoster = @($usage.teams.$awayAbbr)
$qb = @($homeRoster | Where-Object { $_.role -eq 'QB' })[0]
$wr = @($awayRoster | Where-Object { $_.role -like 'WR*' })[0]
if (-not $qb -or -not $wr) { throw 'Fixture needs a QB on the home roster and a WR on the away roster.' }

$failures = 0
function Assert-True {
    param([bool]$Condition, [string]$Label)
    if ($Condition) { Write-Host ("  ok   " + $Label) -ForegroundColor DarkGray }
    else { Write-Host ("  FAIL " + $Label) -ForegroundColor Red; $script:failures++ }
}

$tmp = Join-Path $env:TEMP 'nfl-lines-fixture'
if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
New-Item -ItemType Directory -Path $tmp | Out-Null

$eventId = 'fixture-' + $homeAbbr.ToLower() + '-' + $awayAbbr.ToLower()
$events = @(
    [pscustomobject]@{
        id            = $eventId
        sport_key     = 'americanfootball_nfl'
        sport_title   = 'NFL'
        commence_time = '2026-11-22T18:00:00Z'
        home_team     = [string]$game.home.team
        away_team     = [string]$game.away.team
    },
    [pscustomobject]@{
        id            = 'fixture-not-on-slate'
        sport_key     = 'americanfootball_nfl'
        sport_title   = 'NFL'
        commence_time = '2026-11-22T18:00:00Z'
        home_team     = 'London Monarchs'
        away_team     = 'Berlin Thunder'
    }
)
$events | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $tmp 'events.json') -Encoding UTF8

function New-Book {
    param([string]$Key, [string]$Title, $Markets)
    return [pscustomobject]@{ key = $Key; title = $Title; markets = @($Markets) }
}
function New-Market {
    param([string]$Key, $Outcomes)
    return [pscustomobject]@{ key = $Key; last_update = '2026-11-20T12:00:00Z'; outcomes = @($Outcomes) }
}
function New-Outcome {
    param([string]$Name, [string]$Player, [double]$Point, [int]$Price)
    return [pscustomobject]@{ name = $Name; description = $Player; price = $Price; point = $Point }
}

# The QB is listed with a suffix by two books to exercise name folding, and one
# unknown player is thrown in to prove it is skipped, not guessed.
$odds = [pscustomobject]@{
    id            = $eventId
    sport_key     = 'americanfootball_nfl'
    sport_title   = 'NFL'
    commence_time = '2026-11-22T18:00:00Z'
    home_team     = [string]$game.home.team
    away_team     = [string]$game.away.team
    bookmakers    = @(
        (New-Book 'draftkings' 'DraftKings' @(
            (New-Market 'player_pass_yds' @(
                (New-Outcome 'Over' ($qb.name + ' II') 262.5 -115),
                (New-Outcome 'Under' ($qb.name + ' II') 262.5 -105)))
            (New-Market 'player_receptions' @(
                (New-Outcome 'Over' $wr.name 2.5 -110),
                (New-Outcome 'Under' $wr.name 2.5 -110)))))
        (New-Book 'fanduel' 'FanDuel' @(
            (New-Market 'player_pass_yds' @(
                (New-Outcome 'Over' $qb.name 262.5 -112),
                (New-Outcome 'Under' $qb.name 262.5 -108)))
            (New-Market 'player_receptions' @(
                (New-Outcome 'Over' $wr.name 2.5 -108),
                (New-Outcome 'Under' $wr.name 2.5 -112)))))
        (New-Book 'betmgm' 'BetMGM' @(
            (New-Market 'player_pass_yds' @(
                (New-Outcome 'Over' $qb.name 263.5 -105),
                (New-Outcome 'Under' $qb.name 263.5 -115),
                (New-Outcome 'Over' 'Random Backup' 12.5 400),
                (New-Outcome 'Under' 'Random Backup' 12.5 -500))))))
}
$odds | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $tmp ('event-{0}.json' -f $eventId)) -Encoding UTF8

$outCsv = Join-Path $tmp 'props-lines-test.csv'
Write-Host 'Get-PropsLines.ps1 -FixtureDir' -ForegroundColor Cyan
& (Join-Path $Root 'Get-PropsLines.ps1') -FixtureDir $tmp -Data $slatePath -Usage $usagePath -Out $outCsv -Markets player_pass_yds,player_receptions
if ($LASTEXITCODE) { throw "Get-PropsLines.ps1 exited with code $LASTEXITCODE" }

$lines = @(Import-Csv -LiteralPath $outCsv)
$qbRow = $lines | Where-Object { $_.Player -eq $qb.name -and $_.Prop -eq 'Pass yds' }
$wrRow = $lines | Where-Object { $_.Player -eq $wr.name -and $_.Prop -eq 'Rec' }
$unknown = $lines | Where-Object { $_.Player -eq 'Random Backup' }

Assert-True ($lines.Count -eq 2) ("wrote 2 lines, got " + $lines.Count)
Assert-True ($null -ne $qbRow) 'QB row uses the usage spelling'
Assert-True ($qbRow.Line -eq '262.5') ('consensus pass yds is the modal line (262.5), got ' + $qbRow.Line)
Assert-True ($qbRow.Books -eq '2') ('two books posted 262.5, got ' + $qbRow.Books)
Assert-True ($qbRow.Min -eq '262.5' -and $qbRow.Max -eq '263.5') 'min/max keep the book range'
Assert-True ($qbRow.Team -eq $homeAbbr) ('team is ' + $homeAbbr)
Assert-True ($qbRow.Market -eq 'player_pass_yds') 'market key is recorded'
Assert-True ($null -ne $wrRow -and $wrRow.Line -eq '2.5') 'WR reception line resolved'
Assert-True ($null -eq $unknown) 'unknown player is skipped'
Assert-True (@(Import-Csv -LiteralPath $outCsv | Where-Object { $_.Team -eq 'LON' }).Count -eq 0) 'off-slate game ignored'

Write-Host 'Props-NFL.ps1 -Lines' -ForegroundColor Cyan
# Props-NFL writes into results\, so back up the existing board and put it back
# afterwards: this test must not leave fixture lines in the repo.
$resultsDir = Join-Path $Root 'results'
$predPath = Join-Path $resultsDir 'nfl-predictions-all.csv'
if (-not (Test-Path -LiteralPath $predPath)) {
    $predPath = Get-ChildItem -LiteralPath $resultsDir -Filter 'nfl-predictions-*.csv' |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $predPath) { throw 'No predictions CSV in results\; run Predict-NFL.ps1 -All first.' }

$propsCsv = Join-Path $resultsDir 'nfl-props-all.csv'
$propsMd = Join-Path $resultsDir 'nfl-props-all.md'
$backup = @{}
foreach ($f in @($propsCsv, $propsMd)) {
    if (Test-Path -LiteralPath $f) { $backup[$f] = [IO.File]::ReadAllBytes($f) }
}

try {
    & (Join-Path $Root 'Props-NFL.ps1') -File $predPath -Lines $outCsv -All | Out-Null
    $props = @(Import-Csv -LiteralPath $propsCsv)
    $qbProp = $props | Where-Object { $_.Player -eq $qb.name -and $_.Prop -eq 'Pass yds' }
    $wrProp = $props | Where-Object { $_.Player -eq $wr.name -and $_.Prop -eq 'Rec' }

    Assert-True ($null -ne $qbProp) 'QB appears in the props board'
    Assert-True ($qbProp.Line -eq '262.5') ('QB board uses the book line, got ' + $qbProp.Line)
    Assert-True ($qbProp.Src -eq 'book') ('QB Src is book, got ' + $qbProp.Src)
    Assert-True ($null -ne $wrProp -and $wrProp.Src -eq 'book') 'WR board uses the book line'
}
finally {
    foreach ($f in @($propsCsv, $propsMd)) {
        if ($backup.ContainsKey($f)) { [IO.File]::WriteAllBytes($f, $backup[$f]) }
        elseif (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force }
    }
}

Write-Host ''
if ($failures -gt 0) {
    Write-Host ("{0} check(s) failed" -f $failures) -ForegroundColor Red
    exit 1
}
Write-Host 'all line-fetch checks passed' -ForegroundColor Green
