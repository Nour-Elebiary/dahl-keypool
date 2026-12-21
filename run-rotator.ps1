# Starts the Dahl rotator detached (hidden window) and waits for /status.
# The rotator is the only piece every coding agent needs: an OpenAI-compatible
# endpoint on http://127.0.0.1:8787/v1 backed by the keys pooled in keys.json.
#
#   powershell -ExecutionPolicy Bypass -File D:\Rotator\new\run-rotator.ps1
#   powershell -ExecutionPolicy Bypass -File D:\Rotator\new\run-rotator.ps1 -Restart
#   powershell -ExecutionPolicy Bypass -File D:\Rotator\new\run-rotator.ps1 -Stop
param(
    [int]$Port = 8787,
    [int]$CapacityRetries = 14,
    [switch]$Restart,
    [switch]$Stop
)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$status = "http://127.0.0.1:$Port/status"

function Get-RotatorProcesses {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'rotator\.mjs' }
}

$running = @(Get-RotatorProcesses)
if ($Stop) {
    foreach ($p in $running) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Write-Host "rotator stopped"
    exit 0
}
if ($running.Count -gt 0 -and -not $Restart) {
    Write-Host "rotator already running (pid $($running[0].ProcessId)); use -Restart to restart"
    exit 0
}
foreach ($p in $running) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
if ($running.Count -gt 0) { Start-Sleep -Seconds 2 }

$env:ROTATOR_CAPACITY_RETRIES = "$CapacityRetries"
$env:ROTATOR_PORT = "$Port"
Start-Process node -ArgumentList 'rotator.mjs' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $root 'rotator.log') `
    -RedirectStandardError (Join-Path $root 'rotator.err.log')

for ($a = 1; $a -le 20; $a++) {
    Start-Sleep -Milliseconds 700
    try {
        $s = (Invoke-WebRequest $status -UseBasicParsing -TimeoutSec 5).Content | ConvertFrom-Json
        Write-Host "rotator ready on port ${Port}: live=$($s.live) active=$($s.active)"
        exit 0
    } catch { }
}
Write-Host "rotator did not answer $status - check rotator.err.log"
exit 1
