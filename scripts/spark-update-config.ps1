# Spark update settings helper. Runs only on this PC. The token is read from a hidden prompt, kept in a file that
# only this Windows user can decrypt (DPAPI), and is never printed, logged or sent anywhere.
param([string]$Mode = "ensure")
$ErrorActionPreference = "Stop"
$cfg = Join-Path $env:USERPROFILE ".spark-update-config.xml"
function ToPlain($s) { $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) } }
if ($Mode -eq "ensure") {
  if ($env:SPARK_PRIVATE_UPDATE_REPO -and $env:SPARK_PRIVATE_UPDATE_TOKEN) { Write-Host "  Update settings: found in this window."; exit 0 }
  if (Test-Path -LiteralPath $cfg) { Write-Host "  Update settings: found the saved file $cfg (only your Windows user can read it)."; exit 0 }
  Write-Host "  Update settings are not saved yet. They are needed so this build can check your private GitHub for new versions."
  $repo = Read-Host "  GitHub repo with the releases, like owner/name (press Enter to skip)"
  if (-not $repo) { Write-Host "  Skipped. This build will have no update check."; exit 0 }
  $repo = $repo.Trim()
  if ($repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { Write-Host "  That is not owner/name. Skipped. This build will have no update check."; exit 0 }
  $tok = Read-Host "  Paste a READ-ONLY token for that repo (hidden while you type, press Enter to skip)" -AsSecureString
  if ($tok.Length -eq 0) { Write-Host "  Skipped. This build will have no update check."; exit 0 }
  [pscustomobject]@{ Repo = $repo; Token = $tok } | Export-Clixml -LiteralPath $cfg
  Write-Host "  Saved for your Windows user only: $cfg"
  exit 0
}
if ($Mode -eq "repo") {
  if ($env:SPARK_PRIVATE_UPDATE_REPO) { Write-Output $env:SPARK_PRIVATE_UPDATE_REPO.Trim(); exit 0 }
  if (Test-Path -LiteralPath $cfg) { $c = Import-Clixml -LiteralPath $cfg; Write-Output ([string]$c.Repo).Trim() }
  exit 0
}
if ($Mode -eq "token") {
  if ($env:SPARK_PRIVATE_UPDATE_TOKEN) { Write-Output $env:SPARK_PRIVATE_UPDATE_TOKEN.Trim(); exit 0 }
  if (Test-Path -LiteralPath $cfg) { $c = Import-Clixml -LiteralPath $cfg; $t = (ToPlain $c.Token).Trim(); if ($t -match '^[A-Za-z0-9_\-]+$') { Write-Output $t } }
  exit 0
}
