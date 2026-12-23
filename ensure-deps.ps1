# First-layer dependency bootstrap shared by run-rotator.ps1 and
# harvest/run-harvest.ps1. Verifies PowerShell tooling, Node.js >= 20 and npm
# (installing missing Node.js automatically), then delegates npm package and
# patchright browser checks to ensure-deps.mjs.
#
#   powershell -ExecutionPolicy Bypass -File .\ensure-deps.ps1 -Role rotator
#   powershell -ExecutionPolicy Bypass -File .\ensure-deps.ps1 -Role harvest -Browser
#   powershell -ExecutionPolicy Bypass -File .\ensure-deps.ps1 -Role all -CheckOnly
param(
    [ValidateSet('rotator', 'harvest', 'all')]
    [string]$Role = 'all',
    [switch]$Browser,
    [switch]$CheckOnly,
    [string]$KitRoot = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $KitRoot) { $KitRoot = $PSScriptRoot }
$MinNodeMajor = 20

function Write-Dep([string]$Message) { Write-Host "[deps] $Message" }

function Get-CommandPath([string]$Name) {
    $c = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return $c.Source }
    return $null
}

function Get-NodeVersion([string]$Exe) {
    if (-not $Exe -or -not (Test-Path -LiteralPath $Exe)) { return $null }
    try {
        $out = & $Exe --version 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
        $s = ($out | Select-Object -First 1).ToString().Trim()
        if ($s -match '^v?(\d+)\.(\d+)\.(\d+)') { return [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])" }
    } catch { }
    return $null
}

function Find-Npm([string]$NodeExe) {
    $dir = Split-Path -Parent $NodeExe
    foreach ($name in @('npm.cmd', 'npm.exe', 'npm')) {
        $p = Join-Path $dir $name
        if (Test-Path -LiteralPath $p) { return $p }
    }
    $cmd = Get-CommandPath 'npm.cmd'
    if ($cmd) { return $cmd }
    return Get-CommandPath 'npm'
}

function Get-ToolsDir {
    $localTools = Join-Path $KitRoot '.tools'
    try {
        if (-not (Test-Path -LiteralPath $localTools)) { New-Item -ItemType Directory -Path $localTools -Force | Out-Null }
        return $localTools
    } catch {
        $fallback = Join-Path $env:LOCALAPPDATA 'dahl-keypool\tools'
        if (-not (Test-Path -LiteralPath $fallback)) { New-Item -ItemType Directory -Path $fallback -Force | Out-Null }
        return $fallback
    }
}

function Find-PortableNode {
    $dirs = @((Join-Path $KitRoot '.tools'))
    if ($env:LOCALAPPDATA) { $dirs += (Join-Path $env:LOCALAPPDATA 'dahl-keypool\tools') }
    $best = $null
    $bestVer = $null
    $bestNpm = $null
    foreach ($tools in $dirs) {
        if (-not (Test-Path -LiteralPath $tools)) { continue }
        foreach ($d in @(Get-ChildItem -LiteralPath $tools -Directory -Filter 'node-v*-win-*' -ErrorAction SilentlyContinue)) {
            $exe = Join-Path $d.FullName 'node.exe'
            $npm = Join-Path $d.FullName 'npm.cmd'
            if (-not (Test-Path -LiteralPath $npm)) { continue }
            $ver = Get-NodeVersion $exe
            if (-not $ver -or $ver.Major -lt $MinNodeMajor) { continue }
            if (-not $best -or $ver -gt $bestVer) {
                $best = $exe
                $bestVer = $ver
                $bestNpm = $npm
            }
        }
    }
    if ($best) { return @{ Node = $best; Npm = $bestNpm; Version = $bestVer } }
    return $null
}

function Get-NodeLtsVersion([string]$Arch) {
    $fileTag = if ($Arch -eq 'arm64') { 'win-arm64-zip' } else { 'win-x64-zip' }
    try {
        $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing -TimeoutSec 30
        foreach ($entry in @($index)) {
            if (-not $entry.lts -or $entry.lts -eq $false) { continue }
            if ($entry.files -and (@($entry.files) -notcontains $fileTag)) { continue }
            if ($entry.version -match '^v(\d+)\.') {
                if ([int]$Matches[1] -lt $MinNodeMajor) { continue }
                return [string]$entry.version
            }
        }
    } catch {
        Write-Dep "Node.js index lookup failed: $($_.Exception.Message)"
    }
    return 'v22.11.0'
}

function Install-PortableNode {
    if ([Environment]::Is64BitOperatingSystem -ne $true) {
        Write-Dep '32-bit Windows is not supported by the portable Node.js bootstrap'
        return $null
    }
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
    $tools = Get-ToolsDir
    $ver = Get-NodeLtsVersion $arch
    $folder = "node-$ver-win-$arch"
    $dest = Join-Path $tools $folder
    $zip = Join-Path $tools "$folder.zip"
    $url = "https://nodejs.org/dist/$ver/$folder.zip"
    Write-Dep "installing Node.js $ver ($arch) portably into $tools"
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 600
        if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force -ErrorAction SilentlyContinue }
        Expand-Archive -Path $zip -DestinationPath $tools -Force
        if (-not (Test-Path -LiteralPath (Join-Path $dest 'node.exe'))) {
            $found = Get-ChildItem -LiteralPath $tools -Directory -Filter 'node-v*-win-*' -ErrorAction SilentlyContinue |
                Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'node.exe') } |
                Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if ($found) { $dest = $found.FullName }
        }
        $exe = Join-Path $dest 'node.exe'
        $npm = Join-Path $dest 'npm.cmd'
        $nodeVer = Get-NodeVersion $exe
        if (-not $nodeVer -or $nodeVer.Major -lt $MinNodeMajor -or -not (Test-Path -LiteralPath $npm)) {
            throw "downloaded Node.js is incomplete at $dest"
        }
        return @{ Node = $exe; Npm = $npm; Version = $nodeVer }
    } catch {
        Write-Dep "portable Node.js install failed: $($_.Exception.Message)"
        return $null
    } finally {
        if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue }
    }
}

function Install-NodeViaWinget {
    $winget = Get-CommandPath 'winget'
    if (-not $winget) { return $null }
    Write-Dep 'portable download unavailable - trying winget OpenJS.NodeJS.LTS...'
    try {
        & $winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements | Out-Host
        $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
        $user = [Environment]::GetEnvironmentVariable('Path', 'User')
        $parts = @($machine, $user) | Where-Object { $_ }
        if ($parts) { $env:PATH = ($parts -join ';') }
        $exe = Get-CommandPath 'node.exe'
        if (-not $exe) {
            $candidate = Join-Path $env:ProgramFiles 'nodejs\node.exe'
            if (Test-Path -LiteralPath $candidate) { $exe = $candidate }
        }
        $nodeVer = Get-NodeVersion $exe
        $npm = if ($exe) { Find-Npm $exe } else { $null }
        if ($exe -and $nodeVer -and $nodeVer.Major -ge $MinNodeMajor -and $npm) {
            return @{ Node = $exe; Npm = $npm; Version = $nodeVer }
        }
    } catch {
        Write-Dep "winget Node.js install failed: $($_.Exception.Message)"
    }
    return $null
}

try {
    if ($PSVersionTable.PSVersion -lt [version]'5.1') {
        throw "PowerShell 5.1+ is required (found $($PSVersionTable.PSVersion))"
    }
    foreach ($cmd in @('Invoke-WebRequest', 'Expand-Archive', 'Get-CimInstance')) {
        if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
            throw "required PowerShell command '$cmd' is missing"
        }
    }
    Write-Dep "PowerShell $($PSVersionTable.PSVersion): OK"

    $node = $null
    $portable = Find-PortableNode
    $sysExe = Get-CommandPath 'node.exe'
    if ($sysExe) {
        $sysVer = Get-NodeVersion $sysExe
        if ($sysVer -and $sysVer.Major -ge $MinNodeMajor) {
            $sysNpm = Find-Npm $sysExe
            if ($sysNpm) {
                $node = @{ Node = $sysExe; Npm = $sysNpm; Version = $sysVer }
            } else {
                Write-Dep "node v$sysVer found but npm is missing"
            }
        } elseif ($sysVer) {
            Write-Dep "node v$sysVer is older than required v$MinNodeMajor"
        }
    }
    if (-not $node -and $portable) { $node = $portable }

    if (-not $node) {
        if ($CheckOnly) {
            Write-Dep "node v$MinNodeMajor+: MISSING"
            Write-Dep 'npm: MISSING'
            exit 1
        }
        Write-Dep "node v$MinNodeMajor+: MISSING - installing Node.js LTS..."
        $node = Install-PortableNode
        if (-not $node) { $node = Install-NodeViaWinget }
        if (-not $node) {
            throw "could not install Node.js >= v$MinNodeMajor. Install Node.js LTS from https://nodejs.org and re-run."
        }
    }
    $env:PATH = "$(Split-Path -Parent $node.Node);$env:PATH"
    Write-Dep "node v$($node.Version): OK"

    $npmOk = $false
    $npmVer = $null
    if ($node.Npm -and (Test-Path -LiteralPath $node.Npm)) {
        try {
            $npmOut = & $node.Npm --version 2>$null
            if ($LASTEXITCODE -eq 0 -and $npmOut) {
                $npmOk = $true
                $npmVer = ($npmOut | Select-Object -First 1).ToString().Trim()
            }
        } catch { }
    }
    if (-not $npmOk) {
        if ($CheckOnly) {
            Write-Dep 'npm: MISSING'
            exit 1
        }
        Write-Dep 'npm: MISSING - reinstalling portable Node.js with bundled npm...'
        $node = Install-PortableNode
        if (-not $node) { $node = Install-NodeViaWinget }
        if (-not $node) {
            throw 'npm is not available and could not be installed. Reinstall Node.js LTS from https://nodejs.org.'
        }
        $env:PATH = "$(Split-Path -Parent $node.Node);$env:PATH"
        $npmOut = & $node.Npm --version 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $npmOut) { throw 'npm still not working after installing Node.js' }
        $npmVer = ($npmOut | Select-Object -First 1).ToString().Trim()
    }
    Write-Dep "npm $npmVer`: OK"

    $nodeArgs = @('--role', $Role, '--no-node-report')
    if ($Browser) { $nodeArgs += '--browser' }
    if ($CheckOnly) { $nodeArgs += '--check' }
    & $node.Node (Join-Path $KitRoot 'ensure-deps.mjs') @nodeArgs
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        if ($CheckOnly) { Write-Dep 'dependency check failed' } else { Write-Dep "dependency setup failed (exit $code)" }
        exit $code
    }
    exit 0
} catch {
    Write-Dep "ERROR $($_.Exception.Message)"
    exit 1
}
