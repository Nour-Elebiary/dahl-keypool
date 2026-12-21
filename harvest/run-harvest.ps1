# Keeps the rotator pool topped up. Self-contained: only talks to the
# rotator's /status endpoint and the Dahl signup route. Independent of any
# coding agent or project repo.
#
#   -Accounts  browser signup route (recoverable keys; working route)
#   default    anonymous POST /tokens route (Dahl currently answers 403)
#   -Once      run one top-up round and exit (useful for scripts/tests)
#
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File D:\Rotator\new\harvest\run-harvest.ps1 -Accounts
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
$fails = 0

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
    if ($Accounts) { & node (Join-Path $here "signup.mjs") --count $want }
    else { & node (Join-Path $here "harvest.mjs") --target $want --gap 25 }

    if ($LASTEXITCODE -eq 0) { $fails = 0 } else {
        $fails++
        if ($fails -ge 3) { Write-Host "3 failed batches - stopping"; exit 1 }
        Start-Sleep (60 * $fails)
    }
    if ($Once) { exit 0 }
}
