# Cross-checks the C# port against the PowerShell scripts on the current slate.
# Both sides run with -All, then every CSV cell is compared.
[CmdletBinding()]
param(
    [string]$Slate = '',
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$root = Split-Path -Parent $here

if (-not $Slate) {
    $Slate = Get-ChildItem (Join-Path $root 'data') -Filter '*.json' |
        Where-Object { $_.Name -notmatch '^(h2h|usage)' } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Slate) { throw 'No slate file found.' }

$sc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$srcDir = Join-Path $root 'src\NflPredictor'
$tmp = Join-Path $env:TEMP ('nfl-verify-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp | Out-Null
$csOut = Join-Path $tmp 'cs'
New-Item -ItemType Directory -Path $csOut | Out-Null
$exe = Join-Path $tmp 'Verify.exe'

if (-not $Quiet) { Write-Host '  verify: running PowerShell model...' -ForegroundColor DarkGray }
& (Join-Path $root 'Predict-NFL.ps1') -Data $Slate -All *> (Join-Path $tmp 'ps-predict.log')
& (Join-Path $root 'Props-NFL.ps1') -File (Join-Path $root 'results\nfl-predictions-all.csv') -All *> (Join-Path $tmp 'ps-props.log')

if (-not $Quiet) { Write-Host '  verify: compiling C# harness...' -ForegroundColor DarkGray }
$sources = @('Model.cs', 'PropsModel.cs', 'Output.cs') | ForEach-Object { Join-Path $srcDir $_ }
$verifySrc = Join-Path $here 'Verify\Verify.cs'
$cscArgs = @(
    '/nologo', '/target:exe', '/platform:anycpu', '/optimize+',
    ('/out:' + $exe),
    '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Web.Extensions.dll'
) + $sources + @($verifySrc)
$compile = & $sc @cscArgs 2>&1
if ($LASTEXITCODE -ne 0) { $compile | ForEach-Object { Write-Host $_ -ForegroundColor Red }; throw 'verify harness failed to compile' }

$usage = Join-Path $root 'data\usage-2026.json'
& $exe $Slate $usage $csOut 'all' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'verify harness failed to run' }

function Read-CsvRows { param([string]$Path)
    return @(Import-Csv -LiteralPath $Path)
}

function Compare-Rows {
    param(
        [string]$Label,
        [string]$ExpectedPath,
        [string]$ActualPath,
        [string[]]$Keys,
        [string[]]$Numeric
    )

    $expected = Read-CsvRows $ExpectedPath
    $actual = Read-CsvRows $ActualPath

    if ($expected.Count -ne $actual.Count) {
        throw ("{0}: row count differs (PowerShell {1}, C# {2})" -f $Label, $expected.Count, $actual.Count)
    }

    $keyOf = {
        param($row)
        ($Keys | ForEach-Object { [string]$row.$_ }) -join '|'
    }

    $map = @{}
    foreach ($r in $expected) { $map[(& $keyOf $r)] = $r }

    $problems = New-Object System.Collections.Generic.List[string]
    foreach ($a in $actual) {
        $k = & $keyOf $a
        if (-not $map.ContainsKey($k)) {
            $problems.Add(("{0}: missing in PowerShell output" -f $k))
            continue
        }
        $e = $map[$k]
        foreach ($prop in $e.PSObject.Properties.Name) {
            if ($a.PSObject.Properties.Name -notcontains $prop) {
                $problems.Add(("{0}: column {1} missing in C#" -f $k, $prop))
                continue
            }
            $ev = [string]$e.$prop
            $av = [string]$a.$prop
            if ($Numeric -contains $prop) {
                $ed = 0.0; $ad = 0.0
                $okE = [double]::TryParse($ev, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$ed)
                $okA = [double]::TryParse($av, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$ad)
                if (-not $okE -or -not $okA) {
                    if ($ev -ne $av) { $problems.Add(("{0}.{1}: '{2}' vs '{3}'" -f $k, $prop, $ev, $av)) }
                }
                elseif ([Math]::Abs($ed - $ad) -gt 0.000001) {
                    $problems.Add(("{0}.{1}: {2} vs {3}" -f $k, $prop, $ev, $av))
                }
            }
            elseif ($ev -ne $av) {
                $problems.Add(("{0}.{1}: '{2}' vs '{3}'" -f $k, $prop, $ev, $av))
            }
        }
    }

    if ($problems.Count -gt 0) {
        $problems | Select-Object -First 12 | ForEach-Object { Write-Host ("    " + $_) -ForegroundColor Red }
        throw ("{0}: {1} difference(s)" -f $Label, $problems.Count)
    }

    if (-not $Quiet) {
        Write-Host ("  verify {0}: {1} rows match" -f $Label, $expected.Count) -ForegroundColor Green
    }
}

$predNumeric = @('PickWinP','ExpMargin','ProjAway','ProjHome','ExpTotal','TzAdj','AwayWinP','HomeWinP','MarketP','Edge','VigPct')
$propsNumeric = @('Proj','Delta','Z')

Compare-Rows -Label 'predictions' `
    -ExpectedPath (Join-Path $root 'results\nfl-predictions-all.csv') `
    -ActualPath (Join-Path $csOut 'nfl-predictions-all.csv') `
    -Keys @('Date','Time','Matchup') -Numeric $predNumeric

Compare-Rows -Label 'props' `
    -ExpectedPath (Join-Path $root 'results\nfl-props-all.csv') `
    -ActualPath (Join-Path $csOut 'nfl-props-all.csv') `
    -Keys @('Game','Player','Prop') -Numeric $propsNumeric

$psDefault = Join-Path $tmp 'ps-props-default.csv'
& (Join-Path $root 'Props-NFL.ps1') -File (Join-Path $root 'results\nfl-predictions-all.csv') *> (Join-Path $tmp 'ps-props-default.log')
Copy-Item -LiteralPath (Join-Path $root 'results\nfl-props-all.csv') -Destination $psDefault -Force

Compare-Rows -Label 'props board' `
    -ExpectedPath $psDefault `
    -ActualPath (Join-Path $csOut 'default\nfl-props-all.csv') `
    -Keys @('Game','Player','Prop') -Numeric $propsNumeric

Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
if (-not $Quiet) { Write-Host '  verify: port matches the PowerShell model' -ForegroundColor Green }
