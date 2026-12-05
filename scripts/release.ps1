# Windows PowerShell 5.1. Invoke explicitly: this script publishes files to Gitee.
[CmdletBinding()]
param(
    [string]$Repo,
    [string]$TargetCommitish,
    [string]$NotesFile,
    [switch]$PrepareOnly,
    [switch]$EmbedCredentials
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http
$root = Split-Path -Parent $PSScriptRoot
$client = New-Object System.Net.Http.HttpClient
$client.Timeout = [TimeSpan]::FromMinutes(15)
$client.DefaultRequestHeaders.UserAgent.ParseAdd('MyClaudeLauncher-Release/1.0')
$token = $env:GITEE_TOKEN

function Invoke-Gitee([string]$Method, [string]$Url, $Content = $null) {
    $request = New-Object System.Net.Http.HttpRequestMessage
    $request.Method = New-Object System.Net.Http.HttpMethod($Method)
    $request.RequestUri = [Uri]$Url
    if ($null -ne $Content) { $request.Content = $Content }
    try {
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        try {
            # Never print request URLs/bodies: they can contain the publisher's token.
            if (-not $response.IsSuccessStatusCode) {
                throw ('Gitee request failed: HTTP ' + [int]$response.StatusCode)
            }
            $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            if ($text) { return (ConvertFrom-Json $text) }
        } finally { $response.Dispose() }
    } finally { $request.Dispose() }
}

function New-Form($Values) {
    $form = New-Object System.Net.Http.MultipartFormDataContent
    foreach ($key in $Values.Keys) {
        $form.Add((New-Object System.Net.Http.StringContent([string]$Values[$key])), [string]$key)
    }
    return $form
}

function Upload-Asset([string]$Url, [string]$File) {
    $form = New-Object System.Net.Http.MultipartFormDataContent
    try {
        $form.Add((New-Object System.Net.Http.StringContent($token)), 'access_token')
        $stream = [System.IO.File]::OpenRead($File)
        $part = New-Object System.Net.Http.StreamContent($stream)
        $part.Headers.ContentType = New-Object System.Net.Http.Headers.MediaTypeHeaderValue('application/octet-stream')
        $form.Add($part, 'file', [System.IO.Path]::GetFileName($File))
        return (Invoke-Gitee 'POST' $Url $form)
    } finally { $form.Dispose() }
}

try {
    $settings = Get-Content -LiteralPath (Join-Path $root 'launcher-config.json') -Raw | ConvertFrom-Json
    if (-not $Repo) { $Repo = $settings.giteeRepo }
    if ($Repo -notmatch '^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$') {
        throw 'Set giteeRepo to owner/repo in launcher-config.json before building.'
    }
    if ($Repo -ne $settings.giteeRepo) { throw 'Repo must match the giteeRepo bundled into the launcher.' }
    if (-not $PrepareOnly -and [string]::IsNullOrWhiteSpace($token)) {
        throw 'Set GITEE_TOKEN in this PowerShell session; never put it in source files.'
    }
    $package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
    $version = $package.version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Only stable x.y.z versions are supported by this release script.' }
    $notes = 'Release v' + $version
    if ($NotesFile) { $notes = Get-Content -LiteralPath $NotesFile -Raw }
    $bundleConfig = $null
    Push-Location $root
    try {
        $builderArgs = @('electron-builder', '--win', '--x64', '--publish', 'never')
        if ($EmbedCredentials) {
            # Explicit opt-in: the helper writes credentials outside source, not into tracked configuration.
            $bundleConfig = & node.exe (Join-Path $PSScriptRoot 'build-bundled.js')
            if ($LASTEXITCODE -ne 0 -or -not $bundleConfig) { throw 'Credential bundle creation failed.' }
            $builderArgs += @('--config', [string]$bundleConfig)
        }
        & npx.cmd @builderArgs
        if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed; nothing was uploaded.' }
    } finally {
        Pop-Location
        if ($bundleConfig -and [IO.Path]::GetFileName($bundleConfig) -eq 'builder.json') {
            $bundleDir = Split-Path -Parent $bundleConfig
            if ([IO.Path]::GetFileName($bundleDir) -like 'claude-launcher-bundle-*') {
                Remove-Item -LiteralPath $bundleDir -Recurse -Force
            }
        }
    }
    $dist = Join-Path $root 'dist'
    $exeName = 'my-claude-launcher-' + $version + '-setup.exe'
    $exe = Join-Path $dist $exeName
    $manifest = Join-Path $dist 'latest.yml'
    $blockmap = $exe + '.blockmap'
    foreach ($file in @($exe, $manifest, $blockmap)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw ('Missing artifact: ' + $file) }
    }
    $yaml = Get-Content -LiteralPath $manifest -Raw
    if ($yaml -notmatch ('(?m)^version:\s*["'']?' + [Regex]::Escape($version) + '["'']?\s*$') -or
        $yaml -notmatch [Regex]::Escape($exeName)) { throw 'latest.yml does not match this version and installer.' }
    if ($PrepareOnly) {
        Write-Host ('Build ready in ' + $dist + '. Nothing was published.')
        exit 0
    }

    $base = 'https://gitee.com/api/v5/repos/' + $Repo
    $query = '?access_token=' + [Uri]::EscapeDataString($token)
    if (-not $TargetCommitish) {
        $repository = Invoke-Gitee 'GET' ($base + $query)
        $TargetCommitish = $repository.default_branch
        if (-not $TargetCommitish) { throw 'Gitee did not return a default branch; specify TargetCommitish.' }
    }
    # Incomplete releases stay prerelease=true so clients cannot install a half-uploaded update.
    $created = Invoke-Gitee 'POST' ($base + '/releases') (New-Form @{
        access_token = $token; tag_name = ('v' + $version); name = ('v' + $version)
        body = $notes; target_commitish = $TargetCommitish; prerelease = 'true'
    })
    if (-not $created.id) { throw 'Gitee did not return a release ID.' }
    $releaseUrl = $base + '/releases/' + $created.id
    $assets = @()
    # latest.yml is uploaded last. Never replace or delete an existing release implicitly.
    foreach ($file in @($exe, $blockmap, $manifest)) {
        Write-Host ('Uploading ' + [System.IO.Path]::GetFileName($file))
        $asset = Upload-Asset ($releaseUrl + '/attach_files') $file
        if (-not $asset.id) { throw 'Gitee did not confirm attachment upload.' }
        $assets += $asset
    }
    # Verify the exact download layout used by electron-updater's generic provider.
    $directories = @()
    foreach ($asset in $assets) {
        $download = New-Object Uri([Uri]'https://gitee.com', [string]$asset.browser_download_url)
        if ($download.Scheme -ne 'https' -or $download.Host -ne 'gitee.com' -or
            $download.AbsolutePath -notlike ('/' + $Repo + '/releases/download/*') -or
            [Uri]::UnescapeDataString($download.Segments[-1]) -ne $asset.name) {
            throw 'Attachment URLs are incompatible with the generic updater; release remains prerelease.'
        }
        $directories += (New-Object Uri($download, '.')).AbsoluteUri
    }
    if (@($directories | Select-Object -Unique).Count -ne 1) {
        throw 'Attachments do not share one download directory; release remains prerelease.'
    }
    # Fetch the uploaded manifest before exposing the version to users.
    $manifestAsset = $assets | Where-Object { $_.name -eq 'latest.yml' } | Select-Object -First 1
    $manifestUrl = [Uri]::new($releaseUrl + '/attach_files/' + $manifestAsset.id + '/download' + $query)
    $remoteYaml = $client.GetStringAsync($manifestUrl).GetAwaiter().GetResult()
    if ($remoteYaml -ne $yaml) { throw 'Uploaded latest.yml differs from the local file; release remains prerelease.' }
    [void](Invoke-Gitee 'PATCH' $releaseUrl (New-Form @{
        access_token = $token; tag_name = $created.tag_name; name = $created.name
        body = $notes; prerelease = 'false'
    }))
    Write-Host ('Published v' + $version + ': https://gitee.com/' + $Repo + '/releases/tag/v' + $version)
} catch {
    $message = $_.Exception.Message
    if ($token) { $message = $message.Replace($token, '[redacted]').Replace([Uri]::EscapeDataString($token), '[redacted]') }
    [Console]::Error.WriteLine($message)
    [Console]::Error.WriteLine('If upload already started, the release remains prerelease. Check Gitee before retrying; do not reuse a published version.')
    exit 1
} finally { $client.Dispose() }
