# Builds dist\NFL Predictor.exe with the .NET Framework compiler that ships
# with Windows. No SDK, no downloads.
[CmdletBinding()]
param(
    [switch]$NoShortcut,
    [switch]$Verify,
    [switch]$Run
)

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $csc)) { throw 'The .NET Framework C# compiler (csc.exe) was not found.' }

$srcDir = Join-Path $here 'src\NflPredictor'
$dist   = Join-Path $here 'dist'
$assets = Join-Path $here 'assets'
$icon   = Join-Path $assets 'app.ico'
$exe    = Join-Path $dist 'NFL Predictor.exe'

if (-not (Test-Path -LiteralPath $dist)) { New-Item -ItemType Directory -Path $dist | Out-Null }

& (Join-Path $here 'tools\New-AppIcon.ps1') -Out $icon | Out-Null

$sources = @(
    'Model.cs',
    'PropsModel.cs',
    'Output.cs',
    'Settings.cs',
    'MainForm.cs',
    'Program.cs',
    'AssemblyInfo.cs'
) | ForEach-Object { Join-Path $srcDir $_ }

foreach ($s in $sources) {
    if (-not (Test-Path -LiteralPath $s)) { throw "Missing source file: $s" }
}

$refs = @(
    'System.dll',
    'System.Core.dll',
    'System.Drawing.dll',
    'System.Windows.Forms.dll',
    'System.Web.Extensions.dll'
) | ForEach-Object { '/reference:' + $_ }

$cscArgs = @(
    '/nologo',
    '/target:winexe',
    '/platform:anycpu',
    '/optimize+',
    '/warn:4',
    ('/out:' + $exe),
    ('/win32icon:' + $icon),
    ('/win32manifest:' + (Join-Path $srcDir 'app.manifest'))
) + $refs + $sources

Write-Host '  Compiling...' -ForegroundColor Cyan
$output = & $csc @cscArgs 2>&1
if ($LASTEXITCODE -ne 0) {
    $output | ForEach-Object { Write-Host $_ -ForegroundColor Red }
    throw "csc failed with exit code $LASTEXITCODE"
}
if ($output) { $output | ForEach-Object { Write-Host $_ -ForegroundColor DarkYellow } }

# No .exe.config on purpose: adding a configSections block makes the framework's
# JavaScriptSerializer fail to initialise. DPI awareness lives in app.manifest.
$stale = Join-Path $dist 'NFL Predictor.exe.config'
if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Force }

$info = Get-Item -LiteralPath $exe
Write-Host ('  Built {0} ({1:N0} bytes) at {2}' -f $info.Name, $info.Length, $info.LastWriteTime) -ForegroundColor Green

if ($Verify) {
    & (Join-Path $here 'tools\Verify-Port.ps1') -Quiet
}

if (-not $NoShortcut) {
    & (Join-Path $here 'tools\Install-Shortcuts.ps1') -Quiet
}

if ($Run) {
    Start-Process -FilePath $exe -WorkingDirectory $here
}

Write-Host ''
