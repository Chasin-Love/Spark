$root = 'C:\spark-n7'
$manifest = 'C:\spark-n7\N7-MANIFEST.txt'
$bad = 0
$n = 0
foreach ($line in [IO.File]::ReadLines($manifest)) {
  if ($line.Length -lt 67) { continue }
  $h = $line.Substring(0,64)
  $p = $line.Substring(66)
  $f = Join-Path $root ($p -replace '/','\')
  $n++
  if (-not (Test-Path -LiteralPath $f)) { Write-Host ('MISSING   ' + $p); $bad++; continue }
  $g = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower()
  if ($g -ne $h) { Write-Host ('DIFFERENT ' + $p); $bad++ }
}
Write-Host ('checked ' + $n + ' files, problems ' + $bad)
if ($bad -gt 0) { exit 1 }
exit 0
