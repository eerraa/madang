// The folder picker is the modern Explorer dialog (IFileOpenDialog with
// FOS_PICKFOLDERS), with one or several folders. Nothing here shows a window:
// PowerShell is a stub, and the Windows check only compiles the dialog type
// and configures an instance without calling Show.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const tmp=mkdtempSync(join(tmpdir(),'madang-picker-'));
const home=join(tmp,'home');
mkdirSync(join(home,'AppData','Roaming'),{recursive:true});
mkdirSync(join(home,'AppData','Local'),{recursive:true});
process.env.USERPROFILE=home;
process.env.HOME=home;
process.env.APPDATA=join(home,'AppData','Roaming');
process.env.LOCALAPPDATA=join(home,'AppData','Local');
assert.equal(homedir(),home);
test.after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200}));

const {browse, pickerError, pickerScript, pickerTitles, folderDialogSource}=await import('../host/platform.mjs');
const {controller}=await import('../host/control.mjs');

function shell(out) {
  const calls=[];
  const run=async (script,options,timeout,signal)=>{
    calls.push({script,options,timeout,signal});
    if (out instanceof Error) throw out;
    return typeof out==='function'?out(signal):out;
  };
  return {run,calls};
}

test('the folder picker is the native folder dialog, not FolderBrowserDialog', ()=>{
  const folder=pickerScript('folder'), file=pickerScript('file');
  assert.doesNotMatch(folder,/FolderBrowserDialog/);
  assert.match(folder,/Add-Type -TypeDefinition \$env:MADANG_PICKER_SOURCE/);
  assert.match(folder,/\[Madang\.FolderDialog\]::Pick\(\$owner\.Handle, \$env:MADANG_PICKER_TITLE, \$env:MADANG_PICKER_MULTI -eq '1'\)/);
  assert.match(folder,/ConvertTo-Json -Compress -InputObject @\(\$paths\)/);
  assert.match(file,/OpenFileDialog/);
  assert.match(file,/\$d\.ShowDialog\(\$owner\)/);
  // The foreground handling stays: an owned popup raised once, then released.
  for (const script of [folder,file]) {
    assert.match(script,/GetWindow\(\$owner\.Handle,6\)/);
    assert.match(script,/SetWindowPos\(\$popup,\[IntPtr\]\(-1\),0,0,0,0,3\)/);
    assert.match(script,/SetWindowPos\(\$timer\.Tag,\[IntPtr\]\(-2\),0,0,0,0,0x13\)/);
  }
  assert.match(folderDialogSource,/d57c7288-d4ad-4768-be02-9d969532d960/i);
  assert.match(folderDialogSource,/0x20u/);
  assert.match(folderDialogSource,/0x200u/);
  assert.match(folderDialogSource,/0x800704C7/);
});

test('one folder, several folders, cancel, failure and abort', async ()=>{
  let s=shell(JSON.stringify(['C:\\one']));
  assert.equal(await browse('folder','ko',undefined,{shell:s.run,windows:true}),'C:\\one');
  assert.equal(s.calls[0].options.MADANG_PICKER_MULTI,'0');
  assert.equal(s.calls[0].options.MADANG_PICKER_TITLE,pickerTitles.ko.folder);
  assert.equal(s.calls[0].options.MADANG_PICKER_SOURCE,folderDialogSource);

  s=shell(JSON.stringify(['C:\\one','D:\\two words']));
  assert.deepEqual(await browse('folder','en',undefined,{multi:true,shell:s.run,windows:true}),['C:\\one','D:\\two words']);
  assert.equal(s.calls[0].options.MADANG_PICKER_MULTI,'1');
  assert.equal(s.calls[0].options.MADANG_PICKER_TITLE,pickerTitles.en.folders);

  s=shell('[]');
  assert.deepEqual(await browse('folder','ko',undefined,{multi:true,shell:s.run,windows:true}),[]);
  assert.equal(await browse('folder','ko',undefined,{shell:s.run,windows:true}),'');
  assert.equal(await browse('folder','ko',undefined,{shell:shell('').run,windows:true}),'');

  for (const out of ['not json','{"a":1}','[1]','[""]',new Error('boom')])
    await assert.rejects(browse('folder','ko',undefined,{multi:true,shell:shell(out).run,windows:true}),{message:pickerError});

  const abort=new AbortController();
  abort.abort();
  const aborted=shell(new Error('killed'));
  assert.deepEqual(await browse('folder','ko',abort.signal,{multi:true,shell:aborted.run,windows:true}),[]);
  assert.equal(await browse('file','ko',abort.signal,{shell:aborted.run,windows:true}),'');

  await assert.rejects(browse('folder','ko',undefined,{windows:false}),{message:'경로를 직접 입력하세요.'});
});

test('the file picker is unchanged and ignores multi', async ()=>{
  const s=shell('C:\\tools\\agent.exe');
  assert.equal(await browse('file','en',undefined,{multi:true,shell:s.run,windows:true}),'C:\\tools\\agent.exe');
  assert.equal(s.calls[0].options.MADANG_PICKER_FILTER,'Programs|*.exe;*.cmd;*.ps1;*.js;*.mjs|All files|*.*');
  assert.equal(s.calls[0].options.MADANG_PICKER_SOURCE,undefined);
  assert.equal(s.calls[0].script,pickerScript('file'));
  await browse('file','ko',undefined,{shell:s.run,windows:true});
  assert.equal(s.calls[1].options.MADANG_PICKER_FILTER,'프로그램|*.exe;*.cmd;*.ps1;*.js;*.mjs|모든 파일|*.*');
});

test('/browse returns paths for a multiple folder request and a path otherwise', async t=>{
  const dir=join(tmp,'host');
  const calls=[];
  let answer;
  const picker=async (kind,language,signal,options)=>{calls.push({kind,language,options,signal});return answer;};
  const service=controller(dir,{picker});
  t.after(()=>service.stop());

  answer=['C:\\a','C:\\b'];
  assert.deepEqual(await service.handle('browse',{kind:'folder',multi:true}),{path:'C:\\a',paths:['C:\\a','C:\\b']});
  assert.deepEqual(calls.at(-1).options,{multi:true});
  assert.deepEqual(await service.handle('browse',{kind:'folder',multiple:true,language:'en'}),{path:'C:\\a',paths:['C:\\a','C:\\b']});
  assert.equal(calls.at(-1).language,'en');
  answer=[];
  assert.deepEqual(await service.handle('browse',{kind:'folder',multi:true}),{path:'',paths:[]});

  answer='C:\\a';
  assert.deepEqual(await service.handle('browse',{kind:'folder'}),{path:'C:\\a'});
  assert.deepEqual(calls.at(-1).options,{multi:false});
  assert.deepEqual(await service.handle('browse',{kind:'folder',multi:false}),{path:'C:\\a'});
  answer='C:\\tool.exe';
  assert.deepEqual(await service.handle('browse',{kind:'file',multi:true}),{path:'C:\\tool.exe'});
  assert.deepEqual(calls.at(-1).options,{multi:false});
  assert.ok(calls.every(c=>c.signal instanceof AbortSignal));

  const before=calls.length;
  for (const body of [{kind:'folder',multi:'yes'},{kind:'folder',multiple:1},{kind:'drive'}])
    await assert.rejects(service.handle('browse',body),{message:'파일 또는 폴더를 선택하세요.'});
  assert.equal(calls.length,before);
});

// Compiles the dialog type with Windows PowerShell's own Add-Type and checks the
// interface layout by configuring a real dialog object. Show is never called.
test('the native folder dialog compiles and accepts its options', {skip:process.platform!=='win32'}, async ()=>{
  const cli=mkdtempSync(join(tmpdir(),'madang-picker-cli-'));
  try {
    const script=`$ErrorActionPreference='Stop'
      Add-Type -TypeDefinition $env:MADANG_PICKER_SOURCE -Language CSharp
      $one=[Madang.FolderDialog]::Probe($env:MADANG_PICKER_TITLE,$false)
      $many=[Madang.FolderDialog]::Probe($env:MADANG_PICKER_TITLE,$true)
      ConvertTo-Json -Compress @{one=[int64]$one; many=[int64]$many}`;
    const exe=join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await promisify(execFile)(exe,['-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden',
      '-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:120000,
      env:{...process.env,DOTNET_CLI_HOME:cli,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',
        MADANG_PICKER_SOURCE:folderDialogSource,MADANG_PICKER_TITLE:pickerTitles.ko.folders}});
    const {one,many}=JSON.parse(stdout.trim());
    for (const flag of [0x8,0x20,0x40,0x800]) {
      assert.ok(one & flag,'single lacks '+flag.toString(16));
      assert.ok(many & flag,'multiple lacks '+flag.toString(16));
    }
    assert.equal(one & 0x200,0);
    assert.equal(many & 0x200,0x200);
  } finally {rmSync(cli,{recursive:true,force:true,maxRetries:4,retryDelay:200});}
});
