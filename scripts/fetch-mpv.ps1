# Downloads libmpv (third-party, GPL/LGPL) into vendor/mpv and generates the MSVC import
# library that the Rust build links against. Run once after cloning. To update, change the
# pinned release below: its name and SHA256 are on the release page of mpv-winbuild-cmake.
#
# Needs: Visual Studio Build Tools (dumpbin.exe, lib.exe) and tar.exe (ships with Windows 11).

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

[string]$target = Join-Path $PSScriptRoot '..\vendor\mpv'
[string]$archive = Join-Path $target 'mpv-dev.7z'
New-Item -ItemType Directory -Force $target | Out-Null

# The DLL ships inside the release: only this exact, verified build may go in.
[string]$release = '20261111'
[string]$assetName = 'mpv-dev-x86_64-20261111-git-bcde6b93cc.7z'
[string]$expectedSha256 = '273c079b11ea5575822f972756f4c9a71149a5c10130353abeb8586738938452'
[string]$url = "https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/$release/$assetName"
Write-Host "Downloading $assetName"
Invoke-WebRequest $url -OutFile $archive
[string]$actualSha256 = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualSha256 -ne $expectedSha256) {
    Remove-Item $archive
    throw "SHA256 mismatch for ${assetName}: expected $expectedSha256, got $actualSha256."
}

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
