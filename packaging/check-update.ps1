# Test the actual swap in the compiled installer without adding fault switches to Setup.
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$root = Join-Path $temp ('madang-swap-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root
$oldHome = $env:DOTNET_CLI_HOME
try {
    $env:DOTNET_CLI_HOME = $root
    $assembly = [Reflection.Assembly]::LoadFile((Resolve-Path -LiteralPath $Installer).ProviderPath)
    $swap = $assembly.GetType('Setup', $true).GetMethod('Swap', [Reflection.BindingFlags]'Static,NonPublic')
    if (!$swap) { throw 'Missing Setup.Swap' }
    $app = Join-Path $root 'Madang'
    $stage = Join-Path $root 'staged'
    $null = New-Item -ItemType Directory -Path $app,$stage
    [IO.File]::WriteAllText("$app/identity", 'previous')
    [IO.File]::WriteAllText("$stage/identity", 'new')
    $invalid = [Func[string,bool]]{
        param($folder)
        if ([IO.File]::ReadAllText("$folder/identity") -ne 'new') { throw 'Not swapped' }
        [IO.File]::WriteAllText("$folder/checked", 'yes')
        return $false
    }
    try {
        $null = $swap.Invoke($null, @($app.PSObject.BaseObject, $stage.PSObject.BaseObject, $invalid.PSObject.BaseObject))
        throw 'Unexpected update success'
    } catch {
        if (!$_.Exception.GetBaseException().GetType().Equals([IO.InvalidDataException])) { throw }
    }
    if ([IO.File]::ReadAllText("$app/identity") -ne 'previous' -or
        [IO.File]::ReadAllText("$stage/identity") -ne 'new' -or
        [IO.File]::ReadAllText("$stage/checked") -ne 'yes' -or
        @(Get-ChildItem -LiteralPath $root -Directory -Filter 'Madang-backup-*').Count) {
        throw 'Failed to restore the original folder after validation failed'
    }
    Write-Output 'Verified rollback after a failed post-swap validation.'

    # No registry access. Build the shape the Host writes, then change
    # individual fields and check that removal is refused.
    $setupType = $assembly.GetType('Setup', $true)
    $nodeType = $assembly.GetType('Setup+RegistryNode', $true)
    $flags = [Reflection.BindingFlags]'Static,NonPublic'
    $owns = $setupType.GetMethod('OwnedScheme',$flags)
    $ours = $setupType.GetMethod('OwnsShortcut',$flags)
    $appPath = [string]$app
    $exe = "$appPath\Madang.exe"
    foreach ($argsText in @('--open','--background','--settings madang://settings/home')) {
        if (!$ours.Invoke($null,@($exe,$argsText,$appPath,$argsText)) -or
            $ours.Invoke($null,@($exe,'--unrelated',$appPath,$argsText)) -or
            $ours.Invoke($null,@("$stage\Madang.exe",$argsText,$appPath,$argsText))) {
            throw 'Incorrect shortcut ownership check'
        }
    }
    $cmd = '"' + $exe + '" --settings "%1"'
    $rootKey = [Activator]::CreateInstance($nodeType,$true)
    $null = $rootKey.Value('', 'URL:Madang settings').Value('URL Protocol', '')
    $icon = [Activator]::CreateInstance($nodeType,$true)
    $null = $rootKey.Key('DefaultIcon',$icon.Value('',('"'+$exe+'",0')))
    $parent = $rootKey
    foreach ($name in @('shell','open','command')) {
        $child = [Activator]::CreateInstance($nodeType,$true)
        $null = $parent.Key($name,$child)
        $parent = $child
    }
    $null = $parent.Value('',$cmd)
    if (!$owns.Invoke($null,@($rootKey,$appPath)) -or $owns.Invoke($null,@($rootKey,$stage.PSObject.BaseObject))) {
        throw 'Incorrect protocol owner'
    }
    $null = $parent.Value('',($cmd+' --extra'))
    if ($owns.Invoke($null,@($rootKey,$appPath))) { throw 'Accepted a changed handler' }
    $null = $parent.Value('',$cmd).Value('DelegateExecute','changed')
    if ($owns.Invoke($null,@($rootKey,$appPath))) { throw 'Accepted an extra registry value' }
    Write-Output 'Verified shortcut and protocol ownership in memory.'

    # Exercise WScript's actual .lnk format only under our throwaway root.
    $links = [Activator]::CreateInstance($assembly.GetType('Setup+Shortcuts',$true),$true)
    $drop = $setupType.GetMethod('Drop',$flags)
    $ensure = $setupType.GetMethod('Ensure',$flags)
    $warnings = [Collections.Generic.List[string]]::new()
    try {
        [IO.File]::WriteAllText($exe,'fixture')
        foreach ($option in @('--open','--background','--settings madang://settings/home')) {
            $path = [IO.Path]::Combine($root,'temporary shortcut.lnk')
            $arguments = @($links,$path,$appPath,$option,$warnings)
            $null = $ensure.Invoke($null,$arguments)
            if ($warnings.Count -or $links.Inspect($path,$appPath,$option).ToString() -ne 'Owned') {
                throw "Failed to create a temporary shortcut with $option"
            }
            $foreign = @($links,$path,$appPath,'--foreign',$warnings)
            $null = $ensure.Invoke($null,$foreign)
            $null = $drop.Invoke($null,$foreign)
            if ($warnings.Count -ne 2 -or $links.Inspect($path,$appPath,$option).ToString() -ne 'Owned') {
                throw 'Changed a foreign shortcut'
            }
            $warnings.Clear()
            $null = $drop.Invoke($null,$arguments)
            if ($warnings.Count -or [IO.File]::Exists($path)) { throw 'Failed to remove an owned shortcut' }
        }
    } finally { $links.Dispose() }
    Write-Output 'Verified three real shortcuts and mismatch handling in the temporary folder.'

    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $dialogTest = Join-Path $root 'check-dialog.exe'
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
    & $compiler /nologo /codepage:65001 /target:exe /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "/out:$dialogTest" (Join-Path $PSScriptRoot 'check-dialog.cs')
    if ($LASTEXITCODE) { throw 'Installer dialog test compilation failed' }
    $env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
    $process = Start-Process -FilePath $dialogTest -ArgumentList ('"'+$assembly.Location+'"') -WindowStyle Hidden -WorkingDirectory $root -PassThru -RedirectStandardOutput "$root\dialogs.log" -RedirectStandardError "$root\errors.log"
    try {
        if (!$process.WaitForExit(30000)) {
            $process.Kill()
            $process.WaitForExit()
            throw 'Installer dialog tests timed out'
        }
        $process.WaitForExit()
        Get-Content -LiteralPath "$root\dialogs.log"
        if ($process.ExitCode -ne 0) { throw ('Installer dialog tests failed. ' + [IO.File]::ReadAllText("$root\errors.log")) }
    } finally { $process.Dispose() }
} finally {
    $env:DOTNET_CLI_HOME = $oldHome
    $resolved = (Resolve-Path -LiteralPath $root).ProviderPath
    if ($resolved -ceq $root -and (Split-Path -Parent $resolved) -ceq $temp -and
        (Split-Path -Leaf $resolved) -match '^madang-swap-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
