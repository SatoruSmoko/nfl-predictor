# Puts "NFL Predictor" on the desktop and in the Start menu.
[CmdletBinding()]
param([switch]$Quiet)

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$root = Split-Path -Parent $here
$exe = Join-Path $root 'dist\NFL Predictor.exe'

if (-not (Test-Path -LiteralPath $exe)) { throw "Build the app first: $exe" }

$shell = New-Object -ComObject WScript.Shell

function New-Shortcut {
    param([string]$Path, [string]$Description)

    $link = $shell.CreateShortcut($Path)
    $link.TargetPath = $exe
    $link.WorkingDirectory = $root
    $link.IconLocation = "$exe,0"
    $link.Description = $Description
    $link.WindowStyle = 1
    $link.Save()
    if (-not $Quiet) { Write-Host ("  shortcut: {0}" -f $Path) -ForegroundColor Green }
}

$desktop = [Environment]::GetFolderPath('Desktop')
New-Shortcut -Path (Join-Path $desktop 'NFL Predictor.lnk') -Description 'NFL win probabilities and player props'

$programs = [Environment]::GetFolderPath('Programs')
$startDir = Join-Path $programs 'NFL Predictor'
if (-not (Test-Path -LiteralPath $startDir)) { New-Item -ItemType Directory -Path $startDir | Out-Null }
New-Shortcut -Path (Join-Path $startDir 'NFL Predictor.lnk') -Description 'NFL win probabilities and player props'

if (-not $Quiet) {
    Write-Host ("  start menu: {0}" -f (Join-Path $startDir 'NFL Predictor.lnk')) -ForegroundColor Green
}
