<#
.SYNOPSIS
    Market-anchored NFL win-probability model.

.DESCRIPTION
    For every game in a slate file this script blends three independent
    estimates of the home team's win probability:

      1. MONEYLINE   - American odds converted to implied probability, then
                       de-vigged (the book's margin removed proportionally).
      2. SPREAD      - Point spread read as an expected margin, converted to a
                       win probability through a normal distribution (sigma).
      3. FORM        - Shrunk season win percentage per team (4-game prior at
                       .500), turned into a log-odds strength gap, scaled to
                       points, plus home-field advantage.

    The blended probability is used to pick a winner, project a score, and
    flag games where the model disagrees with the market by a wide margin.

    The market carries most of the weight on purpose: closing NFL lines are
    the single best public predictor. The form component is a weak prior that
    only nudges the number.

.PARAMETER Data
    Slate JSON file. Schema: season, week, games[].

.PARAMETER Date
    Only score games on this date (yyyy-MM-dd). Omit to score the whole file.

.PARAMETER IncludeMonday
    Include games after the date selected (handy on Sunday for MNF).

.PARAMETER Weights
    Wml / Wspread / Wform must be positive; they are normalised internally.

.EXAMPLE
    .\Predict-NFL.ps1

.EXAMPLE
    .\Predict-NFL.ps1 -Date 2026-11-15 -Csv

.EXAMPLE
    .\Predict-NFL.ps1 -Data .\data\2026-week11.json -Wform 0.30
#>
[CmdletBinding()]
param(
    [string]$Data    = '',
    [string]$Date    = (Get-Date -Format 'yyyy-MM-dd'),
    [switch]$All,
    [switch]$IncludeMonday,
    [switch]$Csv,
    [double]$Wml     = 0.45,
    [double]$Wspread = 0.35,
    [double]$Wform   = 0.20,
    [double]$Sigma   = 13.5,
    [double]$Hfa     = 1.5,
    [double]$FormScale = 9.0,
    [double]$EastPerHour = 0.75,
    [double]$WestPerHour = 0.25,
    [double]$EastCap = 3.0,
    [double]$WestCap = 1.0,
    [double]$TzScale = 1.0,
    [switch]$NoTz,
    [string]$H2H = '',
    [int]$H2HCount = 5,
    [ValidateSet('pick', 'home', 'away')][string]$H2HPerspective = 'pick',
    [switch]$IncludeFinal
)

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $Data) { $Data = Join-Path $here 'data\2026-week10.json' }

$h2hPairs = $null
if (-not $H2H) { $H2H = Join-Path $here 'data\h2h.json' }
if (Test-Path -LiteralPath $H2H) {
    $h2hDoc = Get-Content -LiteralPath $H2H -Raw | ConvertFrom-Json
    if ($h2hDoc.pairs) { $h2hPairs = $h2hDoc.pairs }
}

# ---------------------------------------------------------------- helpers ---

function Get-NormalCdf {
    param([double]$Z)
    # Abramowitz & Stegun 7.1.26, |error| < 7.5e-8
    $t = 1.0 / (1.0 + 0.2316419 * [Math]::Abs($Z))
    $d = 0.3989422804014327 * [Math]::Exp(-0.5 * $Z * $Z)
    $p = $d * $t * (0.319381530 + $t * (-0.356563782 + $t * (1.781477937 +
         $t * (-1.821255978 + $t * 1.330274429))))
    if ($Z -ge 0) { return 1.0 - $p }
    return $p
}

function Get-ImpliedProb {
    param([double]$Ml)
    if ($Ml -lt 0) { return (-$Ml) / ((-$Ml) + 100.0) }
    return 100.0 / ($Ml + 100.0)
}

function Get-ShrunkWinPct {
    param([double]$W, [double]$L, [double]$T)
    $g = $W + $L + $T
    if ($g -le 0) { return 0.5 }
    return ($W + 0.5 * $T + 2.0) / ($g + 4.0)
}

function Get-Logit {
    param([double]$P)
    $P = [Math]::Min([Math]::Max($P, 0.01), 0.99)
    return [Math]::Log($P / (1.0 - $P))
}

function Get-TravelPenalty {
    # Body-clock cost of crossing time zones, in points lost by the travelling team.
    # Eastward travel (body clock earlier) is the well-documented hard direction:
    # a Pacific team kicking off at 1:00 pm ET is playing at 10:00 am body time.
    # Westward travel is milder: late kickoff, but the clock moves with you.
    param([double]$TeamTz, [double]$VenueTz)
    $dir = $VenueTz - $TeamTz
    if ($dir -gt 0) {
        $pen = [Math]::Min($EastCap, $EastPerHour * $dir)
        return [pscustomobject]@{ Pen = $pen; Hours = $dir; Dir = 'E' }
    }
    if ($dir -lt 0) {
        $pen = [Math]::Min($WestCap, $WestPerHour * (-$dir))
        return [pscustomobject]@{ Pen = $pen; Hours = -$dir; Dir = 'W' }
    }
    return [pscustomobject]@{ Pen = 0.0; Hours = 0.0; Dir = '-' }
}

function Format-Pct {    param([double]$P)
    return ('{0,5:0.0}%' -f (100.0 * $P))
}

# ------------------------------------------------------------------- load ---

if (-not (Test-Path -LiteralPath $Data)) {
    throw "Slate file not found: $Data"
}

$slate = Get-Content -LiteralPath $Data -Raw | ConvertFrom-Json
$wsum  = $Wml + $Wspread + $Wform
if ($wsum -le 0) { throw 'Model weights must sum to a positive number.' }

Write-Host ''
Write-Host ("  NFL WIN-PROBABILITY MODEL  |  {0} season, week {1}" -f $slate.season, $slate.week) -ForegroundColor Cyan
Write-Host ("  slate: {0}" -f (Split-Path -Leaf $Data)) -ForegroundColor DarkGray
Write-Host ("  weights -> moneyline {0:0.00} | spread {1:0.00} | form {2:0.00}   sigma {3:0.0}   HFA {4:0.0}" -f `
    ($Wml / $wsum), ($Wspread / $wsum), ($Wform / $wsum), $Sigma, $Hfa) -ForegroundColor DarkGray
if ($NoTz) {
    Write-Host '  travel  -> disabled (-NoTz)' -ForegroundColor DarkGray
}
else {
    Write-Host ("  travel  -> east {0:0.00} pt/hr (cap {1:0.0}) | west {2:0.00} pt/hr (cap {3:0.0}) | scale {4:0.00}" -f `
        $EastPerHour, $EastCap, $WestPerHour, $WestCap, $TzScale) -ForegroundColor DarkGray
}
Write-Host ''
if ($h2hPairs) {
    Write-Host ("  h2h     -> {0} matchup(s) from {1}" -f @($h2hPairs.PSObject.Properties).Count, (Split-Path -Leaf $H2H)) -ForegroundColor DarkGray
}
else {
    Write-Host '  h2h     -> no cache (run .\Get-H2H.ps1)' -ForegroundColor DarkGray
}

$rows = New-Object System.Collections.Generic.List[object]
$notes = New-Object System.Collections.Generic.List[string]
$finals = New-Object System.Collections.Generic.List[string]

foreach ($g in $slate.games) {
    if (-not $All) {
        if ($IncludeMonday) {
            if ($g.date -lt $Date) { continue }
        }
        elseif ($g.date -ne $Date) { continue }
    }

    $homeT = $g.home; $awayT = $g.away; $line = $g.line

    if ($g.status -eq 'final' -and -not $IncludeFinal) {
        $res = if ($g.PSObject.Properties.Name -contains 'result' -and $g.result) { $g.result } else { 'final' }
        $finals.Add(('{0}@{1}: {2}' -f $awayT.abbr, $homeT.abbr, $res))
        continue
    }

    # 1. market moneyline -----------------------------------------------------
    $pAwayRaw = Get-ImpliedProb -Ml ([double]$line.mlAway)
    $pHomeRaw = Get-ImpliedProb -Ml ([double]$line.mlHome)
    $overround = $pAwayRaw + $pHomeRaw
    $pMlHome = $pHomeRaw / $overround
    $vig = ($overround - 1.0) * 100.0

    # 2. spread -> normal -----------------------------------------------------
    $spread = [double]$line.spread          # home handicap; negative = home favoured
    $marginMarket = -$spread
    $pSpreadHome = Get-NormalCdf -Z ($marginMarket / $Sigma)

    # 3. travel / body-clock --------------------------------------------------
    $tzAdj = 0.0
    $travelNote = ''
    if (-not $NoTz) {
        $venueTz = $null
        if ($g.PSObject.Properties.Name -contains 'venueTz') { $venueTz = [double]$g.venueTz }
        elseif ($homeT.PSObject.Properties.Name -contains 'tz') { $venueTz = [double]$homeT.tz }

        if ($venueTz -ne $null) {
            $tzHome = if ($homeT.PSObject.Properties.Name -contains 'tz') { [double]$homeT.tz } else { $venueTz }
            $tzAway = if ($awayT.PSObject.Properties.Name -contains 'tz') { [double]$awayT.tz } else { $venueTz }

            $penHome = Get-TravelPenalty -TeamTz $tzHome -VenueTz $venueTz
            $penAway = Get-TravelPenalty -TeamTz $tzAway -VenueTz $venueTz

            # points added to the HOME margin: home gains whatever the visitor loses, net of own travel
            $tzAdj = $TzScale * ($penAway.Pen - $penHome.Pen)

            $bits = @()
            foreach ($side in @(
                [pscustomobject]@{ T = $awayT; P = $penAway },
                [pscustomobject]@{ T = $homeT; P = $penHome })) {
                if ($side.P.Hours -gt 0) {
                    $bits += ('{0} {1:0}h {2}' -f $side.T.abbr, $side.P.Hours, $side.P.Dir)
                }
            }
            if ($bits.Count -gt 0) {
                $travelNote = ($bits -join ', ')
                if ([Math]::Abs($tzAdj) -ge 0.05) {
                    $travelNote += (' -> {0}{1:0.00} {2}' -f $(if ($tzAdj -gt 0) { '+' } else { '' }), $tzAdj, $homeT.abbr)
                }
            }
        }
    }

    # travel shifts the spread and form views; the moneyline already prices it
    $pSpreadHome = Get-NormalCdf -Z (($marginMarket + $tzAdj) / $Sigma)

    # 4. form prior -----------------------------------------------------------
    $hfaPts = 0.0
    if (-not $g.neutral) { $hfaPts = $Hfa }
    $pH = Get-ShrunkWinPct -W $homeT.w -L $homeT.l -T $homeT.t
    $pA = Get-ShrunkWinPct -W $awayT.w -L $awayT.l -T $awayT.t
    $formMargin = $FormScale * ((Get-Logit -P $pH) - (Get-Logit -P $pA)) + $hfaPts
    $pFormHome = Get-NormalCdf -Z (($formMargin + $tzAdj) / $Sigma)

    # blend -------------------------------------------------------------------
    $pHome = ($Wml * $pMlHome + $Wspread * $pSpreadHome + $Wform * $pFormHome) / $wsum
    $pAway = 1.0 - $pHome

    $margin = ($Wml + $Wspread) / $wsum * $marginMarket + ($Wform / $wsum) * $formMargin + $tzAdj
    $total  = [double]$line.total
    $homePts = [Math]::Round($total / 2.0 + $margin / 2.0, 0)
    $awayPts = [Math]::Round($total / 2.0 - $margin / 2.0, 0)

    if ($pHome -ge $pAway) {
        $pick = $homeT; $pickSide = 'home'; $winProb = $pHome
    }
    else {
        $pick = $awayT; $pickSide = 'away'; $winProb = $pAway
    }

    # 5. head-to-head (last N meetings, from the reference team's view) --------
    $h2h5 = 'n/a'
    $h2hSeq = ''
    $h2hDetail = ''
    $h2hRef = if ($H2HPerspective -eq 'home') { $homeT }
              elseif ($H2HPerspective -eq 'away') { $awayT }
              else { $pick }

    if ($h2hPairs) {
        $pairKey = (@($awayT.abbr, $homeT.abbr) | Sort-Object) -join '|'
        $pairNode = $h2hPairs.PSObject.Properties[$pairKey]
        if ($pairNode -and $pairNode.Value.games) {
            $meets = @($pairNode.Value.games | Where-Object { $_.date -lt $g.date } |
                Sort-Object date -Descending | Select-Object -First $H2HCount)
            if ($meets.Count -gt 0) {
                $w = @($meets | Where-Object { $_.winner -eq $h2hRef.abbr }).Count
                $l = $meets.Count - $w
                $h2h5 = ('{0}-{1} {2}' -f $w, $l, $h2hRef.abbr)
                $h2hSeq = (@($meets | ForEach-Object { if ($_.winner -eq $h2hRef.abbr) { 'W' } else { 'L' } }) -join ' ')
                $h2hDetail = (@($meets | ForEach-Object {
                    '{0}{1} {2} {3}-{4}' -f $_.season, $(if ($_.postseason) { '*' } else { '' }), $_.date, $_.awayScore, $_.homeScore
                }) -join '; ')
            }
        }
    }

    $delta = ($pHome - $pMlHome) * 100.0
    $confidence = if ($winProb -ge 0.75) { 'HIGH' }
                  elseif ($winProb -ge 0.62) { 'MED' }
                  elseif ($winProb -ge 0.55) { 'LEAN' }
                  else { 'TOSS-UP' }

    $rows.Add([pscustomobject]@{
        Time     = $g.timeET
        Matchup  = ('{0} @ {1}' -f $awayT.abbr, $homeT.abbr)
        Pick     = $pick.abbr
        WinPct   = [Math]::Round(100.0 * $winProb, 1)
        Marg     = ('{0}{1:0.0}' -f $(if ($margin -ge 0) { '+' } else { '' }), $margin)
        Score    = ('{0}-{1}' -f $awayPts, $homePts)
        MarketP  = [Math]::Round(100.0 * $pMlHome, 1)
        Edge     = [Math]::Round($delta, 1)
        Conf     = $confidence
        Status   = $g.status
        Venue    = $g.venue
        Note     = $g.note
        Season   = $slate.season
        Week     = $slate.week
        Date     = $g.date
        AwayTeam = $awayT.team
        HomeTeam = $homeT.team
        AwayWinP = [Math]::Round(100.0 * $pAway, 1)
        HomeWinP = [Math]::Round(100.0 * $pHome, 1)
        PickWinP = [Math]::Round(100.0 * $winProb, 1)
        ExpMargin = [Math]::Round($margin, 1)
        ExpTotal  = $total
        ProjAway  = $awayPts
        ProjHome  = $homePts
        TzAdj     = [Math]::Round($tzAdj, 2)
        Travel    = $travelNote
        H2H5      = $h2h5
        H2HSeq    = $h2hSeq
        H2HDetail = $h2hDetail
        VigPct    = [Math]::Round($vig, 1)
    })

    if ([Math]::Abs($tzAdj) -ge 0.5) {
        $beneficiary = if ($tzAdj -gt 0) { $homeT.abbr } else { $awayT.abbr }
        $notes.Add(('{0}@{1}: travel adjustment {2}{3:0.0} pts to {4} [{5}]' -f `
            $awayT.abbr, $homeT.abbr, $(if ($tzAdj -gt 0) { '+' } else { '' }), $tzAdj, $beneficiary, $travelNote))
    }
    if ([Math]::Abs($delta) -ge 8.0) {
        $notes.Add(('{0}: model is {1:0.0} pts {2} than the market on {3}' -f `
            ('{0}@{1}' -f $awayT.abbr, $homeT.abbr), [Math]::Abs($delta), `
            $(if ($delta -gt 0) { 'higher' } else { 'lower' }), $pick.abbr))
    }
    if ($g.status -eq 'live') {        $notes.Add(('{0}@{1}: game already in progress - projection only' -f $awayT.abbr, $homeT.abbr))
    }
    if ($g.status -eq 'final') {
        $notes.Add(('{0}@{1}: final - excluded from picks' -f $awayT.abbr, $homeT.abbr))
    }
}

if ($rows.Count -eq 0) {
    if ($finals.Count -gt 0) {
        Write-Host ("  All games on {0} are already final:" -f $Date) -ForegroundColor Yellow
        $finals | ForEach-Object { Write-Host ("   - {0}" -f $_) -ForegroundColor DarkGray }
        Write-Host ''
        return
    }
    Write-Host ("  No games found for {0}. Use -All or another -Date." -f $Date) -ForegroundColor Yellow
    return
}

# ----------------------------------------------------------------- output ---

$table = $rows | Sort-Object Date, Time, Matchup
$table | Select-Object Time, Matchup, Pick,
    @{ n = 'Win%';     e = { '{0:0.0}' -f $_.WinPct } },
    Conf,
    @{ n = 'Margin';   e = { $_.Marg } },
    @{ n = 'ProjScore';e = { $_.Score } },
    @{ n = 'H2H5';     e = { $_.H2H5 } },
    @{ n = 'TZadj';    e = { '{0:+0.0;-0.0;0.0}' -f $_.TzAdj } },
    @{ n = 'Edge';     e = { '{0:+0.0;-0.0;0.0}' -f $_.Edge } } |
    Format-Table -AutoSize

if ($notes.Count -gt 0) {
    Write-Host '  Notes' -ForegroundColor Cyan
    $notes | ForEach-Object { Write-Host ("   - {0}" -f $_) -ForegroundColor DarkYellow }
    Write-Host ''
}

if ($finals.Count -gt 0) {
    Write-Host '  Already final (excluded from picks)' -ForegroundColor Cyan
    $finals | ForEach-Object { Write-Host ("   - {0}" -f $_) -ForegroundColor DarkGray }
    Write-Host ''
}

$outDir = Join-Path $here 'results'
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
$stamp = if ($All) { 'all' } else { $Date }
$csvPath = Join-Path $outDir ("nfl-predictions-{0}.csv" -f $stamp)
$mdPath  = Join-Path $outDir ("nfl-predictions-{0}.md" -f $stamp)

$table | Select-Object Date, Time, Matchup, AwayTeam, HomeTeam, Pick, PickWinP, Conf,
    H2H5, H2HSeq, H2HDetail,
    ExpMargin, ProjAway, ProjHome, ExpTotal, TzAdj, Travel, AwayWinP, HomeWinP, MarketP, Edge, VigPct, Status, Venue, Note |
    Export-Csv -LiteralPath $csvPath -NoTypeInformation -Encoding UTF8

$md = New-Object System.Collections.Generic.List[string]
$md.Add(('# NFL picks - {0} season, week {1} ({2})' -f $slate.season, $slate.week, $stamp))
$md.Add('')
$md.Add('| Time ET | Matchup | Pick | Win % | Conf | H2H (last 5) | Model margin | Projected score | TZ adj | Travel | Market % | Edge |')
$md.Add('|---|---|---|---|---|---|---|---|---|---|---|---|')
foreach ($r in $table) {
    $md.Add(('| {0} | {1} | **{2}** | {3:0.0}% | {4} | {5} | {6} | {7} | {8} | {9} | {10:0.0}% | {11}{12:0.0} |' -f `
        $r.Time, $r.Matchup, $r.Pick, $r.WinPct, $r.Conf, $r.H2H5, $r.Marg, $r.Score.Replace('-', ' - '),
        $(if ([Math]::Abs($r.TzAdj) -lt 0.05) { 'n/a' } else { '{0:+0.0;-0.0}' -f $r.TzAdj }),
        $(if ($r.Travel) { $r.Travel } else { 'n/a' }),
        $r.MarketP, $(if ($r.Edge -ge 0) { '+' } else { '' }), $r.Edge))
}
$md.Add('')
$md.Add(('Generated {0}. Weights: moneyline {1:0.00}, spread {2:0.00}, form {3:0.00}; sigma {4:0.0}; HFA {5:0.0} pts. Travel: {6:0.00} pts/hour east (cap {7:0.0}), {8:0.00} pts/hour west (cap {9:0.0}).' -f `
    (Get-Date -Format 'yyyy-MM-dd HH:mm'), ($Wml / $wsum), ($Wspread / $wsum), ($Wform / $wsum), $Sigma, $Hfa,
    $EastPerHour, $EastCap, $WestPerHour, $WestCap))
Set-Content -LiteralPath $mdPath -Value $md -Encoding UTF8

Write-Host ("  CSV  -> {0}" -f $csvPath) -ForegroundColor Green
Write-Host ("  MD   -> {0}" -f $mdPath)  -ForegroundColor Green
Write-Host ''
