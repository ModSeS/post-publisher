# Рисует иконку для RKCZ-Publisher.exe и собирает многоразмерный .ico.
# Запуск: powershell -NoProfile -ExecutionPolicy Bypass -File launcher\make-icon.ps1
param(
  [string]$Output = (Join-Path $PSScriptRoot "icon.ico"),
  [string]$Preview = ""
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$sizes = @(16, 24, 32, 48, 64, 128, 256)

function New-RoundedRectPath {
  param([single]$X, [single]$Y, [single]$Width, [single]$Height, [single]$Radius)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $Radius * 2
  $path.AddArc($X, $Y, $d, $d, 180, 90)
  $path.AddArc(($X + $Width - $d), $Y, $d, $d, 270, 90)
  $path.AddArc(($X + $Width - $d), ($Y + $Height - $d), $d, $d, 0, 90)
  $path.AddArc($X, ($Y + $Height - $d), $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-IconPng {
  param([int]$Size)

  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = $Size / 256.0
  $rect = New-Object System.Drawing.RectangleF(0, 0, $Size, $Size)

  # Синий скруглённый квадрат — фирменный цвет программы.
  $bgPath = New-RoundedRectPath 0 0 $Size $Size ($Size * 0.22)
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 65, 132, 255),
    [System.Drawing.Color]::FromArgb(255, 30, 86, 224),
    55.0
  )
  $bgBrush.WrapMode = [System.Drawing.Drawing2D.WrapMode]::Tile
  $g.FillPath($bgBrush, $bgPath)

  # Лёгкий блик сверху, чтобы иконка не выглядела плоской.
  $glossRect = New-Object System.Drawing.RectangleF(0, 0, $Size, ($Size * 0.55))
  $glossBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $glossRect,
    [System.Drawing.Color]::FromArgb(70, 255, 255, 255),
    [System.Drawing.Color]::FromArgb(0, 255, 255, 255),
    90.0
  )
  # Заливаем только верхнюю часть и не выходим за пределы градиента,
  # иначе кисть повторяет его и появляется заметная полоса.
  $g.SetClip($bgPath)
  $g.FillRectangle($glossBrush, $glossRect)
  $g.ResetClip()

  # Белый бумажный самолётик.
  $points = @(
    [System.Drawing.PointF]::new([single](194.7 * $s), [single](61.3 * $s)),
    [System.Drawing.PointF]::new([single](148.0 * $s), [single](194.7 * $s)),
    [System.Drawing.PointF]::new([single](121.3 * $s), [single](134.7 * $s)),
    [System.Drawing.PointF]::new([single](61.3 * $s), [single](108.0 * $s))
  )

  $plane = New-Object System.Drawing.Drawing2D.GraphicsPath
  $plane.AddPolygon($points)

  # Мягкая тень под самолётиком.
  $shadow = $plane.Clone()
  $matrix = New-Object System.Drawing.Drawing2D.Matrix
  $matrix.Translate(0, ([single](4.0 * $s)))
  $shadow.Transform($matrix)
  $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(55, 0, 0, 0))
  $g.FillPath($shadowBrush, $shadow)

  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $g.FillPath($white, $plane)

  # Сгиб крыла.
  $creaseWidth = [Math]::Max(1.0, 3.2 * $s)
  $crease = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(115, 47, 107, 255), [single]$creaseWidth)
  $crease.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $crease.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawLine($crease, $points[0], $points[2])

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $data = $ms.ToArray()

  $ms.Dispose()
  $crease.Dispose()
  $white.Dispose()
  $shadowBrush.Dispose()
  $matrix.Dispose()
  $shadow.Dispose()
  $plane.Dispose()
  $g.Dispose()
  $bmp.Dispose()

  return ,$data
}

$images = New-Object System.Collections.Generic.List[byte[]]
foreach ($size in $sizes) {
  $images.Add((New-IconPng $size))
}

$stream = [System.IO.File]::Create($Output)
$writer = New-Object System.IO.BinaryWriter($stream)

$writer.Write([UInt16]0)
$writer.Write([UInt16]1)
$writer.Write([UInt16]$sizes.Count)

$offset = 6 + (16 * $sizes.Count)
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $size = $sizes[$i]
  $data = $images[$i]
  $dimension = if ($size -ge 256) { 0 } else { $size }
  $writer.Write([Byte]$dimension)
  $writer.Write([Byte]$dimension)
  $writer.Write([Byte]0)
  $writer.Write([Byte]0)
  $writer.Write([UInt16]1)
  $writer.Write([UInt16]32)
  $writer.Write([UInt32]$data.Length)
  $writer.Write([UInt32]$offset)
  $offset += $data.Length
}

foreach ($data in $images) {
  $writer.Write($data)
}

$writer.Flush()
$writer.Dispose()
$stream.Dispose()

if ($Preview) {
  [System.IO.File]::WriteAllBytes($Preview, $images[$sizes.Count - 1])
}

Write-Host "Иконка собрана: $Output ($((Get-Item $Output).Length) байт)"
