// The settings page installs the Madang usage skill only into fixed folders of
// a fake home. The real user home and host configuration are never touched.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

const tmp=mkdtempSync(join(tmpdir(),'madang-skill-'));
const home=join(tmp,'home user');
mkdirSync(home);
process.env.USERPROFILE=home;
process.env.HOME=home;
assert.equal(homedir(),home);

const {listen}=await import('../host/main.mjs');
const {installSkill, skillFiles, skillState}=await import('../install-skill.mjs');
const REPO=resolve(import.meta.dirname,'..');
const codex=join(home,'.agents','skills','madang'), claude=join(home,'.claude','skills','madang');
const agy=join(home,'.gemini','antigravity-cli','skills','madang');
const HOSTS=['codex','claude','agy','pi'];
const listOf=states=>({skills:HOSTS.map(host=>({host,state:states[host]}))});
const read=file=>readFileSync(file,'utf8');
const write=(file,data)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data);};
const link=(target,path)=>{mkdirSync(dirname(path),{recursive:true});symlinkSync(target,path,process.platform==='win32'?'junction':'dir');};
const digest=data=>createHash('sha256').update(data).digest('hex');
const snapshot=dir=>readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
  .map(e=>[join(e.parentPath,e.name),read(join(e.parentPath,e.name))]).sort().join('\n');

test.after(()=>rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200}));

test('rendering points at the bundled node.exe only when asked', ()=>{
  const client=join(tmp,'Madang app');
  const plain=skillFiles(client), bundled=skillFiles(client,{node:join(client,'node.exe')});
  const lead=n=>n.get('references/lead.md').toString();
  assert.ok(lead(plain).includes('node "'+client+'/madang.mjs"'));
  assert.ok(lead(bundled).includes('"'+join(client,'node.exe')+'" "'+client+'/madang.mjs"'));
  for (const [name,data] of bundled) {
    const text=data.toString();
    assert.ok(!/(^|[^\w.])node "/.test(text) && !text.includes('<MADANG_APP>'),name);
    assert.equal(text,plain.get(name).toString().split('node "'+client+'/').join('& "'+join(client,'node.exe')+'" "'+client+'/'),name);
  }
  // Between double quotes PowerShell and Git Bash would fill in $tools.
  const dollar=join(tmp,'Madang $tools');
  assert.ok(lead(skillFiles(dollar)).includes("`node '"+dollar+"/madang.mjs'`"));
  assert.ok(lead(skillFiles(dollar,{node:join(dollar,'node.exe')})).includes("`& '"+join(dollar,'node.exe')+"' '"+dollar+"/madang.mjs'`"));
  assert.throws(()=>skillFiles(join(tmp,"it's $5")));
  assert.throws(()=>skillFiles(client,{node:'node.exe'}));
  assert.throws(()=>skillFiles(client,{node:join(client,'no"de.exe')}));
});

test('state classification never writes', ()=>{
  const base=join(tmp,'states'), client=REPO, files=skillFiles(client);
  const at=name=>join(base,name,'madang');
  const state=name=>skillState(at(name),files,{base});
  assert.equal(state('missing'),'missing');
  installSkill({target:join(base,'owned'),client,base});
  assert.equal(state('owned'),'installed');
  write(join(at('unowned'),'SKILL.md'),'---\nname: madang\n---\n');
  assert.equal(state('unowned'),'custom');
  write(join(base,'file','madang'),'not a folder');
  assert.equal(state('file'),'custom');
  write(join(base,'blocked'),'a file where a folder belongs');
  assert.equal(state('blocked'),'unavailable');
  assert.equal(skillState(join(tmp,'elsewhere','madang'),files,{base}),'unavailable');
  link(join(base,'nowhere'),at('broken'));
  assert.equal(state('broken'),'custom');
  write(join(base,'other skill','SKILL.md'),'---\nname: other\n---\n');
  link(join(base,'other skill'),at('other'));
  assert.equal(state('other'),'custom');
  // Madang's own CLI copy is linked into skill folders. Report it, never follow it.
  link(at('owned'),at('linked'));
  assert.equal(state('linked'),'linked');
  const before=snapshot(base);
  for (const name of ['missing','owned','unowned','file','broken','other','linked']) state(name);
  assert.equal(snapshot(base),before);
  assert.ok(!existsSync(at('missing')));
});

test('local settings list and install the skill in a fake home', async t=>{
  const dir=join(tmp,'host');
  const host=await listen(dir,()=>{});
  t.after(()=>host.stop());
  const {hash,origin}=new URL(host.link());
  let token=hash.split('=')[1];
  const call=async(op,body,status=200)=>{
    const res=await fetch(origin+'/local/'+op,{method:'POST',
      headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,op+' '+JSON.stringify(body)+' '+(data.error||''));
    return data;
  };
  await call('skills',{},403);
  await call('skill-install',{host:'codex'},403);
  token=(await call('exchange',{})).session;
  const states=async()=>Object.fromEntries((await call('skills',{})).skills.map(s=>[s.host,s.state]));
  const listed=await call('skills',{});
  assert.deepEqual(listed,listOf({codex:'missing',claude:'missing',agy:'missing',pi:'missing'}));
  for (const bad of [{host:'codex'},{path:home}])
    await call('skills',bad,400);
  for (const bad of [{},{host:'gemini'},{host:'antigravity'},{host:'CODEX'},{host:'Pi'},{host:'codex',target:join(tmp,'x')},
    {host:'codex',path:home},{host:'agy',path:home},{host:'pi',target:join(tmp,'x')},{host:['codex']},{host:['agy']}])
    await call('skill-install',bad,400);
  assert.ok(!existsSync(join(home,'.agents')) && !existsSync(join(home,'.claude')) && !existsSync(join(home,'.gemini')));

  // Missing installs and matches; a second install is refused.
  // Pi shares the Codex folder, so it reports the same copy.
  assert.deepEqual(await call('skill-install',{host:'codex'}),listOf({codex:'installed',claude:'missing',agy:'missing',pi:'installed'}));
  assert.ok(read(join(codex,'references','lead.md')).includes('node "'+REPO+'/madang.mjs"'));
  assert.deepEqual(readdirSync(join(codex,'references')).sort(),['agents.md','dot.md','enroll.md','lead.md','recovery.md']);
  assert.ok(existsSync(join(codex,'.madang-skill.json')));
  await call('skill-install',{host:'codex'},400);
  await call('skill-install',{host:'pi'},400);
  assert.deepEqual(readdirSync(join(home,'.agents','skills')),['madang']);

  // An unedited owned copy of other files is outdated and may be updated.
  const marker=join(codex,'.madang-skill.json'), entry=join(codex,'SKILL.md');
  const old='---\nname: madang\n---\nolder release\n';
  writeFileSync(entry,old);
  writeFileSync(marker,JSON.stringify({...JSON.parse(read(marker)),'SKILL.md':digest(old)}));
  assert.equal((await states()).codex,'update');
  assert.equal((await states()).pi,'update');
  // Updating through Pi updates the one shared copy.
  const updated=Object.fromEntries((await call('skill-install',{host:'pi'})).skills.map(s=>[s.host,s.state]));
  assert.equal(updated.codex,'installed');
  assert.equal(updated.pi,'installed');
  assert.notEqual(read(entry),old);
  assert.deepEqual(readdirSync(join(home,'.agents','skills')),['madang']);

  // Local edits are kept, whichever host asks.
  writeFileSync(entry,'my notes');
  assert.equal((await states()).codex,'custom');
  assert.equal((await states()).pi,'custom');
  await call('skill-install',{host:'codex'},400);
  await call('skill-install',{host:'pi'},400);
  assert.equal(read(entry),'my notes');
  rmSync(codex,{recursive:true});

  // Pi alone installs into the shared folder, which Codex then reports.
  assert.deepEqual(await call('skill-install',{host:'pi'}),listOf({codex:'installed',claude:'missing',agy:'missing',pi:'installed'}));
  assert.deepEqual(readdirSync(join(home,'.agents','skills')),['madang']);
  assert.ok(!existsSync(join(home,'.gemini')));
  rmSync(codex,{recursive:true});

  // Antigravity has its own folder, separate from the shared one.
  assert.deepEqual(await call('skill-install',{host:'agy'}),listOf({codex:'missing',claude:'missing',agy:'installed',pi:'missing'}));
  assert.ok(existsSync(join(agy,'.madang-skill.json')));
  assert.ok(read(join(agy,'references','lead.md')).includes('node "'+REPO+'/madang.mjs"'));
  assert.ok(!existsSync(codex));
  await call('skill-install',{host:'agy'},400);
  writeFileSync(join(agy,'SKILL.md'),'agy notes');
  assert.equal((await states()).agy,'custom');
  await call('skill-install',{host:'agy'},400);
  assert.equal(read(join(agy,'SKILL.md')),'agy notes');
  assert.equal((await states()).codex,'missing');
  rmSync(join(home,'.gemini'),{recursive:true});

  // A linked Antigravity folder is reported and never written through.
  const agyApp=join(tmp,'Apps agy','madang','skills','madang');
  installSkill({target:dirname(agyApp),client:REPO});
  const agyBefore=snapshot(dirname(agyApp));
  link(agyApp,agy);
  assert.equal((await states()).agy,'linked');
  await call('skill-install',{host:'agy'},400);
  assert.equal(snapshot(dirname(agyApp)),agyBefore);
  rmSync(agy);

  // A linked ancestor of the Antigravity folder would place files elsewhere.
  rmSync(join(home,'.gemini'),{recursive:true});
  const gemini=join(tmp,'dotfiles gemini');
  mkdirSync(gemini);
  link(gemini,join(home,'.gemini'));
  assert.equal((await states()).agy,'custom');
  await call('skill-install',{host:'agy'},400);
  assert.deepEqual(readdirSync(gemini),[]);
  rmSync(join(home,'.gemini'));

  // A junction to the installed CLI copy is reported and never written through.
  const app=join(tmp,'Apps','madang','skills','madang');
  installSkill({target:dirname(app),client:REPO});
  const appBefore=snapshot(dirname(app));
  link(app,claude);
  assert.equal((await states()).claude,'linked');
  await call('skill-install',{host:'claude'},400);
  assert.equal(snapshot(dirname(app)),appBefore);
  rmSync(claude);

  // A linked ancestor would place files elsewhere.
  rmSync(join(home,'.claude'),{recursive:true});
  const dotfiles=join(tmp,'dotfiles claude');
  mkdirSync(dotfiles);
  link(dotfiles,join(home,'.claude'));
  assert.equal((await states()).claude,'custom');
  await call('skill-install',{host:'claude'},400);
  assert.deepEqual(readdirSync(dotfiles),[]);
  rmSync(join(home,'.claude'));

  // An unreadable location is unavailable and cannot be installed.
  write(join(home,'.claude'),'not a folder');
  assert.equal((await states()).claude,'unavailable');
  await call('skill-install',{host:'claude'},400);
  rmSync(join(home,'.claude'));

  assert.deepEqual(await call('skill-install',{host:'claude'}),listOf({codex:'missing',claude:'installed',agy:'missing',pi:'missing'}));
  // Nothing outside the fake home and the test's own folders was created.
  assert.deepEqual(readdirSync(home).sort(),['.agents','.claude']);
});

test('local settings replace only a Madang skill link with a copy', async t=>{
  for (const name of ['.agents','.claude','.gemini']) rmSync(join(home,name),{recursive:true,force:true});
  const dir=join(tmp,'host copy');
  const host=await listen(dir,()=>{});
  t.after(()=>host.stop());
  const {hash,origin}=new URL(host.link());
  let token=hash.split('=')[1];
  const call=async(op,body,status=200)=>{
    const res=await fetch(origin+'/local/'+op,{method:'POST',
      headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,op+' '+JSON.stringify(body)+' '+(data.error||''));
    return data;
  };
  const states=async()=>Object.fromEntries((await call('skills',{})).skills.map(s=>[s.host,s.state]));

  // The installed CLI copy that skill folders link to. It must never change.
  const app=join(tmp,'Apps copy','madang','skills','madang');
  installSkill({target:dirname(app),client:REPO});
  const appBefore=snapshot(dirname(app));
  link(app,claude);

  // Only an authenticated session may copy.
  await call('skill-copy',{host:'claude'},403);
  token=(await call('exchange',{})).session;
  assert.equal((await states()).claude,'linked');

  // Malformed requests carry no path and name only a fixed host.
  for (const bad of [{},{host:'gemini'},{host:'CLAUDE'},{host:'Pi'},{host:['claude']},{host:null},
    {host:'claude',target:join(tmp,'x')},{host:'claude',path:home},{host:'claude',replaceLink:true},
    {host:'agy',base:tmp},{path:app}])
    await call('skill-copy',bad,400);
  // Non-object bodies are turned away before the operation runs.
  for (const bad of [null,[],'claude',7])
    await call('skill-copy',bad,403);
  assert.equal((await states()).claude,'linked');
  assert.equal(snapshot(dirname(app)),appBefore);

  // skill-install still refuses the link.
  await call('skill-install',{host:'claude'},400);
  assert.equal((await states()).claude,'linked');

  // Copy replaces the link itself with an owned copy; the link target is untouched.
  assert.deepEqual(await call('skill-copy',{host:'claude'}),listOf({codex:'missing',claude:'installed',agy:'missing',pi:'missing'}));
  assert.ok(existsSync(join(claude,'.madang-skill.json')));
  assert.ok(read(join(claude,'references','lead.md')).includes('node "'+REPO+'/madang.mjs"'));
  assert.equal(snapshot(dirname(app)),appBefore);
  assert.deepEqual(readdirSync(join(home,'.claude','skills')),['madang']);
  // The copy is now a plain folder: writing to it leaves the original alone.
  writeFileSync(join(claude,'SKILL.md'),'my notes');
  assert.equal(snapshot(dirname(app)),appBefore);
  assert.equal((await states()).claude,'custom');

  // Every state other than linked is refused and left as it is.
  await call('skill-copy',{host:'claude'},400);
  assert.equal(read(join(claude,'SKILL.md')),'my notes');
  rmSync(join(home,'.claude'),{recursive:true});
  await call('skill-copy',{host:'claude'},400);
  assert.ok(!existsSync(join(home,'.claude')));
  assert.deepEqual(await call('skill-install',{host:'codex'}),listOf({codex:'installed',claude:'missing',agy:'missing',pi:'installed'}));
  const codexBefore=snapshot(codex);
  await call('skill-copy',{host:'codex'},400);
  await call('skill-copy',{host:'pi'},400);
  const marker=join(codex,'.madang-skill.json'), old='---\nname: madang\n---\nolder release\n';
  writeFileSync(join(codex,'SKILL.md'),old);
  writeFileSync(marker,JSON.stringify({...JSON.parse(read(marker)),'SKILL.md':digest(old)}));
  assert.equal((await states()).codex,'update');
  const updateBefore=snapshot(codex);
  await call('skill-copy',{host:'codex'},400);
  assert.equal(snapshot(codex),updateBefore);
  assert.notEqual(updateBefore,codexBefore);
  rmSync(join(home,'.agents'),{recursive:true});
  write(join(home,'.claude'),'not a folder');
  assert.equal((await states()).claude,'unavailable');
  await call('skill-copy',{host:'claude'},400);
  assert.equal(read(join(home,'.claude')),'not a folder');
  rmSync(join(home,'.claude'));
  // A link to something other than the Madang skill is custom and refused.
  const other=join(tmp,'other copy skill');
  write(join(other,'SKILL.md'),'---\nname: other\n---\n');
  link(other,claude);
  assert.equal((await states()).claude,'custom');
  await call('skill-copy',{host:'claude'},400);
  assert.equal(read(join(other,'SKILL.md')),'---\nname: other\n---\n');
  rmSync(claude);
  rmSync(join(home,'.claude'),{recursive:true});

  // Pi and Codex share one folder: copying through Pi replaces the one shared link.
  link(app,codex);
  assert.equal((await states()).pi,'linked');
  assert.deepEqual(await call('skill-copy',{host:'pi'}),listOf({codex:'installed',claude:'missing',agy:'missing',pi:'installed'}));
  assert.equal(snapshot(dirname(app)),appBefore);
  rmSync(join(home,'.agents'),{recursive:true});

  // A linked ancestor would place the copy elsewhere, even when the skill
  // folder itself is a Madang link. Nothing changes on either side.
  const dotfiles=join(tmp,'dotfiles copy gemini');
  mkdirSync(dotfiles);
  link(dotfiles,join(home,'.gemini'));
  await call('skill-copy',{host:'agy'},400);
  assert.deepEqual(readdirSync(dotfiles),[]);
  link(app,agy);
  const dotBefore=snapshot(dotfiles);
  await call('skill-copy',{host:'agy'},400);
  assert.equal(snapshot(dotfiles),dotBefore);
  assert.equal(snapshot(dirname(app)),appBefore);
  rmSync(join(dotfiles,'antigravity-cli','skills','madang'));
  rmSync(join(home,'.gemini'));

  // Nothing outside the fake home and the test's own folders was created.
  assert.deepEqual(readdirSync(home),[]);
});
