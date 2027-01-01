// Opt in with MADANG_TEST_ILSON_ROOT pointing at an Ilson source checkout.
// This test supplies the missing host and a scripted model. It never starts a Pi CLI.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Dispatcher} from '../device/dispatcher.mjs'
import {fixture} from './server-fixture.mjs'

const root = process.env.MADANG_TEST_ILSON_ROOT
const load = file => import(pathToFileURL(join(root,file)).href)
const sha = s => createHash('sha256').update(s).digest('hex')
const fresh = () => randomBytes(32).toString('base64url')

async function createRoom(t) {
  const f = await fixture()
  let device
  t.after(async () => {
    device?.close()
    await f.cleanup()
  })
  const origin = 'https://console.example.invalid'
  f.initDisposable(origin)
  await f.start({test:true})
  const bearer = key => ({authorization:'Bearer '+key})
  const admin = bearer(JSON.parse(readFileSync(join(f.home,'secrets.json'))).PC_KEY)
  const call = async (path, headers, body) => {
    const res = await fetch(f.base+path,{method:body?'POST':'GET',headers:{...headers,'content-type':'application/json'},
      body:body && JSON.stringify(body)})
    assert.equal(res.status,200,path)
    return {data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]}
  }
  const setup=fresh(), password=fresh(), token=fresh(), hostId='desktop', name='Test PC'
  await call('/console/admin',admin,{op:'setup',hash:sha(setup)})
  const user=await call('/console/api/auth/master/setup',{origin},{mode:'manual',token:setup,password,confirmation:password,saved:false})
  const web=async(path,body)=>(await call('/console/api/'+path,{origin,cookie:user.cookie,'X-CSRF-Token':user.data.csrf},body)).data
  await call('/console/admin',admin,{op:'host',hostId,name,hash:sha(token)})
  const model='openai/gpt-6.2-astra', effort='high'
  const catalog={hostId,name,permission:'full',projects:[{id:'p1',name:'Test'}],providers:[
    {id:'work',name:'Fixture',host:'pi',available:true,model,effort,models:[model],efforts:[effort]},
  ]}
  await call('/device/v1/sync',bearer(token),{hostId,catalog})
  const {job}=await web('project',{hostId,projectId:'p1'})
  const room=()=>web('room?job='+job)
  const {targets,revision,permission}=await room()
  const target=targets.find(x=>x.providerId==='work').id
  await web('actions',{job,op:'send',requestId:randomUUID(),expectedRevision:revision,permission,
    body:'Repair test.txt and verify the result.',targetIds:[target],selections:[{target,model,effort}]})
  const [task]=(await call('/device/v1/claim',bearer(token),{job,labels:[target]})).data.tasks
  assert.equal(task.model,model)
  assert.equal(task.effort,effort)
  device=new Dispatcher({config:{origin:f.base,job,token,state:join(f.root,'dispatcher')},log:()=>{}})
  device.open()
  assert.equal((await device.event(task.id,'started')).kind,'ok')
  return {task,room,device}
}

test('explicit test host links Madang, Ilson SDK, failing evidence, repair and a public report', {skip:!root,timeout:60000},async t=>{
  const {task,room,device}=await createRoom(t)
  const {engine,until}=await load('test/engine/fixture.ts')
  const {openIlsonTask}=await load('src/pi-task.ts')
  const f=await engine(t)
  const rights=['--write','--commands','named']
  const connection=await f.connect(rights)
  await f.run('program','set',connection.connection,'verify','--',process.execPath,'verify.mjs')
  const worker=await connection.add('worker',[...rights,'--program','verify'])
  writeFileSync(join(f.project,'verify.mjs'),"import {readFileSync} from 'node:fs';process.exitCode=Number(readFileSync('test.txt','utf8')!=='fixed')")
  async function verify(op) {
    const required=['test.txt','verify.mjs']
    const {job}=await worker.ok('pc_exec',{op,program:'verify',args:[],track:required})
    return {job,op,required}
  }
  const box=join(f.root,'exchange'), privateDir=join(f.root,'private')
  mkdirSync(box)
  mkdirSync(privateDir)
  const progress=device.progressChannel(task.id,new AbortController().signal)
  let pin=await verify('before')
  const flow=await openIlsonTask({
    cwd:f.project, privateDir, exchangeDir:box, rpc:connection.rpc, agent:worker.agent, generation:'fixture',
    task:task.id, modelId:task.model, effort:task.effort, followUps:1, deadline:Date.now()+45000,
    authorized:()=>true, allow:['pc_write'], check:()=>pin, onProgress:progress.push,
  })
  const packet=async n=>{
    const file=join(box,'turn-'+n+'.json')
    await until(()=>existsSync(file),10000)
    return JSON.parse(readFileSync(file,'utf8'))
  }
  const reply=(turn,reply,progress)=>writeFileSync(join(box,'reply-'+turn.step+'.json'),
    JSON.stringify({id:turn.id,reply,progress}),{flag:'wx'})
  const pending=flow.run(task.body)
  pending.catch(()=>{})
  try {
    const first=await packet(0)
    assert.equal(first.requestedProfile,'high')
    assert.ok(first.instructions.some(s=>s.includes('## Intermediate commentary')))
    reply(first,'Premature completion')
    const second=await packet(1)
    assert.match(JSON.stringify(second.messages),/Current evidence: .*failed/)
    const note='The check failed. I am correcting the file.'
    reply(second,[{type:'toolCall',id:'edit',name:'pc_write',
      arguments:{path:'test.txt',op:'fix',mode:'replace',base:sha('original'),content:'fixed'}}],note)
    const third=await packet(2)
    assert.equal(third.messages.at(-1).role,'toolResult')
    assert.equal(readFileSync(join(f.project,'test.txt'),'utf8'),'fixed')
    await progress.close()
    const reports=async()=> (await room()).messages.filter(m=>m.replyTo===task.id)
    assert.deepEqual((await reports()).map(m=>[m.kind,m.body]),[['REPORT',note]])
    pin=await verify('after')
    reply(third,'Verified the edit.')
    const evidence=await pending
    assert.equal(evidence.status,'passed')
    assert.equal(evidence.checked,evidence.revision)
    // Without an explicit host submission, passing a check does not settle Madang.
    assert.deepEqual((await reports()).map(m=>m.kind),['REPORT'])
    assert.equal((await room()).messages.find(m=>m.id===task.id).state,'started')
  } finally {
    await flow.abort()
    await pending.catch(()=>{})
    flow.dispose()
  }
})
