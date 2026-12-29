# Draw the application icon and pack it as a multi-size .ico (PNG entries).
# Usage: pwsh -NoProfile -File scripts/make-icon.ps1
param(
  [string]$OutIco = (Join-Path (Split-Path -Parent $PSScriptRoot) 'assets/agpatch.ico'),
  [string]$OutPng = (Join-Path (Split-Path -Parent $PSScriptRoot) 'assets/icon.png')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function New-RoundedRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-StarPoints([single]$cx, [single]$cy, [single]$outer, [single]$inner, [single]$rotationDeg, [int]$points) {
  $pts = [System.Collections.Generic.List[System.Drawing.PointF]]::new()
  $step = 360.0 / ($points * 2)
  for ($i = 0; $i -lt $points * 2; $i++) {
    $a = ($rotationDeg + $i * $step) * [math]::PI / 180.0
    $r = if ($i % 2 -eq 0) { $outer } else { $inner }
    $pts.Add([System.Drawing.PointF]::new([single]($cx + $r * [math]::Cos($a)), [single]($cy + $r * [math]::Sin($a))))
  }
  return $pts.ToArray()
}

function New-ColorBlend([object[]]$colors, [single[]]$positions) {
  $b = [System.Drawing.Drawing2D.ColorBlend]::new()
  $b.Colors = [System.Drawing.Color[]]$colors
  $b.Positions = $positions
  return $b
}

$S = 1024
$master = New-Object System.Drawing.Bitmap($S, $S, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($master)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)

# Rounded background with a deep indigo -> violet gradient.
$bg = New-RoundedRect 36 36 952 952 212
$bgBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
  [System.Drawing.PointF]::new(120, 60),
  [System.Drawing.PointF]::new(900, 960),
  [System.Drawing.Color]::FromArgb(255, 16, 20, 43),
  [System.Drawing.Color]::FromArgb(255, 109, 40, 217)
)
$bgBrush.InterpolationColors = New-ColorBlend @(
  [System.Drawing.Color]::FromArgb(255, 12, 16, 36),
  [System.Drawing.Color]::FromArgb(255, 43, 30, 110),
  [System.Drawing.Color]::FromArgb(255, 91, 33, 182),
  [System.Drawing.Color]::FromArgb(255, 139, 92, 246)
) @(0.0, 0.42, 0.78, 1.0)
$g.FillPath($bgBrush, $bg)

# Soft top-left highlight.
$hl = [System.Drawing.Drawing2D.GraphicsPath]::new()
$hl.AddEllipse(-120, -260, 900, 620)
$hlBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
  [System.Drawing.PointF]::new(0, 0),
  [System.Drawing.PointF]::new(0, 420),
  [System.Drawing.Color]::FromArgb(70, 255, 255, 255),
  [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
)
$g.SetClip($bg)
$g.FillPath($hlBrush, $hl)
$g.ResetClip()

# Inner border.
$borderPen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(64, 255, 255, 255), 10)
$borderPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$g.DrawPath($borderPen, $bg)

# Orbit ring behind the star.
$orbitPen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(165, 103, 232, 249), 22)
$stack = $g.Save()
$g.TranslateTransform(512, 478)
$g.RotateTransform(-22)
$g.DrawEllipse($orbitPen, -400, -128, 800, 256)
$orbitPen2 = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(70, 255, 255, 255), 7)
$g.DrawEllipse($orbitPen2, -400, -128, 800, 256)
$g.Restore($stack)

# Small planet on the orbit.
$t = -0.42
$lx = 400 * [math]::Cos($t)
$ly = 128 * [math]::Sin($t)
$ang = -22 * [math]::PI / 180.0
$px = 512 + $lx * [math]::Cos($ang) - $ly * [math]::Sin($ang)
$py = 478 + $lx * [math]::Sin($ang) + $ly * [math]::Cos($ang)
$glow = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(80, 103, 232, 249))
$g.FillEllipse($glow, [single]($px - 46), [single]($py - 46), 92, 92)
$dot = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(255, 224, 242, 254))
$g.FillEllipse($dot, [single]($px - 22), [single]($py - 22), 44, 44)

# Star: soft shadow, gold gradient fill, bright rim.
[System.Drawing.PointF[]]$starPoints = New-StarPoints 512 486 278 120 -90 5
[System.Drawing.PointF[]]$shadowPoints = New-StarPoints 512 512 278 120 -90 5
$shadowBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(70, 0, 0, 0))
$g.FillPolygon($shadowBrush, $shadowPoints)

$starBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
  [System.Drawing.PointF]::new(300, 220),
  [System.Drawing.PointF]::new(700, 760),
  [System.Drawing.Color]::FromArgb(255, 254, 240, 138),
  [System.Drawing.Color]::FromArgb(255, 245, 158, 11)
)
$starBrush.InterpolationColors = New-ColorBlend @(
  [System.Drawing.Color]::FromArgb(255, 255, 251, 235),
  [System.Drawing.Color]::FromArgb(255, 253, 224, 71),
  [System.Drawing.Color]::FromArgb(255, 245, 158, 11),
  [System.Drawing.Color]::FromArgb(255, 217, 119, 6)
) @(0.0, 0.32, 0.72, 1.0)
$g.FillPolygon($starBrush, $starPoints)

$rimPen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(120, 255, 255, 255), 8)
$rimPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$g.DrawPolygon($rimPen, $starPoints)

# Small sparkles.
function Draw-Sparkle([System.Drawing.Graphics]$gr, [single]$cx, [single]$cy, [single]$r, [int]$alpha) {
  [System.Drawing.PointF[]]$pts = New-StarPoints $cx $cy $r ($r * 0.28) 0 4
  $br = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb($alpha, 255, 255, 255))
  $gr.FillPolygon($br, $pts)
  $br.Dispose()
}
Draw-Sparkle $g 792 214 58 235
Draw-Sparkle $g 234 300 36 190
Draw-Sparkle $g 838 690 30 170

$g.Dispose()

$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = @{}
foreach ($sz in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $dg = [System.Drawing.Graphics]::FromImage($bmp)
  $dg.Clear([System.Drawing.Color]::Transparent)
  $dg.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
  $dg.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $dg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $dg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $dg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $attrs = [System.Drawing.Imaging.ImageAttributes]::new()
  $attrs.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $dg.DrawImage($master, [System.Drawing.Rectangle]::new(0, 0, $sz, $sz), 0, 0, $S, $S, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
  $dg.Dispose()
  $ms = [System.IO.MemoryStream]::new()
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngs[$sz] = $ms.ToArray()
  $ms.Dispose()
  $bmp.Dispose()
  $attrs.Dispose()
}
$master.Dispose()

$outDir = Split-Path -Parent $OutIco
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outDirPng = Split-Path -Parent $OutPng
New-Item -ItemType Directory -Force -Path $outDirPng | Out-Null
[System.IO.File]::WriteAllBytes($OutPng, $pngs[256])

$ms = [System.IO.MemoryStream]::new()
$bw = [System.IO.BinaryWriter]::new($ms)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
foreach ($sz in $sizes) {
  $data = $pngs[$sz]
  $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
  $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]$data.Length)
  $bw.Write([uint32]$offset)
  $offset += $data.Length
}
foreach ($sz in $sizes) { $bw.Write($pngs[$sz]) }
$bw.Flush()
[System.IO.File]::WriteAllBytes($OutIco, $ms.ToArray())
$bw.Dispose()
$ms.Dispose()

Write-Output ("icon written: " + $OutIco + " (" + (Get-Item -LiteralPath $OutIco).Length + " bytes)")
Write-Output ("preview png: " + $OutPng + " (" + (Get-Item -LiteralPath $OutPng).Length + " bytes)")
