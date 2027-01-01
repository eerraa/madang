# Run after build.ps1. Use a fresh staging directory outside the repository.
# Default: a ZIP-only release from an output folder holding just Madang-Windows-x64.zip.
# -IncludeSetup: the legacy installer is also checked and published; the folder then
# holds the ZIP and Madang-Setup.exe from build.ps1 -Portable.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputDirectory, [Parameter(Mandatory)][string]$Stage, [switch]$IncludeSetup)
$ErrorActionPreference='Stop'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH='false'
$repo=Split-Path -Parent $PSScriptRoot
$out=(Resolve-Path -LiteralPath $OutputDirectory).ProviderPath
Add-Type -AssemblyName System.IO.Compression.FileSystem
node "$repo/packaging/instructions.mjs"
if($LASTEXITCODE){throw 'Check the built-in instructions'}
$x=[IO.Path]::GetFullPath($Stage)
if(Test-Path -LiteralPath $x){throw 'Choose a new staging folder'}
if(($x.TrimEnd('\')+'\').StartsWith($out.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Keep the staging folder outside the output folder'}
$version=(Get-Content -LiteralPath "$repo/package.json" -Raw | ConvertFrom-Json).version
if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Check release version'}
$docs=@('START-HERE.md','START-HERE.ko.md','INSTALL-AGENT.md','INSTALL-AGENT.ko.md')
# The prebuilt Windows assets, ZIP first. Nothing else may be in the output folder,
# so a ZIP-only release never carries a stray Setup or any other file.
$prebuilt=@('Madang-Windows-x64.zip')
if($IncludeSetup){$prebuilt+='Madang-Setup.exe'}
$assets=$prebuilt+@("Madang-Lead-$version.zip","Madang-Skill-$version.zip")
foreach($name in $prebuilt){if(!(Test-Path -LiteralPath "$out/$name" -PathType Leaf)){throw "Missing $name"}}
foreach($item in (Get-ChildItem -LiteralPath $out -Force)){
 if($item.Name -cnotin $prebuilt){
  if($item.Name -eq 'Madang-Setup.exe'){throw 'Madang-Setup.exe is in the output folder. Pass -IncludeSetup to publish it, or use a folder with only Madang-Windows-x64.zip.'}
  throw "Use an output folder with only $($prebuilt -join ' and '). Found: $($item.Name)"
 }
}
# Before writing anything: the prebuilt Windows assets must hold exactly what this
# checkout builds. Read only, nothing is run.
$windows=@($prebuilt|ForEach-Object {"$out/$_"})
node "$repo/packaging/portable.mjs" @windows
if($LASTEXITCODE){throw 'Rebuild the Windows assets from this checkout'}
node "$repo/install.mjs" --target "$x/manifest"
if($LASTEXITCODE){throw 'manifest'}
$files=(Get-Content -LiteralPath "$x/manifest/INSTALLED.json" -Raw|ConvertFrom-Json).files.path
function New-MadangReleaseArchive($name,$list){
 $p=Join-Path $out "Madang-$name-$version.zip"
 $zip=[IO.Compression.ZipFile]::Open($p,'Create')
 try{
  foreach($n in ($list|Sort-Object -Unique)){
   if($n -notmatch '^(?:host/instructions\.json|(?:skills|docs)/[A-Za-z0-9_./-]+\.md|docs/images/[a-z-]+\.(?:svg|webp)|(?:(?:cli|device)/|packaging/(?=modules\.))?[a-zA-Z-]+\.mjs|install\.local\.example\.json|package\.json|(?:README|START-HERE|INSTALL-AGENT)(\.ko)?\.md|LICENSE)$' -or $n.Contains('..')){throw $n}
   $path=Join-Path $repo $n
   [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$path,$n)
  }
 }finally{$zip.Dispose()}
 $dest=Join-Path $x "check-$name"
 [IO.Compression.ZipFile]::ExtractToDirectory($p,$dest)
 foreach($n in $list){
  if((Get-FileHash -LiteralPath "$dest/$n").Hash -ne (Get-FileHash -LiteralPath "$repo/$n").Hash){throw $n}
 }
 "$name verified $($list.Count) files"
}
New-MadangReleaseArchive 'Lead' ($files+@('install.mjs','packaging/modules.mjs','install.local.example.json','package.json'))
New-MadangReleaseArchive 'Skill' @($files|Where-Object {$_ -in $docs -or $_ -like 'skills/*' -or $_ -in 'LICENSE','install-skill.mjs'})
node "$x/check-Lead/install.mjs" --target "$x/cli"
if($LASTEXITCODE){throw 'lead install'}
node "$x/check-Skill/install-skill.mjs" --target "$x/skills" --client "$x/cli"
if($LASTEXITCODE){throw 'skill install'}
foreach($i in (Get-Content "$x/cli/INSTALLED.json" -Raw | ConvertFrom-Json).files){
 if((Get-FileHash -LiteralPath "$x/cli/$($i.path)").Hash -ne $i.sha256){throw $i.path}
 if($i.path -like 'skills/madang/*' -and (Get-FileHash -LiteralPath "$x/$($i.path)").Hash -ne $i.sha256){throw $i.path}
}
node "$x/cli/madang.mjs" --version
if($LASTEXITCODE){throw 'version'}
# Every published document set must resolve its own relative links and headings.
function Test-MadangReleaseDocs($label,$path,$mode){
 $a=@("$repo/test/docs-test.mjs")+@($mode|Where-Object {$_})+@($path)
 node @a
 if($LASTEXITCODE){throw "docs: $label"}
}
Test-MadangReleaseDocs 'installed CLI' "$x/cli"
Test-MadangReleaseDocs 'Lead ZIP' "$x/check-Lead"
Test-MadangReleaseDocs 'Skill ZIP' "$x/check-Skill" '--skill'
# Read the portable ZIP in place. Project files only, so links such as LICENSE resolve; node_modules and binaries stay packed.
$win=Join-Path $x 'check-Windows'
$zip=[IO.Compression.ZipFile]::OpenRead("$out/Madang-Windows-x64.zip")
try{
 $n=0
 foreach($e in $zip.Entries){
  $name=$e.FullName
  if(!$e.Name -or $name -like 'node_modules/*' -or $name -like '*.exe'){continue}
  if($name -notmatch '^(?:[A-Za-z0-9_.+-]+/)*[A-Za-z0-9_.+-]+$' -or $name -match '(?:^|/)\.\.?(?:/|$)'){throw "Unexpected entry $name"}
  $p=Join-Path $win $name
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $p))
  [IO.Compression.ZipFileExtensions]::ExtractToFile($e,$p)
  if($name -like '*.md'){$n++}
 }
}finally{$zip.Dispose()}
if(!$n){throw 'No documents in Madang-Windows-x64.zip'}
Test-MadangReleaseDocs 'Windows ZIP' $win
$loose=Join-Path $x 'loose'
[void][IO.Directory]::CreateDirectory($loose)
foreach($name in $docs){Copy-Item -LiteralPath "$repo/$name" -Destination "$loose/$name"}
Test-MadangReleaseDocs 'loose documents' $loose '--loose'

foreach($name in $docs){Copy-Item -LiteralPath "$loose/$name" -Destination "$out/$name"}
# LF: sha256sum -c takes a CR as part of the file name.
$sums=$assets+$docs | Sort-Object | ForEach-Object {(Get-FileHash -LiteralPath "$out/$_" -Algorithm SHA256).Hash.ToLowerInvariant()+'  '+$_}
[IO.File]::WriteAllText("$out/SHA256SUMS.txt",($sums -join "`n")+"`n")
