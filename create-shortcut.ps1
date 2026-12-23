# Creates a desktop shortcut that launches the kit with assets\icon.ico.
#   powershell -ExecutionPolicy Bypass -File .\create-shortcut.ps1
#   powershell -ExecutionPolicy Bypass -File .\create-shortcut.ps1 -Harvester
#   powershell -ExecutionPolicy Bypass -File .\create-shortcut.ps1 -Remove
param(
    [switch]$Harvester,
    [switch]$Remove,
    [string]$Name = '',
    [string]$Desktop = [Environment]::GetFolderPath('Desktop')
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$icon = Join-Path $root 'assets\icon.ico'

if (-not $Name) { $Name = if ($Harvester) { 'Dahl Harvester' } else { 'Dahl Rotator' } }
$lnk = Join-Path $Desktop "$Name.lnk"

if ($Remove) {
    if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force; Write-Host "shortcut removed: $lnk" }
    else { Write-Host "no shortcut at $lnk" }
    exit 0
}

if (-not (Test-Path -LiteralPath $icon)) { Write-Host "missing icon: $icon"; exit 1 }
$script = if ($Harvester) { Join-Path $root 'harvest\run-harvest.ps1' } else { Join-Path $root 'run-rotator.ps1' }
if (-not (Test-Path -LiteralPath $script)) { Write-Host "missing script: $script"; exit 1 }
$scriptArgs = if ($Harvester) {
    "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -Accounts"
} else {
    "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -Restart"
}
$pwsh = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($lnk)
$shortcut.TargetPath = $pwsh
$shortcut.Arguments = $scriptArgs
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = "$icon,0"
$shortcut.Description = if ($Harvester) { 'Top up the Dahl rotator key pool' } else { 'Start or restart the Dahl rotator on 127.0.0.1:8787' }
$shortcut.WindowStyle = 1
$shortcut.Save()
Write-Host "shortcut created: $lnk"
