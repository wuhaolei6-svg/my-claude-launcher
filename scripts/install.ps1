# Windows PowerShell 5.1; InstallDir is Electron's userData/env directory.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$InstallDir,
    [switch]$CheckOnly,
    [string]$Registry = 'https://registry.npmjs.org'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$originalPath = $env:PATH
$tempDir = $null
$exitCode = 0
$state = [ordered]@{
    ready = $false
    nodeVersion = $null
    claudeVersion = $null
    nodeDir = $null
    claudePath = $null
}

function Get-NodeInfo([string]$Executable) {
    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { return $null }
    try {
        $LASTEXITCODE = 0
        $text = (& $Executable '--version' 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and $text -match '^v(\d+)\.\d+\.\d+$' -and
            [int]$Matches[1] -ge 22) {
            return @{ path = $Executable; dir = (Split-Path -Parent $Executable); version = $text }
        }
    } catch {
        # A stale executable is not evidence that the environment is ready.
    }
    return $null
}

function Find-Node([string]$PrivateNode) {
    $info = Get-NodeInfo $PrivateNode
    if ($null -ne $info) { return $info }
    $command = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -ne $command) { return (Get-NodeInfo $command.Source) }
    return $null
}

function Get-ClaudeVersion([string]$Command) {
    if (-not (Test-Path -LiteralPath $Command -PathType Leaf)) { return $null }
    try {
        $LASTEXITCODE = 0
        $text = (& $Command '--version' 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and
            $text -match '^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?\s+\(Claude Code\)$') {
            return $text
        }
    } catch {
        # Verify the npm shim, not just cli.js: recent packages may use a native binary.
    }
    return $null
}

function Set-LaunchPath($Node, [string]$ClaudeDir) {
    $env:PATH = $Node.dir + ';' + $ClaudeDir + ';' + $originalPath
    $state.nodeVersion = $Node.version
    $state.nodeDir = $Node.dir
}

function Download-File([string]$Url, [string]$Destination) {
    # HttpClient's timeout includes the response body; do not allow slow transfers to hang.
    $client = New-Object System.Net.Http.HttpClient
    $client.Timeout = [TimeSpan]::FromSeconds(120)
    try {
        $response = $client.GetAsync($Url).GetAwaiter().GetResult()
        try {
            [void]$response.EnsureSuccessStatusCode()
            $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            [System.IO.File]::WriteAllBytes($Destination, $bytes)
        } finally {
            $response.Dispose()
        }
    } finally {
        $client.Dispose()
    }
}

try {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'This launcher supports Windows x64 only.'
    }
    $architecture = $env:PROCESSOR_ARCHITEW6432
    if ([string]::IsNullOrEmpty($architecture)) { $architecture = $env:PROCESSOR_ARCHITECTURE }
    if ($architecture -ne 'AMD64') {
        throw 'Unsupported architecture. This launcher requires Windows x64 (AMD64).'
    }

    $InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
    $nodeRoot = Join-Path $InstallDir 'node'
    $privateNode = Join-Path $nodeRoot 'node.exe'
    $claudeDir = Join-Path $InstallDir 'claude'
    $claudeCommand = Join-Path $claudeDir 'claude.cmd'
    $node = Find-Node $privateNode
    if ($null -ne $node) {
        Set-LaunchPath $node $claudeDir
        $state.claudeVersion = Get-ClaudeVersion $claudeCommand
        if ($null -ne $state.claudeVersion) {
            $state.claudePath = $claudeCommand
            $state.ready = $true
        }
    }

    # CheckOnly must not create directories, download files, or invoke npm.
    if (-not $CheckOnly) {
        $registryUri = $null
        if (-not [Uri]::TryCreate($Registry, [UriKind]::Absolute, [ref]$registryUri) -or
            $registryUri.Scheme -ne 'https' -or [string]::IsNullOrEmpty($registryUri.Host) -or
            $registryUri.UserInfo -ne '' -or $registryUri.Query -ne '' -or $registryUri.Fragment -ne '' -or
            $Registry -notmatch '^https://[A-Za-z0-9.\-:\[\]]+(?:/[A-Za-z0-9._~/-]*)?$') {
            throw 'Registry must be an HTTPS registry URL without credentials, query, or shell characters.'
        }

        if (-not $state.ready) {
            [void][System.IO.Directory]::CreateDirectory($InstallDir)
            $npm = $null
            if ($null -ne $node) { $npm = Join-Path $node.dir 'npm.cmd' }
            if ($null -eq $node -or -not (Test-Path -LiteralPath $npm -PathType Leaf)) {
                Add-Type -AssemblyName System.Net.Http
                [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
                $tempDir = Join-Path $InstallDir ('node-install-' + [Guid]::NewGuid().ToString('N'))
                # Downloads and extraction each get a new, empty directory; never execute from them.
                [void](New-Item -ItemType Directory -Path $tempDir)
                $sumsDir = Join-Path $tempDir 'checksums'
                $zipDir = Join-Path $tempDir 'archive'
                $extractDir = Join-Path $tempDir 'extracted'
                foreach ($dir in @($sumsDir, $zipDir, $extractDir)) {
                    [void](New-Item -ItemType Directory -Path $dir)
                }
                $baseUrl = 'https://nodejs.org/dist/latest-v22.x/'
                $sumsFile = Join-Path $sumsDir 'SHASUMS256.txt'
                Download-File ($baseUrl + 'SHASUMS256.txt') $sumsFile
                $zipName = $null
                $expectedHash = $null
                foreach ($line in [System.IO.File]::ReadAllLines($sumsFile)) {
                    if ($line -match '^([A-Fa-f0-9]{64})\s+\*?(node-v22\.\d+\.\d+-win-x64\.zip)$') {
                        if ($null -ne $zipName) { throw 'Ambiguous Windows x64 archive in Node checksums.' }
                        $expectedHash = $Matches[1]
                        $zipName = $Matches[2]
                    }
                }
                if ($null -eq $zipName) { throw 'No concrete Node 22 Windows x64 ZIP found in checksums.' }
                $zipFile = Join-Path $zipDir $zipName
                Download-File ($baseUrl + $zipName) $zipFile
                if ((Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash -ne $expectedHash) {
                    throw 'Node archive SHA256 verification failed.'
                }
                Expand-Archive -LiteralPath $zipFile -DestinationPath $extractDir
                $stagedRoot = Join-Path $extractDir ([System.IO.Path]::GetFileNameWithoutExtension($zipName))
                $stagedNode = Get-NodeInfo (Join-Path $stagedRoot 'node.exe')
                if ($null -eq $stagedNode -or
                    -not (Test-Path -LiteralPath (Join-Path $stagedRoot 'npm.cmd') -PathType Leaf)) {
                    throw 'Downloaded Node installation failed verification.'
                }
                $backup = Join-Path $tempDir 'previous-node'
                $hadNode = Test-Path -LiteralPath $nodeRoot
                if ($hadNode) { Move-Item -LiteralPath $nodeRoot -Destination $backup }
                try {
                    Move-Item -LiteralPath $stagedRoot -Destination $nodeRoot
                } catch {
                    if ($hadNode) { Move-Item -LiteralPath $backup -Destination $nodeRoot }
                    throw
                }
                $node = Get-NodeInfo $privateNode
                if ($null -eq $node) { throw 'Private Node installation failed verification.' }
                $npm = Join-Path $node.dir 'npm.cmd'
            }

            Set-LaunchPath $node $claudeDir
            Write-Host 'Installing Claude Code in the private launcher environment...'
            $npmArgs = @('install', '--global', '--prefix', $claudeDir, '--registry', $Registry,
                '--include=optional', '@anthropic-ai/claude-code@latest')
            $LASTEXITCODE = 0
            & $npm @npmArgs
            if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
            $state.claudeVersion = Get-ClaudeVersion $claudeCommand
            if ($null -eq $state.claudeVersion) { throw 'Claude Code command failed version verification.' }
            $state.claudePath = $claudeCommand
            $state.ready = $true
        }
    }
} catch {
    $state.ready = $false
    $exitCode = 1
    [Console]::Error.WriteLine('Launcher environment failed: ' + $_.Exception.Message)
} finally {
    $env:PATH = $originalPath
    if ($null -ne $tempDir -and (Test-Path -LiteralPath $tempDir)) {
        try {
            Remove-Item -LiteralPath $tempDir -Recurse -Force
        } catch {
            $state.ready = $false
            $exitCode = 1
            [Console]::Error.WriteLine('Could not clean up the temporary Node installation directory.')
        }
    }
}

# Electron parses only this final stdout line, including on failure.
Write-Output ($state | ConvertTo-Json -Compress)
exit $exitCode
