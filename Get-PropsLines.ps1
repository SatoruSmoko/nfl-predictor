<#
.SYNOPSIS
    Pulls real NFL player prop lines from The Odds API into a lines CSV.

.DESCRIPTION
    The props model prices every market against a role baseline until it is
    given a book line. This script fetches the markets the model understands
    from The Odds API, takes a consensus line across the bookmakers in the
    requested region, and writes the Player,Prop,Line CSV that Props-NFL.ps1
    (-Lines) and the app's Settings page already read.

    Only players who appear in data\usage-<season>.json are written, using the
    roster spelling, so the CSV always matches the usage file. Names that do
    not resolve (rookies, practice squad, book typos) are reported and skipped.

    One request per game on the slate: the events endpoint is free, then one
    event-odds request per game. Each event request costs
    (markets x regions) credits - see the quota line in the summary.

.PARAMETER ApiKey
    The Odds API key. Defaults to $env:ODDS_API_KEY. Get one at
    https://the-odds-api.com/#get-access (500 credits/month free).

.PARAMETER Data
    Slate JSON whose games should be priced. Defaults to the newest slate in
    data\.

.PARAMETER Usage
    Usage/roster JSON used to match book names to the model's player names.
    Defaults to data\usage-<season>.json for the slate season.

.PARAMETER Out
    CSV to write. Defaults to data\props-lines-<slate leaf>.csv.

.PARAMETER Markets
    Comma-separated market keys. Defaults to every market the props model
    prices. Use player_pass_yds for a passing-only refresh (cheaper).

.PARAMETER Regions
    Bookmaker region(s) to sample, default us. Ignored when -Bookmakers is set.

.PARAMETER Bookmakers
    Comma-separated bookmaker keys (draftkings,fanduel,...). Overrides -Regions.

.PARAMETER MinBooks
    Drop a line unless at least this many bookmakers posted it. Default 1.

.PARAMETER FixtureDir
    Offline mode: read events.json and event-<id>.json from this folder
    instead of calling the API. Used by tools\Test-LinesFetch.ps1.

.EXAMPLE
    .\Get-PropsLines.ps1 -ApiKey $env:ODDS_API_KEY
.EXAMPLE
    .\Get-PropsLines.ps1 -Markets player_pass_yds,player_pass_tds -Bookmakers draftkings,fanduel
#>
[CmdletBinding()]
param(
    [string]$ApiKey = $env:ODDS_API_KEY,
    [string]$Data = '',
    [string]$Usage = '',
    [string]$Out = '',
    [string[]]$Markets = @(),
    [string]$Regions = 'us',
    [string]$Bookmakers = '',
    [int]$MinBooks = 1,
    [string]$FixtureDir = ''
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

# One clean line on stderr, no PowerShell stack trace: the app shows it in the
# status bar and the CLI user just sees the reason.
trap {
    [Console]::Error.WriteLine('error: ' + $_.Exception.Message)
    exit 1
}

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }

# app prop name -> The Odds API market key. Order sets the CSV order.
$marketMap = [ordered]@{
    'Pass yds' = 'player_pass_yds'
    'Pass TD'  = 'player_pass_tds'
    'INT'      = 'player_pass_interceptions'
    'Rush yds' = 'player_rush_yds'
    'Carries'  = 'player_rush_attempts'
    'Rec'      = 'player_receptions'
    'Rec yds'  = 'player_reception_yds'
    'Rush TD'  = 'player_rush_tds'
    'Rec TD'   = 'player_reception_tds'
}
$apiToProp = @{}
$propToApi = @{}
foreach ($k in $marketMap.Keys) {
    $apiToProp[$marketMap[$k]] = $k
    $propToApi[$k] = $marketMap[$k]
}

if (-not $Markets -or $Markets.Count -eq 0) {
    $wantedMarkets = @($marketMap.Values)
} else {
    $wantedMarkets = @($Markets | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    foreach ($m in $wantedMarkets) {
        if (-not $apiToProp.ContainsKey($m)) {
            throw ("Unknown market '{0}'. Valid keys: {1}" -f $m, ($marketMap.Values -join ', '))
        }
    }
}

# ------------------------------------------------------------------ inputs ---

if (-not $Data) {
    $cand = Get-ChildItem -LiteralPath (Join-Path $here 'data') -Filter *.json -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch '^(h2h|usage|props-lines)' } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $cand) { throw 'No slate JSON in data\. Pass -Data <slate.json>.' }
    $Data = $cand.FullName
}
if (-not (Test-Path -LiteralPath $Data)) { throw "Slate not found: $Data" }

$slate = Get-Content -LiteralPath $Data -Raw | ConvertFrom-Json
if (-not $slate.games) { throw "Slate has no games: $Data" }

if (-not $Usage) {
    $Usage = Join-Path $here ('data\usage-{0}.json' -f $slate.season)
    if (-not (Test-Path -LiteralPath $Usage)) {
        $cand = Get-ChildItem -LiteralPath (Join-Path $here 'data') -Filter 'usage-*.json' |
            Sort-Object Name | Select-Object -Last 1
        if ($cand) { $Usage = $cand.FullName }
    }
}
if (-not (Test-Path -LiteralPath $Usage)) { throw "Usage file not found: $Usage" }

if (-not $Out) {
    $leaf = [IO.Path]::GetFileNameWithoutExtension($Data)
    $Out = Join-Path $here ('data\props-lines-{0}.csv' -f $leaf)
}
$outDir = Split-Path -Parent $Out
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

# ------------------------------------------------------------------ helpers ---

$foldQuotes = @(0x2018, 0x2019, 0x201C, 0x201D)
$foldDashes = @(0x2013, 0x2014)

function Get-NameKey {
    param([string]$Name)
    if (-not $Name) { return '' }
    $s = $Name.Trim().ToLowerInvariant()
    foreach ($cp in $foldQuotes) { $s = $s.Replace([string][char]$cp, '') }
    foreach ($cp in $foldDashes) { $s = $s.Replace([string][char]$cp, '-') }
    $s = $s.Replace("'", '').Replace('.', '')
    $s = $s -replace '\s+(jr|sr|ii|iii|iv|v)$', ''
    $s = $s -replace '[^a-z0-9]', ''
    return $s
}

# Team names drift between feeds (LA vs Los Angeles vs St. Louis), so match on
# the mascot: the last word of the full name. No two NFL teams share one.
function Get-TeamKey {
    param([string]$Name)
    if (-not $Name) { return '' }
    $s = ($Name -replace '[^A-Za-z0-9 ]', ' ').Trim()
    if (-not $s) { return '' }
    $parts = @($s -split '\s+')
    return $parts[$parts.Length - 1].ToLowerInvariant()
}

# Last name after dropping suffix tokens. Without this "Marvin Harrison Jr."
# yields "jr", and every unresolved player falls back onto that one roster row.
function Get-LastNameKey {
    param([string]$Name)
    if (-not $Name) { return '' }
    $parts = @($Name -split '\s+' | Where-Object { $_ -and $_ -notmatch '^(?i)(jr|sr|ii|iii|iv|v)\.?$' })
    if ($parts.Count -eq 0) { return '' }
    return Get-NameKey $parts[$parts.Count - 1]
}

function Get-FirstNameKey {
    param([string]$Name)
    if (-not $Name) { return '' }
    $parts = @($Name -split '\s+' | Where-Object { $_ -and $_ -notmatch '^(?i)(jr|sr|ii|iii|iv|v)\.?$' })
    if ($parts.Count -eq 0) { return '' }
    return Get-NameKey $parts[0]
}

# The last-name fallback is for middle-name/suffix drift, not for a different
# player who happens to share a surname. "Mitchell Evans" must not become
# "Mike Evans", and "Savion Williams" must not become "Kyren Williams".
function Test-FirstNameMatch {
    param([string]$BookFirst, [string]$RosterName)
    $r = Get-FirstNameKey $RosterName
    if (-not $BookFirst -or -not $r) { return $false }
    if ($BookFirst -eq $r) { return $true }
    if ($BookFirst.Length -eq 1) { return $r.StartsWith($BookFirst) }
    if ($r.Length -ge 3 -and $r.StartsWith($BookFirst)) { return $true }
    if ($BookFirst.Length -ge 3 -and $BookFirst.StartsWith($r)) { return $true }
    return $false
}

function Get-Header {
    param($Headers, [string]$Name)
    if (-not $Headers) { return '' }
    foreach ($k in $Headers.Keys) {
        if ($k -ieq $Name) { return [string]$Headers[$k] }
    }
    return ''
}

$headers = @{ 'User-Agent' = 'NFL-Predictor/1.0 (Get-PropsLines.ps1)'; 'Accept' = 'application/json' }

function Invoke-Odds {
    param([string]$Uri, [string]$Label)
    $attempt = 0
    while ($true) {
        $attempt++
        try {
            $resp = Invoke-WebRequest -Uri $Uri -Headers $headers -UseBasicParsing -TimeoutSec 60
            $script:remaining = Get-Header $resp.Headers 'x-requests-remaining'
            $script:usedLast  = Get-Header $resp.Headers 'x-requests-last'
            $script:usedTotal = Get-Header $resp.Headers 'x-requests-used'
            return ($resp.Content | ConvertFrom-Json)
        }
        catch {
            $status = 0
            try { $status = [int]$_.Exception.Response.StatusCode } catch { }
            if ($attempt -lt 3 -and ($status -eq 0 -or $status -eq 429 -or $status -ge 500)) {
                Start-Sleep -Seconds 2
                continue
            }
            $detail = $_.ErrorDetails.Message
            if (-not $detail) { $detail = $_.Exception.Message }
            if ($detail.Length -gt 300) { $detail = $detail.Substring(0, 300) }
            throw ("{0} failed (HTTP {1}): {2}" -f $Label, $status, $detail)
        }
    }
}

# ------------------------------------------------------------------- roster ---

$usageDoc = Get-Content -LiteralPath $Usage -Raw | ConvertFrom-Json
if (-not $usageDoc.teams) { throw "Usage file has no teams block: $Usage" }

$abbrToTeamKey = @{}
$abbrToName = @{}
foreach ($g in @($slate.games)) {
    foreach ($t in @($g.away, $g.home)) {
        if (-not $t) { continue }
        $abbrToTeamKey[[string]$t.abbr] = Get-TeamKey $t.team
        $abbrToName[[string]$t.abbr] = [string]$t.team
    }
}

$roster = New-Object System.Collections.Generic.List[object]
foreach ($p in $usageDoc.teams.PSObject.Properties) {
    $abbr = $p.Name
    foreach ($player in @($p.Value)) {
        if (-not $player.name) { continue }
        $roster.Add([pscustomobject]@{
            Name      = [string]$player.name
            Role      = [string]$player.role
            Abbr      = $abbr
            TeamKey   = $(if ($abbrToTeamKey.ContainsKey($abbr)) { $abbrToTeamKey[$abbr] } else { '' })
            Key       = (Get-NameKey $player.name)
            LastKey   = (Get-LastNameKey $player.name)
        })
    }
}

$rosterByKey = @{}
foreach ($r in $roster) {
    if (-not $r.Key) { continue }
    if (-not $rosterByKey.ContainsKey($r.Key)) { $rosterByKey[$r.Key] = New-Object System.Collections.Generic.List[object] }
    $rosterByKey[$r.Key].Add($r)
}

function Resolve-Player {
    param([string]$Name, [string[]]$TeamKeys)
    $key = Get-NameKey $Name
    if (-not $key) { return $null }

    if ($rosterByKey.ContainsKey($key)) {
        $hits = [object[]]($rosterByKey[$key])
        $sameTeam = @($hits | Where-Object { $TeamKeys -contains $_.TeamKey })
        if ($sameTeam.Count -eq 1) { return $sameTeam[0] }
    }

    # Suffix or middle-name drift: fall back to a unique last name on the two
    # rosters in this game. Never match a name from another team: a book listing
    # a player the roster still has elsewhere is a stale depth chart, and the
    # line must not be applied to the wrong game. The first name must also
    # agree, or two different players with the same surname collide.
    $last = Get-LastNameKey $Name
    if (-not $last) { return $null }
    $first = Get-FirstNameKey $Name
    $sameTeam = @($roster | Where-Object {
        $_.LastKey -eq $last -and
        $TeamKeys -contains $_.TeamKey -and
        (Test-FirstNameMatch $first $_.Name)
    })
    if ($sameTeam.Count -eq 1) { return $sameTeam[0] }
    return $null
}

function Format-Line {
    param([double]$Value)
    return $Value.ToString('0.0#', [Globalization.CultureInfo]::InvariantCulture)
}

# ------------------------------------------------------------------- events ---

$sport = 'americanfootball_nfl'
$base = 'https://api.the-odds-api.com/v4'
$requests = 0
$failed = 0
$quotaUsed = 0
$script:remaining = ''
$script:usedLast = ''
$script:usedTotal = ''

Write-Host ("  slate: {0} ({1} game(s))" -f (Split-Path -Leaf $Data), @($slate.games).Count) -ForegroundColor Cyan

if ($FixtureDir) {
    $eventsPath = Join-Path $FixtureDir 'events.json'
    if (-not (Test-Path -LiteralPath $eventsPath)) { throw "Fixture not found: $eventsPath" }
    $events = Get-Content -LiteralPath $eventsPath -Raw | ConvertFrom-Json
    $events = @($events)
    Write-Host ("  fixture mode: {0}" -f $FixtureDir) -ForegroundColor DarkGray
} else {
    if (-not $ApiKey) {
        throw 'No API key. Set $env:ODDS_API_KEY, pass -ApiKey, or put the key in the app''s Settings tab (https://the-odds-api.com/#get-access).'
    }
    $uri = '{0}/sports/{1}/events?apiKey={2}' -f $base, $sport, [Uri]::EscapeDataString($ApiKey)
    Write-Host '  listing NFL events...' -ForegroundColor DarkGray
    try {
        $events = Invoke-Odds -Uri $uri -Label 'events request'
        $events = @($events)
    } catch {
        $failed++
        throw
    }
    $requests++
}

$wantedTeams = @{}
$wantedPairs = @{}
$slateDays = New-Object System.Collections.Generic.List[datetime]
foreach ($g in @($slate.games)) {
    foreach ($t in @($g.away, $g.home)) {
        if (-not $t) { continue }
        $k = Get-TeamKey $t.team
        if ($k) { $wantedTeams[$k] = [string]$t.team }
    }
    $ak = Get-TeamKey $g.away.team
    $hk = Get-TeamKey $g.home.team
    if ($ak -and $hk) {
        $wantedPairs[('{0}|{1}' -f $ak, $hk)] = $true
        $wantedPairs[('{0}|{1}' -f $hk, $ak)] = $true
    }
    $day = [datetime]::MinValue
    if ([datetime]::TryParse([string]$g.date, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$day)) {
        $slateDays.Add($day.Date)
    }
}
$gameCount = @($slate.games).Count

$matched = New-Object System.Collections.Generic.List[object]
foreach ($e in $events) {
    if (-not $e) { continue }
    $hk = Get-TeamKey $e.home_team
    $ak = Get-TeamKey $e.away_team
    if (-not $wantedPairs.ContainsKey(('{0}|{1}' -f $ak, $hk))) { continue }

    # The same pairing shows up again in later weeks. Only take events inside
    # this slate's kickoff window, or the request budget goes on games that
    # have no props posted yet.
    if ($slateDays.Count -gt 0 -and $e.commence_time) {
        $when = [datetime]::MinValue
        if ([datetime]::TryParse([string]$e.commence_time, [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$when)) {
            $inWindow = $false
            foreach ($d in $slateDays) {
                if ([Math]::Abs(($when.Date - $d).TotalDays) -le 1) { $inWindow = $true; break }
            }
            if (-not $inWindow) { continue }
        }
    }
    $matched.Add($e)
}
Write-Host ("  events: {0} matched of {1} game(s) in the slate" -f $matched.Count, $gameCount) -ForegroundColor DarkGray

if ($matched.Count -lt $gameCount) {
    $foundPairs = @{}
    foreach ($e in $matched) {
        $foundPairs[('{0}|{1}' -f (Get-TeamKey $e.away_team), (Get-TeamKey $e.home_team))] = $true
    }
    foreach ($g in @($slate.games)) {
        $a = Get-TeamKey $g.away.team
        $h = Get-TeamKey $g.home.team
        if (-not $foundPairs.ContainsKey(('{0}|{1}' -f $a, $h))) {
            Write-Host ("  no event listed: {0} @ {1} ({2}) - already played or not posted" -f `
                $g.away.team, $g.home.team, $g.date) -ForegroundColor DarkYellow
        }
    }
}

if ($matched.Count -eq 0) {
    throw 'No slate games are listed by the odds feed yet. Books usually post player props a few days before kickoff; try again later.'
}

# ------------------------------------------------------------------- parse ---

$samples = @{}   # "playerkey|prop" -> list of @{ Name; Prop; Point; Book }
$seenBook = @{}
$allBooks = @{}
$marketList = $wantedMarkets -join ','
$regionCount = @($Regions -split ',' | Where-Object { $_.Trim() }).Count
if ($regionCount -lt 1) { $regionCount = 1 }
$computedCost = $wantedMarkets.Count * $regionCount

foreach ($e in $matched) {
    $label = '{0} @ {1}' -f $e.away_team, $e.home_team
    if ($FixtureDir) {
        $docPath = Join-Path $FixtureDir ('event-{0}.json' -f $e.id)
        if (-not (Test-Path -LiteralPath $docPath)) { Write-Host ("  {0}: no fixture, skipped" -f $label) -ForegroundColor DarkYellow; $failed++; continue }
        $doc = Get-Content -LiteralPath $docPath -Raw | ConvertFrom-Json
    } else {
        $query = 'markets={0}&oddsFormat=american' -f [Uri]::EscapeDataString($marketList)
        if ($Bookmakers) { $query += '&bookmakers=' + [Uri]::EscapeDataString($Bookmakers) }
        else { $query += '&regions=' + [Uri]::EscapeDataString($Regions) }
        $uri = '{0}/sports/{1}/events/{2}/odds?{3}&apiKey={4}' -f $base, $sport, $e.id, $query, [Uri]::EscapeDataString($ApiKey)
        try {
            $doc = Invoke-Odds -Uri $uri -Label $label
        } catch {
            $failed++
            Write-Host ('  {0}: {1}' -f $label, $_.Exception.Message) -ForegroundColor Red
            continue
        }
        $requests++
        if ($script:usedLast) { $quotaUsed += [int]$script:usedLast } else { $quotaUsed += $computedCost }
    }

    $rowCount = 0
    foreach ($book in @($doc.bookmakers)) {
        if (-not $book) { continue }
        $bookKey = [string]$book.key
        $allBooks[$bookKey] = $true
        foreach ($mkt in @($book.markets)) {
            if (-not $mkt) { continue }
            $prop = $apiToProp[[string]$mkt.key]
            if (-not $prop) { continue }
            foreach ($o in @($mkt.outcomes)) {
                if (-not $o -or -not $o.description) { continue }
                if ($null -eq $o.point) { continue }
                $pk = Get-NameKey $o.description
                if (-not $pk) { continue }
                $point = [double]$o.point
                $dedupe = '{0}|{1}|{2}|{3}' -f $pk, $prop, $bookKey, (Format-Line $point)
                if ($seenBook.ContainsKey($dedupe)) { continue }
                $seenBook[$dedupe] = $true

                $bucket = '{0}|{1}' -f $pk, $prop
                if (-not $samples.ContainsKey($bucket)) { $samples[$bucket] = New-Object System.Collections.Generic.List[object] }
                $samples[$bucket].Add([pscustomobject]@{
                    Name    = [string]$o.description
                    Prop    = $prop
                    Point   = $point
                    Book    = $bookKey
                    EventId = [string]$e.id
                })
                $rowCount++
            }
        }
    }
    Write-Host ('  {0}: {1} price(s)' -f $label, $rowCount) -ForegroundColor DarkGray
}

# --------------------------------------------------------------- consensus ---

$teamKeysByPair = @{}
foreach ($e in $matched) {
    $teamKeysByPair[[string]$e.id] = @((Get-TeamKey $e.home_team), (Get-TeamKey $e.away_team))
}

$rows = New-Object System.Collections.Generic.List[object]
$unmatched = @{}
$lowBooks = 0

foreach ($bucket in $samples.Keys) {
    $list = [object[]]($samples[$bucket])
    if ($list.Count -lt $MinBooks) { $lowBooks++; continue }

    $values = @($list | ForEach-Object { $_.Point })
    $sorted = @($values | Sort-Object)
    $half = [int][Math]::Floor($sorted.Count / 2)
    $median = if ($sorted.Count % 2 -eq 1) { $sorted[$half] } else { ($sorted[$half - 1] + $sorted[$half]) / 2 }

    $chosen = $null
    $chosenCount = -1
    foreach ($v in @($values | Sort-Object -Unique)) {
        $c = @($values | Where-Object { $_ -eq $v }).Count
        if ($c -gt $chosenCount) { $chosen = $v; $chosenCount = $c; continue }
        if ($c -eq $chosenCount -and [Math]::Abs($v - $median) -lt [Math]::Abs($chosen - $median)) {
            $chosen = $v; $chosenCount = $c
        }
    }

    $sample = $list[0]
    $books = @($list | Where-Object { $_.Point -eq $chosen } | ForEach-Object { $_.Book } | Sort-Object -Unique)

    # Resolve inside this event's two rosters: book feeds list the matchup a
    # player belongs to, so a same-name player on another team must not win.
    $resolved = Resolve-Player -Name $sample.Name -TeamKeys $teamKeysByPair[$sample.EventId]
    if (-not $resolved) {
        if (-not $unmatched.ContainsKey($sample.Name)) { $unmatched[$sample.Name] = $sample.Prop }
        continue
    }

    $rows.Add([pscustomobject][ordered]@{
        Player = $resolved.Name
        Prop   = $sample.Prop
        Line   = (Format-Line $chosen)
        Books  = $books.Count
        Min    = (Format-Line ($sorted[0]))
        Max    = (Format-Line ($sorted[$sorted.Count - 1]))
        Team   = $resolved.Abbr
        Market = $propToApi[$sample.Prop]
    })
}

# Two raw spellings can resolve to one roster player (suffix or middle-name
# drift). Keep the best-supported row so each player/prop appears once.
$best = @{}
foreach ($r in $rows) {
    $k = $r.Player + '|' + $r.Prop
    if (-not $best.ContainsKey($k) -or $r.Books -gt $best[$k].Books) { $best[$k] = $r }
}
$unique = New-Object System.Collections.Generic.List[object]
foreach ($v in $best.Values) { $unique.Add($v) }
$rows = $unique

# ------------------------------------------------------------------- write ---

if ($rows.Count -eq 0) {
    throw ('No prop lines returned ({0} player/market pair(s) seen, none matched the roster). Books may not have posted this slate yet.' -f $samples.Count)
}

$order = @{}
$i = 0
foreach ($k in $marketMap.Keys) { $order[$k] = $i++ }
$sortedRows = @($rows | Sort-Object -Property Team, Player, @{ Expression = { $order[$_.Prop] } })
$sortedRows | Export-Csv -LiteralPath $Out -NoTypeInformation -Encoding UTF8

# ----------------------------------------------------------------- summary ---

Write-Host ''
if ($FixtureDir) {
    Write-Host ("  {0} event(s), {1} failed  |  {2} line(s) from {3} market(s)" -f $matched.Count, $failed, $rows.Count, $wantedMarkets.Count) -ForegroundColor DarkGray
} else {
    Write-Host ("  {0} request(s), {1} failed  |  quota: {2} credit(s) {3}" -f `
        $requests, $failed, $quotaUsed,
        $(if ($script:remaining) { "($script:remaining remaining)" } else { '' })) -ForegroundColor DarkGray
    Write-Host ("  {0} line(s) from {1} market(s), {2} bookmaker(s) in {3}" -f `
        $rows.Count, $wantedMarkets.Count, $allBooks.Count, $Regions) -ForegroundColor DarkGray
}
if ($lowBooks -gt 0) {
    Write-Host ("  {0} line(s) skipped: fewer than {1} book(s)" -f $lowBooks, $MinBooks) -ForegroundColor DarkYellow
}
if ($unmatched.Count -gt 0) {
    $names = @($unmatched.Keys | Sort-Object)
    $extra = ''
    if ($names.Count -gt 6) { $extra = (', +{0} more' -f ($names.Count - 6)) }
    Write-Host ("  {0} name(s) not in the usage rosters: {1}{2}" -f `
        $unmatched.Count, (($names | Select-Object -First 6) -join ', '), $extra) -ForegroundColor DarkYellow
}
Write-Host ("  {0} line(s) -> {1}" -f $rows.Count, $Out) -ForegroundColor Green
