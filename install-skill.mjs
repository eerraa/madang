#!/usr/bin/env node
// Copy only the Madang usage skill. No CLI invocation, account setup or host configuration.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const root = import.meta.dirname;
const marker = '.madang-skill.json';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// A refusal about the skill folder's contents, as opposed to an I/O failure.
export class SkillError extends Error {}
const check = (ok, message) => { if (!ok) throw new SkillError(message); };
const stat = path => lstatSync(path, {throwIfNoEntry:false});
const inside = (a,b) => {
  const part = relative(a,b);
  return part !== '..' && !part.startsWith('..'+sep) && !isAbsolute(part);
};
const safePath = path => isAbsolute(path) && !/[\x00-\x1f"\x60<>]|\$.*'|'.*\$/.test(path);
// PowerShell and Git Bash take a quoted path as it is, but between double quotes they fill in $.
const quote = path => path.includes('$') ? "'" : '"';
// How the pages start Madang: 1 the program, 3 the quote around the path, 4 the folder.
const COMMAND = /`(node|& (["']).+?\2) (["'])(.+?)\/madang\.mjs\3`/;

export function outsideSource(target, {replaceLink=false}={}) {
  check(isAbsolute(target), 'Choose an absolute destination');
  // On conversion the link itself is moved. Its source may be the bundled skill.
  let parent = replaceLink ? dirname(resolve(target)) : resolve(target);
  while (!stat(parent)) {
    const next = dirname(parent);
    check(next !== parent, 'Destination root is unavailable');
    parent = next;
  }
  const dest = resolve(realpathSync(parent), relative(parent,target));
  check(!inside(root,dest) && !inside(dest,root),'Keep source and destination separate');
}

function pages(folder, complete=true) {
  const files = new Map();
  function walk(dir, prefix) {
    for (const file of readdirSync(dir,{withFileTypes:true})) {
      const path = join(dir,file.name), name = prefix+file.name;
      if (file.isDirectory() && !file.isSymbolicLink()) walk(path,name+'/');
      else if (file.isFile() && name.endsWith('.md')) files.set(name,readFileSync(path,'utf8'));
      else check(name === marker && file.isFile(),'Unexpected file or link in skill folder');
    }
  }
  check(stat(folder)?.isDirectory(),'Expected a skill directory, not a link');
  walk(folder,'');
  check(!complete || (files.has('SKILL.md') && files.has('references/lead.md')),'Incomplete Madang skill');
  return files;
}

// Sources use ./ relative to the client. An installed copy has absolute
// examples, so recover its prefix when installing from a moved client.
// `node` names an executable to use instead of `node` on PATH, as in the
// Windows bundle, whose node.exe is not on PATH.
export function skillFiles(client, {node}={}) {
  check(safePath(client),'Invalid client folder');
  check(node === undefined || safePath(node),'Invalid Node.js path');
  const files = pages(join(root,'skills','madang'));
  const original = files.get('references/lead.md').match(COMMAND);
  check(original,'Missing client location in lead reference');
  const [,runner,,mark,folder] = original;
  const program = node && resolve(node), path = resolve(client), open = quote(path);
  const command = node ? '& '+quote(program)+program+quote(program) : 'node';
  for (const [name,text] of files) {
    // Match only command and manual references. A global ./ replacement
    // would also rewrite ../ links between skill pages.
    const [head,...commands] = text.split('`'+runner+' '+mark+folder+'/');
    const rendered = [head,...commands.map(part=>'`'+command+' '+open+path+'/'+part.replace(mark,open))].join('')
      .split('`'+folder+'/docs/').join('`'+path+'/docs/');
    check(!rendered.includes('<MADANG_APP>'),'Unresolved client path in '+name);
    files.set(name,Buffer.from(rendered));
  }
  return files;
}

export function checkClient(client) {
  for (const name of ['madang.mjs','data-home.mjs','mcp-call.mjs','network.mjs','cli/base.mjs','cli/lead-auto.mjs','cli/dot-worker.mjs']) {
    check(stat(join(client,name))?.isFile(),'Missing client component '+name);
  }
}

// With a base, every existing folder between it and the skill must be a plain
// directory. Writing through a link would change another location.
function linkedAncestor(base, dest) {
  check(isAbsolute(base) && inside(base,dirname(dest)),'Skill folder is outside its base');
  let path = resolve(base);
  for (const part of relative(path,dirname(dest)).split(sep).filter(Boolean)) {
    const info = stat(path = join(path,part));
    if (!info) return false;
    if (info.isSymbolicLink()) return true;
    if (!info.isDirectory()) throw Error('Expected a folder at '+path);
  }
  return false;
}

function owned(dest) {
  let previous;
  try { previous = JSON.parse(readFileSync(join(dest,marker),'utf8')); }
  catch (e) { if (e instanceof SyntaxError) return null; throw e; }
  if (!previous || typeof previous !== 'object' || Array.isArray(previous) ||
      Object.values(previous).some(v => typeof v !== 'string')) return null;
  return previous;
}

function unedited(dest) {
  const previous = owned(dest);
  if (!previous) return null;
  const current = pages(dest,false);
  if (current.size !== Object.keys(previous).length ||
      ![...current].every(([name,text])=>previous[name] === digest(text))) return null;
  return current;
}

// A link is reported, never followed for writing. It counts as a Madang skill
// only when its target is a directory with a SKILL.md named madang.
function linkedSkill(dest) {
  let real;
  try { real = realpathSync(dest); }
  catch (e) { if (['ENOENT','ENOTDIR','ELOOP'].includes(e.code)) return false; throw e; }
  if (!stat(real)?.isDirectory()) return false;
  const entry = stat(join(real,'SKILL.md'));
  if (!entry?.isFile()) return false;
  return /^---\r?\n(?:[^\r\n]*\r?\n)*?name:[ \t]*["']?madang["']?[ \t]*\r?\n/.test(readFileSync(join(real,'SKILL.md'),'utf8'));
}

// missing: nothing there yet. installed: Madang's unedited copy of these files.
// update: Madang's unedited copy of other files. linked: a link to a Madang skill.
// custom: anything edited, unowned or behind a link. unavailable: unreadable.
export function skillState(dest, files, {base}={}) {
  try {
    const blocked = base !== undefined && linkedAncestor(base,dest);
    const info = stat(dest);
    if (!info) return blocked ? 'custom' : 'missing';
    if (info.isSymbolicLink()) return linkedSkill(dest) ? 'linked' : 'custom';
    if (!info.isDirectory() || !stat(join(dest,marker))?.isFile()) return 'custom';
    let current;
    try { current = unedited(dest); }
    catch (e) { if (e instanceof SkillError) return 'custom'; throw e; }
    if (!current) return 'custom';
    const same = current.size === files.size &&
      [...files].every(([name,data])=>current.has(name) && digest(current.get(name)) === digest(data));
    return same ? 'installed' : blocked ? 'custom' : 'update';
  } catch { return 'unavailable'; }
}

// A managed copy can belong to another client installation. Never rebind it
// during an automatic update. The marker also covers the rendered lead.
export function refreshSkill({target, client, node, base}) {
  const dest = resolve(target,'madang');
  if (!stat(dest)?.isDirectory() || (base && linkedAncestor(base,dest))) return false;
  if (skillState(dest,skillFiles(client,{node}),{base}) !== 'update') return false;
  const lead = readFileSync(join(dest,'references','lead.md'),'utf8');
  const folder = lead.match(COMMAND)?.[4];
  if (!folder || !isAbsolute(folder) || relative(folder,client) !== '') return false;
  installSkill({target,client,node,base});
  return true;
}

// Replacing a link is a separate, explicit operation. It can neither create a
// missing installation nor replace a regular directory, even after a race.
export function installSkill({target, client, node, base, dryRun=false, replaceLink=false}) {
  check(target && client && isAbsolute(target) && isAbsolute(client),'Choose absolute target and client folders');
  checkClient(client);
  const dest = resolve(target,'madang');
  outsideSource(dest,{replaceLink});
  const files = skillFiles(client,{node});
  const hashes = Object.fromEntries([...files].map(([name,data])=>[name,digest(data)]));
  const ancestor = base ?? (replaceLink ? resolve(target,sep) : undefined);
  const guard = () => check(ancestor === undefined || !linkedAncestor(ancestor,dest),
    'A folder above the skill is a link. Install it at the link source.');
  guard();
  const existing = stat(dest);
  if (replaceLink) {
    check(existing?.isSymbolicLink() && linkedSkill(dest),'Choose a folder link to a Madang skill');
  } else if (existing) {
    check(existing.isDirectory() && stat(join(dest,marker))?.isFile(),
      'Existing skill or link is managed elsewhere. Update it at its source.');
    check(unedited(dest),'Installed skill contains local changes. Keep them before updating.');
  }
  if (!dryRun) {
    mkdirSync(target,{recursive:true});
    guard();
    const stage = mkdtempSync(join(target,'.madang-'));
    const next = join(stage,'new'), backup = join(stage,'previous');
    try {
      for (const [name,data] of files) {
        const path=join(next,name);
        mkdirSync(dirname(path),{recursive:true});
        writeFileSync(path,data);
      }
      writeFileSync(join(next,marker),JSON.stringify(hashes,null,2)+'\n');
      guard();
      if (existing) renameSync(dest,backup);
      try {
        if (existing) {
          const moved = stat(backup);
          check(moved?.ino === existing.ino && moved.dev === existing.dev &&
            (replaceLink ? moved.isSymbolicLink() : moved.isDirectory() && unedited(backup)),
            'Skill changed during installation');
        }
        renameSync(next,dest);
      }
      catch (e) {
        if (existing && !stat(dest)) renameSync(backup,dest);
        throw e;
      }
      if (replaceLink) unlinkSync(backup);
      else if (existing) rmSync(backup,{recursive:true});
    } finally {
      if (!stat(backup)) rmSync(stage,{recursive:true,force:true});
    }
  }
  return {dest,files};
}

function main() {
  const { values } = parseArgs({options:{
    target:{type:'string'},client:{type:'string'},'dry-run':{type:'boolean'},'replace-link':{type:'boolean'},
  }});
  const {target,client} = values;
  check(target && client && isAbsolute(target) && isAbsolute(client),
    'Usage: node install-skill.mjs --target <absolute skills directory> --client <absolute CLI folder> [--dry-run] [--replace-link]');
  const bundled = process.platform==='win32' && process.execPath.toLowerCase()===resolve(client,'node.exe').toLowerCase();
  const {dest,files} = installSkill({target,client,node:bundled?process.execPath:undefined,dryRun:!!values['dry-run'],replaceLink:!!values['replace-link']});
  console.log((values['dry-run']?'Would install ':'Installed ')+files.size+' Madang skill files in '+dest);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try { main(); }
  catch (error) { console.error('install-skill: '+error.message); process.exitCode=1; }
}
