import {spawn as spawnChild} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {isAbsolute, join, win32} from 'node:path';
import {InputError, getJSON, runningIlsonFolder} from './platform.mjs';

// The way from This PC settings to the Ilson of this PC: its manager, or its window for a new connection.
// It is found by its running program or by the record it keeps in its data folder, never by a path from the page. Opening the
// window allows nothing there: its owner still has to press.
export const connectName=/^[A-Za-z0-9_-]{1,40}$/;
export function ilsonLink({env=process.env, discover=runningIlsonFolder, spawn=spawnChild}={}) {
  const regular=file=>{ try {return lstatSync(file).isFile();} catch {return false;} };
  function installed(folder) {
    if (typeof folder!=='string' || !/^[A-Za-z]:\\/.test(folder) || win32.normalize(folder)!==folder) return null;
    const exe=join(folder,'Ilson.exe'), manifest=join(folder,'package.json');
    try {return regular(exe) && regular(manifest) && lstatSync(manifest).size<=262144 && getJSON(manifest)?.name==='ilson' ? {folder,exe} : null;}
    catch {return null;}
  }
  async function find() {
    const running=installed(await discover().catch(()=>''));
    if (running) return running;
    const home=env.ILSON_HOME || (env.USERPROFILE && join(env.USERPROFILE,'.ilson'));
    const record=home && isAbsolute(home) && join(home,'app.json');
    try {return record && regular(record) && lstatSync(record).size<=4096 ? installed(getJSON(record)?.folder) : null;} catch {return null;}
  }
  return async function handle(body) {
    const keys=Object.keys(body);
    if (keys.length && !(keys.length===1 && (typeof body.connect==='string' || body.open===true))) throw new InputError('지원하지 않는 요청입니다.','invalid_request');
    const app=await find();
    if (!keys.length) return {found:!!app};
    try {
      if (!app) throw Error();
      const childEnv=Object.fromEntries(Object.entries(env).filter(([k])=>!/^(MADANG_|NODE_)/i.test(k)));
      const args=body.open?[]:['--connect',...(connectName.test(body.connect)?[body.connect]:[])];
      const child=spawn(app.exe,args,{cwd:app.folder,shell:false,detached:true,
        stdio:'ignore',windowsHide:true,env:{...childEnv,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'}});
      await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
      child.unref();
      return {opened:true};
    } catch {throw new InputError(body.open?'일손을 열지 못했습니다. 일손 폴더의 Ilson.exe를 실행하세요.':'일손을 열지 못했습니다. 일손을 직접 열어 ‘새 연결’을 누르세요.','unavailable');}
  };
}
