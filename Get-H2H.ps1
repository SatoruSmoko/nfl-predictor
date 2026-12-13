<#
.SYNOPSIS
    Builds the head-to-head cache used by Predict-NFL.ps1.

.DESCRIPTION
    Pulls completed NFL games from the public ESPN scoreboard feed for the
    seasons in the slate and stores the last few meetings of every matchup
    found in the slate file.

    Output: data\h2h.json  (see README for the schema)

.PARAMETER Data
    Slate JSON whose matchups should be cached. Only pairs that appear in
    this file are kept, which keeps the cache small.

.PARAMETER Seasons
    Seasons to scan, newest first. Default 2026..2020.

.PARAMETER Force
    Re-download everything instead of merging into the existing cache.

.EXAMPLE
    .\Get-H2H.ps1
.EXAMPLE
    .\Get-H2H.ps1 -Data .\data\2026-week11.json -Seasons 2026,2025,2024 -Force
#>
[CmdletBinding()]
param(
    [string]$Data = '',
    [int[]]$Seasons = @(2026, 2025, 2024, 2023, 2022, 2021, 2020),
    [string]$Out = '',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $Data) { $Data = Join-Path $here 'data\2026-week10.json' }
if (-not $Out)  { $Out  = Join-Path $here 'data\h2h.json' }

$headers = @{ 'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
$api = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'

# ESPN abbreviation drift across seasons -> current abbreviations
$fixAbbr = @{
    'WSH' = 'WAS'; 'JAC' = 'JAX'; 'LA' = 'LAR'; 'STL' = 'LAR'
    'OAK' = 'LV'; 'SD' = 'LAC'; 'LVR' = 'LV'; 'ARZ' = 'ARI'
}
function Convert-Abbr {
    param([string]$A)
    if ($fixAbbr.ContainsKey($A)) { return $fixAbbr[$A] }
    return $A
}

# ------------------------------------------------------------- slate pairs ---

$slate = Get-Content -LiteralPath $Data -Raw | ConvertFrom-Json
$wanted = @{}
foreach ($g in $slate.games) {
    $key = (@($g.away.abbr, $g.home.abbr) | Sort-Object) -join '|'
    $wanted[$key] = @($g.away.abbr, $g.home.abbr)
}
Write-Host ("  {0} matchup(s) requested from {1}" -f $wanted.Count, (Split-Path -Leaf $Data)) -ForegroundColor Cyan

# ---------------------------------------------------------------- cache -----

$pairs = @{}
$seen = @{}
if (-not $Force -and (Test-Path -LiteralPath $Out)) {
    $old = Get-Content -LiteralPath $Out -Raw | ConvertFrom-Json
    foreach ($p in $old.pairs.PSObject.Properties) {
        $pairs[$p.Name] = @($p.Value.games)
        foreach ($gm in $p.Value.games) { $seen[[string]$gm.id] = $true }
    }
    Write-Host ("  cache: {0} pair(s), {1} game(s) already stored" -f $pairs.Count, $seen.Count) -ForegroundColor DarkGray
}

# ---------------------------------------------------------------- fetch -----

$seasonTypes = @(
    @{ Type = 2; Weeks = 1..18 }   # regular season
    @{ Type = 3; Weeks = 1..4 }    # postseason
)

$requests = 0; $added = 0; $failed = 0
foreach ($season in $Seasons) {
    foreach ($st in $seasonTypes) {
        foreach ($week in $st.Weeks) {
            $uri = '{0}?dates={1}&seasontype={2}&week={3}' -f $api, $season, $st.Type, $week
            $requests++
            try {
                $resp = Invoke-RestMethod -Uri $uri -Headers $headers -TimeoutSec 30
            }
            catch {
                $failed++
                continue
            }
            foreach ($e in @($resp.events)) {
                if (-not $e) { continue }
                $comp = $e.competitions[0]
                if ($comp.status.type.name -ne 'STATUS_FINAL') { continue }
                if ($seen.ContainsKey([string]$e.id)) { continue }

                $c = @($comp.competitors)
                if ($c.Count -ne 2) { continue }
                $a = Convert-Abbr $c[0].team.abbreviation
                $b = Convert-Abbr $c[1].team.abbreviation
                $key = (@($a, $b) | Sort-Object) -join '|'
                if (-not $wanted.ContainsKey($key)) { continue }

                $homeC = $c | Where-Object { $_.homeAway -eq 'home' } | Select-Object -First 1
                $awayC = $c | Where-Object { $_.homeAway -eq 'away' } | Select-Object -First 1
                if (-not $homeC -or -not $awayC) { continue }

                $homeAbbr = Convert-Abbr $homeC.team.abbreviation
                $awayAbbr = Convert-Abbr $awayC.team.abbreviation
                $hs = [int]$homeC.score
                $as = [int]$awayC.score
                $winner = if ($hs -gt $as) { $homeAbbr } elseif ($as -gt $hs) { $awayAbbr } else { 'TIE' }

                if (-not $pairs.ContainsKey($key)) { $pairs[$key] = @() }
                $pairs[$key] += [pscustomobject]@{
                    id        = [string]$e.id
                    season    = $season
                    week      = $(if ($e.week -and $e.week.number) { [int]$e.week.number } else { $week })
                    postseason = ($st.Type -eq 3)
                    date      = ([datetime]$e.date).ToString('yyyy-MM-dd')
                    home      = $homeAbbr
                    away      = $awayAbbr
                    homeScore = $hs
                    awayScore = $as
                    winner    = $winner
                }
                $seen[[string]$e.id] = $true
                $added++
            }
            Write-Progress -Activity 'Fetching NFL results' -Status ("{0} season, week {1}" -f $season, $week) `
                -PercentComplete ([Math]::Min(99, 100 * ($requests / (($Seasons.Count) * 22))))
        }
    }
}

# ------------------------------------------------------------------ save ----

$outPairs = @{}
foreach ($k in $pairs.Keys) {
    $games = @($pairs[$k] | Sort-Object date -Descending | Select-Object -First 8)
    if ($games.Count -eq 0) { continue }
    $teams = @($k -split '\|')
    $outPairs[$k] = [pscustomobject]@{
        teams = $teams
        games = $games
    }
}

$doc = [pscustomobject]@{
    generated = (Get-Date -Format 'yyyy-MM-dd HH:mm')
    source    = 'ESPN public scoreboard API (site.api.espn.com), regular season + postseason'
    seasons   = $Seasons
    pairs     = $outPairs
}

$doc | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $Out -Encoding UTF8

Write-Host ''
Write-Host ("  {0} request(s), {1} new game(s), {2} failed" -f $requests, $added, $failed) -ForegroundColor DarkGray
Write-Host ("  {0} matchup(s) -> {1}" -f $outPairs.Count, $Out) -ForegroundColor Green
foreach ($k in ($outPairs.Keys | Sort-Object)) {
    Write-Host ("   {0,-9} {1} game(s)" -f $k, $outPairs[$k].games.Count) -ForegroundColor DarkGray
}
