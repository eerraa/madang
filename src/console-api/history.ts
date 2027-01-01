// Owner-only room history. Query immutable mail directly: browsing must not
// mark an instruction delivered, advance a cursor or create a PC binding.
import { checks } from '../dot/chain';
import { z } from 'zod';
import { check } from './policy.ts';
import { CLI_ROOM, showCliRoom } from './host.ts';
import { ADDITION, SUPERSEDED, superseded, TEAM_COPY } from '../mail/evidence';
import { workerFinishes } from '../dot/workers.mts';
import { pollRows, usedDots } from './state.mts';

type Fields = Record<string,unknown>;
export type HistoryHooks = {
  historyRoster(job:string): {id:string; state:string; lastContactAt:string|null; open:number; undelivered:number}[];
  closeMail(job:string):boolean;
  audit(action:string, data:Fields):void;
};
const job = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/);
const state = z.enum(['open','closed','archived']);
const note = z.string().max(200).regex(/^[^\r\n\0]*$/);
const seq = z.int().nonnegative();
const mutation = z.strictObject({
  action:z.enum(['note','close','reopen']),job,expectedState:state,expectedSeq:seq,
  expectedNote:z.string().nullable(), note:note.optional(),
});
const create = z.strictObject({action:z.literal('create'), job,note:note.optional()});
const mark = z.strictObject({job,instruction:z.string().regex(/^m[1-9]\d*$/),reviewed:z.boolean(),expectedSeq:seq});
const iso = (ms:SqlStorageValue) => ms==null ? null : new Date(Number(ms)).toISOString();
const description = `SELECT r.job,r.state,r.note,r.created_at,r.closed_at,r.lost_upto,
  COALESCE(r.archived_count,(SELECT COUNT(*) FROM messages WHERE job=r.job)) AS total,
  COALESCE((SELECT MAX(seq) FROM messages WHERE job=r.job),r.archived_to,r.lost_upto,0) AS last_seq,
  (SELECT created_at FROM messages WHERE job=r.job ORDER BY seq DESC LIMIT 1) AS last_at,
  EXISTS(SELECT 1 FROM console_rooms c WHERE c.job=r.job AND NOT COALESCE(c.${CLI_ROOM},0)) AS console
  FROM rooms r`;
function summary(r:Record<string,SqlStorageValue>) {
  const name=String(r.job);
  const source=r.console || name.startsWith('console/') ? 'console' :
    String(r.note).startsWith('Madang workflow ') ? 'workflow' : 'mail';
  return {job:name,state:r.state,note:r.note,createdAt:iso(r.created_at),closedAt:iso(r.closed_at),lastAt:iso(r.last_at),
    messages:Number(r.total),lastSeq:Number(r.last_seq),source};
}

// Optional Dot filter: an exact configured label, never a pattern. A message matches when a worker of that Dot sent or got it.
function dotFilter(url:URL,dots:readonly string[]) {
  if(!url.searchParams.has('dot'))return null;
  const all=url.searchParams.getAll('dot');
  check(all.length===1 && dots.includes(all[0]),'history_unavailable',400);
  return all[0];
}
const DOT_MESSAGE=`EXISTS(SELECT 1 FROM dot_agents a JOIN dot_roots r USING(root_id)
  WHERE a.agent_id IN (m.from_label,m.to_) AND a.job=m.job AND r.dot=?)`;

function index(url:URL,name:string) {
  const text=url.searchParams.get(name)??'0';
  check(/^\d+$/.test(text) && Number.isSafeInteger(Number(text)),'history_unavailable',400);
  return Number(text);
}

// The marker records a human review, never an acceptance or a new instruction.
function reviewable(sql:SqlStorage,room:string) {
  // Resolve once across the full room. A page can omit older questions,
  // additional DONEs or a later report that changes the result.
  return sql.exec(`WITH replies AS (
      SELECT a.id AS instruction,m.id,m.kind,m.seq
      FROM messages a JOIN messages m ON m.job=a.job AND m.reply_to=a.id AND m.from_label=a.to_
      WHERE a.job=? AND a.kind='INSTRUCTION' AND a.principal='pc' AND a.to_ NOT IN ('all','pc','room')
        AND NOT ${superseded('a')} AND NOT ${SUPERSEDED} AND m.to_ IN ('pc','room')
        AND NOT EXISTS(SELECT 1 FROM dot_operations o WHERE o.control_id=a.id)
        AND NOT EXISTS(SELECT 1 FROM mail_set_aside h WHERE h.message_id IN (a.id,m.id))
        AND (m.kind<>'DONE' OR ${workerFinishes('a','m')})
    ), complete AS (
      SELECT instruction,MAX(seq) AS final FROM replies GROUP BY instruction
      HAVING SUM(kind='DONE')=1 AND MAX(CASE WHEN kind='DONE' THEN seq END)=MAX(seq)
    )
    SELECT c.instruction FROM complete c WHERE NOT EXISTS(
      SELECT 1 FROM replies q WHERE q.instruction=c.instruction AND q.kind IN ('QUESTION','BLOCKED')
        AND NOT EXISTS(SELECT 1 FROM messages a WHERE a.job=? AND a.principal='pc'
          AND a.kind='ANSWER' AND a.reply_to=q.id AND a.seq<c.final AND NOT ${superseded('a')}))`,
    room,room).toArray().map(r=>String(r.instruction));
}

type RoomNames = {roomNames():Map<string,{project:string|null; gone?:boolean; workspace:boolean; room:string|null; pc:string}>};
export function roomHistory(storage:DurableObjectStorage,hooks:HistoryHooks & RoomNames,dots:readonly string[],
  operation:string,url:URL,post:boolean,body:unknown,actor:string):Response {
  const sql=storage.sql;
  const ok=(data:Fields={})=>Response.json({ok:true,...data});
  // A console room's own ID says nothing to a person, so it is listed and found by its project, name and PC.
  const named=(room:ReturnType<typeof summary>,names=hooks.roomNames())=>{
    const name=names.get(room.job);
    return name ? {...room,name} : room;
  };
  const find=(name:string)=>{
    const row=sql.exec(description+' WHERE r.job=?',name).toArray()[0];
    check(row,'history_unavailable',404);
    return {room:named(summary(row)),incomplete:row.lost_upto!=null || row.state==='archived'};
  };
  if(!post && operation==='history'){
    const filter=url.searchParams.get('state')??'all';
    const q=(url.searchParams.get('q')??'').trim();
    check((filter==='all'||state.safeParse(filter).success) && q.length<=200,'history_unavailable',400);
    const dot=dotFilter(url,dots);
    const names=hooks.roomNames(), wanted=q.toLowerCase();
    // By what the page calls a room, in both of its languages.
    const shown=(n:{workspace:boolean;project:string|null;room:string|null;pc:string})=>{
      const drive=/^([A-Z]):$/.exec(n.project??'')?.[1];
      const projects=n.workspace ? ['프로젝트 없음','No project'] : drive ? [drive+' 드라이브','Drive '+drive] : [n.project,n.project];
      return ['기본 방','Main room'].map((main,i)=>[projects[i],n.room||main,n.pc && 'PC '+n.pc].filter(Boolean).join(' · '));
    };
    const byName=q ? [...names].filter(([,n])=>shown(n).some(x=>x.toLowerCase().includes(wanted))).map(([name])=>name) : [];
    // The room used last comes first, so empty rooms never push the busy one to a later page.
    // Filter before paging so every page and its "more" flag count only matching rooms.
    const rooms=sql.exec(description+` WHERE (?='all' OR r.state=?) AND
      (instr(lower(r.job),lower(?))>0 OR instr(lower(r.note),lower(?))>0
        OR r.job IN (SELECT value FROM json_each(?))) AND
      (? IS NULL OR EXISTS(SELECT 1 FROM messages m WHERE m.job=r.job AND ${DOT_MESSAGE}))
      ORDER BY COALESCE(last_at,r.closed_at,r.created_at) DESC,r.job LIMIT 51 OFFSET ?`,filter,filter,q,q,JSON.stringify(byName),dot,dot,index(url,'offset')).toArray();
    return ok({rooms:rooms.slice(0,50).map(r=>named(summary(r),names)),more:rooms.length>50,
      // Those connected now, and those that had workers here before.
      dots:[...new Set([...usedDots(sql,dots,pollRows),...pollRows(sql,'SELECT DISTINCT dot FROM dot_roots').map(r=>String(r.dot)).filter(d=>dots.includes(d))])]});
  }
  if(!post && operation==='history-room'){
    const name=url.searchParams.get('job');
    check(name && job.safeParse(name).success,'history_unavailable',400);
    const dot=dotFilter(url,dots);
    const {room,incomplete}=find(name);
    const before=index(url,'before');
    const workers=sql.exec(`SELECT a.*,r.dot,(SELECT COUNT(DISTINCT task_id) FROM dot_operations o WHERE o.agent_id=a.agent_id) AS tasks
      FROM dot_agents a JOIN dot_roots r USING(root_id) WHERE a.job=? AND a.kind='worker' ORDER BY a.rowid`,name).toArray();
    const dotWorkers=workers.map(a=>({id:a.agent_id,alias:a.alias,dot:a.dot,path:a.path,checks:checks(sql,a),
      state:a.state,retireReason:a.retire_reason,attention:a.attention,attentionMessageId:a.attention_message_id,tasksInRoom:a.tasks,
      model:{requested:a.requested_model??null},
      effort:{requested:a.requested_effort??null}}));
    const turns=sql.exec(`SELECT o.*,(m.id IS NOT NULL AND d.id IS NOT NULL AND o.outcome='done'
        AND ${workerFinishes('m','d')}) AS verified
      FROM dot_operations o LEFT JOIN messages m ON m.id=o.task_id LEFT JOIN messages d ON d.id=o.result_id
      WHERE o.job=? AND o.task_id IS NOT NULL ORDER BY o.rowid`,name).toArray();
    const byMessage=new Map<SqlStorageValue,Fields>();
    const byId=new Map(dotWorkers.map(a=>[a.id,a]));
    for(const o of turns){
      const w=byId.get(o.agent_id);
      if(!w)continue;
      const {id,alias,dot,path,model,effort}=w;
      const base={worker:{id,alias,dot,path,model,effort,checks:w.checks},task:o.task_id,dispatch:o.control_id,
        dispatchState:o.outcome,envelopeVerified:false,attribution:'unverified'};
      for(const key of [o.control_id,o.claim_id,o.report_id])if(key)byMessage.set(key,{...base,phase:'dispatch'});
      byMessage.set(o.answer_id??o.task_id,{...base,phase:o.answer_id?'answer':'task'});
      if(o.result_id)byMessage.set(o.result_id,{...base,phase:'task',envelopeVerified:!!o.verified,
        attribution:o.verified?'dot_binding':'unverified'});
    }
    const roster=new Map(hooks.historyRoster(name).map(w=>[w.id,w]));
    // The room summary, workers and review state stay whole-room; only the page is filtered.
    const batch=sql.exec(`SELECT m.id,m.seq,m.kind,m.body,m.from_label,m.to_,m.principal,m.created_at,
      m.reply_to,m.supersedes,m.delivered_at,${SUPERSEDED} AS replaced,${ADDITION} AS added,
      h.message_id AS aside FROM messages m LEFT JOIN mail_set_aside h ON h.message_id=m.id
      WHERE m.job=? AND NOT ${TEAM_COPY} AND m.seq<? AND (? IS NULL OR ${DOT_MESSAGE}) ORDER BY m.seq DESC LIMIT 51`,
      name,before||Number.MAX_SAFE_INTEGER,dot,dot).toArray();
    const messages=batch.slice(0,50).reverse().map(m=>({
      id:m.id,seq:m.seq,kind:m.kind,body:m.body,from:m.from_label,to:m.to_,principal:m.principal,
      at:iso(m.created_at),deliveredAt:iso(m.delivered_at),replyTo:m.reply_to,supersedes:m.supersedes,
      superseded:!!m.replaced,
      ...(m.aside && {disposition:'historical'}),
      ...(m.added && {addition:true}),
      checks:byId.get(m.from_label)?.checks ?? byId.get(m.to_)?.checks,
      ...(byMessage.has(m.id) && {dotWorker:byMessage.get(m.id)}),
    }));
    const reviewed=incomplete?[]:sql.exec(`SELECT h.instruction FROM console_history_marks h
      CROSS JOIN messages m ON m.id=h.instruction WHERE m.job=? AND h.revision=?`,name,room.lastSeq).toArray().map(r=>r.instruction);
    return ok({room,incomplete,messages,more:batch.length>50,before:messages[0]?.seq??0,
      workers:[...roster.values()],dotWorkers,reviewed,reviewable:incomplete?[]:reviewable(sql,name),
    });
  }
  check(post && ['history-manage','history-review'].includes(operation),'history_unavailable',404);
  return storage.transactionSync(()=>{
    if(operation==='history-review'){
      const result=mark.safeParse(body);
      check(result.success,'history_unverified',400);
      const {job:name,instruction,reviewed,expectedSeq}=result.data;
      const {room,incomplete}=find(name);
      check(room.lastSeq===expectedSeq,'history_changed');
      check(!incomplete && reviewable(sql,name).includes(instruction),'history_unverified');
      if(reviewed)sql.exec('INSERT OR REPLACE INTO console_history_marks(instruction,revision,marked_at) VALUES(?,?,?)',instruction,expectedSeq,Date.now());
      else sql.exec('DELETE FROM console_history_marks WHERE instruction=?',instruction);
      hooks.audit('history-review',{job:name,instruction,reviewed,actor});
      return ok();
    }
    const result=z.union([create,mutation]).safeParse(body);
    check(result.success,'history_unavailable',400);
    const data=result.data, name=data.job;
    check(!/^console\//i.test(name) && !data.note?.startsWith('Madang workflow '),'history_readonly');
    if(data.action==='create'){
      check(!sql.exec(`SELECT 1 FROM rooms WHERE job=? UNION ALL SELECT 1 FROM messages WHERE job=?
        UNION ALL SELECT 1 FROM deleted_jobs WHERE job=? LIMIT 1`,name,name,name).toArray().length,'history_exists');
      sql.exec("INSERT INTO rooms(job,state,note,created_at) VALUES(?,'open',?,?)",name,data.note??null,Date.now());
      showCliRoom(sql,name);
    } else {
      const {room}=find(name);
      check(room.source==='mail' && room.state!=='archived','history_readonly');
      check(room.lastSeq===data.expectedSeq && room.state===data.expectedState && room.note===data.expectedNote,'history_changed');
      if(data.action==='note'){
        check(data.note!==undefined,'history_unavailable',400);
        sql.exec('UPDATE rooms SET note=? WHERE job=?',data.note,name);
      } else if(data.action==='close'){
        check(room.state==='open','history_changed');
        check(hooks.closeMail(name),'history_pending');
      } else {
        check(room.state==='closed','history_changed');
        check(!sql.exec(`SELECT 1 FROM console_room_projects JOIN console_project_state USING(host_id,project_id)
          WHERE job=? AND state='closed'`,name).toArray().length,'history_project_closed');
        sql.exec("UPDATE rooms SET state='open',closed_at=NULL WHERE job=?",name);
      }
    }
    hooks.audit('history-'+data.action,{job:name,actor});
    return ok();
  });
}
