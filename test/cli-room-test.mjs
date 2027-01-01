// The rooms a lead makes on the command line, in the work console: listed, opened, answered, and connected to a project of a PC.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {addPc,dot,inStore,setup} from './dot-fixture.mjs';

const room='quotaview/refactor',at=encodeURIComponent(room),HOUR=3600000;
const brief='MADANG-SCOPE-V1: Read parser.js only.\nGo.';
async function start(t,options){
  const x=await setup(t,options),made=await x.admin('room-register',{job:room,note:'Refactor'});
  const row=async()=>(await x.web('rooms')).rooms.find(r=>r.job===room);
  const open=()=>x.web('room?job='+at);
  const spawn=async lead=>{
    const o={dot,workers:[{effort:'max',count:1}],brief},p=await lead('spawn',o);
    return (await lead('spawn',{...o,request:p.request,expectedBindingHash:p.bindingHash,apply:true})).workers[0];
  };
  const mail=async(id,kind,body)=>{
    const o=await x.turn(id);
    return x.mail.send(room,{kind,...(kind==='DONE'&&{strictDone:true}),replyTo:o.taskId,fromLabel:id,clientRequestId:kind+'-'+o.controlId,body});
  };
  return {...x,made,row,open,startOf:spawn,say:mail};
}
const project={hostId:'desktop',projectId:'demo'};

test('a room of a lead stands in the Console list and says so',async t=>{
  const x=await start(t);
  assert.match(x.made.console,/\/console#\/room\/quotaview%2Frefactor$/,'the lead gets the address to give the owner');
  assert.equal((await x.admin('room-register',{job:room})).console,x.made.console);
  const r=await x.row();
  assert.equal(r.cli,true);
  assert.equal(r.hostId,undefined);
  assert.deepEqual([r.busy,r.questions.length,r.led],[0,0,undefined]);
  const mine=(await x.web('rooms')).rooms.find(r=>r.job===x.job);
  assert.equal(mine.cli,undefined);
  const shown=await x.open();
  assert.deepEqual([shown.cli,shown.permission],[true,null]);
  assert.equal((await x.web('history')).rooms.find(r=>r.job===room).source,'mail','its record keeps its own kind');
  // A room made from the record is one of these as well, and a closed one leaves the list.
  await x.web('history-manage',{action:'create',job:'plans/notes'});
  assert((await x.web('rooms')).rooms.some(r=>r.job==='plans/notes' && r.cli));
  await x.admin('room-close',{job:'plans/notes'});
  assert(!(await x.web('rooms')).rooms.some(r=>r.job==='plans/notes'));
});

test('what a lead’s worker asks is the lead’s to answer first, and the owner can answer it',async t=>{
  const x=await start(t),lead=await x.lease(undefined,room),w=await x.startOf(lead);
  await x.deliver(w.id);
  assert.equal((await x.row()).busy,1);
  const q=await x.say(w.id,'QUESTION','Which file?');
  let r=await x.row();
  assert(r.led,'a lead is at work');
  assert.deepEqual([r.questions.length,r.leadQuestions],[0,1]);
  assert((await x.open()).led);
  await inStore(x.f,db=>db.prepare('UPDATE messages SET created_at=created_at-? WHERE id=?').run(HOUR/2+1000,q.id));
  r=await x.row();
  assert.deepEqual([r.questions.map(q=>q.id),r.leadQuestions],[[q.id],undefined],'nobody answered for half an hour');
  await inStore(x.f,db=>{db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(Date.now(),q.id);
    db.prepare('UPDATE agent_keys SET last_used_at=? WHERE kind=\'lead\'').run(Date.now()-3*HOUR);});
  r=await x.row();
  assert.deepEqual([r.led,r.questions.length],[undefined,1],'without a lead at once');
  const {revision,permission}=await x.open();
  await x.web('actions',{op:'answer',job:room,relatedId:q.id,requestId:randomUUID(),targetIds:[],body:'parser.js',expectedRevision:revision,permission});
  assert.equal((await x.row()).questions.length,0);
});

test('connected to a project it has the agents and the permission of that PC',async t=>{
  const x=await start(t);
  await x.pc.permit('access');
  await x.web('room-manage',{action:'connect',job:x.job,...project,name:'No'},404);
  const done=await x.web('room-manage',{action:'connect',job:room,...project,name:'Refactor'});
  assert.deepEqual([done.job,done.permission],[room,'access']);
  let r=await x.row();
  assert.deepEqual([r.cli,r.projectId,r.hostId,r.roomName],[true,'demo','desktop','Refactor']);
  let shown=await x.open();
  assert.deepEqual([shown.projectId,shown.permission],['demo','access']);
  assert(shown.targets.some(a=>a.kind==='pc'),'the agents of the PC come along');
  // The PC hears of it.
  assert((await x.pc.device('sync',{hostId:'desktop'})).rooms.some(r=>r.job===room && r.projectId==='demo'));
  await x.web('room-manage',{action:'connect',job:room,...project,name:'Refactor 2'});
  assert.equal((await x.row()).roomName,'Refactor 2');
  for(const name of ['기본 방','Main room'])await x.web('room-manage',{action:'rename',job:room,expectedName:'Refactor 2',name},409);
  await x.web('room-manage',{action:'rename',job:room,expectedName:'Refactor 2',name:'Refactor'});
  await x.web('room-manage',{action:'disconnect',job:room});
  shown=await x.open();
  assert.deepEqual([shown.projectId,shown.permission,shown.targets.some(a=>a.kind==='pc')],[null,null,false]);
  await x.web('room-manage',{action:'connect',job:room,...project,name:'Refactor'});
  assert((await x.open()).targets.some(a=>a.kind==='pc'));
  // Its PC goes: the room stays in the list.
  await x.web('host-disable',{hostId:'desktop'});
  assert((await x.row()).cli);
  assert.equal((await x.open()).job,room);
});

test('moved to another project, it leaves the agents of the first one behind, also when there are none for it in the new one',async t=>{
  const x=await start(t),far=await addPc(x.f,x.root,x.web,'laptop',{id:'docs',name:'Docs'}),shown=async()=>(await x.open()).targets.filter(a=>a.kind==='pc' && !a.disabled).map(a=>a.id);
  await far.device('sync',{hostId:'laptop',catalog:{hostId:'laptop',name:'laptop',permission:'develop',projects:[{id:'docs',name:'Docs'}],providers:[]}});
  await x.web('room-manage',{action:'connect',job:room,...project,name:'Refactor'});
  const [agent]=await shown(),{revision,permission}=await x.open();
  const {receipt:{sent:[id]}}=await x.web('actions',{op:'send',job:room,body:'Look.',requestId:randomUUID(),expectedRevision:revision,permission,targetIds:[agent]});
  await x.web('room-manage',{action:'connect',job:room,hostId:'laptop',projectId:'docs',name:'Refactor'});
  const now=await x.open();
  assert.deepEqual([now.projectId,now.permission,await shown(),now.messages.find(m=>m.id===id).state],['docs','develop',[],'cancelled']);
  assert(!(await x.pc.device('sync',{hostId:'desktop'})).rooms.some(r=>r.job===room));
  await x.web('room-manage',{action:'connect',job:room,...project,name:'Refactor'});
  assert.deepEqual(await shown(),[agent]);
  // The folder of a lead, in which the agents of that PC may not work.
  const projectId='p'+'1'.repeat(24);
  await x.admin('room-register',{job:'parser/rewrite',subject:'c'.repeat(64),project:{hostId:'desktop',projectId,name:'parser',runs:false}});
  await x.web('room-manage',{action:'connect',job:room,hostId:'desktop',projectId,name:'Refactor'});
  assert.deepEqual([(await x.open()).projectId,await shown()],[projectId,[]]);
});

test('a lead’s new room goes into the project of its folder, which the PC’s agents enter only once they may',async t=>{
  const x=await setup(t),subject='c'.repeat(64),folder='p'+'1'.repeat(24);
  const register=(job,extra={},project={hostId:'desktop',projectId:folder,name:'parser',runs:false})=>x.admin('room-register',{job,subject,project,...extra});
  const listed=async()=>(await x.web('hosts')).hosts[0].projects.find(p=>p.id===folder);
  const targets=async job=>(await x.web('room?job='+encodeURIComponent(job))).targets.filter(a=>a.kind!=='dot'&&!a.disabled).map(a=>a.id);
  const availability=available=>x.pc.device('sync',{hostId:'desktop',folderAvailability:[{id:folder,available}]});
  const first=await register('parser/rewrite',{note:'Rewrite it'});
  assert.deepEqual([first.existing,first.project,first.newProject,first.projectReason],[false,'parser',true,undefined]);
  assert.deepEqual(await listed(),{id:folder,name:'parser',noPc:true});
  let rooms=(await x.web('rooms')).rooms.filter(r=>r.projectId===folder);
  assert(rooms.some(r=>r.job==='parser/rewrite'&&r.roomName==='rewrite'&&r.cli));
  assert.deepEqual(await targets('parser/rewrite'),[]);
  assert.equal((await x.web('room?job=parser%2Frewrite')).attach.refused,'file_no_folder');
  // The next stage joins the same project, under its whole name when the short one is taken.
  assert.equal((await register('other/rewrite',{continues:'parser/rewrite'})).project,'parser');
  assert((await x.web('rooms')).rooms.some(r=>r.job==='other/rewrite'&&r.projectId===folder&&r.roomName==='other/rewrite'));
  // Registering again changes nothing.
  const again=await register('parser/rewrite',{},{hostId:'desktop',projectId:'demo',name:'Demo',runs:true});
  assert.deepEqual([again.existing,again.project],[true,undefined]);
  // The owner allows the folder, takes it back, and the room stays either way.
  await availability(true);
  assert.deepEqual(await listed(),{id:folder,name:'parser'});
  assert.equal((await targets('parser/rewrite')).length,1);
  await availability(false);
  assert.equal((await listed()).noPc,true);
  assert.deepEqual(await targets('parser/rewrite'),[]);
  // The plan of the project, for whichever lead comes next.
  const plan=(more={},projectId=folder)=>x.admin('room-plan',{subject,project:{hostId:'desktop',projectId,name:'parser',runs:false},...more});
  assert.equal((await plan({},'p'+'0'.repeat(24))).error,'no_project');
  assert.deepEqual(await plan(),{project:'parser',revision:0});
  assert.deepEqual(await plan({body:'Goal: a sound parser.\n',revision:0}),{project:'parser',revision:1});
  assert.equal((await plan({body:'Goal: a sound parser.',revision:0})).revision,1,'a repeated send is no change');
  const late=await plan({body:'Goal: mine.',revision:0});
  assert.deepEqual([late.error,late.revision,late.plan],['plan_changed',1,'Goal: a sound parser.']);
  assert.equal((await plan({body:'x'.repeat(4097),revision:1})).error,'plan_refused');
  assert.equal((await plan()).plan,'Goal: a sound parser.');
  assert.equal((await register('parser/tests')).planRevision,1);
  // A project of the PC's own list, whatever the agents of that PC may do.
  await x.pc.permit('access');
  const listedOne=await register('demo/one',{},{hostId:'desktop',projectId:'demo',name:'Demo',runs:true});
  assert.deepEqual([listedOne.project,listedOne.projectReason,(await x.web('room?job=demo%2Fone')).permission],['Demo',undefined,'access']);
  assert.deepEqual(await plan({},'demo'),{project:'Demo',revision:0});
  // A closed project is the owner's to open.
  await inStore(x.f,db=>db.prepare("INSERT INTO console_project_state(host_id,project_id,state,version) VALUES('desktop',?,'closed',1)").run(folder));
  assert.equal((await register('parser/three')).projectReason,'project_closed');
  // Refusals come back in words; only the Host may name a project.
  assert.match((await register('console/x')).message,/console\//);
  await assert.rejects(x.admin('room-plan',{project:{hostId:'desktop',projectId:folder,name:'parser',runs:false}}),/Host of the owner PC/);
  const lead=await x.lease(undefined,'parser/four');
  await assert.rejects(lead.tool('mail_admin',{action:'room-register',job:'parser/four',project:{hostId:'desktop',projectId:folder,name:'parser',runs:true}}),/Host of the owner PC/);
});
