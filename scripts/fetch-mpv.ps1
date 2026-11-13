# Downloads libmpv (third-party, GPL/LGPL) into vendor/mpv and generates the MSVC import
# library that the Rust build links against. Run once after cloning, and again to update.
#
# Needs: Visual Studio Build Tools (dumpbin.exe, lib.exe) and tar.exe (ships with Windows 11).

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

[string]$target = Join-Path $PSScriptRoot '..\vendor\mpv'
[string]$archive = Join-Path $target 'mpv-dev.7z'
New-Item -ItemType Directory -Force $target | Out-Null

# CI passes a token: anonymous API calls from shared runners hit the rate limit.
[hashtable]$headers = if ($env:GITHUB_TOKEN) { @{ Authorization = "Bearer $env:GITHUB_TOKEN" } } else { @{} }
$release = Invoke-RestMethod 'https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest' -Headers $headers
$asset = $release.assets | Where-Object { $_.name -match '^mpv-dev-x86_64-\d.*\.7z$' } | Select-Object -First 1
if ($null -eq $asset) { throw 'No mpv-dev-x86_64 archive in the latest release.' }
Write-Host "Downloading $($asset.name)"
Invoke-WebRequest $asset.browser_download_url -OutFile $archive

& "$env:SystemRoot\System32\tar.exe" -xf $archive -C $target
if ($LASTEXITCODE -ne 0) { throw 'Cannot extract the archive.' }
Remove-Item $archive

[string]$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Visual Studio Build Tools are not installed.' }
[string]$tools = & $vswhere -latest -products * -find 'VC\Tools\MSVC\*\bin\Hostx64\x64' | Select-Object -Last 1
if (-not $tools) { throw 'MSVC x64 tools not found.' }

[string]$dll = Join-Path $target 'libmpv-2.dll'
[string[]]$exports = & (Join-Path $tools 'dumpbin.exe') /nologo /exports $dll |
    ForEach-Object { if ($_ -match '\b(mpv_[a-z0-9_]+)') { $Matches[1] } } |
    Sort-Object -Unique
if ($exports.Count -eq 0) { throw 'libmpv-2.dll exports nothing.' }
[string]$def = Join-Path $target 'mpv.def'
Set-Content $def -Encoding ascii -Value (@('LIBRARY libmpv-2.dll', 'EXPORTS') + $exports)

& (Join-Path $tools 'lib.exe') /nologo "/def:$def" "/out:$(Join-Path $target 'mpv.lib')" /machine:x64 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot generate mpv.lib.' }
Write-Host "libmpv ready in $target ($($exports.Count) exports)"
