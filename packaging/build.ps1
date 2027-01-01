# Portable release (primary): -Output <absolute path>\Madang-Windows-x64.zip
#   builds Madang.exe and the portable ZIP only. Setup is neither compiled nor written.
# Legacy installer: -Output <absolute path>\Madang-Setup.exe [-Portable]
#   builds Setup, and with -Portable also the same ZIP beside it, as before.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Output, [switch]$Portable)

$ErrorActionPreference = 'Stop'
if ($Output -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\).+\.(?:exe|zip)$') {
    throw 'Output must be an absolute path to a new Madang-Windows-x64.zip or .exe file.'
}
$Output = [IO.Path]::GetFullPath($Output)
$zipOnly = $Output.EndsWith('.zip', [StringComparison]::OrdinalIgnoreCase)
if ($zipOnly -and [IO.Path]::GetFileName($Output) -cne 'Madang-Windows-x64.zip') {
    throw 'Name the portable archive Madang-Windows-x64.zip.'
}
if ($zipOnly -and $Portable) { throw '-Portable applies to Setup builds. A .zip output is already portable.' }
if (Test-Path -LiteralPath $Output) { throw 'Output already exists.' }
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $temp ('madang-build-' + [Guid]::NewGuid().ToString('N'))
$oldHome = $env:DOTNET_CLI_HOME
$oldAdd = $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
    $env:DOTNET_CLI_HOME = $stage
    $list = Join-Path $stage 'payload.txt'
    & $node (Join-Path $PSScriptRoot 'payload.mjs') $list
    if ($LASTEXITCODE -ne 0) { throw 'Runtime file validation failed.' }

    $common = @('/nologo', '/optimize+', '/target:winexe', '/codepage:65001', '/warnaserror+',
        "/win32manifest:$PSScriptRoot\app.manifest", "/win32icon:$PSScriptRoot\Madang.ico",
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll')
    $launcher = Join-Path $stage 'Madang.exe'
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
    & $compiler @common "/out:$launcher" (Join-Path $PSScriptRoot 'Tray.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Launcher build failed.' }

    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $payload = Join-Path $stage 'payload.zip'
    $zip = [IO.Compression.ZipFile]::Open($payload, [IO.Compression.ZipArchiveMode]::Create)
    function Add-MadangEntry([string]$Path, [string]$Name) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip, $Path, $Name, [IO.Compression.CompressionLevel]::Fastest) | Out-Null
    }
    try {
        Add-MadangEntry $launcher 'Madang.exe'
        Add-MadangEntry $node 'node.exe'
        foreach ($name in [IO.File]::ReadAllLines($list)) {
            Add-MadangEntry (Join-Path $root $name) $name
        }
    } finally { $zip.Dispose() }

    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Output)) | Out-Null
    if ($zipOnly) {
        if ((& $node -p 'process.arch') -ne 'x64') { throw 'Portable archive requires x64 Node.js.' }
        [IO.File]::Copy($payload, $Output, $false)
        Write-Output $Output
        return
    }

    $setup = Join-Path $stage 'Madang-Setup.exe'
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
    & $compiler @common '/reference:System.IO.Compression.dll' '/reference:System.IO.Compression.FileSystem.dll' `
        '/reference:System.Web.Extensions.dll' "/resource:$payload,payload.zip" "/out:$setup" `
        (Join-Path $PSScriptRoot 'Setup.cs') (Join-Path $PSScriptRoot 'SetupDialog.cs') (Join-Path $PSScriptRoot 'SetupLinks.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
    if ($Portable) {
        $archive = Join-Path ([IO.Path]::GetDirectoryName($Output)) 'Madang-Windows-x64.zip'
        if ((& $node -p 'process.arch') -ne 'x64') { throw 'Portable archive requires x64 Node.js.' }
        [IO.File]::Copy($payload, $archive, $false)
        Write-Output $archive
    }
    [IO.File]::Copy($setup, $Output, $false)
    Write-Output $Output
} finally {
    $env:DOTNET_CLI_HOME = $oldHome
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = $oldAdd
    $resolved = (Resolve-Path -LiteralPath $stage).ProviderPath
    if ($resolved -eq $stage -and (Split-Path -Leaf $resolved) -match '^madang-build-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
