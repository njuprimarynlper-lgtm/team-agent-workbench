[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-Checked($Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE" }
}

function Assert-Hash($Path, [string]$Expected) {
    if ($Expected -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Expected) {
        throw "SHA-256 mismatch: $Path"
    }
}

function Remove-InstallDirectory($Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $directory = Get-Item -LiteralPath $Path -Force
    if ($directory.Parent.FullName -ne $toolsPath -or $directory.Name -notmatch '^offline-(stage|previous)-[a-f0-9]{32}$' -or
        ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected offline install directory: $Path"
    }
    Remove-Item -LiteralPath $directory.FullName -Recurse -Force
}

function Read-DependencyCheck($Root, $Node) {
    Push-Location -LiteralPath $Root
    try { (Invoke-Checked $Node @($dependencyCheckScript)) -join "`n" | ConvertFrom-Json }
    finally { Pop-Location }
}

$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$bundle = Join-Path $project 'src\offline\windows-x64'
$manifest = Get-Content -LiteralPath (Join-Path $bundle 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.format -ne 1 -or $manifest.platform -ne 'win32-x64' -or
    $manifest.nodeVersion -notmatch '^\d+\.\d+\.\d+$' -or $manifest.electronVersion -notmatch '^\d+\.\d+\.\d+$') {
    throw 'Invalid Windows offline bundle manifest.'
}
if (-not [Environment]::Is64BitOperatingSystem -or
    @($env:PROCESSOR_ARCHITECTURE, $env:PROCESSOR_ARCHITEW6432) -contains 'ARM64') {
    throw 'This offline bundle requires Windows x64.'
}

$tar = (Get-Command tar.exe -CommandType Application).Source
$nodeFolder = "node-v$($manifest.nodeVersion)-win-x64"
$nodeZip = Join-Path $bundle ($nodeFolder + '.zip')
$electronZip = Join-Path $bundle "electron-v$($manifest.electronVersion)-win32-x64.zip"
$npmArchive = Join-Path $bundle 'npm-cache.tar.gz'
$dependencyCheckScript = Join-Path $PSScriptRoot 'startup-dependencies.mjs'

Write-Host '[1/4] Checking the source lockfile and offline archives...'
Assert-Hash (Join-Path $project 'package-lock.json') $manifest.packageLockSha256
Assert-Hash $nodeZip $manifest.nodeArchiveSha256
Assert-Hash $electronZip $manifest.electronArchiveSha256
Assert-Hash $npmArchive $manifest.npmCacheSha256

$toolsPath = (New-Item -ItemType Directory -Force -Path (Join-Path $project '.tools')).FullName
if ((Get-Item -LiteralPath $toolsPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'The project .tools directory must be a real directory.'
}
$launchState = (New-Item -ItemType Directory -Force -Path (Join-Path $project '.test-data\launcher')).FullName
$installId = [Guid]::NewGuid().ToString('N')
$stage = Join-Path $toolsPath ('offline-stage-' + $installId)
$previous = Join-Path $toolsPath ('offline-previous-' + $installId)
$lock = $null
try {
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while (-not $lock) {
        try { $lock = [IO.File]::Open((Join-Path $launchState 'prepare.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] {
            if ([DateTime]::UtcNow -ge $deadline) { throw 'Another Workbench launcher is preparing this project.' }
            Start-Sleep -Milliseconds 250
        }
    }

    Write-Host '[2/4] Preparing portable Node.js and npm...'
    New-Item -ItemType Directory -Path $stage | Out-Null
    $nodeHome = Join-Path $toolsPath $nodeFolder
    if (-not (Test-Path -LiteralPath $nodeHome)) {
        Invoke-Checked $tar @('-xf', $nodeZip, '-C', $stage)
        Move-Item -LiteralPath (Join-Path $stage $nodeFolder) -Destination $nodeHome
    }
    $node = Join-Path $nodeHome 'node.exe'
    $npm = Join-Path $nodeHome 'npm.cmd'
    $runtime = (Invoke-Checked $node @('-p', 'process.version+process.arch')).Trim()
    if ($runtime -ne "v$($manifest.nodeVersion)x64") { throw 'Unexpected portable Node.js version or architecture.' }
    $env:PATH = $nodeHome + [IO.Path]::PathSeparator + $env:PATH
    if ((Invoke-Checked $npm @('--version')).Trim() -ne $manifest.npmVersion) { throw 'Unexpected portable npm version.' }

    Write-Host '[3/4] Installing locked npm packages and Electron from the offline bundle...'
    $dependencies = Join-Path $project 'node_modules'
    $electronFolder = Join-Path $dependencies 'electron'
    $electronExe = Join-Path $electronFolder 'dist\electron.exe'
    $check = Read-DependencyCheck $project $node
    $currentElectron = (Test-Path -LiteralPath $electronExe -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $electronFolder 'path.txt') -PathType Leaf) -and
        (Get-Content -LiteralPath (Join-Path $electronFolder 'path.txt') -Raw).Trim() -eq 'electron.exe' -and
        (Get-FileHash -LiteralPath $electronExe -Algorithm SHA256).Hash -eq $manifest.electronExecutableSha256

    $env:npm_config_offline = 'true'
    $env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
    if ($check.install -or -not $currentElectron) {
        $cache = Join-Path $stage 'npm-cache'
        New-Item -ItemType Directory -Path $cache | Out-Null
        Invoke-Checked $tar @('-xzf', $npmArchive, '-C', $cache)
        Copy-Item -LiteralPath (Join-Path $project 'package.json'), (Join-Path $project 'package-lock.json') -Destination $stage
        Push-Location -LiteralPath $stage
        try { Invoke-Checked $npm @('ci', '--offline', '--cache', $cache, '--ignore-scripts', '--include=dev', '--include=optional', '--no-audit', '--no-fund') }
        finally { Pop-Location }

        $stagedDependencies = Join-Path $stage 'node_modules'
        $stagedElectron = Join-Path $stagedDependencies 'electron'
        $stagedDist = (New-Item -ItemType Directory -Path (Join-Path $stagedElectron 'dist')).FullName
        Invoke-Checked $tar @('-xf', $electronZip, '-C', $stagedDist)
        Set-Content -LiteralPath (Join-Path $stagedElectron 'path.txt') -Value 'electron.exe' -Encoding ASCII -NoNewline
        Assert-Hash (Join-Path $stagedDist 'electron.exe') $manifest.electronExecutableSha256
        $check = Read-DependencyCheck $stage $node
        if ($check.install) { throw "The staged package tree failed verification: $($check.reason)" }

        $hadPrevious = Test-Path -LiteralPath $dependencies
        if ($hadPrevious) {
            if ((Get-Item -LiteralPath $dependencies -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'The existing node_modules directory is a link. Run the offline install in a source copy with its own dependencies.'
            }
            $running = Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" | Where-Object {
                $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dependencies + '\', [StringComparison]::OrdinalIgnoreCase)
            }
            if ($running) { throw 'Exit the Workbench completely, including its tray process, and run the installer again.' }
            Move-Item -LiteralPath $dependencies -Destination $previous
        }
        try { Move-Item -LiteralPath $stagedDependencies -Destination $dependencies }
        catch {
            if ($hadPrevious -and -not (Test-Path -LiteralPath $dependencies)) {
                Move-Item -LiteralPath $previous -Destination $dependencies
            }
            throw
        }
        try { Remove-InstallDirectory $previous }
        catch { Write-Warning "Previous dependencies were retained at $previous" }
    }
    Set-Content -LiteralPath (Join-Path $launchState 'dependencies.txt') -Value $check.stamp -Encoding ASCII

    Write-Host '[4/4] Building the user and admin editions...'
    Push-Location -LiteralPath $project
    try { Invoke-Checked $npm @('run', 'build') }
    finally { Pop-Location }
    Write-Host 'Offline installation complete. Run start-user-dev.cmd or start-admin-dev.cmd.'
}
finally {
    if ($lock) { $lock.Dispose() }
    try { Remove-InstallDirectory $stage }
    catch { Write-Warning "Staging files were retained at $stage" }
}
