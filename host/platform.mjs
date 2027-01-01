import { spawn, fork, execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, existsSync, lstatSync, readFileSync, statSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { PATH_LIMIT } from '../data-home.mjs';
import { wall } from '../network.mjs';

export const root = resolve(import.meta.dirname, '..');
// A failure whose sentence is meant for the owner: controller().handle passes only these on, and everything else becomes
// one general message. Code never compares the sentence: whoever has to tell failures apart gives this one a `kind`, a
// short name that travels beside the sentence (main.mjs, host/ui/local.js).
export class InputError extends Error {
  constructor(message, kind) {
    super(message);
    if (kind) this.kind = kind;
  }
}
// Names a file, a folder or a port of this PC and says what to do. It brings its English along: Madang.exe shows it as well when it
// keeps the Host from starting, and there is no page yet that translates.
export class PlaceError extends InputError {
  constructor(message, en, kind) {
    super(message, kind);
    this.en = en;
  }
}
const cannotUse = path => new PlaceError(
  `이 파일이나 폴더를 쓸 수 없습니다: ${path}\n이것을 쓰는 다른 프로그램을 닫고, 쓰기 권한과 남은 저장 공간을 확인한 뒤 다시 시도하세요.`,
  `Cannot use this file or folder: ${path}\nClose any other program that uses it, check the write permission and the free disk space, then try again.`);
const refusals = new Set(['EBUSY', 'EPERM', 'EACCES', 'EROFS', 'ENOSPC']);
// SQLite's own numbers for the same: it is locked, read only or full, or cannot be opened.
const storeRefusals = new Set([5, 8, 10, 13, 14]);
/** The failure in words for the owner, or undefined when it has none. path: the file or folder it was about, when only the caller knows. */
export function told(e, path = e?.path) {
  if (e instanceof InputError) return e;
  if (path && (refusals.has(e?.code) || storeRefusals.has(e?.errcode & 255))) return cannotUse(path);
  const between = wall(e);
  if (between) return new PlaceError(between.ko, between.en, 'unreachable');
}
// As the status carries it.
export const shownError = e => e && {error: e.message, ...(e.en && {errorEn: e.en}), ...(e.kind && {errorKind: e.kind})};
// A name another page may show: one line, and never a path.
export const shownName = s => typeof s === 'string' && s.trim() && s.length <= 100 && !/[\p{Cc}\p{Cf}\\/]/u.test(s);
export function ensure(value, message, kind) {
  if (!value) throw new InputError(message, kind);
}
// A failure named by its key in a table of sentences, which is also its kind.
export const fault = (table, key) => new InputError(table[key], key);
export const random = () => randomBytes(32).toString('base64url');
export function getJSON(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) {
    if (!(e instanceof SyntaxError)) throw told(e, path) ?? e;
    throw new PlaceError(
      `설정 파일이 손상되어 읽을 수 없습니다: ${path}\n백업한 파일이 있으면 되돌리세요. 없으면 이 파일의 이름을 바꾸고 Madang.exe를 다시 실행하세요.`,
      `A settings file is damaged and cannot be read: ${path}\nPut a backup of it back. Without one, rename this file and run Madang.exe again.`, 'damaged');
  }
}
export function saveJSON(path, value) {
  const tmp = path + '.' + random();
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', {mode:0o600,flag:'wx',flush:true});
    // A backup or sync program holds a file for a moment only.
    for (let tries = 10;; tries--) {
      try { renameSync(tmp, path); break; }
      catch (e) { if (!tries || !refusals.has(e.code)) throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  } catch (e) { throw told(e, path) ?? e; }
  finally { rmSync(tmp, {force:true}); }
}
// What happened on this PC, for finding out later why something failed: host.log in its data folder, and host.old.log before that.
// Of what it is handed only numbers and the first plain words of a text get in: no body, path, address or key.
export function hostLog(dir) {
  const file = join(dir, 'host.log');
  const plain = v => typeof v === 'string' ? v.replace(/[^\p{L}\p{N}_ ,:-][^]*|[\w-]{32,}/gu, '').slice(0, 80) : typeof v === 'object' ? undefined : v;
  return (event, fields = {}) => {
    try {
      if (statSync(file, {throwIfNoEntry:false})?.size >= 1 << 20) renameSync(file, join(dir, 'host.old.log'));
      const said = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, plain(v)]));
      appendFileSync(file, JSON.stringify({at:new Date(), event, ...said}) + '\n', {mode:0o600});
    } catch { /* Madang works without it. */ }
  };
}
const win = process.platform === 'win32';
const winDir = process.env.SystemRoot || 'C:\\Windows';
const env = () => ({...process.env, DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'});
const ps = async (script, options={}, timeout=180000, signal) => {
  signal?.throwIfAborted();
  const exe = join(winDir,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout} = await promisify(execFile)(exe, ['-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-EncodedCommand',
    Buffer.from("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "+script,'utf16le').toString('base64')],
    {windowsHide:true, timeout, signal, env:{...env(),...options,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'}});
  return stdout.trim();
};
// Only inspect the running manager in this desktop session, never scan the disk
// or execute a candidate. A non-unique result requires the native folder picker.
export async function runningIlsonFolder() {
  if (!win) return '';
  const path=await ps(`$session = (Get-Process -Id $PID).SessionId
    $apps = @(Get-Process -Name Ilson -ErrorAction SilentlyContinue |
      Where-Object { $_.SessionId -eq $session -and $_.Path } |
      Select-Object -ExpandProperty Path -Unique)
    if ($apps.Count -eq 1) { Split-Path -LiteralPath $apps[0] }`,{},6000);
  return path;
}
// The drives of this PC that can be used now. The program that asks for them ends after ten seconds: one that does not answer holds up
// nothing here, and hides only those after it.
export async function localDrives(signal) {
  if (!win) return ['/'];
  const said=await ps(`[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in 'Fixed','Removable' } |
    Sort-Object { $_.DriveType -ne 'Fixed' } | ForEach-Object { if ($_.IsReady) { [Console]::WriteLine($_.Name) } }`,{},10000,signal)
    .catch(e=>e.stdout ?? '');
  return said.match(/[A-Z]:\\/g) ?? [];
}
export async function displayLanguage() {
  let locale;
  if (win) {
    try { locale = await ps('(Get-UICulture).Name'); } catch { /* use the system locale below */ }
  }
  return /^ko(?:[-_]|$)/i.test(locale || Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
}
export const pickerError='선택 창을 열 수 없거나 대기 시간이 지났습니다. 다시 시도하세요.';
// The modern Explorer folder dialog (IFileOpenDialog with FOS_PICKFOLDERS),
// compiled by Windows PowerShell's built-in Add-Type: no SDK is involved.
// Cancel is not an error; it yields an empty list. Only file system paths are
// accepted (FOS_FORCEFILESYSTEM), never other shell namespace items.
export const folderDialogSource=String.raw`using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
namespace Madang {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogClass {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint sigdn, out IntPtr name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem other, uint hint, out int order);
  }
  [ComImport, Guid("B63EA76D-1F85-456F-A19C-48159EFA858B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemArray {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetPropertyStore(int flags, ref Guid riid, out IntPtr ppv);
    void GetPropertyDescriptionList(IntPtr keyType, ref Guid riid, out IntPtr ppv);
    void GetAttributes(int flags, uint mask, out uint attributes);
    void GetCount(out uint count);
    void GetItemAt(uint index, out IShellItem item);
    void EnumItems(out IntPtr items);
  }
  [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint count, IntPtr specs);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem item);
    void SetFolder(IShellItem item);
    void GetFolder(out IShellItem item);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName(out IntPtr name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void GetResult(out IShellItem item);
    void AddPlace(IShellItem item, int place);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr filter);
    void GetResults(out IShellItemArray items);
    void GetSelectedItems(out IShellItemArray items);
  }
  public static class FolderDialog {
    // FOS_NOCHANGEDIR | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST, and FOS_ALLOWMULTISELECT.
    public static uint Options(uint current, bool multi) { return current | 0x8u | 0x20u | 0x40u | 0x800u | (multi ? 0x200u : 0u); }
    static IFileOpenDialog Create(string title, bool multi) {
      IFileOpenDialog d = (IFileOpenDialog)new FileOpenDialogClass();
      uint o;
      d.GetOptions(out o);
      d.SetOptions(Options(o, multi));
      if (!String.IsNullOrEmpty(title)) d.SetTitle(title);
      return d;
    }
    static string PathOf(IShellItem item) {
      IntPtr name;
      item.GetDisplayName(0x80058000u, out name); // SIGDN_FILESYSPATH
      try { return Marshal.PtrToStringUni(name); } finally { Marshal.FreeCoTaskMem(name); }
    }
    // Configures a dialog without showing it and returns the options it kept.
    public static uint Probe(string title, bool multi) {
      IFileOpenDialog d = Create(title, multi);
      try { uint o; d.GetOptions(out o); return o; } finally { Marshal.ReleaseComObject(d); }
    }
    public static string[] Pick(IntPtr owner, string title, bool multi) {
      IFileOpenDialog d = Create(title, multi);
      try {
        int hr = d.Show(owner);
        if (hr == unchecked((int)0x800704C7)) return new string[0]; // ERROR_CANCELLED
        Marshal.ThrowExceptionForHR(hr);
        List<string> paths = new List<string>();
        if (multi) {
          IShellItemArray items;
          d.GetResults(out items);
          uint n;
          items.GetCount(out n);
          for (uint i = 0; i < n; i++) { IShellItem item; items.GetItemAt(i, out item); paths.Add(PathOf(item)); }
        } else {
          IShellItem item;
          d.GetResult(out item);
          paths.Add(PathOf(item));
        }
        return paths.ToArray();
      } finally { Marshal.ReleaseComObject(d); }
    }
  }
}`;
export const pickerTitles={
  ko:{folder:'마당에서 사용할 폴더를 선택하세요',folders:'마당에서 사용할 폴더를 하나 이상 선택하세요'},
  en:{folder:'Choose a folder for Madang',folders:'Choose one or more folders for Madang'},
};
// The PowerShell for one picker. A file picker prints one path or nothing; a
// folder picker prints a JSON array of paths ([] when cancelled). Titles,
// filters and the C# source come from the environment, never from script text.
export function pickerScript(kind) {
  const create = kind === 'file' ?
    '$d = New-Object Windows.Forms.OpenFileDialog; $d.Filter = $env:MADANG_PICKER_FILTER' :
    'Add-Type -TypeDefinition $env:MADANG_PICKER_SOURCE -Language CSharp';
  const show = kind === 'file' ?
    "if ($d.ShowDialog($owner) -eq 'OK') { $d.FileName }" :
    "$paths = [Madang.FolderDialog]::Pick($owner.Handle, $env:MADANG_PICKER_TITLE, $env:MADANG_PICKER_MULTI -eq '1')\n        ConvertTo-Json -Compress -InputObject @($paths)";
  const dispose = kind === 'file' ? '$d.Dispose(); ' : '';
  // The hidden PowerShell process has no foreground owner. Give the picker
  // its own taskbar entry, raised only on launch. Windows can suppress the
  // first Show under SW_HIDE. Raise the actual owned popup, not the hidden
  // owner. Clear TopMost without changing keyboard focus (SWP_NOACTIVATE).
  // The WinForms timer also ticks inside the native dialog's modal loop.
  return `Add-Type -AssemblyName System.Windows.Forms
      Add-Type -Namespace Madang -Name Picker -MemberDefinition '
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr h, uint command);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);'
      [Windows.Forms.Application]::EnableVisualStyles()
      ${create}
      $owner = New-Object Windows.Forms.Form
      $timer = New-Object Windows.Forms.Timer
      try {
        $owner.Text = 'Madang'
        $owner.Opacity = 0
        $owner.StartPosition = 'Manual'
        $owner.Location = [Windows.Forms.Cursor]::Position
        $owner.Size = New-Object Drawing.Size(1,1)
        $owner.Show()
        $owner.Hide()
        $owner.Show()
        $owner.Activate()
        $timer.Interval = 100
        $timer.Add_Tick({
          if ($timer.Tag) {
            $timer.Stop()
            [void][Madang.Picker]::SetWindowPos($timer.Tag,[IntPtr](-2),0,0,0,0,0x13)
            return
          }
          $popup = [Madang.Picker]::GetWindow($owner.Handle,6)
          if ($popup -ne [IntPtr]::Zero -and $popup -ne $owner.Handle) {
            $timer.Tag = $popup
            $timer.Interval = 900
            [void][Madang.Picker]::SetWindowPos($popup,[IntPtr](-1),0,0,0,0,3)
          }
        })
        $timer.Start()
        ${show}
      } finally { $timer.Dispose(); ${dispose}$owner.Dispose() }`;
}
// One path ('' when cancelled). For kind 'folder' with multi, an array of
// paths ([] when cancelled). shell and windows exist for tests.
export async function browse(kind, language, signal, {multi=false, shell=ps, windows=win}={}) {
  if (!windows) throw new InputError('경로를 직접 입력하세요.');
  const many = kind === 'folder' && multi === true, en = language === 'en';
  const options = kind === 'file' ?
    {MADANG_PICKER_FILTER: en ? 'Programs|*.exe;*.cmd;*.ps1;*.js;*.mjs|All files|*.*' : '프로그램|*.exe;*.cmd;*.ps1;*.js;*.mjs|모든 파일|*.*'} :
    {MADANG_PICKER_SOURCE: folderDialogSource, MADANG_PICKER_MULTI: many ? '1' : '0',
      MADANG_PICKER_TITLE: pickerTitles[en ? 'en' : 'ko'][many ? 'folders' : 'folder']};
  let out;
  try {
    out = await shell(pickerScript(kind), options, 180000, signal);
  } catch {
    if (signal?.aborted) return many ? [] : '';
    throw new InputError(pickerError);
  }
  if (signal?.aborted) return many ? [] : '';
  if (kind === 'file') return out;
  let paths;
  try { paths = out ? JSON.parse(out) : []; } catch {}
  if (!Array.isArray(paths) || !paths.every(p => typeof p === 'string' && p)) throw new InputError(pickerError);
  return many ? paths : paths[0] || '';
}
const startupDirectory = win && process.env.MADANG_HOST_SUPERVISOR==='1' && process.env.MADANG_HOST_STARTUP_DIR;
delete process.env.MADANG_HOST_STARTUP_DIR;
function autoPath() {
  return join(startupDirectory || join(process.env.APPDATA || root,'Microsoft','Windows','Start Menu','Programs','Startup'),'Madang Host.lnk');
}
export const autoStartErrors={
  windows:'자동 시작은 Windows에서 Madang.exe로 실행할 때만 설정할 수 있습니다.',
  foreign:'시작프로그램 폴더에 같은 이름의 다른 Madang Host 바로 가기가 있어 자동 시작을 켜지 않았습니다. 그 바로 가기를 직접 확인하세요.',
  folder:'시작프로그램 폴더가 링크이거나 찾을 수 없어 자동 시작을 켜지 않았습니다.',
  failed:'자동 시작 바로 가기를 만들지 못했습니다.',
};
// The sign-in shortcut follows packaging/SetupLinks.cs: Madang only creates,
// keeps or deletes a regular file whose target is this installation's
// Madang.exe with exactly "--background". One whose Madang.exe is gone was left
// behind by a move and is made anew or removed. A changed or foreign shortcut, a
// link at the shortcut path and a link or junction on the Startup folder or
// any ancestor are left untouched. Reading a shortcut needs PowerShell, so
// /status reuses the last answer until the file itself changes.
const inspectScript=`$p=$env:MADANG_SHORTCUT
  if ($env:MADANG_CREATE -eq '1' -and -not (Test-Path -LiteralPath $p)) {
    $sc=(New-Object -ComObject WScript.Shell).CreateShortcut($p)
    $sc.TargetPath=$env:MADANG_LAUNCHER; $sc.Arguments='--background'
    $sc.WorkingDirectory=(Split-Path -Parent $env:MADANG_LAUNCHER); $sc.IconLocation=$env:MADANG_LAUNCHER+',0'
    $sc.Save()
  }
  $sc=(New-Object -ComObject WScript.Shell).CreateShortcut($p)
  ConvertTo-Json -Compress @{target=[string]$sc.TargetPath; arguments=[string]$sc.Arguments}`;
export function startupShortcut({path=autoPath, launcher=()=>join(root,'Madang.exe'), shell=ps, windows=win}={}) {
  let cache=null, inflight=null;
  const lstat=p=>{ try { return lstatSync(p); } catch (e) { if (e.code==='ENOENT') return null; throw e; } };
  // A missing folder is fine until the first link-free ancestor that exists.
  function folderSafe(file) {
    for (let dir=dirname(file);; dir=dirname(dir)) {
      const s=lstat(dir);
      if (s && (s.isSymbolicLink() || !s.isDirectory())) return false;
      if (dirname(dir)===dir) return true;
    }
  }
  const ours=r=>typeof r?.target==='string' && r.arguments==='--background';
  const owns=(r,exe)=>ours(r) && resolve(r.target).toLowerCase()===resolve(exe).toLowerCase();
  const gone=r=>ours(r) && basename(r.target).toLowerCase()==='madang.exe' && !existsSync(r.target);
  // 'missing', 'owned', 'gone', 'foreign' or 'unsafe' (links on the way to the file).
  async function inspect(fresh) {
    const file=path(), exe=launcher();
    let s;
    try {
      if (!folderSafe(file)) return 'unsafe';
      s=lstat(file);
    } catch { return 'unsafe'; }
    if (!s) return 'missing';
    if (!s.isFile()) return 'foreign';
    const key=[file,exe,s.ino,s.size,s.mtimeMs,s.ctimeMs].join('|');
    if (cache?.key===key && (!fresh || cache.state==='owned')) return cache.state;
    if (inflight?.key!==key) {
      const job=shell(inspectScript,{MADANG_SHORTCUT:file,MADANG_LAUNCHER:exe,MADANG_CREATE:'0'},15000)
        .then(out=>{ const r=JSON.parse(out); return owns(r,exe)?'owned':gone(r)?'gone':'foreign'; }).catch(()=>'foreign')
        .then(state=>{ cache={key,state}; return state; })
        .finally(()=>{ if (inflight?.job===job) inflight=null; });
      inflight={key,job};
    }
    return inflight.job;
  }
  const installed=()=>windows && existsSync(launcher());
  return {
    async enabled() {
      if (!installed() || await inspect(false)!=='owned') return false;
      // A downloaded ZIP leaves its mark on this file, and Windows may then ask at every sign-in instead of starting it. That goes for
      // the file of a later version as well.
      try { rmSync(launcher()+':Zone.Identifier',{force:true}); } catch { /* Windows asks. */ }
      return true;
    },
    async set(enabled) {
      if (!installed()) {
        if (enabled) throw new InputError(autoStartErrors.windows);
        return;
      }
      const state=await inspect(true);
      if (state==='gone' || (!enabled && state==='owned')) { rmSync(path(),{force:true}); cache=null; }
      if (!enabled || state==='owned') return;
      if (state==='foreign') throw new InputError(autoStartErrors.foreign);
      if (state==='unsafe') throw new InputError(autoStartErrors.folder);
      const file=path(), exe=launcher();
      try { mkdirSync(dirname(file),{recursive:true}); } catch { throw new InputError(autoStartErrors.folder); }
      if (!folderSafe(file)) throw new InputError(autoStartErrors.folder);
      let made;
      try { made=JSON.parse(await shell(inspectScript,{MADANG_SHORTCUT:file,MADANG_LAUNCHER:exe,MADANG_CREATE:'1'},15000)); }
      catch { throw new InputError(autoStartErrors.failed); }
      cache=null;
      if (!owns(made,exe)) throw new InputError(lstat(file)?autoStartErrors.foreign:autoStartErrors.failed);
    },
  };
}
const startup=startupShortcut();
export const autoStartEnabled=()=>startup.enabled();
export const autoStart=enabled=>startup.set(enabled);
export function openBrowser(url) {
  const args=win?[join(winDir,'System32','rundll32.exe'),'url.dll,FileProtocolHandler',url]:
    [process.platform==='darwin'?'open':'xdg-open',url];
  const child=spawn(args[0],args.slice(1),{shell:false,windowsHide:true,stdio:'ignore',env:env()});
  child.once('error',()=>console.error('브라우저가 열리지 않았습니다. 마당 앱 폴더의 Madang.exe를 다시 실행하세요.'));
  child.unref();
}
const run = promisify(execFile);
// Why a port of this PC cannot be used now, as the code of the refusal, or undefined.
async function refusedPort(port) {
  const probe=createServer().listen(port,'127.0.0.1');
  try { await once(probe,'listening'); } catch (e) { return e.code; }
  probe.close();
  await once(probe,'close');
}
// Never from 49152 on: Windows hands those out to whoever asks and keeps other ones of them for itself after each start.
async function unusedPort() {
  for (let tries=100;; tries--) {
    const port=randomInt(20000,49152), refused=await refusedPort(port);
    if (!refused) return port;
    if (!tries) throw portError(port,refused);
  }
}
const portError=(port,code)=>new PlaceError(
  code==='EADDRINUSE' ? `로컬 서버의 포트 ${port}번을 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄면 저절로 연결됩니다. 끌 수 없으면 다른 포트로 옮기세요.`
    : `로컬 서버의 포트 ${port}번을 Windows가 쓰지 못하게 합니다(${code}). 다른 포트로 옮기세요.`,
  code==='EADDRINUSE' ? `Another program uses port ${port} of the local server. Close it and Madang connects by itself, or move to another port.`
    : `Windows does not let the local server use port ${port} (${code}). Move to another port.`, 'local_port');

// Bind the server's lifetime to this parent, including on Windows, where
// terminating the process directly would skip Miniflare shutdown.
// ownerKey: gives the public key of this PC, which the server gets before it starts. So it belongs to this PC from its first start.
// saved: gives the address and the key that this PC has noted of its server, for a file that its owner had to put away.
export function localServer(dir,{ownerKey,saved=()=>undefined}={}) {
  const home=join(dir,'local'), file=join(home,'settings.json'), server=join(root,'server.mjs');
  let child, ready;
  // The server gives its reason in English, on a line or two.
  const failed=(said='')=>{
    const why=said.trim().slice(0,1000);
    return new PlaceError(`로컬 서버를 시작하지 못했습니다. 다시 눌러 보고, 그래도 안 되면 마당을 중지했다가 다시 켜세요.${why && `\n서버가 알린 까닭: ${why}`}`,
      `Could not start the local server. Try again; if it still fails, stop Madang and start it again.${why && `\nThe server says: ${why}`}`);
  };
  async function init(at,port) {
    try {
      await run(process.execPath,[server,'init','--home',at,'--port',String(port),'--public-origin','http://localhost:'+port],
        {windowsHide:true, env:env(), timeout:20000});
    } catch (e) { throw failed(e.stderr); }
  }
  async function start() {
    ensure(home.length<=PATH_LIMIT.server && root.length<=PATH_LIMIT.program,
      '폴더 경로가 너무 길어 로컬 서버를 시작할 수 없습니다. 마당 앱과 데이터 폴더를 경로가 짧은 곳에 두세요.');
    mkdirSync(dir,{recursive:true,mode:0o700});
    if (!existsSync(home)) await init(home,await unusedPort());
    else if (!existsSync(file)) {
      // Only the settings are gone. They are made again beside the rooms and messages of this server.
      const spare=join(tmpdir(),'madang-'+random());
      try {
        await init(spare,saved() ? Number(new URL(saved().origin).port) : await unusedPort());
        saveJSON(file,getJSON(join(spare,'settings.json')));
      }
      finally { rmSync(spare,{recursive:true,force:true}); }
    }
    const s=getJSON(file);
    if (s.bind!=='127.0.0.1'||s.PUBLIC_ORIGIN!=='http://localhost:'+s.port) throw new InputError('로컬 서버 설정을 확인하세요.');
    if (s.CONSOLE_ENABLED!=='1') saveJSON(file,{...s,CONSOLE_ENABLED:'1'});
    const secrets=join(home,'secrets.json'), known=getJSON(secrets,{PC_KEY:saved()?.key,OWNER_PASSPHRASE:random()}), key=ownerKey?.() ?? known.OWNER_KEY;
    if (known.OWNER_KEY!==key) saveJSON(secrets,{...known,OWNER_KEY:key});
    const refused=await refusedPort(s.port);
    if (refused) throw portError(s.port,refused);
    const relay='process.on("disconnect",()=>process.emit("SIGTERM"));process.on("message",m=>{if(m==="stop")process.emit("SIGTERM")});process.channel.unref()';
    const proc=child=fork(server,['start','--home',home],{
      cwd:root,env:env(),silent:true,windowsHide:true,execArgv:['--import','data:text/javascript,'+encodeURIComponent(relay)]});
    let said='';
    proc.stderr.setEncoding('utf8').on('data',text=>{said=(said+text).slice(-4000);});
    proc.once('exit',()=>{ if (child===proc) {child=null;ready=null;} });
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ proc.kill(); fail(); },50000);
      const fail=()=>{clearTimeout(timer);reject(failed(said));};
      // What it said can arrive a moment after its end.
      proc.once('close',fail);proc.once('error',fail);proc.once('exit',()=>setTimeout(fail,1000).unref());
      proc.stdout.on('data',b=>{if (b.toString().includes('Listening on ')){clearTimeout(timer);resolve();}});
    });
    return {origin:s.PUBLIC_ORIGIN, key:known.PC_KEY};
  }
  return {
    start() { return ready ??= start().catch(e=>{ready=null;throw e;}); },
    running:()=>!!child && child.exitCode===null,
    // Another port for a server that is not running. All that is in it stays.
    async move() {
      const s=getJSON(file), port=await unusedPort();
      saveJSON(file,{...s,port,PUBLIC_ORIGIN:'http://localhost:'+port});
    },
    async stop(){
      if (!child || child.exitCode!==null) return;
      const proc=child;
      const exited=once(proc,'exit').catch(()=>{});
      if (proc.connected) proc.send('stop',()=>{});
      const timer=setTimeout(()=>proc.kill(),8500);
      await exited;
      clearTimeout(timer);
    }
  };
}
