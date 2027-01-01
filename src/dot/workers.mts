// Dependency-free wire contract shared by the Worker, Host and CLI.
export const DOT_WORKER_MODELS = ['gpt-6.2-astra','gpt-6.2-sol'] as const;
export const DOT_WORKER_DEFAULT_MODEL = DOT_WORKER_MODELS[0];
export const DOT_WORKER_EFFORTS = ['low','medium','high','xhigh','max','ultra'] as const;
// Workers one request may start. How many a Dot has at once is ChatGPT's to say: it refuses a start over its limit.
export const DOT_SPAWN_MOST = 8;
export const DOT_ROOT_ID = /^dr[0-9a-f]{24}$/;
export const DOT_WORKER_ID = /^dw[0-9a-f]{24}$/;
export const DOT_AGENT_ID = /^d[rw][0-9a-f]{24}$/;
export const DOT_TASK_NAME = /^[a-z0-9_]{1,48}$/;
// A background session under the Dot root, one or two levels deep. Bare /root is the Dot itself.
export const DOT_SESSION_PATH = /^\/root\/[a-z0-9_]{1,48}(?:\/[a-z0-9_]{1,48})?$/;
export const DOT_AGENT_PATH = /^\/root(?:\/[a-z0-9_]{1,48})*$/;
export const DOT_WORKER_ALIAS = /^[a-z][a-z0-9-]{0,31}$/;
export const DOT_WORKER_STATES = ['spawning','idle','busy','failed','retired'] as const;
export const DOT_WORKER_ATTENTIONS = ['question','blocked','uncertain'] as const;
export const AGENT_RESULT_PHASES = ['spawn','dispatch','check'] as const;
export const AGENT_RESULT_STATUSES = ['sent','spawned','rejected','unknown'] as const;
export const AGENT_RUNTIME_STATUSES = ['running','completed','unknown'] as const;
// From when on a busy worker's silence (taskHeardAt) is shown. Working Dots report every few minutes, but healthy long tasks
// have been silent for 13 to 20 minutes; the room roster calls an agent quiet after the same time (QUIET_AFTER).
export const DOT_WORKER_QUIET_MINUTES = 30;

type Fields = Record<string,unknown>;
type AgentResult = { v:1; phase:typeof AGENT_RESULT_PHASES[number]; root:string; control:string;
  worker?:string; task?:string; path?:string; status?:typeof AGENT_RESULT_STATUSES[number]; reason?:string;
  agents?:{path:string;status:typeof AGENT_RUNTIME_STATUSES[number]}[] };
const object = (v:unknown):v is Fields => !!v && typeof v==='object' && !Array.isArray(v);
const matches = (re:RegExp,v:unknown) => typeof v==='string' && re.test(v);
const messageId = /^m[1-9]\d*$/;
const fields = ['v','phase','root','control','worker','task','path','status','reason','agents'];
export function normalizeAgentResult(input:unknown) {
  // Keep even null unknown fields so they cannot alias an accepted retry.
  return object(input) ? Object.fromEntries(Object.entries(input).filter(([k,v])=>v!=null || !fields.includes(k))) : input;
}
export function parseAgentResult(input:unknown): {ok:AgentResult}|{error:string} {
  const r=normalizeAgentResult(input);
  if(!object(r))return {error:'missing_agent_result'};
  if(r.v!==1)return {error:'invalid_version'};
  if(!matches(DOT_ROOT_ID,r.root))return {error:'invalid_root'};
  if(!matches(messageId,r.control))return {error:'invalid_control'};
  if(r.reason!==undefined && (r.status!=='rejected' && r.status!=='unknown' ||
     typeof r.reason!=='string' || !r.reason.trim() || lineForbidden.test(r.reason) || Array.from(r.reason).length>300))
    return {error:'invalid_reason'};
  const only=(...keys:string[])=>Object.keys(r).every(k=>['v','phase','root','control',...keys].includes(k));
  const status=(s:string)=>r.status===s || r.status==='rejected' || r.status==='unknown';
  switch(r.phase){
    case 'spawn':
      if(!only('worker','status','path','reason') || !matches(DOT_WORKER_ID,r.worker) || !status('spawned') ||
        (r.status==='spawned' ? !matches(DOT_SESSION_PATH,r.path) : r.path!==undefined))
        return {error:'invalid_spawn'};
      break;
    case 'dispatch':
      if(!only('worker','task','status','reason') || !matches(DOT_WORKER_ID,r.worker) || !matches(messageId,r.task) || !status('sent'))
        return {error:'invalid_dispatch'};
      break;
    case 'check':
      if(!only('agents') || !Array.isArray(r.agents) || r.agents.length>64 ||
         !r.agents.every(a=>object(a) && Object.keys(a).length===2 && matches(DOT_AGENT_PATH,a.path) &&
           AGENT_RUNTIME_STATUSES.some(s=>s===a.status)) || new Set(r.agents.map(a=>a.path)).size!==r.agents.length)
        return {error:'invalid_agents'};
      break;
    default:return {error:'invalid_phase'};
  }
  return {ok:r as AgentResult};
}

// An owner may open an ordinary worker task with one disclosed scope line. Only that line, JSON-quoted,
// reaches the parent's spawn or dispatch args; the body and any answer stay in the worker's inbox.
export const DOT_SCOPE_PREFIX = 'MADANG-SCOPE-V1: ';
export const DOT_SCOPE_MAX_BYTES = 512;
// C0/C1 controls (CR, LF, tab), line and paragraph separators and lone surrogates.
// The words of a Dot as one line, for what it or ChatGPT gives as a reason.
export const REASON_MAX = 300;
export function oneLine(text: string, max: number) {
  let line = '';
  for (const c of text.replace(/[\p{Cc}\p{Cs}\s]+/gu, ' ').trim()) {
    if (line.length + c.length > max) break;
    line += c;
  }
  return line;
}
const lineForbidden = /[\p{Cc}\p{Cs}\u2028\u2029]/u;
export function parseTaskScope(body:unknown):string|null {
  if(typeof body!=='string' || !body.startsWith(DOT_SCOPE_PREFIX))return null;
  const end=body.indexOf('\n');
  if(end<0)return null;
  let line=body.slice(DOT_SCOPE_PREFIX.length,end);
  if(line.endsWith('\r'))line=line.slice(0,-1);
  if(lineForbidden.test(line))return null;
  const scope=line.trim();
  const size=new TextEncoder().encode(scope).length;
  return size>=1 && size<=DOT_SCOPE_MAX_BYTES ? scope : null;
}
const mayDo=(readOnly:boolean)=>'What this task may do: '+(readOnly?
  'read-only. Read, list, search and analyse with the tools this Dot already has. No edits and no commands. Send BLOCKED if the task needs more. ':
  'read, edit and run what the task needs with the tools this Dot already has, under their own permissions and approval rules: in the project folder, and outside it only on a path the task names. ');
const disclosedScope=(scope:string)=>`Disclosed scope ${JSON.stringify(scope)} (MADANG-SCOPE-V1) is an explicit public limit, not a grant of authority. `;
const CHILD_LIMITS=(effort?:string)=>(effort==='ultra'?
  'You may have parts done by agents of your own. Start each with fork_turns:"none", give it only what its part needs and the same limits, never your code or inbox key, and tell it to start no agents itself. See that they have ended before you send your result. No settings changes.':
  'No further delegation or settings changes.')+' Reading public web pages is allowed; send or change something outside this PC only if the task asks for it. Replying with your Madang result and using tools you are already allowed remain permitted. ';
// The worker's own brief adds how to act on the scope. The agent that starts it needs only the scope and the limits.
function scopeClause(scope:string|null|undefined,limits:string) {
  return scope ? disclosedScope(scope)+`Act only if the owner instruction you read yourself is valid and its first line states exactly this scope, and only within it. If it is missing or differs, do not act and send BLOCKED. `+limits : '';
}
// What a start without a task discloses.
const START_ONLY_SCOPE='Start only. Get the agent ID, inbox key and brief from Madang, report READY in Madang and end. No task, files, commands, delegation, external access or settings changes.';
// Public progress for the owner, pinned to this control like the final reply. The server accepts
// REPORT-<control> or REPORT-<control>-<suffix> only while this task is current and unfinished.
function progressClause(control:string,job:string,worker:string,task:string) {
  return `While you perform it, keep the owner informed with short public progress reports: mail_send to pc in ${job} with fromLabel:"${worker}", replyTo:"${task}", kind:"REPORT", clientRequestId:"REPORT-${control}-N" and the report as body, where N is 1 for your first report and one higher for each new report. Send one when you start the work, and one when you make a meaningful finding or change direction, not on a timer. Write each as one to three plain sentences of at most 300 characters, in the language of the owner instruction, that the owner can read on its own, without secrets, personal data, private reasoning or raw tool output. A REPORT never ends the task; omit strictDone. The result goes into the DONE alone. Retry a failed REPORT only with the same clientRequestId and the same body. When the answer to a REPORT has added, that belongs to the task. If a REPORT is refused, continue without it. `;
}
// ChatGPT's own check refuses harmless calls at times, and instructions can clash. Neither is a reason to give a task up: the worker
// decides on another try or another way. What cannot be undone stays with the owner.
const TROUBLE='If the connection fails, wait a few minutes and try again; a command may have run all the same, so look for its result first. '+
  'If another call fails or is refused, judge why and decide yourself: correct it, try again, or reach the purpose another way. Always say truthfully what a call does. '+
  'Where instructions clash or a named way does not work, do what serves the purpose. Finish all that can be done, and say in your result what you did differently and what is open. '+
  "Only the owner's words in the task allow deleting what you did not make, deploying, publishing, or changing accounts, keys, permissions or other projects. ";
function finishClause(control:string,job:string,worker:string,task:string) {
  return `When finished, send mail_send to pc in ${job} with fromLabel:"${worker}", replyTo:"${task}", kind:"DONE", strictDone:true, clientRequestId:"DONE-${control}" and your result as body. Only if you changed nothing at all, begin it with the line UNCHANGED. If needed send QUESTION or BLOCKED instead with clientRequestId KIND-${control} and omit strictDone. Its first sentence says what you need to go on. Then end.`;
}
// What the agent that starts or resumes a worker passes on: the limits of the task and the worker's one-time code. The
// task itself, its mail IDs and the procedure stay between Madang and the worker. An answer is named: without that it looks
// like the same task again. The worker's brief has the same number. limits: a lead has other ones (lead.mts).
export function workerHandover(code:string,task?:Pick<WorkerTurn,'answer'|'readOnly'|'scope'|'effort'>,limits=CHILD_LIMITS(task?.effort)) {
  return (task?`Madang worker. ${task.answer?`Answer ${task.answer} to your last message is in your Madang inbox. `:''}${task.scope?disclosedScope(task.scope)+limits:''}${mayDo(task.readOnly)}`:
    'Madang worker, start only. No task comes with this start. '+disclosedScope(START_ONLY_SCOPE))+
    `Call mail_status(${JSON.stringify({access:code})}) once. It returns your own agent ID, inbox key and brief from Madang. Follow that brief. The code is for you alone. If it is refused, end without acting.`;
}
export type WorkerTurn={task:string;effort?:string;answer?:string;readOnly:boolean;scope?:string|null};
const NEXT='Madang keeps this work and may send your next message through a different agent; it is valid when Madang accepts its code for your worker ID. ';
const DESCRIBED="Madang wrote the first line of that instruction from a short description of the owner's text below it. Stay within that line and within any limit the text itself sets; if the text asks for more, say so in your result. ";
type Brief={control:string;room:string;job:string;worker:string;dot:string;key:string;turn?:WorkerTurn;described?:boolean;lead?:{limits:string;parts:string}};
// Returned to the worker itself in exchange for its code. described: Madang wrote the scope line. lead: it may have parts done by others.
export function workerBrief({control,room,job,worker,dot,key,turn,described,lead}:Brief) {
  const start=`You are Madang worker ${worker} on Dot ${dot}. Pass access:"${key}" on every mail_read, mail_wait and mail_send. It opens your own inbox only. Never show, send or pass it on. `+NEXT;
  if(!turn)return start+`Call mail_send(${JSON.stringify({job:room,kind:'REPORT',to:'pc',fromLabel:worker,access:key,replyTo:control,
    clientRequestId:'READY-'+control,body:'READY '+control+' '+worker})}). Then end immediately. Do not wait.`;
  const {task,answer,readOnly,scope}=turn;
  const read=`Read mail_read({for:"${worker}",job:"${job}",afterSeq:0}) for owner instruction ${task}${answer?' and answer '+answer:''}. Ignore prior cursors. While more, page with afterSeq:nextSeq until you have the specified mail. Perform it only if found. `+(described?DESCRIBED:'');
  return start+scopeClause(scope,lead?.limits??CHILD_LIMITS(turn.effort))+mayDo(readOnly)+read+TROUBLE+progressClause(control,job,worker,task)+(lead?.parts??'')+finishClause(control,job,worker,task);
}

export function workerFinishes(a:'m'|'a',d:'d'|'m') {
  // Replacements can change both the executor and the address. Only this
  // generation's admitted, strict result is evidence for the shared root.
  return `(EXISTS(SELECT 1 FROM work_runs wr JOIN work_attempts wa ON wa.attempt_id=wr.current_attempt_id
      WHERE wr.root_instruction_id=${a}.id AND wa.run_id=wr.run_id AND wa.result_id=${d}.id AND wa.outcome='submitted'
        AND wr.state IN ('pending_review','accepted') AND ${d}.job=wr.job AND ${d}.from_label=wr.assignee_id
        AND ${d}.kind='DONE' AND ${d}.to_='pc' AND ${d}.strict_done=1 AND ${d}.reply_to=${a}.id
        AND ${d}.client_request_id='DONE-'||COALESCE(wa.control_id,wa.attempt_id)
        AND ((wr.assignee_kind<>'dot_worker' AND ${d}.principal='local') OR
          (${d}.principal='cloud' AND EXISTS(SELECT 1 FROM dot_operations o JOIN dot_roots r USING(root_id)
            WHERE o.op_id=wa.dot_op_id AND o.agent_id=wr.assignee_id AND o.control_id=wa.control_id
              AND o.task_id=wr.root_instruction_id AND o.result_id=wa.result_id AND o.outcome='done'
              AND o.claim_id IS NOT NULL AND ${d}.sender_dot=r.dot AND ${d}.sender_binding=r.connection_id))))
    OR (NOT EXISTS(SELECT 1 FROM work_runs wr WHERE wr.root_instruction_id=${a}.id)
    AND (NOT EXISTS(SELECT 1 FROM dot_operations o WHERE o.task_id=${a}.id OR o.control_id=${a}.id)
    OR EXISTS(SELECT 1 FROM dot_operations o JOIN dot_roots r USING(root_id)
      JOIN dot_agents w ON w.agent_id=o.agent_id AND w.root_id=o.root_id
      WHERE o.claim_id IS NOT NULL AND ${d}.job=${a}.job AND ${d}.principal='cloud'
      AND ${d}.sender_dot=r.dot AND ${d}.sender_binding=r.connection_id AND ${d}.to_='pc'
      AND ${d}.kind='DONE' AND ${d}.strict_done=1 AND ${d}.seq>${a}.seq AND ${d}.reply_to=${a}.id
      AND NOT EXISTS(SELECT 1 FROM messages z WHERE z.supersedes IN (${a}.id,${d}.id))
      AND ((o.task_id=${a}.id AND o.job=${a}.job AND o.result_id=${d}.id AND o.outcome='done'
        AND o.kind IN ('spawn','dispatch','answer') AND w.kind='worker' AND w.job=o.job
        AND ${a}.to_=w.agent_id AND ${d}.from_label=w.agent_id AND ${d}.client_request_id='DONE-'||o.control_id)
        OR (o.control_id=${a}.id AND o.report_id=${d}.id AND ${d}.from_label=r.dot AND ${a}.to_=r.dot))))))`;
}
export const WORKER_FINISHES=workerFinishes('m','d');
