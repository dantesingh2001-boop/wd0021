param(
  [Parameter(Mandatory = $true)][string]$ServerIp,
  [string]$User = "ubuntu",
  [string]$KeyPath = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$items = @(
  "package.json",
  "package-lock.json",
  "server.js",
  "src",
  "public",
  "sounds",
  "tools",
  "deploy"
)

Write-Host "Uploading WD0021 to ${User}@${ServerIp}:~ ..." -ForegroundColor Cyan
$scpArgs = @()
$sshArgs = @()
if ($KeyPath) {
  if (-not (Test-Path $KeyPath)) { throw "SSH key not found: $KeyPath" }
  $scpArgs += @("-i", $KeyPath)
  $sshArgs += @("-i", $KeyPath)
}
$scpArgs += @("-r")
$scpArgs += $items
$scpArgs += "${User}@${ServerIp}:~/"

& scp @scpArgs
if ($LASTEXITCODE -ne 0) { throw "Upload failed (scp exit $LASTEXITCODE)." }

Write-Host "Installing on the server ..." -ForegroundColor Cyan
& ssh @sshArgs "${User}@${ServerIp}" "cd ~ && sudo bash deploy/install.sh"
if ($LASTEXITCODE -ne 0) { throw "Remote install failed (ssh exit $LASTEXITCODE)." }

Write-Host ""
Write-Host "Done. WD0021 is running 24/7 and restarts every 5 minutes." -ForegroundColor Green
Write-Host "Next: install Tailscale on the server and run: sudo tailscale serve --bg 8021" -ForegroundColor Yellow
