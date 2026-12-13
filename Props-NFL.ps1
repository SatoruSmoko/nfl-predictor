<#
.SYNOPSIS
    Turns the NFL model's projected game script into player-prop targets.

.DESCRIPTION
    Reads a predictions CSV written by Predict-NFL.ps1 and, for every player in
    data\usage-2026.json, projects the main prop markets twice:

      1. BASELINE - the player's role usage applied to a league-average team
                    context (21.5 pts, 44 total). This stands in for what the
                    market prices, because books build lines off season usage
                    and an average game script.
      2. MODEL    - the same usage applied to this game's projected team total,
                    opponent total and market total.

    The gap between the two is the play. If the model projects a player above
    his baseline by a wide margin, the target is the over; below, the under.
    The estimated line is the baseline rounded to the nearest half point, so
    you can compare it with your book and take the side at that number or
    better.

    This is a game-script overlay, not a season-long projection model: it knows
    about totals, spreads and pace, not injuries, weather or matchups.

.PARAMETER File
    Predictions CSV. Defaults to the newest results\nfl-predictions-*.csv.

.PARAMETER Usage
    Depth chart + role file. Defaults to data\usage-2026.json.

.PARAMETER Lines
    Optional CSV of your book's prop lines: columns Player,Prop,Line (and
    anything else). Matched case-insensitively on both names. Props that are
    not in the file fall back to the role baseline and are marked est.

.PARAMETER PerGame
    How many prop targets to show per game (default 4). Only the player's
    strongest market is shown, so a game cannot fill up with one stat type.

.PARAMETER MinZ
    Minimum absolute z-score to call a prop a target (default 0.45).

.PARAMETER All
    Show every prop for every player, not just the top targets per game.

.EXAMPLE
    .\Props-NFL.ps1

.EXAMPLE
    .\Props-NFL.ps1 -PerGame 5 -MinZ 0.5

.EXAMPLE
    .\Props-NFL.ps1 -File .\results\nfl-predictions-all.csv -All
#>
[CmdletBinding()]
param(
    [string]$File = '',
    [string]$Usage = '',
    [string]$Lines = '',
    [int]$PerGame = 4,
    [double]$MinZ = 0.45,
    [switch]$All
)

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }

# ------------------------------------------------------------------- inputs ---

if (-not $File) {
    $resDir = Join-Path $here 'results'
    $cands = @(Get-ChildItem -LiteralPath $resDir -Filter 'nfl-predictions-*.csv' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending)
    if ($cands.Count -eq 0) {
        throw 'No predictions CSV found. Run .\Predict-NFL.ps1 first (try -All).'
    }
    $File = $cands[0].FullName
}
if (-not $Usage) { $Usage = Join-Path $here 'data\usage-2026.json' }

if (-not (Test-Path -LiteralPath $File))  { throw "Predictions CSV not found: $File" }
if (-not (Test-Path -LiteralPath $Usage)) { throw "Usage file not found: $Usage" }

$preds = @(Import-Csv -LiteralPath $File)
if ($preds.Count -eq 0) { throw "No rows in $File" }

$usageDoc = Get-Content -LiteralPath $Usage -Raw | ConvertFrom-Json
$teams = $usageDoc.teams
if (-not $teams) { throw "Usage file has no teams block: $Usage" }

# Optional book lines. Keyed on player + prop so the same name can have an
# entry for each market (and props you do not price stay on the baseline).
$lineMap = @{}
$lineSrc = 'role baseline'
if ($Lines) {
    if (-not (Test-Path -LiteralPath $Lines)) { throw "Lines CSV not found: $Lines" }
    foreach ($l in @(Import-Csv -LiteralPath $Lines)) {
        if (-not $l.Player -or -not $l.Prop -or -not $l.Line) { continue }
        $k = ('{0}|{1}' -f $l.Player.Trim().ToLower(), $l.Prop.Trim().ToLower())
        $lineMap[$k] = [double]$l.Line
    }
    if ($lineMap.Count -gt 0) { $lineSrc = (Split-Path -Leaf $Lines) }
}

$leaf = Split-Path -Leaf $File
$stamp = if ($leaf -match '^nfl-predictions-(.+)\.csv$') { $Matches[1] } else { Get-Date -Format 'yyyy-MM-dd' }

# --------------------------------------------------------------- role model ---
# Share of team volume by role. Targets sum to 0.93, carries to 0.87: the rest
# is fullbacks, third tight ends and depth receivers that are not modelled.
$roleTable = @{
    QB  = @{ Pos = 'QB'; Tgt = 0.00; Catch = 0.00; Ypt = 0.0; Carry = 0.12; Ypc = 5.0; RecTd = 0.00; RushTd = 0.16 }
    RB1 = @{ Pos = 'RB'; Tgt = 0.13; Catch = 0.76; Ypt = 6.3; Carry = 0.52; Ypc = 4.3; RecTd = 0.10; RushTd = 0.52 }
    RB2 = @{ Pos = 'RB'; Tgt = 0.05; Catch = 0.76; Ypt = 6.1; Carry = 0.20; Ypc = 4.2; RecTd = 0.03; RushTd = 0.20 }
    WR1 = @{ Pos = 'WR'; Tgt = 0.25; Catch = 0.64; Ypt = 8.8; Carry = 0.02; Ypc = 6.0; RecTd = 0.30; RushTd = 0.02 }
    WR2 = @{ Pos = 'WR'; Tgt = 0.17; Catch = 0.63; Ypt = 8.1; Carry = 0.01; Ypc = 6.0; RecTd = 0.18; RushTd = 0.01 }
    TE1 = @{ Pos = 'TE'; Tgt = 0.17; Catch = 0.71; Ypt = 7.9; Carry = 0.00; Ypc = 0.0; RecTd = 0.22; RushTd = 0.00 }
}

# Coefficient of variation and floor for the spread of each prop.
$vol = @{
    'Pass yds' = @{ Cv = 0.20; Floor = 25.0 }
    'Pass TD'  = @{ Cv = 0.65; Floor = 0.35 }
    'INT'      = @{ Cv = 0.75; Floor = 0.35 }
    'Rush yds' = @{ Cv = 0.40; Floor = 12.0 }
    'Carries'  = @{ Cv = 0.30; Floor = 2.5 }
    'Rec'      = @{ Cv = 0.32; Floor = 1.0 }
    'Rec yds'  = @{ Cv = 0.36; Floor = 10.0 }
    'Rush TD'  = @{ Cv = 0.95; Floor = 0.30 }
    'Rec TD'   = @{ Cv = 0.85; Floor = 0.30 }
}

function New-Ctx {
    param([double]$Pts, [double]$OppPts, [double]$Total)
    $plays = 62.0 + 0.30 * ($Total - 44.0) + 0.25 * ($OppPts - $Pts)
    $plays = [Math]::Min(78.0, [Math]::Max(52.0, $plays))
    $pr = 0.575 + 0.006 * ($OppPts - $Pts)
    $pr = [Math]::Min(0.72, [Math]::Max(0.48, $pr))
    $att = $plays * $pr * 0.94
    $rushAtt = [Math]::Max(10.0, $plays * (1.0 - $pr) - 1.5)
    $ypa = 7.00 + 0.030 * ($Pts - 21.5)
    $rushYpc = 4.25 + 0.015 * ($Pts - 21.5)
    [pscustomobject]@{
        Pts      = $Pts
        OppPts   = $OppPts
        Total    = $Total
        Plays    = $plays
        PassRate = $pr
        Att      = $att
        Targets  = $att * 0.96
        RushAtt  = $rushAtt
        PassYds  = $att * $ypa
        RushYds  = $rushAtt * $rushYpc
        PassTD   = 0.068 * $Pts
        RushTD   = 0.030 * $Pts
    }
}

function Get-PropSet {
    param($Ctx, $Role)
    $r = $roleTable[$Role]
    if (-not $r) { return @{} }

    $effPass = [Math]::Min(1.15, [Math]::Max(0.85, ($Ctx.PassYds / $Ctx.Att) / 7.0))
    $effRush = [Math]::Min(1.15, [Math]::Max(0.85, ($Ctx.RushYds / $Ctx.RushAtt) / 4.25))

    $tgt    = $Ctx.Targets * $r.Tgt
    $rec    = $tgt * $r.Catch
    $recYds = $rec * $r.Ypt * $effPass
    $recTD  = $Ctx.PassTD * $r.RecTd
    $car    = $Ctx.RushAtt * $r.Carry
    $rushYds = $car * $r.Ypc * $effRush
    $rushTD  = $Ctx.RushTD * $r.RushTd

    $h = @{}
    if ($r.Pos -eq 'QB') {
        $h['Pass yds'] = $Ctx.PassYds
        $h['Pass TD']  = $Ctx.PassTD
        $h['INT']      = $Ctx.Att * 0.0215
        $h['Rush yds'] = $rushYds
    }
    elseif ($r.Pos -eq 'RB') {
        $h['Rush yds'] = $rushYds
        $h['Carries']  = $car
        $h['Rec']      = $rec
        $h['Rec yds']  = $recYds
        $h['Rush TD']  = $rushTD
        $h['Rec TD']   = $recTD
    }
    else {
        $h['Rec']     = $rec
        $h['Rec yds'] = $recYds
        $h['Rec TD']  = $recTD
    }
    return $h
}

function Get-Lean {
    param([double]$Total, [double]$Margin)
    if ([Math]::Abs($Margin) -ge 10.0) { return 'blowout' }
    if ($Total -ge 48.0) { return 'shootout' }
    if ($Total -le 42.0) { return 'grinder' }
    return 'balanced'
}

function Get-Reason {
    param($Ctx, $BaseCtx, [string]$Key)
    $bits = @()
    $isPass = $Key -match 'Pass|Rec'
    $isRush = $Key -match 'Rush|Carries'
    if ($isPass -and $Ctx.PassRate -ge $BaseCtx.PassRate + 0.02) { $bits += 'pass-heavy script' }
    if ($isRush -and $Ctx.PassRate -le $BaseCtx.PassRate - 0.02) { $bits += 'run-heavy script' }
    if ($Ctx.Total -ge 48.0) { $bits += ('high total {0:0.0}' -f $Ctx.Total) }
    elseif ($Ctx.Total -le 42.0) { $bits += ('low total {0:0.0}' -f $Ctx.Total) }
    if ($Ctx.Pts -ge 26.0) { $bits += ('implied {0:0.0} pts' -f $Ctx.Pts) }
    elseif ($Ctx.Pts -le 17.0) { $bits += ('implied {0:0.0} pts' -f $Ctx.Pts) }
    if ($bits.Count -eq 0) { return 'neutral script' }
    return ($bits -join '; ')
}

function Format-Half {
    param([double]$V)
    $x = [Math]::Round($V * 2.0) / 2.0
    return ('{0:0.0}' -f $x)
}

# ---------------------------------------------------------------- projection ---

$baseCtx = New-Ctx -Pts 21.5 -OppPts 21.5 -Total 44.0
$baseSets = @{}
foreach ($role in $roleTable.Keys) {
    $baseSets[$role] = Get-PropSet -Ctx $baseCtx -Role $role
}

$games = New-Object System.Collections.Generic.List[object]
$missing = New-Object System.Collections.Generic.List[string]

foreach ($p in $preds) {
    $awayAb = ''
    $homeAb = ''
    if ($p.Matchup -match '^\s*(\S+)\s*@\s*(\S+)\s*$') {
        $awayAb = $Matches[1]
        $homeAb = $Matches[2]
    }
    if (-not $awayAb -or -not $homeAb) { continue }

    $awayPts = [double]$p.ProjAway
    $homePts = [double]$p.ProjHome
    $total   = [double]$p.ExpTotal
    $margin  = $homePts - $awayPts

    $g = [pscustomobject]@{
        Date    = $p.Date
        Time    = $p.Time
        Matchup = ('{0} @ {1}' -f $awayAb, $homeAb)
        Total   = $total
        Margin  = $margin
        Lean    = (Get-Lean -Total $total -Margin $margin)
        HomeP   = [double]$p.HomeWinP
        AwayP   = [double]$p.AwayWinP
        Rows    = New-Object System.Collections.Generic.List[object]
        Played  = New-Object System.Collections.Generic.List[string]
    }

    foreach ($side in @(
        [pscustomobject]@{ Ab = $awayAb; Pts = $awayPts; Opp = $homePts },
        [pscustomobject]@{ Ab = $homeAb; Pts = $homePts; Opp = $awayPts })) {

        $roster = $null
        if ($teams.PSObject.Properties.Name -contains $side.Ab) { $roster = $teams.($side.Ab) }
        if (-not $roster) { $missing.Add($side.Ab); continue }

        $ctx = New-Ctx -Pts $side.Pts -OppPts $side.Opp -Total $total

        foreach ($pl in $roster) {
            if (-not $roleTable.ContainsKey($pl.role)) { continue }
            $modelSet = Get-PropSet -Ctx $ctx -Role $pl.role
            $baseSet  = $baseSets[$pl.role]

            foreach ($key in $modelSet.Keys) {
                $proj = [double]$modelSet[$key]
                $base = [double]$baseSet[$key]
                $v = $vol[$key]
                if (-not $v) { continue }
                $sd = [Math]::Max($v.Floor, [Math]::Abs($base) * $v.Cv)

                $lk = ('{0}|{1}' -f $pl.name.Trim().ToLower(), $key.Trim().ToLower())
                $hasBook = $lineMap.ContainsKey($lk)
                $lineVal = if ($hasBook) { $lineMap[$lk] } else { [double]$base }

                $z = ($proj - $lineVal) / $sd
                if ($z -eq 0) { continue }

                $sidePlay = if ($z -gt 0) { 'Over' } else { 'Under' }
                $line = Format-Half -V $lineVal

                $g.Rows.Add([pscustomobject]@{
                    Game    = $g.Matchup
                    Date    = $g.Date
                    Time    = $g.Time
                    Team    = $side.Ab
                    Player  = $pl.name
                    Pos     = $roleTable[$pl.role].Pos
                    Prop    = $key
                    Proj    = [Math]::Round($proj, 1)
                    Line    = $line
                    Src     = if ($hasBook) { 'book' } else { 'est' }
                    Side    = $sidePlay
                    Delta   = [Math]::Round($proj - $lineVal, 1)
                    Z       = [Math]::Round($z, 2)
                    ZRaw    = $z
                    Seq     = ($seq++)
                    Conf    = if ([Math]::Abs($z) -ge 2.2 * $MinZ) { 'SMASH' }
                              elseif ([Math]::Abs($z) -ge 1.55 * $MinZ) { 'PLAY' }
                              elseif ([Math]::Abs($z) -ge $MinZ) { 'LEAN' }
                              else { 'PASS' }
                    Why     = (Get-Reason -Ctx $ctx -BaseCtx $baseCtx -Key $key)
                })
            }
        }
    }

    $games.Add($g)
}

$missing | Sort-Object -Unique | ForEach-Object {
    Write-Host ("  warning: no usage for {0} in {1}" -f $_, (Split-Path -Leaf $Usage)) -ForegroundColor Yellow
}

# -------------------------------------------------------------------- output ---

$selected = New-Object System.Collections.Generic.List[object]
$noEdge = New-Object System.Collections.Generic.List[object]
$seq = 0

foreach ($g in $games) {
    # one market per player: the player's strongest prop cannot be crowded out
    # by a second player at the same position, let alone a second stat.
    $best = @{}
    foreach ($r in $g.Rows) {
        $k = $r.Player
        if (-not $best.ContainsKey($k) -or [Math]::Abs($r.ZRaw) -gt [Math]::Abs($best[$k].ZRaw)) { $best[$k] = $r }
    }
    # Ties on |z| are common (every receiver's z moves with the same game
    # script), so fall back to the roster order the rows were built in. That
    # keeps the board stable between runs and identical to the C# app.
    $ranked = @($best.Values | Sort-Object -Property `
        @{ Expression = { [Math]::Abs($_.ZRaw) }; Descending = $true }, `
        @{ Expression = { $_.Seq }; Descending = $false })

    if ($All) {
        $take = $ranked
    }
    else {
        $take = @($ranked | Where-Object { [Math]::Abs($_.ZRaw) -ge $MinZ } | Select-Object -First $PerGame)
    }
    $g | Add-Member -NotePropertyName Picks -NotePropertyValue @($take) -Force
    $g | Add-Member -NotePropertyName Best -NotePropertyValue $(if ($ranked.Count -gt 0) { $ranked[0] } else { $null }) -Force
    if ($take.Count -eq 0) { $noEdge.Add($g) }
    foreach ($t in $take) { $selected.Add($t) }
}

$targetGames = @($games | Where-Object { $_.Picks.Count -gt 0 })

Write-Host ''
Write-Host '  NFL PLAYER PROP TARGETS' -ForegroundColor Cyan
Write-Host ("  source: {0}" -f $leaf) -ForegroundColor DarkGray
Write-Host ("  usage : {0} (season {1})" -f (Split-Path -Leaf $Usage), $usageDoc.season) -ForegroundColor DarkGray
Write-Host ("  lines : {0}" -f $lineSrc) -ForegroundColor DarkGray
Write-Host ("  rule  : {0} plays per game, |z| >= {1:0.00}; line = book when supplied, else role baseline" -f `
    $(if ($All) { 'all' } else { $PerGame }), $MinZ) -ForegroundColor DarkGray
Write-Host ("  board : {0} of {1} games have a target" -f $targetGames.Count, $games.Count) -ForegroundColor DarkGray
Write-Host ''

foreach ($g in $games) {
    $picks = @($g.Picks)
    if (-not $All -and $picks.Count -eq 0) { continue }

    $awayP = '{0:0.0}%' -f $g.AwayP
    $homeP = '{0:0.0}%' -f $g.HomeP
    Write-Host ("  {0}  {1}  {2:0.0} pts  [{3}]  model {4:+0.0;-0.0;0.0}  win {5} / {6}" -f `
        $g.Time, $g.Matchup, $g.Total, $g.Lean, $g.Margin, $awayP, $homeP) -ForegroundColor Cyan

    $picks | Select-Object Player, Pos,
        @{ n = 'Prop';  e = { $_.Prop } },
        @{ n = 'Proj';  e = { '{0:0.0}' -f $_.Proj } },
        @{ n = 'Line';  e = { $_.Line } },
        @{ n = 'Src';   e = { $_.Src } },
        @{ n = 'Side';  e = { $_.Side } },
        @{ n = 'Edge';  e = { '{0:+0.0;-0.0;0.0}' -f $_.Delta } },
        @{ n = 'z';     e = { '{0:0.00}' -f $_.Z } },
        Conf,
        @{ n = 'Why';   e = { $_.Why } } |
        Format-Table -AutoSize
}

if ($selected.Count -eq 0) {
    Write-Host '  No props cleared the threshold. Lower -MinZ or use -All.' -ForegroundColor Yellow
    Write-Host ''
}

if ($noEdge.Count -gt 0 -and -not $All) {
    Write-Host '  No edge (best prop sits below the threshold)' -ForegroundColor Cyan
    foreach ($g in $noEdge) {
        if ($g.Best) {
            Write-Host ("   - {0} {1}: {2} {3} (z {4:0.00}, proj {5:0.0} vs {6})" -f `
                $g.Matchup, $g.Time, $g.Best.Player, $g.Best.Prop, $g.Best.Z, $g.Best.Proj, $g.Best.Line) -ForegroundColor DarkGray
        }
        else {
            Write-Host ("   - {0} {1}: no usage data" -f $g.Matchup, $g.Time) -ForegroundColor DarkGray
        }
    }
    Write-Host ''
}

$outDir = Join-Path $here 'results'
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
$csvPath = Join-Path $outDir ("nfl-props-{0}.csv" -f $stamp)
$mdPath  = Join-Path $outDir ("nfl-props-{0}.md" -f $stamp)

$selected | Select-Object Date, Time, Game, Team, Player, Pos, Prop, Proj, Line, Src, Side, Delta, Z, Conf, Why |
    Export-Csv -LiteralPath $csvPath -NoTypeInformation -Encoding UTF8

$md = New-Object System.Collections.Generic.List[string]
$md.Add(('# NFL prop targets - {0}' -f $stamp))
$md.Add('')
$lineNote = if ($lineMap.Count -gt 0) {
    ('Book lines from `{0}`; props not in that file fall back to the role baseline.' -f $lineSrc)
}
else {
    'No book lines supplied, so every line is the role baseline.'
}
$md.Add(('Built from `{0}` and `{1}`. {2} A line ending in `*` is estimated. Play the side at that number or better.' -f $leaf, (Split-Path -Leaf $Usage), $lineNote))
$md.Add('')
$md.Add('## Board')
$md.Add('')
$md.Add('| Time ET | Game | Total | Lean | Best target | Side | z |')
$md.Add('|---|---|---|---|---|---|---|')
foreach ($g in ($targetGames | Sort-Object -Property @{ Expression = { [Math]::Abs($_.Best.ZRaw) }; Descending = $true })) {
    $b = $g.Best
    $bl = if ($b.Src -eq 'est') { $b.Line + '*' } else { $b.Line }
    $md.Add(('| {0} | {1} | {2:0.0} | {3} | {4} ({5}) | **{6} {7}** | {8:0.00} |' -f `
        $g.Time, $g.Matchup, $g.Total, $g.Lean, $b.Player, $b.Prop, $b.Side, $bl, $b.Z))
}
$md.Add('')
$md.Add('## By game')
$md.Add('')

foreach ($g in $games) {
    $picks = @($g.Picks)
    $md.Add(('## {0} - {1} ET' -f $g.Matchup, $g.Time))
    $md.Add('')
    $md.Add(('Total {0:0.0} ({1}) | model margin {2:+0.0;-0.0;0.0} | win prob {3:0.0}% / {4:0.0}%' -f `
        $g.Total, $g.Lean, $g.Margin, $g.AwayP, $g.HomeP))
    $md.Add('')
    if ($picks.Count -eq 0) {
        if ($g.Best) {
            $bl = if ($g.Best.Src -eq 'est') { $g.Best.Line + '*' } else { $g.Best.Line }
            $md.Add(('No prop clears the threshold. Closest: **{0}** {1} {2} (proj {3:0.0} vs line {4}, z {5:0.00}).' -f `
                $g.Best.Player, $g.Best.Prop, $g.Best.Side, $g.Best.Proj, $bl, $g.Best.Z))
        }
        else {
            $md.Add('No usage data for this game.')
        }
        $md.Add('')
        continue
    }
    $md.Add('| Player | Pos | Prop | Proj | Line | Play | Edge | z | Conf | Why |')
    $md.Add('|---|---|---|---|---|---|---|---|---|---|')
    foreach ($t in $picks) {
        $tl = if ($t.Src -eq 'est') { $t.Line + '*' } else { $t.Line }
        $md.Add(('| {0} | {1} | {2} | {3:0.0} | {4} | **{5} {4}** | {6:+0.0;-0.0} | {7:0.00} | {8} | {9} |' -f `
            $t.Player, $t.Pos, $t.Prop, $t.Proj, $tl, $t.Side, $t.Delta, $t.Z, $t.Conf, $t.Why))
    }
    $md.Add('')
}

$md.Add(('Generated {0}. Game projections come from the win-probability model; usage shares live in `{1}`. Refresh names and roles before betting.' -f `
    (Get-Date -Format 'yyyy-MM-dd HH:mm'), (Split-Path -Leaf $Usage)))
Set-Content -LiteralPath $mdPath -Value $md -Encoding UTF8

Write-Host ("  CSV  -> {0}" -f $csvPath) -ForegroundColor Green
Write-Host ("  MD   -> {0}" -f $mdPath)  -ForegroundColor Green
Write-Host ''
