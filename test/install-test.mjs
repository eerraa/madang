// Both installers run against private temporary folders. No host profile or server is required.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';

const REPO=resolve(import.meta.dirname,'..');
const tmp=mkdtempSync(join(tmpdir(),'madang-install-'));
const target=join(tmp,'client folder');
const host=join(tmp,'host skills');
const cfg=join(tmp,'install.local.json');
const read=file=>readFileSync(file,'utf8');
const write=(file,data)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data);};
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const run=(name,...args)=>spawnSync(process.execPath,[resolve(REPO,name),...args],
  {encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,HOME:tmp,USERPROFILE:tmp}});
let passes=0, failures=0;
function ok(condition,title,info='') {
  if (condition) { passes++;console.log('PASS',title,info); }
  else { failures++;console.error('FAIL',title,info); }
}
const install=(...args)=>run('install.mjs',...args);
const copy=(...args)=>run('install-skill.mjs','--target',host,'--client',target,...args);
try {
  const dest=['--target',target];
  ok(install(...dest,'--dry-run').status===0 && !existsSync(target),'dry run writes nothing');
  for(const bad of ['relative',join(REPO,'installed-here'),dirname(REPO),REPO])
    ok(install('--target',bad,'--dry-run').status===1,'reject unsafe client target '+bad);
  ok(install(...dest,'--from',tmp).status===1,'no host profile import');
  // A generic manifest filename is not proof that this folder belongs to Madang.
  const otherManifest = join(target,'INSTALLED.json');
  for (const contents of ['{"project":"other","files":[]}', '{"files":[']) {
    write(otherManifest,contents);
    for (const more of [['--dry-run'],[]]) {
      const r=install(...dest,...more);
      ok(r.status===1 && /Unrecognized or incomplete INSTALLED\.json/.test(r.stderr) &&
        read(otherManifest)===contents && readdirSync(target).length===1,'leave unrelated or incomplete manifest untouched '+(more[0] ?? 'install'));
    }
  }
  rmSync(otherManifest);
  // A first install into a nonempty folder used to silently overwrite this file, even after dry-run.
  const theirs=join(target,'README.md');
  write(theirs,'My notes');
  for (const more of [['--dry-run'],[]]) {
    const result=install(...dest,...more);
    ok(result.status===1 && /Existing file differs: README\.md/.test(result.stderr) &&
      read(theirs)==='My notes' && readdirSync(target).length===1,'preserve an unowned file before any write '+(more[0] ?? 'install'));
  }
  // An interrupted pre-manifest install can resume if the files already written are exactly the shipped ones.
  write(theirs,readFileSync(join(REPO,'README.md')));
  ok(install(...dest).status===0,'install without profile settings');
  const manifest=()=>JSON.parse(read(join(target,'INSTALLED.json')));
  const first=manifest();
  const ownCli=join(target,'madang.mjs'), cliBefore=readFileSync(ownCli), manifestBefore=read(join(target,'INSTALLED.json'));
  write(ownCli,'local edit');
  const edited=install(...dest);
  ok(edited.status===1 && /Preserve local edits before updating madang\.mjs/.test(edited.stderr) &&
    read(ownCli)==='local edit' && read(join(target,'INSTALLED.json'))===manifestBefore,'updating does not overwrite a modified tracked CLI');
  write(ownCli,cliBefore);
  ok(first.version===JSON.parse(read(join(REPO,'package.json'))).version &&
    first.files.every(f=>f.sha256===hash(join(target,f.path))),'release version and all installed hashes');
  ok(!existsSync(join(target,'prompts')) && !existsSync(join(target,'pc-harness')) &&
    !first.files.some(f=>/^(prompts|pc-harness|agent-profiles)\//.test(f.path)),'clean install needs no external profiles or harness');
  ok(hash(join(REPO,'host/instructions.json'))===hash(join(target,'host/instructions.json')), 'public instructions are built in');
  const shipped=JSON.parse(read(join(target,'host/instructions.json')));
  ok(JSON.stringify(Object.keys(shipped))===JSON.stringify(['dot/START.md','dot/SUBSCRIBE.md']) &&
    [...shipped['dot/START.md']].length<=1000 && shipped['dot/START.md'].includes('role=workers') &&
    shipped['dot/START.md'].includes('guide:"dot-workers"') &&
    !/room-thread|role=sessions|thread session|guide:"ordinary"/i.test(shipped['dot/START.md']),
    'one Dot text for Dot workers only, plus the subscription text');
  const instructions=join(target,'host/instructions.json');
  const originalInstructions=readFileSync(instructions);
  write(instructions,'local');
  ok(install(...dest).status===1 && read(instructions)==='local','reject overwriting edited built-in instructions');
  write(instructions,originalInstructions);
  ok(!existsSync(join(target,'profiles')) && !first.files.some(f=>/^profiles\/|^duet\.mjs$/.test(f.path)),'no Duet profile or dispatcher is installed');
  for(const file of ['madang.mjs','data-home.mjs','mcp-call.mjs','network.mjs','cli/lead-auto.mjs','cli/dot-intents.mjs','cli/dot-worker.mjs','cli/base.mjs','install-skill.mjs',
      'console-admin.mjs','console-review.mjs','LICENSE'])
    ok(hash(join(REPO,file))===hash(join(target,file)),file+' installed byte for byte');
  // Read-only stands for a file that another program keeps open. One that is up to date is left alone.
  const guide='docs/for-agents.md', held=join(target,guide), current=readFileSync(held);
  chmodSync(held,0o444);
  ok(install(...dest).status===0,'a file with nothing new to write may be read-only');
  chmodSync(held,0o644);
  write(held,'an earlier version');
  write(join(target,'INSTALLED.json'),JSON.stringify({...first,files:first.files.map(f=>f.path===guide?{...f,sha256:hash(held)}:f)}));
  chmodSync(held,0o444);
  const stuck=install(...dest);
  chmodSync(held,0o644);
  ok(stuck.status===1 && stuck.stderr.includes(guide) && /Close the program that uses it.*run the same command again/.test(stuck.stderr) &&
    read(held)==='an earlier version','a file that cannot be written is named, with what to do',stuck.stderr);
  ok(install(...dest).status===0 && readFileSync(held).equals(current) && manifest().files.every(f=>f.sha256===hash(join(target,f.path))),
    'the same command then finishes the update');
  const docs=run('test/docs-test.mjs',target);
  ok(docs.status===0,'offline bilingual manuals and links',docs.stderr);
  // Losing ownership of a file must never mean deletion.
  const keep=['prompts/dot/GUIDE.md','prompts/duet/DEVELOP.md','prompts/lead/madang/SKILL.md','local-instructions/dot.md'];
  for(const path of [...keep,'docs/gone.md']) {
    write(join(target,path),'custom');
    first.files.push({path,sha256:hash(join(target,path))});
  }
  write(join(target,'INSTALLED.json'),JSON.stringify(first));
  write(cfg,JSON.stringify({target,values:{CHECK_WORD:'not-public',WORKSPACE:'not-public'}}));
  const migrated=install('--config',cfg);
  ok(migrated.status===0 && !migrated.stdout.includes('not-public') && !read(join(target,'INSTALLED.json')).includes('not-public') &&
    keep.every(path=>read(join(target,path))==='custom') && !manifest().files.some(f=>keep.includes(f.path)) &&
    !existsSync(join(target,'docs/gone.md')),'preserve independently owned profiles on upgrade');
  ok(copy('--dry-run').status===0 && !existsSync(host),'skill dry run is side-effect free');
  ok(copy().status===0 && copy().status===0,'install and refresh the standalone skill');
  const standalone=join(host,'madang');
  const skill=join(target,'skills','madang');
  const entry=read(join(skill,'SKILL.md'));
  const content=readdirSync(skill,{recursive:true}).filter(n=>n.endsWith('.md'));
  const sources=content.map(name=>read(join(REPO,'skills','madang',name)));
  ok(sources.every(page=>!/<[A-Z_]+>|\bdot\d+\b|[a-zA-Z]:[\\/]|\/(?:home|Users)\//.test(page)) &&
    sources.some(page=>page.includes('node "./madang.mjs"')) &&
    sources.every(page=>!/duet\.mjs|spawn_agent|cloudPair|team prepare|room finish|legacy sessions|dot-thread|session (?:open|send|list|retire|reconcile)|threadStopped|sessions\.md/.test(page)),
    'skill sources use relative client commands with no account or installation settings');
  ok(content.every(name=>hash(join(standalone,name))===hash(join(skill,name))),'standalone skill matches CLI copy');
  ok(content.every(name=>!/<[A-Z_]+>|not-public|pc-harness|prompts[\\/]/.test(read(join(skill,name)))) &&
    !/gpt-6|spawn_agent|--root|key issue/.test(entry) &&
    read(join(skill,'references','lead.md')).includes(target+'/madang.mjs'),'no engine policy or administrative command in worker entry');
  const another=join(tmp,'another client');
  const anotherHost=join(tmp,'another host');
  ok(install('--target',another).status===0 &&
    run(join(target,'install-skill.mjs'),'--target',anotherHost,'--client',another).status===0 &&
    read(join(anotherHost,'madang','references','lead.md')).includes(another+'/madang.mjs') &&
    existsSync(join(anotherHost,'madang','references','agents.md')) &&
    read(join(anotherHost,'madang','references','agents.md')).includes(another+'/madang.mjs') &&
    content.every(name=>hash(join(anotherHost,'madang',name))===hash(join(another,'skills','madang',name))),
    'rebind all commands and manuals from an installed client');
  const modified=join(standalone,'SKILL.md');
  write(modified,'user instructions');
  ok(copy().status===1 && read(modified)==='user instructions','do not overwrite local changes');
  const linkHost=join(tmp,'linked host');
  mkdirSync(linkHost);
  symlinkSync(skill,join(linkHost,'madang'),process.platform==='win32'?'junction':'dir');
  ok(run('install-skill.mjs','--target',linkHost,'--client',target).status===1 && read(join(skill,'SKILL.md'))===entry,
    'do not replace an existing link or write through it');
  ok(run('install-skill.mjs','--target',tmp,'--client',join(tmp,'missing')).status===1,'reject missing client');
  ok(run('install-skill.mjs','--target',join(REPO,'skills'),'--client',target).status===1,'protect skill source');
  // Resolve relative links lexically from a host's skill path, before any junction expansion.
  const hostSkill = join(tmp, 'host', 'skills', 'madang');
  const skillRoot = skill;
  const pages = new Map(readdirSync(skillRoot, { recursive: true })
    .filter(name => name.endsWith('.md')).map(name => [name, readFileSync(join(skillRoot, name), 'utf8')]));
  const reached = new Set(['SKILL.md']);
  const broken = [];
  for (const name of reached) {
    for (const [, link] of pages.get(name).matchAll(/\]\(([^)]+)\)/g)) {
      const [path, anchor] = link.split('#');
      const dest = path ? relative(hostSkill, resolve(hostSkill, dirname(name), path)) : name;
      const page = pages.get(dest);
      const headings = page?.split(/\r?\n/).filter(line => /^#+ /.test(line))
        .map(line => line.replace(/^#+ /, '').toLowerCase().replace(/[^\w -]/g, '').replaceAll(' ', '-'));
      if (!page || (anchor && !headings.includes(anchor))) broken.push(name + ' -> ' + link);
      else reached.add(dest);
    }
  }
  ok(!broken.length && reached.size === pages.size, 'all installed skill pages reachable through host links',
    [...broken, ...[...pages.keys()].filter(name => !reached.has(name))].join(', '));
  // Count complete rendered files once per ordinary route, excluding error recovery and setup.
  // Madang 0.4 skill: SKILL.md and references/{agents,dot,enroll,lead,recovery}.md.
  ok(JSON.stringify([...pages.keys()].map(n=>n.split('\\').join('/')).sort())===JSON.stringify(['SKILL.md',
    ...['agents','dot','enroll','lead','recovery'].map(r=>'references/'+r+'.md')]),'the 0.4 skill has exactly six pages');
  // The pages name the install folder. Its length is not the skill's, so a short stand-in is counted.
  const size = page => Buffer.byteLength(page.replaceAll(target, 'C:/Users/owner/Madang'));
  const skillRoutes = [
    ['worker', 1500, []],
    ['Dot workers', 9250, ['lead', 'dot']],
    ['agents', 9250, ['lead', 'agents']],
    ['enroll', 9250, ['lead', 'enroll']],
    ['recovery', 9250, ['lead', 'recovery']],
  ];
  for (const [route, budget, refs] of skillRoutes) {
    const missing = refs.filter(ref => !pages.has(join('references', ref + '.md')));
    const bytes = refs.reduce((sum, ref) => sum + size(pages.get(join('references', ref + '.md')) ?? ''), size(entry));
    ok(!missing.length && bytes < budget, route + ' skill reading budget (UTF-8 bytes)', missing.length ? 'missing ' + missing.join(', ') : bytes + ' / ' + budget);
  }

} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
