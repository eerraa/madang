import {createServer} from 'node:http';
import {webcrypto} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {closeSync, existsSync, openSync, readFileSync, mkdirSync, rmSync, statSync} from 'node:fs';
import {join, relative, win32} from 'node:path';
import {DataHomeError, hostHome, startHostHome} from '../data-home.mjs';
import {trustSystem} from '../network.mjs';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {OPERATIONS, controller, refreshInstalledSkills} from './control.mjs';
import {cloudLogin} from './cloud.mjs';
import {connectName, ilsonLink} from './ilson.mjs';
import {InputError, PlaceError, hostLog, random, saveJSON, getJSON, openBrowser, root, displayLanguage, told} from './platform.mjs';

const assets=new Map([['/','index.html'],['/setup.css','setup.css'],['/local.js','local.js']]);
assets.set('/errors.js','errors.js');
assets.set('/start.js','../../src/console/start.js.txt');
assets.set('/language.js','../../src/console/language.js.txt');
// The page's native ES modules (no bundler): host/ui/core/*.js, host/ui/tabs/*.js, host/ui/wizard.js,
// host/ui/shell.js and any top-level host/ui/*.css. Only names this pattern spells exactly are served, so no
// request can reach another folder ("..", "\\", "%", a query or a second dot never match), and only a regular
// file inside host/ui answers.
const moduleAsset=/^\/(?:(?:core|tabs)\/[a-z][a-z0-9-]{0,39}\.js|(?:wizard|shell)\.js|[a-z][a-z0-9-]{0,39}\.css)$/;
const uiDir=join(import.meta.dirname,'ui');
function uiAsset(url) {
  if (assets.has(url)) return assets.get(url);
  if (typeof url!=='string' || !moduleAsset.test(url)) return null;
  const file=url.slice(1);
  try { return statSync(join(uiDir,file)).isFile() ? file : null; } catch { return null; }
}
const languages=new Set(['auto','ko','en']);
const expired='설정 링크가 만료되었습니다. 마당 앱 폴더에서 Madang.exe --settings madang://settings/home 을 실행하세요.';
const busyError='진행 중인 설정이 끝난 뒤 다시 시도하세요.';
const activeError='실행 중인 작업이 있습니다. 작업을 중단해도 되는지 확인한 뒤 다시 시도하세요.';
const restartError='이렇게 실행한 마당은 여기서 다시 시작할 수 없습니다. 중지한 뒤 마당 앱 폴더의 Madang.exe로 다시 켜세요.';
// Madang.exe starts the host again when it exits with this code. The launcher
// keeps its lifetime mutex meanwhile, so no other copy starts a second host.
export const restartExitCode=75;
// Exit code of --quit-idle when the host refuses to stop because work is running.
export const refusedExitCode=3;
const controlFile=dir=>join(dir,'control.json');
// 'permissions' is another name of 'policy' (the Permissions tab); the page picks the tab.
const sections=new Set(['providers','policy','roots','server','home','security','permissions','dots','automation']);
export const defaultSettingsPort=24024;

// A browser can prove possession of its origin-scoped key after a reload. Neither
// a cookie (shared across loopback ports) nor a stored bearer authorizes settings.
function decodeKeyPart(value, length) {
  if (typeof value!=='string' || value.length!==Math.ceil(length*4/3)) return;
  const bytes=Buffer.from(value,'base64url');
  if (bytes.length===length && bytes.toString('base64url')===value) return bytes;
}
// Ports of 1024 and above from https://fetch.spec.whatwg.org/#block-bad-port
// (the full list is in server.mjs); browsers refuse to open them.
const blockedPorts=new Set([1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080]);
const browserDays=30, sessionTime=2*3600000;
const browserEntry=b=>!!b && typeof b==='object' && decodeKeyPart(b.publicKey,65)?.[0]===4 &&
  typeof b.origin==='string' && Number.isFinite(b.expiresAt);
export const validSettingsPort=port=>Number.isInteger(port) && port>=1024 && port<=65535 && !blockedPorts.has(port);

// Settings links may come from a web page. With the browser's "always allow"
// choice there is no prompt, so a page could launch them in a loop. Open at
// most one settings link per gap; Start menu opens are not limited.
// restart: a supervising Madang.exe starts the host again after closed
// resolves with 'restart'. Without one, the settings page can only stop it.
export async function listen(dir, launch=openBrowser, {linkGap=2000, ilsonApp=ilsonLink(), instructions, picker, restart=false, signIn=cloudLogin}={}) {
  // A process-lifetime transaction releases the lock even on an unclean exit.
  const file=join(dir,'instance.sqlite');
  let lock;
  try {
    mkdirSync(dir,{recursive:true,mode:0o700});
    // SQLite opens a file that it may only read all the same, and then its exclusive lock keeps nobody out.
    closeSync(openSync(file,'a'));
    lock=new DatabaseSync(file);
    lock.exec('BEGIN EXCLUSIVE');
  } catch(e) {
    lock?.close();
    if (e.errcode===5) throw new PlaceError(`마당이 이미 켜져 있지만 답하지 않습니다: ${dir}\n잠시 뒤 다시 실행하세요. 그대로면 PC를 다시 시작하세요.`,
      `Madang is already running but does not answer: ${dir}\nRun it again in a moment. If nothing changes, restart the PC.`);
    if ([11,26].includes(e.errcode & 255)) throw new PlaceError(
      `이 파일이 손상되어 읽을 수 없습니다: ${file}\n마당이 한 번에 하나만 켜지게 하는 파일이고 다른 내용은 없습니다. 지우고 Madang.exe를 다시 실행하세요.`,
      `This file is damaged and cannot be read: ${file}\nIt only keeps a second Madang from running and holds nothing else. Delete it and run Madang.exe again.`);
    throw told(e,e.path ?? dir) ?? e;
  }
  let origin, closing, service, reason='stop', finish;
  const closed=new Promise(resolve=>{finish=resolve;});
  const languageFile=join(dir,'language.json');
  let language='auto', systemLanguage;
  try {
    const saved=getJSON(languageFile);
    if (languages.has(saved)) language=saved;
  } catch { /* A damaged UI preference must not prevent startup. */ }
  // The preferred port applies at the next start; a busy port falls back to a free one.
  const portFile=join(dir,'settings-port.json');
  let preferredPort=defaultSettingsPort;
  try {
    const saved=getJSON(portFile);
    if (validSettingsPort(saved)) preferredPort=saved;
  } catch { /* A damaged port preference falls back to the default. */ }
  const attemptedPort=preferredPort;
  const settingsPort=()=>({port:preferredPort,active:server.address().port,attempted:attemptedPort});
  const control=random(), tickets=new Map(), sessions=new Map();
  // The settings page can close only a window it opened itself. A single,
  // authenticated login pairs that navigation with Wrangler's validated URL.
  // Neither OAuth state nor credentials are returned through the settings API.
  let loginWindow;
  async function login(dir,{windowId,signal,opener}) {
    if (!windowId) return signIn(dir,{signal,opener,completionOrigin:origin});
    const slot={id:windowId, ...Promise.withResolvers()};
    loginWindow=slot;
    let fallback;
    try {
      return await signIn(dir,{signal,completionOrigin:origin,opener:url=>{
        if (signal.aborted || loginWindow!==slot) return;
        slot.resolve(url);
        // Some browsers accept window.open but block the subsequent navigation.
        fallback=setTimeout(()=>{
          if (loginWindow===slot && !signal.aborted) {
            loginWindow=undefined;
            opener(url);
          }
        },3000);
      }});
    } finally {
      clearTimeout(fallback);
      slot.resolve(null);
      if (loginWindow===slot) loginWindow=undefined;
    }
  }
  let lastLink=-Infinity;
  function issue(map,record,limit=16) {
    const token=random();
    if(map.size>=limit) map.delete(map.keys().next().value);
    map.set(token,record);
    return token;
  }
  const session=extra=>issue(sessions,{expiresAt:Date.now()+sessionTime,...extra},64);
  // Browsers that opened these settings from a launcher link once. Only their public keys are kept, across Host
  // restarts, each for the origin it was made on: while this Host uses another port, whatever answers on the usual
  // one could have that browser sign for it.
  const browsersFile=join(dir,'browsers.json');
  let browsers=[];
  try {
    const saved=getJSON(browsersFile,[]);
    if (Array.isArray(saved)) browsers=saved.filter(browserEntry).slice(0,16);
  } catch { /* A damaged list only means opening Madang.exe once more. */ }
  const challenges=new Map();
  const remembered=publicKey=>browsers.some(b=>b.publicKey===publicKey && b.origin===origin && b.expiresAt>Date.now());
  // Every use starts the days again.
  function keepBrowser(publicKey) {
    const expiresAt=Date.now()+browserDays*86400000;
    browsers=[{publicKey,origin,expiresAt},...browsers.filter(b=>b.publicKey!==publicKey && b.expiresAt>Date.now())].slice(0,16);
    try {saveJSON(browsersFile,browsers);} catch { /* Kept until this Host ends. */ }
    return expiresAt;
  }
  function forgetBrowsers(token) {
    // On disk first: a list that could not be cleared must not look cleared.
    saveJSON(browsersFile,[]);
    browsers=[];
    tickets.clear();
    challenges.clear();
    for (const id of sessions.keys()) if (id!==token) sessions.delete(id);
  }
  async function browserSession(op,token,body) {
    const {publicKey,challenge,signature}=body;
    const raw=decodeKeyPart(publicKey,65);
    if (raw?.[0]!==4 || Object.keys(body).length!==(op==='resume'?3:1)) return;
    const key=await webcrypto.subtle.importKey('raw',raw,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    if (closing) return;
    if (op==='remember') {
      // Only a session that came from a launcher link adds a browser, never one that a browser resumed.
      const opened=sessions.get(token);
      if (!(opened?.expiresAt>Date.now()) || opened.resumed) return;
      return {expiresAt:keepBrowser(publicKey)};
    }
    if (!remembered(publicKey)) return;
    if (op==='challenge') return {challenge:issue(challenges,{publicKey,until:Date.now()+30000})};
    const asked=challenges.get(challenge);
    challenges.delete(challenge);
    const proof=decodeKeyPart(signature,64);
    if (!proof || asked?.publicKey!==publicKey || !(asked.until>Date.now())) return;
    const message=Buffer.from('madang-settings-v1\n'+origin+'\n'+challenge);
    if (!await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,proof,message)) return;
    if (closing || !(asked.until>Date.now()) || !remembered(publicKey)) return;
    // A session for each tab, so that forgetting can end the others.
    return {session:session({resumed:true}),expiresAt:keepBrowser(publicKey)};
  }
  // connect: the page opens its window for a new connection, as its button does. A name is only a suggestion there.
  function link(section,connect) {
    if(section!==undefined && !sections.has(section)) throw Error('Invalid section');
    return origin+'/#local='+issue(tickets,Date.now()+600000)+(section?'&section='+section:'')+
      (connect===undefined?'':'&connect='+(connectName.test(connect)?connect:''));
  }
  // The Start menu entry, cold or warm: always this PC's settings, configured
  // or not. The work console opens only from its button in settings.
  function open() {
    if (!closing) launch(link());
  }
  // Why the host should not stop now: more running tasks than whoever asks knows of, or
  // a settings operation in progress (in any settings tab) that they do not know of.
  function refusal({active:known=0,busy=false}={}) {
    const {active}=service.state();
    if (active>known) return {reason:'active',active,error:activeError};
    if (service.busy() && !busy) return {reason:'busy',active:0,error:busyError};
    return null;
  }
  // While this host hung, whoever asked it to stop has given up, and may have wanted it running since.
  const gone=res=>delay(50).then(()=>res.destroyed);
  // Settles once the answer was delivered or its connection went away.
  const responded=res=>new Promise(resolve=>{
    res.once('close',resolve);
    setTimeout(resolve,5000).unref();
  });
  const server=createServer({requestTimeout:30000,headersTimeout:10000},async(req,res)=>{
    // A restart can immediately reuse the settings port. Keep the browser
    // from sending the new session's first POST over the old Host's socket.
    res.setHeader('Connection','close');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');
    const send=(code,data)=>{
      if (res.destroyed) return;
      res.writeHead(code,{'content-type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    const deny=()=>send(403,{error:expired});
    const fail=e=>send(400,{error:e.message,...(e.en && {en:e.en}),...(e.kind && {kind:e.kind})});
    try {
      const {url,headers,method}=req;
      if ('http://'+headers.host!==origin || req.headersDistinct.host?.length!==1 ||
          (headers.origin && headers.origin!==origin)) return deny();
      // Not a refusal: a page must not take a Host on its way out for one that forgot its browser.
      if (closing) return send(503,{error:'closing'});
      // No session, callback parameters, or privileged actions on the landing
      // page. The signed-in state always comes from Wrangler's account check.
      if (method==='GET' && url==='/cloud-done') {
        res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
        res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
        return res.end(readFileSync(join(import.meta.dirname,'ui','cloud-done.html')));
      }
      if (method==='GET' && url==='/cloud-done.js') {
        res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});
        return res.end("if (location.pathname==='/cloud-done' && !location.search && !location.hash) window.close();");
      }
      if (method==='GET' && /^\/cloud-login\/[a-f0-9]{32}$/.test(url)) {
        if (headers['sec-fetch-site']!=='same-origin' || headers['sec-fetch-mode']!=='navigate' ||
            headers['sec-fetch-dest']!=='document') return deny();
        const id=url.slice('/cloud-login/'.length);
        // The popup GET and the authenticated POST use different sockets.
        for (let i=0;!loginWindow && !closing && !res.destroyed && i<20;i++) await delay(25);
        const slot=loginWindow;
        if (!slot || slot.id!==id || slot.claimed || closing || res.destroyed) return deny();
        slot.claimed=true;
        const location=await slot.promise;
        if (!location || slot!==loginWindow || closing || res.destroyed) return deny();
        loginWindow=undefined;
        res.writeHead(302,{Location:location});
        return res.end();
      }
      const asset=method==='GET' ? uiAsset(url) : null;
      if (asset) {
        const type=url==='/'?'text/html':url.endsWith('.css')?'text/css':assets.has(url)?'text/javascript':'application/javascript';
        let body=readFileSync(join(uiDir,asset),'utf8');
        if (url==='/') {
          systemLanguage ??= displayLanguage();
          const system=await systemLanguage;
          body=body.replace('<html lang="ko">','<html lang="'+(language==='auto'?system:language)+
            '" data-system-language="'+system+'" data-language="'+language+'">');
        }
        res.writeHead(200,{'content-type':type+'; charset=utf-8'});
        return res.end(body);
      }
      // Settings and the commands that hand out authority are for this PC only, never through a proxy or a tunnel.
      if ((url.startsWith('/local/') || url==='/command/lead-lease' || url==='/command/dot-worker') &&
          (req.socket.remoteAddress!=='127.0.0.1' ||
           Object.keys(headers).some(k=>k==='forwarded'||k.startsWith('x-forwarded-')||k==='cf-connecting-ip'))) return deny();
      if (url.startsWith('/command/') && method==='POST' && !headers.origin && headers.authorization==='Bearer '+control) {
        const status={running:true,...service.state()};
        if (url==='/command/lead-lease' || url==='/command/dot-worker') {
          const isDotWorker=url==='/command/dot-worker';
          // Local CLI only. The browser API never returns bearer credentials.
          if (headers['sec-fetch-site'] || headers['content-type']!=='application/json') return deny();
          let size=0;
          const chunks=[];
          for await (const chunk of req) {
            if ((size+=chunk.length)>(isDotWorker?32768:4096)) return deny();
            chunks.push(chunk);
          }
          try {
            const body=JSON.parse(Buffer.concat(chunks).toString());
            return send(200,isDotWorker?await service.dotWorker(body):await service.lease(body));
          }
          catch(error) {
            if(error.kind==='busy')return send(429,{error:'server_busy'});
            if(isDotWorker && error.uncertain)return send(502,{error:'outcome_unknown'});
            return send(403,{error:'lead_unavailable'});
          }
        }
        if (url==='/command/open') open();
        else if (/^\/command\/connect(?:\/|$)/.test(url)) launch(link('dots',url.slice(17)));
        else if (url.startsWith('/command/open/') && sections.has(url.slice(14))) {
          const now=Date.now();
          if (now-lastLink>=linkGap) {lastLink=now;launch(link(url.slice(14)));}
        }
        else if (url==='/command/quit') {
          if (await gone(res)) return;
          const done=responded(res);
          send(200,status);
          return void halt('stop',done);
        }
        // For Setup: decide and begin stopping in one step, so no task can
        // start between an idle answer and the stop.
        else if (url==='/command/quit-idle') {
          if (await gone(res)) return;
          const refused=refusal();
          if (refused) return send(409,{...status,refused:refused.reason});
          const done=responded(res);
          send(200,{...status,stopping:true});
          return void halt('stop',done);
        }
        else if (url!=='/command/status') return deny();
        return send(200,status);
      }
      if (!/^\/local\/[a-z-]+$/.test(url) || (headers['sec-fetch-site'] && headers['sec-fetch-site']!=='same-origin')) return deny();
      const op=url.slice(7);
      if (method!==(op==='status'?'GET':'POST') ||
          (method==='POST' && (headers.origin!==origin || headers['content-type']!=='application/json'))) return deny();
      const token=headers.authorization?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/)?.[1];
      if (op==='exchange') {
        if (!(tickets.get(token)>Date.now())) return deny();
        tickets.delete(token);
        return send(200,{session:session()});
      }
      const resuming=op==='challenge' || op==='resume';
      const browserOp=resuming || op==='remember';
      if (resuming ? headers.authorization!==undefined : !(sessions.get(token)?.expiresAt>Date.now())) return deny();
      if (browserOp && headers['sec-fetch-site']!=='same-origin') return deny();
      const chunks=[];
      let size=0;
      for await (const chunk of req) {
        if (browserOp && size+chunk.length>1024) return deny();
        if ((size+=chunk.length)>524288) return send(413,{error:'설정 용량을 줄이세요.'});
        chunks.push(chunk);
      }
      const body=size?JSON.parse(Buffer.concat(chunks).toString()):{};
      if (!body || Array.isArray(body) || typeof body!=='object') return deny();
      if (browserOp) {
        const result=await browserSession(op,token,body).catch(()=>undefined);
        return result ? send(200,result) : deny();
      }
      if (closing || !(sessions.get(token)?.expiresAt>Date.now())) return deny();
      // Stop or restart this PC's background app from the authenticated page. It names how many
      // tasks the owner was told would end, and whether a settings operation would be cut off;
      // whatever has begun since is refused, and the page asks again.
      if (op==='host') {
        const {action,active=0,busy=false,...rest}=body;
        if (!['stop','restart'].includes(action) || Object.keys(rest).length || !Number.isInteger(active) || active<0 ||
            typeof busy!=='boolean') return send(400,{error:'지원하지 않는 요청입니다.'});
        if (action==='restart' && !restart) return send(409,{error:restartError,reason:'unsupported'});
        const refused=refusal({active,busy});
        if (refused) return send(409,refused);
        const done=responded(res);
        send(200,action==='restart'?{restarting:true}:{stopping:true});
        return void halt(action,done);
      }
      if (op==='language') {
        // 'ilson' is a page tab only, never a link section: its fresh link has no section and
        // the page keeps the tab in its own history entry.
        const ilsonTab=body.section==='ilson';
        if (!languages.has(body.language) || (!ilsonTab && !sections.has(body.section))) return send(400,{error:'Invalid language or section'});
        saveJSON(languageFile,body.language);
        language=body.language;
        return send(200,{url:link(ilsonTab?undefined:body.section)});
      }
      // The remembered browsers of this window. Forgetting them also ends every other open tab; the one that asked stays
      // until it is closed or loaded again.
      if (op==='browsers') {
        const keys=Object.keys(body);
        if (keys.length && (keys.length>1 || body.forget!==true)) return send(400,{error:'지원하지 않는 요청입니다.'});
        if (body.forget) forgetBrowsers(token);
        return send(200,{count:browsers.filter(b=>b.origin===origin && b.expiresAt>Date.now()).length,days:browserDays});
      }
      if (op==='settings-port') {
        if (Object.keys(body).some(key=>key!=='port')) return send(400,{error:'알 수 없는 항목이 있습니다.'});
        if (!validSettingsPort(body.port)) return send(400,{error:'사용할 수 없는 포트입니다.'});
        saveJSON(portFile,body.port);
        preferredPort=body.port;
        return send(200,settingsPort());
      }
      if (op==='ilson-connect') {
        try {return send(200,await ilsonApp(body));}
        catch(e) {return send(400,{error:e instanceof InputError?e.message:'요청을 처리할 수 없습니다.'});}
      }
      // OPERATIONS says what ends when the tab goes away.
      let windowSignal;
      if (Object.hasOwn(OPERATIONS,op) && OPERATIONS[op].cancel) {
        const pending=new AbortController();
        windowSignal=pending.signal;
        res.once('close',()=>{if (!res.writableEnded) pending.abort();});
        if (res.destroyed) return;
      }
      if (op==='browse') body.language=language==='auto'?await (systemLanguage ??= displayLanguage()):language;
      try {
        const result=await service.handle(op,body,windowSignal);
        // hostControl tells the page it may offer stop, and restart under a launcher.
        const extra=op==='status'?{programDir:root,hostDataDir:dir,hostControl:{stop:true,restart},cloudLoginWindow:true,settingsPort:settingsPort()}:{};
        send(200,{...result,...extra});
      }
      catch(e){fail(e);}
    } catch(e) {if (!res.headersSent) fail(told(e) ?? new InputError('요청을 처리할 수 없습니다.'));}
  });
  // Stopping the service starts at once, so no new task begins; the listener
  // closes after the answer that asked for it has been delivered.
  function halt(why,answered) {
    if (closing) return closing;
    reason=why;
    const halted=Promise.resolve(service?.stop());
    halted.catch(()=>{});
    closing=(async()=>{
      await answered;
      rmSync(controlFile(dir),{force:true});
      server.close();
      server.closeAllConnections();
      try {await halted;} finally {lock.close();finish(reason);}
    })();
    // A stop that fails is still a stop: after a crash Madang.exe would start this host again.
    closing.catch(()=>{});
    return closing;
  }
  function stop(){return halt('stop');}
  try {
    service=controller(dir,{instructions,picker,opener:launch,login});
    try {
      server.listen(attemptedPort,'127.0.0.1');
      await once(server,'listening');
    } catch(e) {
      if (e?.code!=='EADDRINUSE' && e?.code!=='EACCES') throw e;
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
    }
    origin='http://127.0.0.1:'+server.address().port;
    saveJSON(controlFile(dir),{origin,control});
    return {link,open,stop,closed};
  } catch(e) {await stop();throw e;}
}

function installFolder(folder) {
  if (!/^[A-Za-z]:\\/.test(folder) || /["%\x00-\x1f]/.test(folder) || win32.normalize(folder)!==folder)
    throw Error('Invalid installation folder');
  return folder;
}

// A literal executable path is followed by one switch and exactly one URI.
// There is no shell, user-controlled switch, URL decoding or PATH lookup.
// Madang.exe checks the seven links itself and relays to a running host without Node.
export function protocolCommand(folder) {
  return '"'+win32.join(installFolder(folder),'Madang.exe')+'" --settings "%1"';
}

function registerLinks() {
  if (process.platform!=='win32' || !process.env.LOCALAPPDATA ||
      relative(join(process.env.LOCALAPPDATA,'Programs','Madang'),root) ||
      relative(join(root,'node.exe'),process.execPath) || !statSync(join(root,'Madang.exe')).isFile()) throw Error();
  // Registration is an explicit installer action. Never replace an existing
  // handler, including a machine-level registration hidden by a user override.
  const script=String.raw`
    $ErrorActionPreference = 'Stop'
    $path = 'Software\Classes\madang'
    $cu = [Microsoft.Win32.Registry]::CurrentUser
    $lm = [Microsoft.Win32.Registry]::LocalMachine
    $chosen = $cu.OpenSubKey('Software\Microsoft\Windows\Shell\Associations\UrlAssociations\madang\UserChoice')
    if ($chosen -and $chosen.GetValue('ProgId') -cne 'madang') { exit 2 }
    foreach ($hive in @($lm,$cu)) {
      $old = $hive.OpenSubKey($path)
      if ($null -eq $old) { continue }
      $open = $old.OpenSubKey('shell\open\command')
      if ($null -eq $open -or $open.GetValue('') -cne $env:MADANG_LINK_COMMAND -or
          $null -ne $open.GetValue('DelegateExecute') -or $null -eq $old.GetValue('URL Protocol')) { exit 2 }
      if ($hive -eq $cu) { exit 0 }
    }
    $key = $cu.CreateSubKey($path)
    $key.SetValue('', 'URL:Madang settings')
    $key.CreateSubKey('DefaultIcon').SetValue('', $env:MADANG_LINK_ICON)
    $key.CreateSubKey('shell\open\command').SetValue('', $env:MADANG_LINK_COMMAND)
    $key.SetValue('URL Protocol', '')
  `;
  execFileSync(join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,stdio:'ignore',timeout:15000,env:{...process.env,DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',
      MADANG_LINK_COMMAND:protocolCommand(root),
      MADANG_LINK_ICON:'"'+join(root,'Madang.exe')+'",0'}});
}

async function command(dir, name) {
  let running;
  try {running=getJSON(controlFile(dir),null);} catch { /* Written anew at each start: a damaged one tells of no running host. */ }
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(running?.origin) || !/^[A-Za-z0-9_-]{43}$/.test(running?.control)) return null;
  return fetch(running.origin+'/command/'+name,{
    method:'POST',headers:{authorization:'Bearer '+running.control},redirect:'error',signal:AbortSignal.timeout(4000)
  }).catch(()=>null);
}

// True once no host holds this folder's instance lock, the last thing a host
// releases. Polled for up to the timeout after a stop was accepted.
export async function released(dir,timeout=30000) {
  const deadline=performance.now()+timeout;
  if (!existsSync(join(dir,'instance.sqlite'))) return true;
  for (;;) {
    let probe;
    try {
      probe=new DatabaseSync(join(dir,'instance.sqlite'));
      probe.exec('BEGIN EXCLUSIVE');
      probe.exec('ROLLBACK');
      return true;
    } catch(e) {
      // Only a host holds it. A folder that cannot be written has none.
      if (e.errcode!==5) return true;
      if (performance.now()>=deadline) return false;
    } finally {probe?.close();}
    await delay(150);
  }
}

// --quit-idle: stop only when no task runs and no settings operation is in
// progress. Prints one JSON line; exit 0 when no host runs any more, 3 when it
// refused, 1 on failure.
async function quitIdle(dir) {
  const print=(value,code)=>{console.log(JSON.stringify(value));process.exitCode=code;};
  const r=await command(dir,'quit-idle');
  // No answer: either nothing runs, or a host that no longer answers holds the folder.
  if (!r) return await released(dir,0)?print({running:false},0):print({running:true,error:'unresponsive'},1);
  if (r.status===409) return print({...await r.json(),running:true},refusedExitCode);
  if (!r.ok) return print({running:true,error:'refused'},1);
  const stopped=await released(dir);
  print(stopped?{running:false,stopped:true}:{running:true,error:'timeout'},stopped?0:1);
}

async function main(args) {
  // Set only by Madang.exe for the host it supervises; never passed to agents.
  const supervised=process.env.MADANG_HOST_SUPERVISOR==='1';
  delete process.env.MADANG_HOST_SUPERVISOR;
  const connect=args[0]==='--connect' && args.length<=2;
  const cmd=connect?'--open':args[0]??'--open';
  if(args.length>1 && !connect) throw Error();
  if(cmd==='--register-links') return registerLinks();
  if (!['--open','--background','--status','--quit','--quit-idle'].includes(cmd)) throw Error();
  const dir=cmd==='--open' || cmd==='--background'?startHostHome(root):hostHome();
  if (cmd==='--quit-idle') return quitIdle(dir);
  const name=connect && connectName.test(args[1]??'')?args[1]:'';
  const r=await command(dir,connect?'connect'+(name && '/'+name):cmd==='--background'?'status':cmd.slice(2));
  if (r?.ok) {
    if (cmd==='--status') console.log(JSON.stringify(await r.json()));
    // Wait until the host has let go of the folder, as Setup expects.
    if (cmd==='--quit') await released(dir);
    return;
  }
  if (cmd==='--status' || cmd==='--quit') {
    const hung=!await released(dir,0);
    if (hung || cmd==='--status') console.log(JSON.stringify(hung?{running:true,error:'unresponsive'}:{running:false}));
    process.exitCode=1;
    return;
  }
  trustSystem();
  const log=hostLog(dir);
  const host=await listen(dir,openBrowser,{restart:supervised && cmd==='--background'}).catch(e=>{
    log('host-not-started',{reason:e.message});
    throw e;
  });
  // Madang.exe starts a host again that ends by itself. Nothing else says why it did.
  process.on('uncaughtExceptionMonitor',e=>
    log(['host-crashed',/[\w-]+\.m?js:\d+/.exec(e?.stack)?.[0]].filter(Boolean).join(' '),{reason:e?.message}));
  if (process.platform==='win32' && process.execPath.toLowerCase()===join(root,'node.exe').toLowerCase())
    refreshInstalledSkills();
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig,()=>void host.stop());
  // A child process or timer left behind must not keep a stopped host alive,
  // or Madang.exe would wait for it forever.
  void host.closed.then(why=>{
    process.exitCode=why==='restart'?restartExitCode:0;
    setTimeout(()=>process.exit(),5000).unref();
  });
  console.log('ready');
  if (connect) openBrowser(host.link('dots',name));
  else if (cmd==='--open') host.open();
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error=>{
    if(error instanceof DataHomeError || error instanceof PlaceError) {
      // Madang.exe shows every line that begins like this, and nothing else.
      const korean=/^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale);
      for (const line of (korean || !error.en ? error.message : error.en).split('\n')) console.error('MADANG_DATA: '+line);
      process.exitCode=1;
      return;
    }
    console.error(process.argv[2]==='--register-links'?'마당 설정 링크를 등록하지 못했습니다. 기존 연결과 설치 경로를 확인하세요.':'마당 호스트를 시작하지 못했습니다.');
    process.exitCode=1;
  });
}
