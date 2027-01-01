// The sign-in shortcut is changed only when it is this installation's own:
// target Madang.exe with exactly "--background". Everything runs in a
// temporary folder with a fake shell; the real Startup folder, real
// shortcuts and PowerShell are never touched. On Windows one last case runs
// the real PowerShell helper against a shortcut inside the temporary folder.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'madang-autostart-'));
// Keep the module's default instance away from the real profile.
process.env.APPDATA=join(tmp,'appdata');
const {startupShortcut, autoStartErrors}=await import('../host/platform.mjs');
test.after(()=>rmSync(tmp,{recursive:true,force:true}));

const app=join(tmp,'app'), exe=join(app,'Madang.exe');
mkdirSync(app,{recursive:true});
writeFileSync(exe,'');

// A fake WScript.Shell: a shortcut file holds {target, arguments} as JSON.
function fake(folder) {
  const path=join(folder,'Madang Host.lnk'), calls=[];
  const shell=async (script,env)=>{
    calls.push(env);
    assert.equal(env.MADANG_SHORTCUT,path);
    assert.match(script,/WScript\.Shell/);
    if (env.MADANG_CREATE==='1' && !existsSync(path))
      writeFileSync(path,JSON.stringify({target:env.MADANG_LAUNCHER,arguments:'--background'}));
    return readFileSync(path,'utf8');
  };
  return {path, calls, link:startupShortcut({path:()=>path, launcher:()=>exe, shell, windows:true})};
}
let n=0;
const folder=()=>join(tmp,'startup'+(++n),'Startup');

test('enable creates, status caches, disable removes only its own shortcut', async () => {
  const f=fake(folder());
  assert.equal(await f.link.enabled(),false);
  await f.link.set(false);
  assert.equal(f.calls.length,0,'No shell for an absent shortcut');
  await f.link.set(true);
  assert.equal(f.calls.at(-1).MADANG_CREATE,'1');
  const before=f.calls.length;
  assert.equal(await f.link.enabled(),true);
  assert.equal(await f.link.enabled(),true);
  await Promise.all([f.link.enabled(),f.link.enabled()]);
  assert.ok(f.calls.length<=before+1,'Status reads the shortcut at most once while it is unchanged');
  const settled=f.calls.length;
  await f.link.set(true);
  assert.equal(f.calls.length,settled,'An owned, unchanged shortcut is not rewritten');
  await f.link.set(false);
  assert.equal(existsSync(f.path),false);
  assert.equal(await f.link.enabled(),false);
});

test('a foreign or modified shortcut is kept and enabling over it fails', async () => {
  for (const content of [{target:'C:\\Other\\App.exe',arguments:'--background'},{target:exe,arguments:'--background --x'},{target:exe,arguments:''}]) {
    const f=fake(folder());
    mkdirSync(join(f.path,'..'),{recursive:true});
    const text=JSON.stringify(content);
    writeFileSync(f.path,text);
    assert.equal(await f.link.enabled(),false);
    await assert.rejects(f.link.set(true),{message:autoStartErrors.foreign});
    await f.link.set(false);
    assert.equal(readFileSync(f.path,'utf8'),text,'The foreign shortcut is unchanged');
    assert.ok(f.calls.every(c=>c.MADANG_CREATE==='0'));
  }
});

test('a shortcut to a Madang.exe that is gone, as after a move, is made anew or removed', async () => {
  const left=JSON.stringify({target:join(tmp,'moved away','Madang.exe'),arguments:'--background'});
  for (const on of [true,false]) {
    const f=fake(folder());
    mkdirSync(join(f.path,'..'),{recursive:true});
    writeFileSync(f.path,left);
    assert.equal(await f.link.enabled(),false);
    await f.link.set(on);
    assert.equal(await f.link.enabled(),on);
    if (on) assert.equal(JSON.parse(readFileSync(f.path,'utf8')).target,exe);
    else assert.equal(existsSync(f.path),false);
  }
  // Another installation that is still there keeps its own.
  const f=fake(folder()), other=join(tmp,'other app','Madang.exe');
  for (const dir of [join(f.path,'..'),join(other,'..')]) mkdirSync(dir,{recursive:true});
  writeFileSync(other,'');
  writeFileSync(f.path,JSON.stringify({target:other,arguments:'--background'}));
  await assert.rejects(f.link.set(true),{message:autoStartErrors.foreign});
  await f.link.set(false);
  assert.equal(JSON.parse(readFileSync(f.path,'utf8')).target,other);
});

test('an unreadable shortcut counts as foreign and is kept', async () => {
  const f=fake(folder());
  mkdirSync(join(f.path,'..'),{recursive:true});
  writeFileSync(f.path,'not a shortcut');
  assert.equal(await f.link.enabled(),false);
  await assert.rejects(f.link.set(true),{message:autoStartErrors.foreign});
  await f.link.set(false);
  assert.equal(readFileSync(f.path,'utf8'),'not a shortcut');
});

test('a directory at the shortcut path or a link on the folder path is never touched', async () => {
  const f=fake(folder());
  mkdirSync(f.path,{recursive:true});
  await assert.rejects(f.link.set(true),{message:autoStartErrors.foreign});
  await f.link.set(false);
  assert.ok(existsSync(f.path));
  assert.equal(f.calls.length,0);

  const real=join(tmp,'real-startup');
  mkdirSync(real,{recursive:true});
  const parent=join(tmp,'linked'+(++n));
  mkdirSync(parent);
  try { symlinkSync(real,join(parent,'Startup'),'junction'); }
  catch { return; } // Links are unavailable here; the directory case above still ran.
  const owned=JSON.stringify({target:exe,arguments:'--background'});
  writeFileSync(join(real,'Madang Host.lnk'),owned);
  const g=startupShortcut({path:()=>join(parent,'Startup','Madang Host.lnk'),launcher:()=>exe,windows:true,
    shell:async()=>assert.fail('No shell through a linked folder')});
  assert.equal(await g.enabled(),false);
  await assert.rejects(g.set(true),{message:autoStartErrors.folder});
  await g.set(false);
  assert.equal(readFileSync(join(real,'Madang Host.lnk'),'utf8'),owned);
});

test('without the installed launcher nothing runs', async () => {
  const link=startupShortcut({path:()=>join(tmp,'none','Madang Host.lnk'),launcher:()=>join(tmp,'missing.exe'),windows:true,
    shell:async()=>assert.fail('No shell')});
  assert.equal(await link.enabled(),false);
  await link.set(false);
  await assert.rejects(link.set(true),{message:autoStartErrors.windows});
});

test('the download mark goes from the file that starts at sign-in, and from no other', {skip:process.platform!=='win32'}, async () => {
  const mark=exe+':Zone.Identifier', marked=()=>{ try { return !!readFileSync(mark,'utf8'); } catch { return false; } };
  const f=fake(folder());
  writeFileSync(mark,'[ZoneTransfer]\r\nZoneId=3\r\n');
  assert.equal(await f.link.enabled(),false);
  assert.equal(marked(),true,'Windows still asks before the first start by hand');
  await f.link.set(true);
  assert.equal(await f.link.enabled(),true);
  assert.equal(marked(),false);
  assert.ok(existsSync(exe));
});

test('the real PowerShell helper inside a temporary folder', {skip:process.platform!=='win32'}, async () => {
  const path=join(folder(),'Madang Host.lnk');
  const link=startupShortcut({path:()=>path,launcher:()=>exe});
  await link.set(true);
  assert.ok(existsSync(path));
  assert.equal(await link.enabled(),true);
  await link.set(false);
  assert.equal(existsSync(path),false);
});
