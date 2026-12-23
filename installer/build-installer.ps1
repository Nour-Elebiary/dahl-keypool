# Builds dist\DahlRotator-Setup.exe: a self-contained per-user Windows installer.
# Usage: powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
param(
    [string]$Output = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Output) { $Output = Join-Path $root 'dist\DahlRotator-Setup.exe' }
$outFull = [IO.Path]::GetFullPath($Output)

$runtimeFiles = @(
    'assets\icon.ico',
    'assets\icon.png',
    'ensure-deps.ps1',
    'ensure-deps.mjs',
    'rotator.mjs',
    'prune-opencode.mjs',
    'run-rotator.ps1',
    'package.json',
    'package-lock.json',
    'opencode.json',
    'mint.mjs',
    'verify.mjs',
    'run-loop.mjs',
    'README.md',
    'harvest\README.md',
    'harvest\harvest.mjs',
    'harvest\signup.mjs',
    'harvest\selectors.json',
    'harvest\run-harvest.ps1'
)

$sources = @(
    'installer\Program.cs',
    'installer\InstallerOps.cs',
    'installer\SetupForm.cs',
    'installer\UninstallForm.cs'
)

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("dahl-installer-build-" + [guid]::NewGuid().ToString('N'))
$stage = Join-Path $tmp 'payload'
$payloadZip = Join-Path $tmp 'payload.zip'
try {
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    foreach ($rel in $runtimeFiles) {
        $src = Join-Path $root $rel
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "missing runtime file: $rel" }
        $dst = Join-Path $stage $rel
        $dstDir = Split-Path -Parent $dst
        if (-not (Test-Path -LiteralPath $dstDir)) { New-Item -ItemType Directory -Path $dstDir -Force | Out-Null }
        Copy-Item -LiteralPath $src -Destination $dst -Force
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $payloadZip, [IO.Compression.CompressionLevel]::Optimal, $false)

    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) {
        $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
    }
    if (-not (Test-Path -LiteralPath $csc)) { throw 'C# compiler (csc.exe, .NET Framework 4.x) was not found.' }

    $icon = Join-Path $root 'assets\icon.ico'
    $outDir = Split-Path -Parent $outFull
    if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
    if (Test-Path -LiteralPath $outFull) { Remove-Item -LiteralPath $outFull -Force }

    $sourcePaths = @()
    foreach ($rel in $sources) {
        $src = Join-Path $root $rel
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "missing installer source: $rel" }
        $sourcePaths += $src
    }

    $cscArgs = @(
        '/nologo',
        '/target:winexe',
        '/optimize+',
        '/platform:anycpu',
        "/out:$outFull",
        "/win32icon:$icon",
        "/resource:$payloadZip,DahlRotator.payload.zip",
        "/resource:$icon,DahlRotator.icon.ico",
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll',
        '/reference:System.IO.Compression.dll'
    ) + $sourcePaths

    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
    $sizeKb = [math]::Round(((Get-Item -LiteralPath $outFull).Length / 1KB), 1)
    Write-Host "[installer] built $outFull ($sizeKb KB)"
} finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
