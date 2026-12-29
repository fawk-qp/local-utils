# Draw the application icon (archival dusty-paper stamp) and pack as multi-size .ico (PNG entries).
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

function Render-Master([bool]$Compact) {
  $S = 1024
  $master = New-Object System.Drawing.Bitmap($S, $S, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($master)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  # Dusty paper palette: flat matte fills, no gradients, no shadows, no gloss.
  $colPaper  = [System.Drawing.Color]::FromArgb(255, 232, 226, 216) # #E8E2D8
  $colBorder = [System.Drawing.Color]::FromArgb(255,  59,  54,  49) # #3B3631
  $colInk    = [System.Drawing.Color]::FromArgb(255,  38,  35,  32) # #262320
  $colSage   = [System.Drawing.Color]::FromArgb(255,  82, 100,  88) # #526458

  # Leave >= 1px of breathing room on 16x16 (64 / 1024 * 16 = 1.0px).
  $pad    = if ($Compact) { [single]64 } else { [single]56 }
  $stroke = if ($Compact) { [single]64 } else { [single]44 }
  $radius = if ($Compact) { [single]168 } else { [single]156 }

  $tileW = [single]($S - 2 * $pad)
  $bgPath = New-RoundedRect $pad $pad $tileW $tileW $radius
  $paperBrush = [System.Drawing.SolidBrush]::new($colPaper)
  $g.FillPath($paperBrush, $bgPath)
  $paperBrush.Dispose()

  # Draw the dark ink rim inset cleanly along the outer edge of the stamp.
  $rimInset = $pad + ($stroke / 2.0)
  $rimW = [single]($S - 2 * $rimInset)
  $rimR = [single]($radius - ($stroke / 2.0))
  $rimPath = New-RoundedRect $rimInset $rimInset $rimW $rimW $rimR
  $rimPen = [System.Drawing.Pen]::new($colBorder, $stroke)
  $rimPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawPath($rimPen, $rimPath)
  $rimPen.Dispose()
  $rimPath.Dispose()
  $bgPath.Dispose()

  # Shape 1: Flat geometric monogram "A" in charcoal ink (#262320).
  if ($Compact) {
    # Thicker legs and simplified geometry for 16/24/32px clarity.
    $topY  = [single]232
    $topHalf = [single]68
    $inY   = [single]416
    $botY  = [single]784
    $outL  = [single]220
    $inL   = [single]364
    $inR   = [single]660
    $outR  = [single]804
    $barW  = [single]172
    $barH  = [single]108
    $barY  = [single]676
  } else {
    $topY  = [single]236
    $topHalf = [single]54
    $inY   = [single]396
    $botY  = [single]780
    $outL  = [single]236
    $inL   = [single]360
    $inR   = [single]664
    $outR  = [single]788
    $barW  = [single]168
    $barH  = [single]92
    $barY  = [single]688
  }

  [System.Drawing.PointF[]]$aPoly = @(
    [System.Drawing.PointF]::new(512 - $topHalf, $topY),
    [System.Drawing.PointF]::new(512 + $topHalf, $topY),
    [System.Drawing.PointF]::new($outR, $botY),
    [System.Drawing.PointF]::new($inR, $botY),
    [System.Drawing.PointF]::new(512, $inY),
    [System.Drawing.PointF]::new($inL, $botY),
    [System.Drawing.PointF]::new($outL, $botY)
  )
  $inkBrush = [System.Drawing.SolidBrush]::new($colInk)
  $g.FillPolygon($inkBrush, $aPoly)
  $inkBrush.Dispose()

  # Shape 2: Single flat dusty-sage accent bar (#526458) anchored inside the A.
  $barX = [single](512 - ($barW / 2.0))
  $sageBrush = [System.Drawing.SolidBrush]::new($colSage)
  $g.FillRectangle($sageBrush, $barX, $barY, $barW, $barH)
  $sageBrush.Dispose()

  $g.Dispose()
  return $master
}

function Resize-Icon([System.Drawing.Bitmap]$src, [int]$sz) {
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
  $dg.DrawImage($src, [System.Drawing.Rectangle]::new(0, 0, $sz, $sz), 0, 0, $src.Width, $src.Height, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
  $dg.Dispose()
  $attrs.Dispose()
  $ms = [System.IO.MemoryStream]::new()
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  [byte[]]$bytes = $ms.ToArray()
  $ms.Dispose()
  $bmp.Dispose()
  return ,$bytes
}

$masterDetail  = Render-Master -Compact $false
$masterCompact = Render-Master -Compact $true

$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = @{}
foreach ($sz in $sizes) {
  $src = if ($sz -le 32) { $masterCompact } else { $masterDetail }
  $pngs[$sz] = Resize-Icon $src $sz
}
$masterDetail.Dispose()
$masterCompact.Dispose()

$outDir = Split-Path -Parent $OutIco
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outDirPng = Split-Path -Parent $OutPng
New-Item -ItemType Directory -Force -Path $outDirPng | Out-Null
[System.IO.File]::WriteAllBytes($OutPng, [byte[]]$pngs[256])

$ms = [System.IO.MemoryStream]::new()
$bw = [System.IO.BinaryWriter]::new($ms)
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
foreach ($sz in $sizes) {
  [byte[]]$data = $pngs[$sz]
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
foreach ($sz in $sizes) { $bw.Write([byte[]]$pngs[$sz]) }
$bw.Flush()
[System.IO.File]::WriteAllBytes($OutIco, $ms.ToArray())
$bw.Dispose()
$ms.Dispose()

Write-Output ("icon written: " + $OutIco + " (" + (Get-Item -LiteralPath $OutIco).Length + " bytes)")
Write-Output ("preview png: " + $OutPng + " (" + (Get-Item -LiteralPath $OutPng).Length + " bytes)")
