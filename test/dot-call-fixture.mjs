// Calls as the agents of a Dot make them, for Console tests. No live provider calls.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// Every task of a Dot worker discloses its scope in its first line, and the server queues none without it. Tests that are
// not about the scope get this one; unscoped:true sends the text as it is.
export const SCOPE='MADANG-SCOPE-V1: Read the test notes and answer.\n';
export const scoped=body=>typeof body==='string' && body.trim() && !body.startsWith('MADANG-SCOPE-V1') ? SCOPE+body : body;
function withScope(name,{unscoped,...args}){
  if(unscoped || name!=='mail_admin' || args.answerTo!==undefined)return args;
  if(args.action==='dot-worker-spawn' && args.brief!==undefined)return {...args,brief:scoped(args.brief)};
  if(args.action==='dot-worker-send' || args.action==='work-assign' && args.assigneeKind==='dot_worker')
    return {...args,body:scoped(args.body)};
  return args;
}
// call(key, name, args) as each agent of a Dot would make it: a code seen in a control's message, or in the answer to the
// Dot's description, is traded before that agent's first read, wait or send. The key a worker gets for it goes with every later one. Pass access
// to override. keys holds the key each agent uses now.
export function withAccess(call){
  const codes=new Map(),keys=new Map(),controls=new Map();
  const learn=(worker,start)=>{
    const code=/"access":"(dc[0-9a-f]{32})"/.exec(start?.message)?.[1];
    if(code && codes.get(worker)!==code){codes.set(worker,code);keys.delete(worker);}
  };
  return Object.assign(async(key,name,args={})=>{
    args=withScope(name,args);
    const id=name==='mail_send'?args.fromLabel:name==='mail_read'||name==='mail_wait'?args.for:undefined;
    if(/^dw[0-9a-f]{24}$/.test(id) && !('access' in args)){
      if(!keys.has(id) && codes.has(id))
        await call(key,'mail_status',{access:codes.get(id)}).then(r=>keys.set(id,r.agent.access),()=>{});
      if(keys.get(id))args={...args,access:keys.get(id)};
    }
    const result=await call(key,name,args);
    for(const {dotAgent:d} of result?.messages??[])if(d){
      controls.set(d.control,d.worker);
      learn(d.worker,d.args);
    }
    if(name==='mail_send')learn(controls.get(args.replyTo),result?.args);
    return result;
  },{keys});
}
// The code in a control's message, for a test that trades it itself.
export const codeOf=dotAgent=>/"access":"(dc[0-9a-f]{32})"/.exec(dotAgent.args.message)[1];

// Turns the mail to and from an ordinary label into that of a worker of a Dot, with the server stopped in between. The worker's ID.
export async function asWorkerMail(f,label,dot,job){
  const n=createHash('sha256').update(dot+job).digest('hex').slice(0,24),worker='dw'+n,root='dr'+n;
  await f.stop();
  const storage=join(f.home,'storage');
  let changed=0;
  for(const file of readdirSync(storage,{recursive:true}).filter(n=>n.endsWith('.sqlite'))){
    const db=new DatabaseSync(join(storage,file));
    try{
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='messages'").get())
      {
        const now=Date.now();
        db.prepare("INSERT OR IGNORE INTO dot_roots(root_id,dot,connection_id,role_revision,state,created_at,retired_at) VALUES(?,?,?,'r','retired',?,?)").run(root,dot,root,now,now);
        db.prepare(`INSERT OR IGNORE INTO dot_agents(agent_id,root_id,kind,controller,job,alias,task_name,path,state,created_at,retired_at)
          VALUES(?,?,'worker','owner',?,'former','former','/root/former','retired',?,?)`).run(worker,root,job,now,now);
        for(const set of ['to_=?1 WHERE job=?3 AND to_=?2',"from_label=?1,principal='cloud' WHERE job=?3 AND from_label=?2"])
          changed+=Number(db.prepare('UPDATE messages SET '+set).run(worker,label,job).changes);
      }
    }finally{db.close();}
  }
  assert(changed,'no stored mail of '+label);
  await f.start({test:true});
}

// tool(name, args) calls one MCP tool as the connected Dot, through withAccess.
export function dotCalls(tool,dot){
  const send=(job,fields)=>tool('mail_send',{job,to:'pc',clientRequestId:randomUUID(),...fields});
  const read=(label,job,fields={})=>tool('mail_read',{for:label,job,...fields});
  // One control in the root's control room, claimed by the Dot.
  const claim=async(room,id,phase)=>{
    const msg=(await read(dot,room)).messages.find(m=>m.id===id);
    assert.equal(msg?.provenance,'owner_instruction',phase+' control '+id);
    const d=msg.dotAgent;
    assert.equal(d.phase,phase);assert.equal(d.control,id);
    await send(room,{kind:'ACK',replyTo:id,body:'ACK',fromLabel:dot,clientRequestId:'ACK-'+id});
    const report=fields=>send(room,{kind:'DONE',replyTo:id,body:'DONE',strictDone:true,fromLabel:dot,
      clientRequestId:'DONE-'+id,agentResult:{v:1,phase,root:d.root,control:id,...fields}});
    return {d,report};
  };
  // The Dot starts one worker.
  const start=async(worker,control)=>{
    const {d,report}=await claim('~agent/'+worker.rootId,control,'spawn');
    assert.equal(d.worker,worker.id);
    await report({worker:worker.id,path:d.expectedPath,status:'spawned'});
    return d;
  };
  return {send,read,claim,start};
}
