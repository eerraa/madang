// What is typed after madang dot, read and checked before anything is asked or sent.
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

// This file ships on its own (see install-skill.mjs), so it mirrors the wire contract of src/dot/workers.mts
// (DOT_WORKER_MODELS, DOT_WORKER_EFFORTS, DOT_WORKER_ALIAS, DOT_SPAWN_MOST, DOT_WORKER_QUIET_MINUTES) instead of importing it.
const MODELS=['gpt-6.2-astra','gpt-6.2-sol'];
const MODEL_SHORT={astra:'gpt-6.2-astra',sol:'gpt-6.2-sol'};
const EFFORTS=['low','medium','high','xhigh','max','ultra'];
const ALIAS=/^[a-z][a-z0-9-]{0,31}$/;
const SPAWN_MOST=8;
const DOTS_MOST=9;
export const QUIET_MINUTES=30;
const STATES=['spawning','idle','busy','failed','retired'];
export const WORKER_ID=/^dw[0-9a-f]{24}$/;
const DOT=/^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$/;
const JOB=/^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,95}$/;
export const MSG=/^m[1-9]\d{0,15}$/;
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BRIEF_MAX=16*1024;
// A --tasks file holds up to eight tasks. Its size leaves room for eight whole briefs with every character escaped.
const TASKS_MOST=8;
const TASKS_MAX=1024*1024;

// A scope is one line placed before the brief; whoever passes the task on is shown only this line.
const SCOPE_HEADER='MADANG-SCOPE-V1: ';
const SCOPE_MAX=512;
const SCOPE_BAD=/[\p{Cc}\u2028\u2029]/u;

// Whoever passes the task on declines a line that leaves out the purpose, the material, the tools or the behaviour. Given the
// first two and what the task needs, this command writes the rest, in the words Madang uses for a request from the Console
// (ENDING in src/dot/direct.mts).
const ENDING={
  read:"Tools: file read, list and search in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. Report the findings in Madang, then end. No edits, no commands.",
  run:"Tools: file read and local test or check commands in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. Edit no files, report the result in Madang, then end.",
  edit:"Tools: file read, edits and local checks in the whole project, also reading other paths the task names, and Ilson's skills and MCP tools with their files. Change all that the purpose needs, also beyond the material, and nothing else. Report in Madang, then end.",
};

// The shape of the result, at the end of the task. The same words are in src/dot/task-output.mts, where the server reads them.
const OUTPUT_LINE='MADANG-OUTPUT-V1: The result is one JSON object that fits the schema below, and nothing else: no code fence, no text around it. '+
  'Where a report has to begin with the line CHANGED or UNCHANGED, the object comes after that line.';

const SCOPE_USE='[--purpose <text> --material <text> --needs <read|run|edit> | --scope <text>]';
const NO_63='gpt-6.3-astra cannot be spawned; use gpt-6.2-astra or gpt-6.2-sol';
const NO_PERSISTENT='persistent is not available for gpt-6.2 models; use low, medium, high, xhigh, max or ultra';

export const USAGE={
  list:'madang dot list [--dot <dot>] [--job <job>] [--worker <alias|id>] [--state <spawning|idle|busy|failed|retired>] [--include-retired] [--turns]',
  spawn:'madang dot spawn --dot <dot>[,<next dot>...] --job <job> [--model gpt-6.2-astra|gpt-6.2-sol] ([--effort <low|medium|high|xhigh|max|ultra>] [--count <1..8> | --name <name>] | --pool <[model:]effort:count,...>) [(--brief <text>|--brief-file <path>) '+SCOPE_USE+' [--output-file <json schema>] [--no-recheck]] [--yes] [--request <uuid>] [--wait <0..300>]',
  send:'madang dot send --job <job> --worker <alias|id> --brief-file <path> ('+SCOPE_USE+' [--output-file <json schema>] | --answer <msgId> | --add) [--no-recheck] [--request <uuid>] [--wait <0..300>]',
  check:'madang dot check --job <job> [--worker <alias|id>] [--request <uuid>] [--wait <0..300>]',
  watch:'madang dot watch --job <job> [--worker <alias|id>] [--after <msgId>] [--only <reason,...>] [--quiet <minutes>] [--for <1..1440 minutes>]',
  retire:'madang dot retire --job <job> (--worker <alias|id> [--force] | --all) [--request <uuid>] [--wait <0..300>]',
};
for(const verb of Object.keys(USAGE))USAGE[verb]+=' [--full]';
USAGE.spawn+='\n       madang dot spawn --dot <dot>[,<next dot>...] --job <job> --tasks <json file> [--model <model>] [--effort <effort>] [--output-file <json schema>] [--no-recheck] [--yes] [--request <uuid>] [--full]';
USAGE.send+='\n       madang dot send --job <job> --tasks <json file> [--output-file <json schema>] [--no-recheck] [--request <uuid>] [--full]';

const FLAGS={
  list:{values:['dot','job','worker','state'],bools:['include-retired','turns']},
  spawn:{values:['dot','job','model','effort','count','name','pool','brief','brief-file','scope','purpose','material','needs','output-file','tasks','request','wait'],
    bools:['yes','no-recheck']},
  send:{values:['job','worker','brief-file','scope','purpose','material','needs','output-file','tasks','answer','request','wait'],bools:['no-recheck','add']},
  check:{values:['job','worker','request','wait'],bools:[]},
  watch:{values:['job','worker','after','only','quiet','for'],bools:[]},
  retire:{values:['job','worker','request','wait'],bools:['all','force']},
};

export class Exit extends Error {
  constructor(out,exit){super(out.error);this.out=out;this.exit=exit;}
}

export const stop=(exit,error,extra={})=>{throw new Exit({ok:false,error,...extra},exit);};
const usage=(verb,extra={})=>stop(2,'usage',{usage:USAGE[verb]??Object.values(USAGE),...extra});

function parse(verb,argv) {
  const spec=FLAGS[verb];
  const o=Object.create(null);
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--body-file')stop(2,'usage',{usage:USAGE[verb]??USAGE.send,hint:'The brief is read from --brief-file <file> only; --body-file is not supported.'});
    if(typeof a!=='string'||!a.startsWith('--'))usage(verb);
    const k=a.slice(2);
    if(k in o)usage(verb);
    if(k==='full'||spec.bools.includes(k)){o[k]=true;continue;}
    if(!spec.values.includes(k))usage(verb);
    const v=argv[++i];
    if(typeof v!=='string'||!v.trim()||v.startsWith('--'))usage(verb);
    o[k]=v;
  }
  return o;
}

const waitOf=(verb,v)=>{
  if(v===undefined)return 0;
  if(!/^(0|[1-9]\d{0,2})$/.test(v)||Number(v)>300)usage(verb);
  return Number(v);
};

// Canonical JSON (sorted keys) for input hashes, so the same command always hashes the same.
export function canonical(v) {
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  if(v&&typeof v==='object')return '{'+Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
  return JSON.stringify(v===undefined?null:v);
}

export const inputHash=v=>createHash('sha256').update(canonical(v)).digest('hex');

function briefText(text,flag) {
  if(text.startsWith('\uFEFF'))text=text.slice(1);
  if(!text.trim()||/\0/.test(text))stop(2,'invalid_brief',{hint:`${flag} must hold non-empty text.`});
  if(Buffer.byteLength(text)>BRIEF_MAX)stop(2,'invalid_brief',{hint:`${flag} must be at most ${BRIEF_MAX} bytes.`});
  return text;
}

function readText(path,flag,max,error) {
  let fd;
  try { fd=openSync(path,'r'); } catch { stop(2,error,{hint:`${flag} must name a readable UTF-8 text file.`}); }
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile())stop(2,error,{hint:`${flag} must name a file.`});
    if(stat.size>max)stop(2,error,{hint:`${flag} must be at most ${max} bytes.`});
    const data=Buffer.alloc(stat.size);
    if(readSync(fd,data)!==data.length)stop(2,error);
    try { return new TextDecoder('utf8',{fatal:true}).decode(data); } catch { stop(2,error,{hint:`${flag} must be UTF-8 text.`}); }
  } finally {closeSync(fd);}
}

const readBrief=(path,flag='--brief-file')=>briefText(readText(path,flag,BRIEF_MAX,'invalid_brief'),flag);

// One trimmed line of 1..512 UTF-8 bytes without control characters, CR, LF, U+2028 or U+2029.
function scopeLine(scope,flag) {
  if(SCOPE_BAD.test(scope))stop(2,'invalid_scope',{hint:`${flag} must be one line without control characters, CR, LF, U+2028 or U+2029.`});
  const line=scope.trim();
  const size=Buffer.byteLength(line);
  if(size<1||size>SCOPE_MAX)stop(2,'invalid_scope',{hint:`${flag} must be 1..${SCOPE_MAX} UTF-8 bytes after trimming.`});
  return line;
}

const DESCRIBE=['purpose','material','needs'];

// The line as the lead wrote it, or written from what the lead says the task is for.
function scopeOf(verb,o) {
  const given=DESCRIBE.filter(k=>o[k]!==undefined);
  if(!given.length)return o.scope===undefined?undefined:scopeLine(o.scope,'--scope');
  if(o.scope!==undefined)usage(verb,{hint:'--scope is the whole line. Leave it out to have it written from --purpose, --material and --needs.'});
  if(given.length<DESCRIBE.length)usage(verb,{hint:'--purpose, --material and --needs belong together.'});
  if(!Object.hasOwn(ENDING,o.needs))usage(verb,{hint:'--needs must be read (no commands, so no git either), run (commands, no edits) or edit.'});
  const [purpose,material]=['purpose','material'].map(k=>scopeLine(o[k],'--'+k).replace(/[.\s]+$/,''));
  const line=`Purpose: ${purpose}. Material: ${material}. ${ENDING[o.needs]}`,over=Buffer.byteLength(line)-SCOPE_MAX;
  if(!purpose||!material)usage(verb,{hint:'--purpose and --material must say something.'});
  if(over>0)stop(2,'invalid_scope',{hint:`--purpose and --material are ${over} UTF-8 bytes too long together. The brief can say the rest.`});
  return line;
}

function scoped(line,brief,flag) {
  if(line===undefined)return brief;
  if(/^\s*MADANG-SCOPE-V1:/i.test(brief))stop(2,'invalid_brief',{hint:`${flag} already starts with a MADANG-SCOPE-V1 header. Leave it out: the scope you give is written there.`});
  const text=SCOPE_HEADER+line+'\n'+brief;
  if(Buffer.byteLength(text)>BRIEF_MAX)stop(2,'invalid_brief',{hint:`The scope line and ${flag} together must be at most ${BRIEF_MAX} bytes.`});
  return text;
}

// What a Dot worker is unless the lead says otherwise: gpt-6.2-astra at max, as in the Work Console.
const DEFAULT_EFFORT='max';

// A Dot starts no gpt-6.3-astra worker, and persistent effort exists only there.
function modelOf(v) {
  if(Object.hasOwn(MODEL_SHORT,v))return MODEL_SHORT[v];
  if(MODELS.includes(v))return v;
  if(/6\.3/.test(v))usage('spawn',{reason:NO_63});
  usage('spawn',{hint:'Models: gpt-6.2-astra (default, or astra) and gpt-6.2-sol (or sol).'});
}

function effortOf(v) {
  if(EFFORTS.includes(v))return v;
  if(v==='persistent')usage('spawn',{reason:NO_PERSISTENT});
  usage('spawn',{hint:`Efforts: ${EFFORTS.join(', ')}.`});
}

const intOf=(verb,flag,v,max)=>/^[1-9]\d{0,3}$/.test(v)&&Number(v)<=max?Number(v):usage(verb,{hint:`${flag} must be an integer 1..${max}.`});
const countOf=v=>/^[1-8]$/.test(v??'1')?Number(v??'1'):usage('spawn',{hint:`--count must be 1..${SPAWN_MOST}.`});

// --effort [--count] is one group of the --model. --pool is [model:]effort:count,... with --model as the default.
function workersOf(o) {
  const model=modelOf(o.model??MODELS[0]);
  if(o.pool&&(o.effort||o.count!==undefined||o.name)||o.name&&o.count!==undefined)usage('spawn');
  if(o.name&&(!ALIAS.test(o.name)||WORKER_ID.test(o.name)))usage('spawn',{hint:'--name is 1 to 32 lower-case letters, digits or hyphens and begins with a letter.'});
  const groups=o.pool?o.pool.split(',').map(item=>{
    const parts=item.split(':');
    if(parts.length<2||parts.length>3||parts.some(p=>!p))usage('spawn');
    if(parts.length===3)parts[0]=modelOf(parts[0]);
    else parts.unshift(model);
    return parts;
  }):[[model,o.effort??DEFAULT_EFFORT,o.count]];
  const seen=new Set();
  let total=0;
  const workers=groups.map(([m,e,c])=>{
    const effort=effortOf(e),count=countOf(c);
    if(seen.has(m+':'+effort))usage('spawn',{hint:'Each model and effort pair may appear once in --pool.'});
    seen.add(m+':'+effort);
    total+=count;
    return {model:m,effort,count,...(o.name&&{name:o.name})};
  });
  if(total>SPAWN_MOST)usage('spawn',{hint:`At most ${SPAWN_MOST} workers per spawn.`});
  return {workers,total};
}

function shapeOf(o) {
  if(!o['output-file'])return;
  try{return JSON.stringify(JSON.parse(readBrief(o['output-file'],'--output-file')));}
  catch(e){if(e instanceof Exit)throw e;stop(2,'invalid_output',{hint:'--output-file must hold one JSON schema.'});}
}
const shaped=(brief,shape,flag)=>shape===undefined?brief:briefText(brief.trimEnd()+'\n\n'+OUTPUT_LINE+'\n'+shape,flag);

// Which task of a --tasks file it is, and why it was refused. That nothing was sent is said of the whole file, or is not so.
export const taskName=(n,name)=>`Task ${n}`+(typeof name==='string'&&(ALIAS.test(name)||WORKER_ID.test(name))?` (${name})`:'');
export const refusalOf=(error,hint='')=>hint.replace(/(^| )Nothing was (sent|started)\./,'').trim()||error+'.';
// rows: how the tasks stand, where some were accepted before.
export function nothingSent(n,name,e,rows) {
  if(!(e instanceof Exit))return e;
  const {error,usage,reason,hint=reason,...rest}=e.out;
  return new Exit({...rest,error:usage?'invalid_tasks':error,...rows,hint:`Nothing ${rows?'more ':''}was sent. ${taskName(n,name)}: ${refusalOf(error,hint)}`},e.exit);
}

// These are about one task: who gets it, what it is, and how it goes on. With --tasks the file says the first two for each.
const ONE_TASK=['name','worker','count','pool','brief','brief-file','scope','purpose','material','needs','answer','add','wait'];

// Each task of the file, after the checks that the options of a single one get. input is what the server gets of it. --model and --effort are
// for those without their own.
function tasksOf(verb,o) {
  const others=ONE_TASK.filter(k=>o[k]!==undefined).map(k=>'--'+k);
  if(others.length)usage(verb,{hint:`--tasks does not go with ${others.join(', ')}. The file says for each task who does it and what it is.`});
  if(verb==='spawn')workersOf(o);
  const shape=shapeOf(o),wrong=hint=>stop(2,'invalid_tasks',{hint}),file=readText(o.tasks,'--tasks',TASKS_MAX,'invalid_tasks');
  let list;
  try{list=JSON.parse(file);}catch(e){wrong('--tasks must hold JSON. '+e.message);}
  if(!Array.isArray(list)||!list.length||list.length>TASKS_MOST)wrong(`--tasks must hold one array of 1 to ${TASKS_MOST} tasks.`);
  const who=verb==='spawn'?'name':'worker',must=[who,'purpose','material','needs','brief'],may=verb==='spawn'?['model','effort']:[],seen=new Set();
  return list.map((task,i)=>{
    try{
      if(!task||typeof task!=='object'||Array.isArray(task))wrong('It must be an object.');
      for(const k of Object.keys(task))if(!must.includes(k)&&!may.includes(k))wrong(`It has an unknown field${/^[\w-]{1,40}$/.test(k)?' '+k:''}. The fields are ${[...must,...may].join(', ')}.`);
      for(const k of [...must,...may]){
        if(task[k]===undefined?must.includes(k):typeof task[k]!=='string'||!task[k].trim())wrong(`${k} must be text that is not empty.`);
        // Only JSON can hold half a character: a text file with one is no UTF-8.
        if(task[k]?.isWellFormed()===false)wrong(`${k} has half a character in it: one of \\ud800 to \\udfff alone.`);
      }
      const {[who]:name,brief,model=o.model,effort=o.effort}=task;
      if(verb==='send'&&!ALIAS.test(name)&&!WORKER_ID.test(name))wrong('worker must be the name or the ID of a worker.');
      if(seen.has(name))wrong(`An earlier task has the same ${who}.`);
      seen.add(name);
      const workers=verb==='spawn'&&workersOf({model,effort,name}).workers;
      const scopedBrief=scoped(scopeOf(verb,task),briefText(brief,'brief'),'brief');
      // Whether the schema after such a line can be used only the server says, when the tasks before this one have gone out.
      if(scopedBrief.includes('\n'+OUTPUT_LINE+'\n'))wrong('brief has a MADANG-OUTPUT-V1 line. Leave it out: the option output-file writes it for every task.');
      const text=shaped(scopedBrief,shape,'brief');
      return {name,input:workers?{workers,brief:text}:{worker:name,body:text}};
    }catch(e){
      // The fields have the names of the options.
      if(e.out?.hint)e.out.hint=e.out.hint.replaceAll('--','');
      throw nothingSent(i+1,task?.[who],e);
    }
  });
}

export function command([verb,...args]) {
  if(!Object.hasOwn(FLAGS,verb))usage();
  const o=parse(verb,args);
  const {job,worker,request}=o;
  const wait=waitOf(verb,o.wait);
  if(request&&!UUID.test(request)||worker&&!WORKER_ID.test(worker)&&!ALIAS.test(worker)||job&&!JOB.test(job))usage(verb);
  // Only a new worker can go to one of several Dots.
  const dots=o.dot?.split(',')??[];
  if(dots.some(dot=>!DOT.test(dot))||new Set(dots).size!==dots.length||dots.length>1&&verb!=='spawn'||dots.length>DOTS_MOST)usage(verb);
  if(verb!=='list'&&!job)usage(verb);
  const payload={...(job&&{job}),...(worker&&{worker}),...(dots.length>1?{dots}:dots.length&&{dot:dots[0]})};
  if(o.force)payload.force=true;
  if(o['no-recheck'])payload.recheck=false;
  switch(verb){
    case 'list':
      if(o.state&&!STATES.includes(o.state))usage(verb);
      if(o.state)payload.state=o.state;
      payload.includeRetired=!!o['include-retired'];
      payload.includeTurns=!!(o.turns||worker);
      if(job&&!worker)payload.includeDots=true;
      break;
    case 'spawn': {
      if(!o.dot||o.brief&&o['brief-file'])usage(verb);
      if(o.tasks){payload.tasks=tasksOf(verb,o);break;}
      const {workers,total}=workersOf(o);
      const line=scopeOf(verb,o);
      if(line!==undefined&&!o.brief&&!o['brief-file'])usage(verb,{hint:'A scope needs --brief or --brief-file.'});
      if(o['no-recheck']&&!o.brief&&!o['brief-file'])usage(verb,{hint:'--no-recheck needs --brief or --brief-file.'});
      const flag=o.brief?'--brief':'--brief-file';
      const raw=o.brief?briefText(o.brief,'--brief'):o['brief-file']?readBrief(o['brief-file']):undefined;
      if(o['output-file']&&raw===undefined)usage(verb,{hint:'--output-file needs --brief or --brief-file.'});
      const brief=raw===undefined?undefined:shaped(scoped(line,raw,flag),shapeOf(o),flag);
      if(brief!==undefined&&total!==1)usage(verb,{hint:'A brief starts work at once and needs exactly one worker.'});
      payload.workers=workers;
      if(brief!==undefined)payload.brief=brief;
      break;
    }
    case 'watch':
      if(o.after&&!MSG.test(o.after))usage(verb);
      if(o.only&&!o.only.split(',').every(r=>REASONS.includes(r)))usage(verb,{hint:'--only takes one or more of: '+REASONS.join(', ')+'.'});
      return {verb,action:'dot-worker-list',payload,watch:{after:o.after,only:o.only?new Set(o.only.split(',')):null,quiet:o.quiet?intOf(verb,'--quiet',o.quiet,1440):QUIET_MINUTES,minutes:o.for?intOf(verb,'--for',o.for,1440):240}};
    case 'send': {
      if(o.tasks){payload.tasks=tasksOf(verb,o);break;}
      if(!worker||!o['brief-file']||o.answer&&!MSG.test(o.answer))usage(verb);
      const line=scopeOf(verb,o);
      if(o.add&&(o.answer||line!==undefined||o['no-recheck']||o.wait))usage(verb,{hint:'--add gives a worker at work something more. It takes the text only: the scope stays that of the task.'});
      if(o.answer&&line!==undefined)usage(verb,{hint:'A scope applies to the first delivery only, not to --answer.'});
      if(o['output-file']&&(o.answer||o.add))usage(verb,{hint:'--output-file belongs to a new task. An answer or an addition leaves the result as it was asked for.'});
      payload.body=shaped(scoped(line,readBrief(o['brief-file']),'--brief-file'),shapeOf(o),'--brief-file');
      if(o.answer)payload.answerTo=o.answer;
      if(o.add)payload.addition=true;
      break;
    }
    case 'retire':
      if(o.force&&o.all)usage(verb,{hint:'--force requires a single --worker <id>.'});
      if(Boolean(worker)===Boolean(o.all))usage(verb);
      if(o.all)payload.all=true;
      break;
  }
  return {verb,action:'dot-worker-'+verb,kind:o.answer?'answer':verb,payload,request,wait,apply:!!o.yes};
}

// Ends as soon as a worker of the room needs its lead: done, asked, stopped, not started, or silent for long. The same when a
// Dot of theirs no longer answers, or answers again: once for the Dot, whatever waits for it. It changes nothing.
// A new worker that takes a result over is followed. Workers on a part of a Dot lead's task are that lead's, and its wait for
// them is no question. What is not newer than --after has been seen. With --only the other reasons do not end it.
const REASONS=['done','not_started','ended','question','blocked','uncertain','stopped','quiet','dot'];
