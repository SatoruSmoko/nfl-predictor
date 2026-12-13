# Draws assets\app.ico - a white football on the app's deep-green tile.
# GDI+ renders each size; frames are written as 32-bit DIBs (what csc.exe and
# Windows Explorer both accept).
[CmdletBinding()]
param(
    [string]$Out = '',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$root = Split-Path -Parent $here
if (-not $Out) { $Out = Join-Path $root 'assets\app.ico' }

if ((Test-Path -LiteralPath $Out) -and -not $Force) {
    Write-Host ("  icon: {0} (kept)" -f $Out) -ForegroundColor DarkGray
    return
}

$dir = Split-Path -Parent $Out
if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }

function New-RoundRect {
    param([single]$W, [single]$H, [single]$R)
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $R * 2
    $p.AddArc(0, 0, $d, $d, 180, 90)
    $p.AddArc($W - $d, 0, $d, $d, 270, 90)
    $p.AddArc($W - $d, $H - $d, $d, $d, 0, 90)
    $p.AddArc(0, $H - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

function New-IconBitmap {
    param([int]$Size)

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $s = [single]$Size / 256.0

    $pad = [single](4 * $s)
    $rect = New-Object System.Drawing.RectangleF($pad, $pad, (256 * $s - 2 * $pad), (256 * $s - 2 * $pad))
    $rr = New-RoundRect -W $rect.Width -H $rect.Height -R ([single](56 * $s))
    $tile = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF(0, 0)),
        (New-Object System.Drawing.PointF(0, $rect.Height)),
        [System.Drawing.Color]::FromArgb(255, 17, 92, 57),
        [System.Drawing.Color]::FromArgb(255, 8, 48, 35))
    $g.TranslateTransform($rect.X, $rect.Y)
    $g.FillPath($tile, $rr)
    $g.ResetTransform()

    $cx = 128 * $s
    $cy = 128 * $s
    $g.TranslateTransform($cx, $cy)
    $g.RotateTransform(-38)

    $ballW = 148 * $s
    $ballH = 92 * $s
    $ball = New-Object System.Drawing.RectangleF((-($ballW / 2)), (-($ballH / 2)), $ballW, $ballH)
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $g.FillEllipse($white, $ball)

    $lacePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 15, 81, 50), [single](7 * $s))
    $lacePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $lacePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawLine($lacePen, 0, (-24 * $s), 0, (24 * $s))

    $rung = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 15, 81, 50), [single](5 * $s))
    $rung.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $rung.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    for ($i = -2; $i -le 2; $i++) {
        $y = $i * 10 * $s
        $half = [single](9 * $s)
        $g.DrawLine($rung, (-$half), $y, $half, $y)
    }

    $g.ResetTransform()
    $g.Dispose()
    $lacePen.Dispose()
    $rung.Dispose()
    $white.Dispose()
    $tile.Dispose()
    $rr.Dispose()
    return $bmp
}

function Get-IconDib {
    param([int]$Size)

    $bmp = New-IconBitmap -Size $Size
    $rect = New-Object System.Drawing.Rectangle(0, 0, $Size, $Size)
    $locked = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $stride = $locked.Stride
    $pixels = New-Object byte[] ($stride * $Size)
    [System.Runtime.InteropServices.Marshal]::Copy($locked.Scan0, $pixels, 0, $pixels.Length)
    $bmp.UnlockBits($locked)
    $bmp.Dispose()

    $xorLen = $Size * $Size * 4
    $maskRow = [int]([Math]::Floor(($Size + 31) / 32) * 4)
    $andLen = $maskRow * $Size
    $imageLen = 40 + $xorLen + $andLen

    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)

    # BITMAPINFOHEADER
    $bw.Write([uint32]40)
    $bw.Write([int32]$Size)
    $bw.Write([int32]($Size * 2))
    $bw.Write([uint16]1)
    $bw.Write([uint16]32)
    $bw.Write([uint32]0)
    $bw.Write([uint32]($xorLen + $andLen))
    $bw.Write([int32]0)
    $bw.Write([int32]0)
    $bw.Write([uint32]0)
    $bw.Write([uint32]0)

    # XOR bitmap, bottom-up BGRA
    for ($y = $Size - 1; $y -ge 0; $y--) {
        $bw.Write($pixels, ($y * $stride), ($Size * 4))
    }

    # AND mask, bottom-up, bit set where alpha is zero
    $mask = New-Object byte[] $andLen
    for ($y = 0; $y -lt $Size; $y++) {
        $srcRow = ($Size - 1 - $y) * $stride
        $dstRow = $y * $maskRow
        for ($x = 0; $x -lt $Size; $x++) {
            $alpha = $pixels[$srcRow + $x * 4 + 3]
            if ($alpha -eq 0) {
                $mask[$dstRow + [int][Math]::Floor($x / 8)] = $mask[$dstRow + [int][Math]::Floor($x / 8)] -bor (1 -shl (7 - ($x % 8)))
            }
        }
    }
    $bw.Write($mask, 0, $andLen)
    $bw.Flush()

    $bytes = $ms.ToArray()
    $bw.Dispose()
    $ms.Dispose()

    return [pscustomobject]@{ Bytes = $bytes; Length = $imageLen }
}

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = @()
foreach ($sz in $sizes) {
    $frames += ,(Get-IconDib -Size $sz)
}

$outStream = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($outStream)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$sizes.Count)

$offset = 6 + (16 * $sizes.Count)
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]
    $data = $frames[$i]
    $dim = if ($sz -ge 256) { 0 } else { $sz }
    $bw.Write([byte]$dim)
    $bw.Write([byte]$dim)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]32)
    $bw.Write([uint32]$data.Bytes.Length)
    $bw.Write([uint32]$offset)
    $offset += $data.Bytes.Length
}
foreach ($data in $frames) { $bw.Write($data.Bytes) }
$bw.Flush()

[System.IO.File]::WriteAllBytes($Out, $outStream.ToArray())
$bw.Dispose()
$outStream.Dispose()

Write-Host ("  icon: {0} ({1} sizes)" -f $Out, $sizes.Count) -ForegroundColor Green
