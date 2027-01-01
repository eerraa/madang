// Madang's real Durable Object in this process, over a real SQLite store, with a clock that only a test moves. For what takes minutes
// or hours. The Dots are played here: one that is up takes its controls as ChatGPT would, one that is down takes the signal and does nothing.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {scoped} from './dot-call-fixture.mjs';

export const MINUTE=60_000,HOUR=60*MINUTE;
const sha=s=>createHash('sha256').update(s).digest('hex');
if(!crypto.subtle.timingSafeEqual)crypto.subtle.timingSafeEqual=timingSafeEqual;
let Mailbox,inside;
async function load(){
  if(Mailbox)return;
  const dir=mkdtempSync(join(tmpdir(),'madang-clock-')),out=join(dir,'mailbox.mjs');
  const bundle=await build({entryPoints:[join(import.meta.dirname,'service-calls.ts')],bundle:true,write:false,platform:'neutral',format:'esm',
    mainFields:['module','main'],conditions:['workerd','worker'],loader:{'.txt':'text','.html':'text','.css':'text'},external:['node:*'],logLevel:'silent',
    plugins:[{name:'cloudflare',setup(b){
      b.onResolve({filter:/^cloudflare:/},a=>({path:a.path,namespace:'cf'}));
      b.onLoad({filter:/.*/,namespace:'cf'},()=>({loader:'js',contents:`export const env={};
        export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env;}} export class WorkerEntrypoint{} export class RpcTarget{}`}));
    }}]});
  writeFileSync(out,bundle.outputFiles[0].text);
  try{({Mailbox,calls:inside}=await import(pathToFileURL(out)));}finally{rmSync(dir,{recursive:true,force:true});}
}
// workerd counts ? and ?1 as SQLite does. node:sqlite binds only one kind at a time, so each gets a name.
function numbered(query,args){
  let most=0;
  const named={};
  const text=query.replace(/'(?:[^']|'')*'|\?(\d*)/g,(all,n)=>{
    if(all[0]==="'")return all;
    const i=n?Number(n):most+1;
    most=Math.max(most,i);
    assert(i<=args.length,'too few values: '+query);
    named['p'+i]=args[i-1];
    return '$p'+i;
  });
  assert.equal(Object.keys(named).length,args.length,'values left over: '+query);
  return [text,named];
}
function storage(db){
  let alarm=null,again=null,tries=0,depth=0;
  const refuse=what=>{if(kept.refuses.includes(what))throw new Error('Exceeded allowed rows '+what+' in Durable Objects free tier.');};
  const run=(query,args)=>{
    refuse('read');
    if(!args.length && /;\s*\S/.test(query)){db.exec(query);return [];}
    const [text,named]=numbered(query,args);
    return args.length?db.prepare(text).all(named):db.prepare(text).all();
  };
  const kept={
    // What the daily limit of the free plan refuses now: 'read' for every statement, 'written' for setAlarm.
    refuses:[],
    sql:{exec(query,...args){
      const rows=run(query,args).map(r=>({...r}));
      return {toArray:()=>rows,one(){assert.equal(rows.length,1);return rows[0];},[Symbol.iterator]:()=>rows[Symbol.iterator](),rowsRead:0,rowsWritten:0};
    },get databaseSize(){return 0;}},
    transactionSync(use){
      const name='t'+depth++;
      db.exec('SAVEPOINT '+name);
      try{const r=use();db.exec('RELEASE '+name);return r;}
      catch(e){db.exec('ROLLBACK TO '+name);db.exec('RELEASE '+name);throw e;}
      finally{depth--;}
    },
    getAlarm:async()=>alarm,setAlarm:async at=>{refuse('written');alarm=Number(at);again=null;tries=0;},deleteAlarm:async()=>{alarm=again=null;},
    take(until){const at=again??alarm;if(at===null || at>until)return null;alarm=again=null;return at;},
    // Cloudflare runs a failed alarm again after 2, 4, 8 and more seconds, six times, and then never more. A new alarm takes its place.
    failed(at){if(alarm===null && tries<6){alarm=at;again=Date.now()+2000*2**tries++;}},
    get tries(){return tries;},
  };
  return kept;
}

export async function clocked(t,{dots=['dot'],connect=dots}={}){
  await load();
  const real={now:Date.now,fetch:globalThis.fetch};
  let now=Date.parse('2026-06-01T09:00:00Z');
  Date.now=()=>now;
  const db=new DatabaseSync(':memory:'),store=storage(db),signals=[],grants=new Map(),kv={get:async key=>grants.get(key)??null};
  const env={PUBLIC_ORIGIN:'https://mail.example.invalid',PC_KEY:'k'.repeat(40),DOT_LABELS:dots.join(','),CALLBACK_HOSTS:'hook.example.invalid',CONSOLE_ENABLED:'1',OAUTH_KV:kv};
  // The PC app: it says when a worker at work there made its last call, for the workers Madang asks about.
  const asked=[],calls=new Map(),PC='p'.repeat(43),sockets=[{send(hint){if(hint.startsWith('activity:'))asked.push({at:now,marks:hint.slice(9).split(',')});}}];
  const answered=async()=>{
    const workers=asked.filter(a=>!a.done).flatMap(a=>{a.done=true;return a.marks;}).filter(m=>calls.has(m)).map(mark=>({mark,at:calls.get(mark)(),calls:1,what:'read'}));
    if(!workers.length)return;
    const r=await box.fetch(new Request(env.PUBLIC_ORIGIN+'/device/v1/activity',{method:'POST',headers:{Authorization:'Bearer '+PC},body:JSON.stringify({hostId:'desk',workers})}));
    assert.equal(r.status,200);
  };
  const ctx={storage:store,getWebSockets:()=>sockets,acceptWebSocket(){},blockConcurrencyWhile:f=>f(),waitUntil(){}};
  let box=new Mailbox(ctx,env);
  // mode: 'up' takes controls, 'down' answers nothing, a number is the HTTP status its signals get.
  const dot=Object.fromEntries(dots.map(label=>[label,{label,mode:'up',agents:new Map(),rung:[],taken:[]}]));
  globalThis.fetch=async(url,{body})=>{
    const event=JSON.parse(body);
    if(event.type==='verification')return new Response(JSON.stringify({challenge:event.challenge}));
    const d=dot[event.data.to];
    const status=typeof d.mode==='number'?d.mode:200;
    signals.push({at:now,dot:d.label,id:event.eventId,control:event.data.id,status});
    if(status===200)d.rung.push(event);
    return new Response('',{status});
  };
  t.after(()=>{Date.now=real.now;globalThis.fetch=real.fetch;db.close();});
  const ok=o=>{if('error' in o)throw Object.assign(new Error(o.error.message),{data:o.error.data});return o.ok;};
  const rows=(q,...args)=>db.prepare(q).all(...args).map(r=>({...r})),one=(q,...args)=>rows(q,...args)[0];
  const service=()=>inside(box.service);
  for(const label of connect){
    const d=dot[label];
    d.binding=sha(label+randomUUID());
    d.grant='g'+label;
    const version=service().versions.get(label);
    grants.set('grant:owner:'+d.grant,{id:d.grant,userId:'owner',createdAt:Math.floor(now/1000),expiresAt:Math.floor(now/1000)+90*86400,metadata:{dot:label,dotVersion:version,roleBinding:d.binding}});
    service().set('dot-role:'+label,JSON.stringify({binding:d.binding,role:'workers',revision:sha(label)}));
    service().set('dot-grant:'+label,d.grant);
    ok(await box.subscribe('cloud',d.grant,{name:'mail.received',arguments:{to:label},delivery:{mode:'webhook',url:'https://hook.example.invalid/'+label,
      secret:'whsec_'+randomBytes(32).toString('base64')}},label));
    await box.admin('dot-look',{dot:label,look:'off'});
  }
  db.prepare("INSERT INTO console_hosts(host_id,name,hash,seen) VALUES('desk','Desk',?,0)").run(sha(PC));
  const job='work-room',subject=sha('lead');
  ok(await box.admin('room-register',{job,title:'Work'}));
  let lease;
  const leaseKey=async()=>{
    if(lease?.until>now)return lease.id;
    const id=randomBytes(12).toString('hex');
    lease={id:ok(await box.admin('lead-lease',{subject,job,keyId:id,tokenHash:sha(id)})).keyId,until:now+20*HOUR};
    return lease.id;
  };
  const lead=async(action,args)=>ok(await box.admin('dot-worker-'+action,{job,request:randomUUID(),...args},await leaseKey()));
  const root=async(action,args={})=>ok(await box.admin('dot-worker-'+action,args));
  const auth=d=>({authenticatedDot:d.label,authenticatedBinding:d.binding});
  const say=(d,args)=>box.send('cloud',{to:'pc',...args,...auth(d)},undefined,d.label);
  // The Dot reads what is open for it and does it, as its guide says. skip: it says this instead of starting anything.
  async function serve(d,{answer}={}){
    const read=ok(await box.read('cloud',{for:d.label,...auth(d)},undefined,d.label)).messages.filter(m=>m.dotAgent);
    for(const m of read){
      const a=m.dotAgent,control=a.control;
      const sent=await say(d,{job:'~agent/'+a.root,kind:'ACK',replyTo:control,fromLabel:d.label,clientRequestId:'ACK-'+control,body:'ACK'});
      if('error' in sent)continue;
      d.taken.push({at:now,phase:a.phase,worker:a.worker,control,message:a.args?.message});
      let result=answer?.(a);
      if(result===null)continue;
      if(!result){
        if(a.phase==='check')result={agents:[...d.agents].map(([path,status])=>({path,status})),...(d.says&&{body:d.says})};
        else if(a.phase==='spawn'){
          d.agents.set(a.expectedPath,'running');
          result={worker:a.worker,path:a.expectedPath,status:'spawned'};
        }else result={worker:a.worker,task:a.task,status:'sent'};
        // The first thing a worker does is to trade its code. stillborn: its turn ends before that.
        if(a.phase!=='check' && !d.stillborn)db.prepare("UPDATE dot_access SET key='key' WHERE control_id=?").run(control);
      }
      const {body='DONE',...fields}=result;
      ok(await say(d,{job:'~agent/'+a.root,kind:'DONE',strictDone:true,replyTo:control,fromLabel:d.label,clientRequestId:'DONE-'+control,body,
        agentResult:{v:1,phase:a.phase,root:a.root,control,...fields}}));
    }
  }
  const x={
    // The times Madang asked the PC, and what a worker does there: a call every so often, until x.still.
    asked,
    works(id,every=MINUTE){
      const mark=sha(id).slice(0,12),from=now;
      db.prepare('UPDATE dot_agents SET thread=? WHERE agent_id=?').run(mark,id);
      calls.set(mark,()=>now-(now-from)%every);
    },
    still(id){const at=now;calls.set(sha(id).slice(0,12),()=>at);},
    dot,grants,db,job,signals,rows,one,ok,lead,root,say,serve,subject,service,
    get now(){return now;},get box(){return box;},
    restart(){box=new Mailbox(ctx,env);},
    spawn:async(brief,args={})=>{
      const r=await lead('spawn',{apply:true,workers:[{effort:'high',count:args.count??1}],...(brief!==undefined&&{brief:scoped(brief)}),...(args.dots?{dots:args.dots}:{dot:args.dot??dots[0]})});
      return args.count?r.workers.map(w=>w.id):r.workers[0].id;
    },
    op:id=>one('SELECT * FROM dot_operations WHERE agent_id=? ORDER BY rowid DESC LIMIT 1',id),
    list:(args={})=>root('list',{includeRetired:true,...args}),
    worker:async id=>(await root('list',{worker:id,includeRetired:true,includeReasons:true})).workers[0],
    note:async label=>(await root('list')).dots?.find(n=>n.dot===label),
    // A worker sends mail on its present turn.
    talk:async(id,kind='REPORT',fields={})=>{
      const o=one("SELECT * FROM dot_operations WHERE agent_id=? AND kind<>'check' ORDER BY rowid DESC LIMIT 1",id),a=one('SELECT a.*,r.dot FROM dot_agents a JOIN dot_roots r USING(root_id) WHERE agent_id=?',id);
      db.prepare("UPDATE dot_access SET key='key' WHERE control_id=? AND key IS NULL").run(o.control_id);
      return say(dot[a.dot],{job,kind,...(kind==='DONE'&&{strictDone:true}),replyTo:o.task_id,fromLabel:id,access:'key',body:'Words.',
        clientRequestId:kind+'-'+o.control_id+(kind==='REPORT'?'-'+randomUUID():''),...fields});
    },
    // Moves the clock, and lets Madang and the Dots that are up do what falls due on the way.
    async pass(ms,step){
      const end=now+ms;
      for(let same=0,last=0;;){
        const at=store.take(end);
        if(at===null)break;
        now=Math.max(now,at);
        assert((same=now===last?same+1:0)<60,'the alarm goes round without the clock moving');
        last=now;
        try{await box.alarm({retryCount:store.tries,isRetry:store.tries>0,scheduledTime:at});}
        catch(e){if(!store.refuses.length)throw e;store.failed(at);}
        await x.settle();
        await answered();
        await step?.();
      }
      now=end;
    },
    async settle(){
      for(let more=true;more;){
        more=false;
        for(const d of Object.values(dot))if(d.mode==='up' && d.rung.length){d.rung=[];more=true;await serve(d);}
      }
    },
  };
  return x;
}
