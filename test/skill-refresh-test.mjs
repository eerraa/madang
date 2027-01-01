import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {installSkill,skillFiles,skillState} from '../install-skill.mjs';

test('Host and lead updates refresh only unchanged copies bound to that installation',async t=>{
  const root=resolve(import.meta.dirname,'..'),home=mkdtempSync(join(tmpdir(),'madang-upgrade-'));
  t.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:4}));
  process.env.HOME=process.env.USERPROFILE=home;
  assert.equal(homedir(),home);
  const {refreshInstalledSkills}=await import('../host/control.mjs');
  const lead=join(home,'lead client');
  const upgrade=()=>execFileSync(process.execPath,[join(root,'install.mjs'),'--target',lead],{windowsHide:true,encoding:'utf8'});
  const agents=join(home,'.agents','skills'),claude=join(home,'.claude','skills'),agy=join(home,'.gemini','antigravity-cli','skills');
  const dest=target=>join(target,'madang');
  const state=(target,client)=>skillState(dest(target),skillFiles(client),{base:home});
  function old(target,client) {
    installSkill({target,client,base:home});
    const file=join(dest(target),'.madang-skill.json');
    const hashes=JSON.parse(readFileSync(file));
    const data=readFileSync(join(dest(target),'SKILL.md'),'utf8')+'\nPrevious version\n';
    writeFileSync(join(dest(target),'SKILL.md'),data);
    hashes['SKILL.md']=createHash('sha256').update(data).digest('hex');
    // A 0.3 copy still carried the thread sessions page that 0.4 replaced with dot.md.
    const retired='Thread sessions\n';
    writeFileSync(join(dest(target),'references','sessions.md'),retired);
    hashes['references/sessions.md']=createHash('sha256').update(retired).digest('hex');
    writeFileSync(file,JSON.stringify(hashes));
    assert.equal(state(target,client),'update');
  }
  upgrade();
  assert.equal(refreshInstalledSkills(),0);
  assert.equal(existsSync(agents),false);
  old(agents,root);
  old(claude,lead);
  mkdirSync(agy,{recursive:true});
  symlinkSync(dest(agents),dest(agy),process.platform==='win32'?'junction':'dir');
  assert.equal(refreshInstalledSkills(),1);
  assert.equal(refreshInstalledSkills(),0);
  assert.equal(state(agents,root),'installed');
  assert.equal(existsSync(join(dest(agents),'references','sessions.md')),false);
  assert.equal(existsSync(join(dest(agents),'references','dot.md')),true);
  assert.equal(state(claude,lead),'update');
  assert.match(upgrade(),/Updated Madang skill/);
  assert.equal(state(claude,lead),'installed');
  assert.equal(existsSync(join(dest(claude),'references','sessions.md')),false);
  assert.equal(state(agents,root),'installed');
  writeFileSync(join(dest(agents),'custom.md'),'my file');
  writeFileSync(join(dest(claude),'SKILL.md'),'my skill');
  assert.equal(refreshInstalledSkills(),0);
  upgrade();
  assert.equal(readFileSync(join(dest(agents),'custom.md'),'utf8'),'my file');
  assert.equal(readFileSync(join(dest(claude),'SKILL.md'),'utf8'),'my skill');
  assert.ok(lstatSync(dest(agy)).isSymbolicLink());
});
