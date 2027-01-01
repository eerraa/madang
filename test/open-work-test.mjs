// What a room still has to do (openWork in src/rooms/rooms.ts) remembers how far the room has been sorted out, and what the PC told
// each agent last (agentRows) is one step in an index. After any course of events both have to say the same as a look at all mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';

const source=await build({stdin:{contents:`import './src/mailbox'; export {contactPairs} from './src/console-api/state.mts'; export {OWNER_QUESTIONS} from './src/console-api/inbox'; export {askedSince,openWork,sortOutAgain} from './src/rooms/open-work'; export {agentRows,keepFinishMark} from './src/rooms/presence'; export {OPEN_INSTRUCTION,SUPERSEDED,UNRESOLVED,WORKER_HELD,WORKER_WITHDRAWN} from './src/mail/evidence';
  export {openStorage} from './src/storage/open';`,resolveDir:process.cwd()},
  bundle:true,format:'esm',platform:'node',external:['cloudflare:*'],write:false,
  plugins:[{name:'no-cloudflare',setup(b){b.onResolve({filter:/^cloudflare:/},a=>({path:a.path,namespace:'none'}));
    b.onLoad({filter:/.*/,namespace:'none'},()=>({contents:'export class DurableObject{} export class WorkerEntrypoint{} export const env={};'}));}}]});
const {contactPairs,OWNER_QUESTIONS,askedSince,openWork,sortOutAgain,agentRows,keepFinishMark,OPEN_INSTRUCTION,SUPERSEDED,UNRESOLVED,WORKER_HELD,WORKER_WITHDRAWN,openStorage}=
  await import('data:text/javascript;base64,'+Buffer.from(source.outputFiles[0].contents).toString('base64'));

function random(seed){return ()=>{seed=(seed*1664525+1013904223)>>>0;return seed/2**32;};}

function room(seed){
  const rnd=random(seed),pick=a=>a[Math.floor(rnd()*a.length)],db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=OFF');
  const run=(q,...a)=>db.prepare(q).run(...a),all=(q,...a)=>db.prepare(q).all(...a);
  const service={waiters:new Set(),ctx:{storage:{transactionSync:f=>f()}},
    sql:{exec(q,...a){const rows=/^\s*(SELECT|WITH|PRAGMA)/i.test(q)?all(q,...a):(a.length?run(q,...a):db.exec(q),[]);return {toArray:()=>rows,one:()=>rows[0]};}},
    get:k=>{const r=all('SELECT v FROM state WHERE k=?',k)[0];return r?String(r.v):null;},
    set:(k,v)=>run('INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',k,String(v)),note:(k,v)=>service.set(k,v)};
  openStorage(service);
  db.exec('PRAGMA ignore_check_constraints=ON');
  for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all())db.exec(`DROP TRIGGER "${name}"`);
  const columns={},put=(table,given)=>{
    const row={};
    for(const {name,type,notnull,pk,dflt_value} of columns[table]??=db.prepare(`PRAGMA table_info(${table})`).all())
      if(name in given)row[name]=given[name];
      else if((notnull||pk) && dflt_value===null && !(table==='messages' && name==='seq'))row[name]=/INT/.test(type)?1:'x'+rnd();
    const names=Object.keys(row);
    db.prepare(`INSERT ${table==='presence'?'OR REPLACE ':''}INTO ${table}(${names}) VALUES(${names.map(()=>'?')})`).run(...names.map(n=>row[n]));
  };
  put('dot_roots',{root_id:'root',dot:'dot',connection_id:'link',role_revision:'r',state:'active'});
  let n=0,seq=0;
  const mail=m=>{
    put('messages',{id:'m'+(++seq),seq,job:'a',client_request_id:'c'+seq,reply_to:null,supersedes:null,...m});
    if(m.supersedes)sortOutAgain(service.sql,'a',m.supersedes);
    return 'm'+seq;
  };
  // A turn is one operation of a worker: its start, another task or an answer. The newest is the one that counts (`w.busy`).
  const workers=[],turns=[],local=[],sent=[],released=[],asked=[],replies=[];
  const now=(...outcomes)=>turns.filter(t=>t.w.busy===t && outcomes.includes(t.outcome));
  const outcome=(t,to)=>{t.outcome=to;run('UPDATE dot_operations SET outcome=? WHERE op_id=?',to,t.op);};
  const attention=(w,id)=>run('UPDATE dot_agents SET attention_message_id=? WHERE agent_id=?',id,w.id);
  const begin=(w,kind,task,given={})=>{
    const control=mail({job:'~agent/root',principal:'pc',from_label:'pc',to_:'dot',kind:'INSTRUCTION'}),t={op:'op'+seq,attempt:'at'+seq,w,kind,task,control,outcome:'queued',...given};
    put('dot_operations',{op_id:t.op,agent_id:w.id,root_id:'root',controller:'x',request:'q'+seq,ordinal:0,kind,job:'a',task_id:task,control_id:control,
      answer_id:t.run?null:t.answer??null,outcome:'queued'});
    if(t.run){put('work_attempts',{attempt_id:t.attempt,run_id:t.run,generation:seq,prev_attempt_id:all('SELECT attempt_id AS id FROM work_attempts WHERE run_id=? ORDER BY generation DESC LIMIT 1',t.run)[0]?.id??null,dot_op_id:t.op,control_id:control,answer_id:t.answer??null,result_id:null,outcome:'running'});
      run("UPDATE work_runs SET state='running',current_attempt_id=? WHERE run_id=?",t.attempt,t.run);}
    attention(w,null);
    w.busy=t;turns.push(t);
  };
  const leave=(w,reason)=>{
    w.live=false;
    run("UPDATE dot_agents SET state='retired',retired_at=1,retire_reason=?,attention_message_id=NULL WHERE agent_id=?",reason,w.id);
    run("UPDATE dot_operations SET outcome='withdrawn' WHERE agent_id=? AND (outcome IN ('queued','claimed','uncertain') OR (task_id=? AND outcome='sent'))",w.id,w.busy?.task??null);
    w.busy=null;
  };
  // What a worker wrote counts once the Dot has confirmed that it was started, in whatever order the two arrive.
  const settle=t=>{
    if(!t.result || t.outcome!=='sent')return;
    if(t.run)run('UPDATE work_runs SET state=?,latest_attention_message_id=? WHERE run_id=?',t.done?'pending_review':'awaiting_answer',t.done?null:t.result,t.run);
    attention(t.w,t.done?null:t.result);
    if(!t.done)return;
    outcome(t,'done');t.w.busy=null;
  };
  const says=(t,kind,more)=>mail({principal:'cloud',from_label:t.w.id,to_:'pc',kind,reply_to:t.task,sender_dot:'dot',sender_binding:'link',...more});
  const result=(t,kind)=>{
    if(!t)return;
    t.done=kind==='DONE';
    t.result=says(t,kind,{client_request_id:kind+'-'+t.control,...(t.done&&{strict_done:1})});
    run('UPDATE dot_operations SET result_id=? WHERE op_id=?',t.result,t.op);
    if(t.outcome==='uncertain')outcome(t,'sent');
    settle(t);
  };
  const steps={
    // A lead sends a task to a new worker or to one that is idle.
    task(){
      let w=rnd()<.4?pick(workers.filter(x=>x.live && !x.busy).concat(null)):null;
      const kind=w?'dispatch':'spawn';
      if(!w){w={id:'dw'+String(++n).padStart(24,'0'),live:true};workers.push(w);
        put('dot_agents',{agent_id:w.id,root_id:'root',kind:'worker',controller:'x',job:'a',path:'/'+w.id,state:'busy',retired_at:null,retire_reason:null,attention_message_id:null});}
      const task=mail({principal:'pc',from_label:'pc',to_:w.id,kind:'INSTRUCTION'});
      sent.push(task);
      // A managed run is made together with its instruction.
      const managed=rnd()<.25?'run'+seq:undefined;
      if(managed)put('work_runs',{run_id:managed,job:'a',root_instruction_id:task,assignee_kind:'dot_worker',assignee_id:w.id,state:'running',latest_attention_message_id:null});
      begin(w,kind,task,{run:managed});
    },
    // The Dot takes the control and says what became of it. A declined start ends the worker, a declined answer opens its question again.
    taken(){
      const t=pick(now('queued','claimed')),to=pick(['claimed','sent','sent','sent','uncertain','declined']);
      if(!t)return;
      if(to!=='declined'||t.result){outcome(t,t.result?'sent':to);settle(t);}
      else if(t.kind==='spawn'){outcome(t,'failed');leave(t.w,'spawn_failed');}
      else{
        outcome(t,'rejected');
        t.w.busy=t.before??null;
        if(!t.before)return;
        if(!t.run)run("INSERT INTO mail_set_aside(message_id) VALUES(?)",t.answer);
        settle(t.before);
      }
    },
    report(){const t=pick(now('claimed','sent','uncertain').filter(x=>!x.result));if(t)says(t,'REPORT');},
    ask(){result(pick(now('claimed','sent','uncertain').filter(x=>!x.result)),pick(['QUESTION','BLOCKED']));},
    answer(){
      const t=pick(now('sent').filter(x=>x.result));
      if(t)begin(t.w,'answer',t.task,{run:t.run,before:t,answer:mail({principal:'pc',from_label:'pc',to_:t.w.id,kind:'ANSWER',reply_to:t.result})});
    },
    done(){result(pick(now('claimed','sent','uncertain').filter(x=>!x.result)),'DONE');},
    // Only one that has finished is taken over by another worker.
    retire(){const w=pick(workers.filter(x=>x.live));if(w)leave(w,!w.busy && rnd()<.6?'taken_over':'retired');},
    // A worker that was taken over is there again when the new one did not start.
    back(){
      const a=pick(all("SELECT agent_id FROM dot_agents WHERE retire_reason='taken_over'"));
      if(!a)return;
      run("UPDATE dot_agents SET state='idle',retired_at=NULL,retire_reason=NULL WHERE agent_id=?",a.agent_id);
      workers.find(w=>w.id===a.agent_id).live=true;
    },
    // Agents on this PC ask the PC, each other or the room. The PC answers, or another agent does, and both can take that back.
    askLocal(){const from=pick(['desk','lamp']);asked.push(mail({principal:'local',from_label:from,to_:pick(['pc','pc','room','all','desk','lamp']),kind:pick(['QUESTION','QUESTION','BLOCKED']),reply_to:rnd()<.5?pick(local.concat(null)):null}));},
    reply(){
      const q=all('SELECT * FROM messages WHERE id=?',pick(asked)??null)[0];
      if(q)replies.push(mail({...(rnd()<.6?{principal:'pc',from_label:'pc',to_:q.from_label,kind:'ANSWER'}:
        {principal:'local',from_label:pick(['desk','lamp']),to_:pick([q.from_label,'room']),kind:pick(['REPORT','QUESTION'])}),reply_to:q.id}));
    },
    unsay(){
      const m=all('SELECT * FROM messages WHERE id=?',pick(rnd()<.8?replies:asked)??null)[0];
      if(m)(replies.includes(m.id)?replies:asked).push(mail({principal:m.principal,from_label:m.from_label,to_:m.to_,kind:m.kind,reply_to:pick([m.reply_to,null]),supersedes:m.id}));
    },
    // The lead withdraws or replaces one of its instructions, also one that was finished long ago.
    replace(){const m=pick(sent);if(m)sent.push(mail({principal:'pc',from_label:'pc',to_:all('SELECT to_ FROM messages WHERE id=?',m)[0]?.to_??'desk',kind:pick(['NOTICE','INSTRUCTION']),supersedes:m}));},
    // Agents on this PC: one of them, or all.
    local(){const id=mail({principal:'pc',from_label:'pc',to_:pick(['desk','lamp','all']),kind:'INSTRUCTION'});local.push(id);sent.push(id);},
    localDone(){mail({principal:'local',from_label:pick(['desk','lamp']),to_:'pc',kind:'DONE',reply_to:rnd()<.8?pick(local.concat(null)):null});},
    // Its sender takes a DONE back, which only an agent that is still there can do.
    undo(){
      const d=pick(all("SELECT id,from_label,reply_to FROM messages WHERE kind='DONE' AND principal='local'"));
      if(d)mail({principal:'local',from_label:d.from_label,to_:'pc',kind:pick(['REPORT','DONE']),reply_to:d.reply_to,supersedes:d.id});
    },
    // The PC lets an agent go, and now and then takes that back. Whoever writes or reads is known in the room from then on.
    release(){released.push(mail({principal:'pc',from_label:'pc',to_:pick(['desk','lamp','all','dot']),kind:'RELEASE'}));},
    keep(){const id=pick(released),to=id && all('SELECT to_ FROM messages WHERE id=?',id)[0]?.to_;if(to)mail({principal:'pc',from_label:'pc',to_:to,kind:pick(['NOTICE','RELEASE']),supersedes:id});},
    contact(){put('presence',{job:'a',label:pick(['desk','lamp','dot',workers.at(-1)?.id??'desk'])+(rnd()<.1?n:''),principal:'local',delivered_seq:Math.floor(rnd()*seq),confirmed_seq:0});},
    aside(){const m=pick(rnd()<.8?sent:released);if(m)run("INSERT OR IGNORE INTO mail_set_aside(message_id) VALUES(?)",m);},
    // A managed run goes on with another attempt after its worker has gone, so its instruction can be open again.
    resume(){const t=pick(turns.filter(x=>x.run));if(t)run('UPDATE work_runs SET current_attempt_id=?,state=? WHERE run_id=?',pick([t.attempt,'next']),pick(['running','awaiting_answer','pending_review','accepted','withdrawn']),t.run);},
    archive(){if(rnd()<.2)run('DELETE FROM messages WHERE seq<=?',Math.floor(rnd()*seq/2));},
  };
  const often=['task','task','task','taken','taken','taken','taken','report','report','done','done','done','done','ask','ask','ask','answer','answer','answer','retire','retire','back','askLocal','askLocal','reply','reply','unsay','replace','local','localDone','undo','aside','archive','resume','release','keep','contact'];
  return {service,all,steps,rnd,pick,often,mail};
}

const look=(r,condition)=>r.all(`SELECT m.id,m.from_label,m.to_ FROM messages m WHERE m.job='a' AND ${condition} ORDER BY m.seq LIMIT 50`);
const instructions=r=>look(r,OPEN_INSTRUCTION).map(m=>({id:m.id,to:m.to_}));
const questions=r=>look(r,`NOT ${SUPERSEDED} AND NOT ${WORKER_WITHDRAWN} AND NOT ${WORKER_HELD} AND ${UNRESOLVED}`).map(m=>({id:m.id,from:m.from_label,to:m.to_}));
const kinds={instructions:"principal='pc' AND kind='INSTRUCTION'",questions:"kind IN ('QUESTION','BLOCKED')"},keys={instructions:'sorted_out:a',questions:'sorted_asked:a'};

test('the open instructions and questions are those of a look at all mail, whatever happened in between',()=>{
  const seen={asked:0,instructions:{open:0,skipped:0},questions:{open:0,skipped:0}};
  for(let seed=1;seed<=12;seed++){
    const r=room(seed);
    for(let step=0;step<400;step++){
      const what=r.pick(r.often);
      r.steps[what]();
      if(r.rnd()<.4)continue;
      const now=openWork(r.service,'a'),runs=new Set(r.all("SELECT root_instruction_id AS id FROM work_runs WHERE job='a'").map(x=>x.id)),
        want={instructions:instructions(r),questions:questions(r)},at=`seed ${seed}, step ${step}, after ${what}`;
      // openWork adds the instructions of managed runs that are not closed, which may not be open by their mail.
      assert.deepEqual(now.instructions.filter(m=>want.instructions.some(w=>w.id===m.id)||!runs.has(m.id)),want.instructions,at);
      assert.deepEqual(now.questions,want.questions,at);
      seen.asked++;
      for(const which of ['instructions','questions']){
        seen[which].open+=want[which].length;
        seen[which].skipped+=r.all(`SELECT COUNT(*) n FROM messages WHERE job='a' AND ${kinds[which]}`)[0].n-JSON.parse(r.service.get(keys[which])).kept.length;
      }
    }
  }
  for(const which of ['instructions','questions'])assert(seen[which].open>seen.asked && seen[which].skipped>seen.asked,JSON.stringify(seen));
});

test('the questions for the owner are those of a look at all mail, and only the newest are looked at again',()=>{
  let asked=0,open=0,skipped=0;
  for(let seed=41;seed<=52;seed++){
    const r=room(seed);
    for(let step=0;step<900;step++){
      const what=r.pick(r.often);
      r.steps[what]();
      // Half of what agents on this PC were told came through the Console, where an open question belongs to its task.
      if(what==='local' && r.rnd()<.7){
        const m=r.all("SELECT id,to_ FROM messages WHERE kind='INSTRUCTION' ORDER BY seq DESC LIMIT 1")[0];
        r.service.sql.exec("INSERT INTO console_tasks(id,job,target,instruction,state,expires,updated) VALUES(?,'a',?,?,'QUESTION',1,1)",m.id,m.to_==='all'?'desk':m.to_,m.id);
      }
      if(r.rnd()<.6)continue;
      const {upTo,kept}=askedSince(r.service,'a'),all=r.all(OWNER_QUESTIONS,'a','[]',0);
      assert.deepEqual(r.all(OWNER_QUESTIONS,'a',kept,upTo),all,`seed ${seed}, step ${step}, after ${what}`);
      asked++;open+=all.length;
      skipped+=r.all("SELECT COUNT(*) n FROM messages WHERE job='a' AND kind IN ('QUESTION','BLOCKED') AND seq<=?",upTo)[0].n-JSON.parse(kept).length;
    }
  }
  assert(open>asked/2 && skipped>asked,JSON.stringify({asked,open,skipped}));
});

test('who wrote to whom is the same from the saved note as from all mail',()=>{
  const query=`SELECT p.*,l.created_at FROM (SELECT from_label,to_,COUNT(*) AS mails,MAX(seq) AS seq,MAX(created_at) AS latest,MAX(kind<>'NOTICE') AS participated
    FROM messages WHERE job=? AND seq>? GROUP BY from_label,to_) p JOIN messages l ON l.seq=p.seq`;
  const sorted=rows=>rows.map(({mails,...p})=>JSON.stringify(Object.entries(p).sort())).sort();
  let saved=0;
  for(let seed=61;seed<=66;seed++){
    const r=room(seed);
    for(let step=0;step<900;step++){
      r.steps[r.pick(r.often)]();
      if(r.rnd()<.8)continue;
      // A new object for every look: nothing is left in memory, as after a rest of the server.
      const sql={exec:(q,...a)=>r.service.sql.exec(q,...a)};
      assert.deepEqual(sorted(contactPairs(sql,query,'a')),sorted(r.all(query,'a',0)),`seed ${seed}, step ${step}`);
      saved+=r.service.get('contacts:a')?1:0;
    }
  }
  assert(saved>300,String(saved));
});

test('a room with more open than the list holds is sorted out up to there',()=>{
  const r=room(1),send=(from,to,kind,reply=null)=>r.mail({principal:from==='pc'?'pc':'local',from_label:from,to_:to,kind,reply_to:reply});
  const tasks=Array.from({length:230},()=>send('pc','desk','INSTRUCTION')),asked=Array.from({length:230},()=>send('desk','pc','QUESTION'));
  const same=()=>{
    const {instructions:i,questions:q}=openWork(r.service,'a');
    assert.deepEqual([i,q],[instructions(r),questions(r)]);
    assert.deepEqual(Object.values(keys).map(k=>JSON.parse(r.service.get(k)).kept.length),[200,200].map((most,n)=>Math.min(most,r.all(`SELECT COUNT(*) n FROM messages m WHERE job='a' AND ${n?UNRESOLVED:OPEN_INSTRUCTION}`)[0].n)));
  };
  same();
  // The newest are settled first, then the oldest, so that what lies behind the list moves up.
  for(const n of [229,228,0,1,2,...Array.from({length:60},(_,i)=>i+100)]){
    send('desk','pc','DONE',tasks[n]);send('pc','desk','ANSWER',asked[n]);
    if(n<3||n>227||n%20===0)same();
  }
  same();
});

test('what the PC told each agent last is that of a look at all mail',()=>{
  const seen={agents:0,released:0,marked:0};
  for(let seed=21;seed<=32;seed++){
    const r=room(seed),service=Object.assign(r.service,{dots:['dot'],dotIn:"('dot')"});
    for(let step=0;step<300;step++){
      const what=r.pick(r.often);
      r.steps[what]();
      if(r.rnd()<.6)continue;
      const aside=new Set(r.all('SELECT message_id AS id FROM mail_set_aside').map(x=>x.id)),mail=r.all("SELECT * FROM messages WHERE job='a' ORDER BY seq");
      const replaced=m=>mail.some(s=>s.supersedes===m.id && s.to_===m.to_ && s.principal==='pc');
      const signals=mail.filter(m=>m.principal==='pc' && !aside.has(m.id) && (m.kind==='INSTRUCTION' || m.kind==='RELEASE' && !replaced(m)));
      const last=(kind,label,most=Infinity)=>Math.max(0,...signals.filter(m=>m.kind===kind && m.seq<=most && (m.to_===label || m.to_==='all' && label!=='dot')).map(m=>m.seq));
      const known=new Map(r.all("SELECT label,delivered_seq FROM presence WHERE job='a'").map(p=>[p.label,p.delivered_seq]));
      const assigned=new Set(signals.filter(m=>m.kind==='INSTRUCTION' && m.to_!=='all').map(m=>m.to_)),labels=[...new Set([...known.keys(),...assigned])].sort();
      const want=labels.map(label=>({label,assigned:+assigned.has(label),instruction:last('INSTRUCTION',label),released:last('RELEASE',label)}));
      const plain=({label,assigned,instruction,released})=>({label,assigned,instruction,released}),at=`seed ${seed}, step ${step}, after ${what}`;
      assert.deepEqual(agentRows(service,'a').map(plain),want,at);
      for(const w of want){
        assert.deepEqual(plain(agentRows(service,'a',w.label)[0]),w,at);
        // An agent whose newest delivered release has no instruction after it is told that it may finish.
        const let_go=known.has(w.label)?last('RELEASE',w.label,known.get(w.label)):0;
        service.sql.exec('UPDATE presence SET idle_at=NULL');
        keepFinishMark(service,'a',w.label,1);
        const told=r.all('SELECT label FROM presence WHERE idle_at IS NOT NULL').map(p=>p.label);
        assert.deepEqual(told,let_go && w.instruction<let_go?[w.label]:[],`${at}, ${w.label}`);
        seen.agents++;seen.released+=+(w.released>w.instruction);seen.marked+=told.length;
      }
    }
  }
  assert(seen.released>100 && seen.marked>100,JSON.stringify(seen));
});
