# Keeps the rotator pool topped up. Self-contained: only talks to the
# rotator's /status endpoint and the Dahl signup route. Independent of any
# coding agent or project repo.
#
#   -Accounts  browser signup route (recoverable keys; working route)
#   default    anonymous POST /tokens route (Dahl currently answers 403)
#   -Once      run one top-up round and exit (useful for scripts/tests)
#
# Run from the kit folder or pass the full path to this script:
#   powershell -ExecutionPolicy Bypass -File .\harvest\run-harvest.ps1 -Accounts
# A first-layer dependency check runs before node is started and installs
# anything missing (Node.js >= 20, npm, patchright, Chromium for -Accounts).
param(
    [int]$MinLive = 4,
    [int]$MaxLive = 20,
    [int]$CheckSeconds = 300,
    [switch]$Accounts,
    [switch]$Once,
    [string]$RotatorStatus = "http://127.0.0.1:8787/status"
)
$ErrorActionPreference = "Continue"
$here = $PSScriptRoot
$kitRoot = Split-Path -Parent $here
$fails = 0

$ensure = Join-Path $kitRoot 'ensure-deps.ps1'
if (-not (Test-Path -LiteralPath $ensure)) { Write-Host "missing $ensure"; exit 1 }
if ($Accounts) { & $ensure -Role harvest -Browser } else { & $ensure -Role harvest }
if ($LASTEXITCODE -ne 0) { Write-Host 'dependency check failed - harvester not started'; exit 1 }
$nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd) { $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 }
if (-not $nodeCmd) { Write-Host 'node not found after dependency setup'; exit 1 }
$nodeExe = $nodeCmd.Source

while ($true) {
    try {
        $s = (Invoke-WebRequest $RotatorStatus -UseBasicParsing -TimeoutSec 10).Content | ConvertFrom-Json
    } catch {
        Write-Host "$(Get-Date -f HH:mm:ss) rotator unreachable at $RotatorStatus; sleeping $CheckSeconds s"
        if ($Once) { exit 1 }
        Start-Sleep $CheckSeconds; continue
    }
    Write-Host "$(Get-Date -f HH:mm:ss) live=$($s.live) active=$($s.active) (target $MinLive..$MaxLive)"
    if ($s.live -ge $MaxLive) {
        Write-Host "at ceiling ($MaxLive)"
        if ($Once) { exit 0 }
        Start-Sleep $CheckSeconds; continue
    }
    if ($s.live -ge $MinLive) {
        if ($Once) { exit 0 }
        Start-Sleep $CheckSeconds; continue
    }

    $want = [Math]::Min($MaxLive - [int]$s.live, 5)
    if ($Accounts) { & $nodeExe (Join-Path $here "signup.mjs") --count $want }
    else { & $nodeExe (Join-Path $here "harvest.mjs") --target $want --gap 25 }

    if ($LASTEXITCODE -eq 0) { $fails = 0 } else {
        $fails++
        if ($fails -ge 3) { Write-Host "3 failed batches - stopping"; exit 1 }
        Start-Sleep (60 * $fails)
    }
    if ($Once) { exit 0 }
}
