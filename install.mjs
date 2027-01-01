#!/usr/bin/env node
// Install the CLI. Remove only files an earlier install wrote and nobody edited since.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve, isAbsolute, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { skillFiles, outsideSource, refreshSkill } from './install-skill.mjs';
import { modules } from './packaging/modules.mjs';

const root = import.meta.dirname;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const stat = path => lstatSync(path,{throwIfNoEntry:false});
const json = path => JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
// INSTALLED.json itself may belong to another program, or an interrupted write may have left it incomplete.
function previousFiles(path) {
  let files;
  try { files = json(path)?.files; }
  catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  if (!Array.isArray(files) || !files.every(f => typeof f?.path === 'string' &&
      typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256)) || !files.some(f => f.path === 'madang.mjs'))
    throw Error('Unrecognized or incomplete INSTALLED.json. Keep this folder and install into a new target.');
  return files;
}
function git(...args) {
  try { return execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim(); }
  catch { return null; }
}

function main() {
  const {values} = parseArgs({options:{target:{type:'string'},config:{type:'string'},'dry-run':{type:'boolean'}}});
  if (values.target !== undefined && values.config !== undefined) throw Error('Choose --target or --config');
  const folder = values.target ?? json(resolve(root,values.config ?? 'install.local.json')).target;
  if (typeof folder !== 'string' || !isAbsolute(folder)) throw Error('An absolute client folder is required');
  const target = resolve(folder);
  outsideSource(target);

  const files = new Map();
  const guides = readdirSync(join(root,'docs'),{recursive:true}).filter(n=>/\.(?:md|svg|webp)$/.test(n))
    .map(n=>'docs/'+n.split(sep).join('/'));
  for (const name of [...modules(root,['madang.mjs','console-admin.mjs','console-review.mjs','install-skill.mjs']),'README.md','README.ko.md','LICENSE',
    'START-HERE.md','START-HERE.ko.md','INSTALL-AGENT.md','INSTALL-AGENT.ko.md',
    'skills/README.md','skills/README.ko.md',...guides,'host/instructions.json']) {
    files.set(name,readFileSync(join(root,name)));
  }
  for (const [name,data] of skillFiles(target)) files.set('skills/madang/'+name,data);
  const manifestPath = join(target,'INSTALLED.json');
  const existing = stat(manifestPath);
  if (existing && !existing.isFile()) throw Error('Invalid client manifest');
  const previous = existing ? previousFiles(manifestPath) : [];
  const tracked = new Map(previous.map(({path,sha256})=>[path,sha256]));
  const stale = [...tracked.keys()].filter(n=>!files.has(n) &&
    /^(?:docs|skills\/madang)\/(?:[\w-]+\/)*[\w.-]+\.(?:md|svg|webp)$/.test(n));
  const current = new Set();
  // Refuse aliases into other installations and check all files before writing.
  for (const name of [...files.keys(),...stale]) {
    const file = join(target,name);
    for (let dir=dirname(file);;dir=dirname(dir)) {
      const info=stat(dir);
      if (info && !info.isDirectory()) throw Error('Expected a directory for '+name);
      if (dir===target) break;
    }
    const info = stat(file);
    if (!info) continue;
    if (!info.isFile()) throw Error('Unexpected destination for '+name);
    // This is also the dry-run preflight: a matching filename is not proof of ownership.
    const hash = sha(readFileSync(file));
    if (files.has(name) && hash === sha(files.get(name))) current.add(name);
    else if (hash !== tracked.get(name)) {
      if (!tracked.has(name)) throw Error('Existing file differs: '+name+'. Choose a new target folder, or move the conflicting file to a backup location before retrying.');
      throw Error('Preserve local edits before updating '+name);
    }
  }
  const version = json(join(root,'package.json')).version;
  if (!values['dry-run']) {
    const status = git('status','--porcelain');
    const manifest = {version,commit:git('rev-parse','HEAD'),uncommitted:status===null?null:status!=='',
      installedAt:new Date().toISOString(),files:[...files].map(([path,data])=>({path,sha256:sha(data)}))};
    // Another program may hold a file open. What is written by then stays: the same command goes on from there.
    const change = (name,action) => {
      try { action(join(target,name)); }
      catch (e) {
        throw Error(`Could not write ${name} (${e.code}), so this installation is incomplete. `+
          'Close the program that uses it or clear its read-only mark, then run the same command again.');
      }
    };
    for (const [name,data] of files) if (!current.has(name)) change(name,file => {
      mkdirSync(dirname(file),{recursive:true});
      writeFileSync(file,data);
    });
    for (const name of stale) change(name,file => rmSync(file,{force:true}));
    change('INSTALLED.json',file => writeFileSync(file,JSON.stringify(manifest,null,2)+'\n'));
    if (existing) {
      const base=homedir();
      for (const folder of ['.agents/skills','.claude/skills','.gemini/antigravity-cli/skills']) {
        try {
          if (refreshSkill({target:join(base,folder),client:target,base}))
            console.log('Updated Madang skill in ~/'+folder);
        } catch { console.warn('Could not update Madang skill in ~/'+folder); }
      }
    }
  }
  console.log((values['dry-run']?'Would install ':'Installed ')+'Madang '+version+' ('+files.size+' files) in '+target);
}

if (import.meta.main) try { main(); }
catch (e) { console.error('install: '+(e instanceof SyntaxError?'Invalid installation JSON':e.message)); process.exitCode=1; }
