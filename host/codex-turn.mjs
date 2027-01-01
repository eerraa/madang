import {relative} from 'node:path'
import {runProcess} from '../device/process.mjs'
import {RESULT_SCHEMA} from '../device/task.mjs'
import {jsonLines} from './provider-rpc.mjs'

const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/.test(id)
const count = n => Number.isSafeInteger(n) && n >= 0
const counters = {input:'inputTokens', output:'outputTokens', cached:'cachedInputTokens', cacheWrite:'cacheWriteInputTokens'}

// Codex reports a cumulative thread total and the last inference. Subtract the
// pre-turn total when resuming/forking. Some clients omit the initial snapshot,
// so derive that offset from the first matching update, once per counter.
function usageMeter(continuing) {
  const before = {}, usage = {}
  return (event, initial = false) => {
    const {last, total, modelContextWindow} = event
    for (const [key,field] of Object.entries(counters)) {
      const sum = total?.[field], recent = last?.[field]
      if (initial) {
        if (count(sum)) before[key] = sum
        continue
      }
      if (count(sum)) {
        if (!continuing) before[key] = 0
        if (before[key] === undefined || before[key] > sum)
          before[key] = count(recent) ? Math.max(0,sum-recent) : 0
        usage[key] = sum - before[key]
      } else if (count(recent)) usage[key] = recent
    }
    if (initial) return
    if (count(last?.totalTokens)) usage.context = last.totalTokens
    if (count(modelContextWindow) && modelContextWindow > 0) usage.window = modelContextWindow
    return Object.keys(usage).length ? usage : undefined
  }
}

function refuse(m, send) {
  const id = m.id
  switch (m.method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return send({id,result:{decision:'decline'}})
    case 'item/permissions/requestApproval':
      return send({id,result:{permissions:{},scope:'turn'}})
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return send({id,result:{decision:'abort'}})
    case 'mcpServer/elicitation/request':
      return send({id,result:{action:'decline'}})
    default:
      return send({id,error:{code:-32601,message:'Unsupported request'}})
  }
}

function executionPolicy(mode) {
  if (mode === 'access') return {sandbox:'danger-full-access', approvalPolicy:'never', sandboxPolicy:{type:'dangerFullAccess'}}
  if (mode === 'agent') return {sandbox:'workspace-write', approvalPolicy:'on-request',
    sandboxPolicy:{type:'workspaceWrite',networkAccess:false,writableRoots:[]}}
  return {sandbox:'read-only',approvalPolicy:'never',sandboxPolicy:{type:'readOnly',networkAccess:false}}
}

async function launchCommand(p,cmd,policy,direct) {
  const isolatedFeatures = ['plugins','hooks','apps','multi_agent','multi_agent_v2','skill_mcp_dependency_install']
  const disabled = new Set(direct ? [] : isolatedFeatures)
  const integrations = []
  const env = {...cmd.env}
  for (let i = 0; i < p.args.length; i += 2) {
    const flag = p.args[i], value = p.args[i+1]
    if (flag === '--color' && value === 'never') env.NO_COLOR = '1'
    else if (flag === '--disable' && isolatedFeatures.includes(value)) disabled.add(value)
    else if (flag === '--config' && /^mcp_servers\.[A-Za-z0-9_-]+\.enabled=(?:true|false)$/.test(value)) {
      // Only the PC can supply these overrides. Never use them during discovery or isolated turns.
      if (direct) integrations.push('-c',value)
    } else throw Error('option')
  }
  const prefix = [...cmd.args,...[...disabled].flatMap(k => ['--disable', k])]
  // An empty mcp_servers table merges with the user's table. Each configured
  // entry must be disabled explicitly before the app server is started.
  if (!direct) {
    const listing = await runProcess({...cmd,env,args:[...prefix,'mcp','list','--json'],
      timeoutMs:Math.min(cmd.timeoutMs,15000)})
    if (listing.code !== 0 || listing.killed) throw Error(listing.killed || 'integrations')
    let names
    try { names = JSON.parse(listing.stdout).map(x => x.name) } catch { throw Error('integrations') }
    if (!names.every(n => typeof n === 'string' && /^[a-zA-Z0-9_-]+$/.test(n))) throw Error('integrations')
    integrations.push('-c','web_search="disabled"',...names.flatMap(n => ['-c','mcp_servers.' + n + '.enabled=false']))
  }
  const args = [...prefix,'-c','sandbox_mode="'+policy.sandbox+'"','-c','approval_policy="'+policy.approvalPolicy+'"',
    ...(policy.approvalPolicy === 'on-request' ? ['-c','approvals_reviewer="user"'] : []),
    ...(process.platform === 'win32' ? ['-c','windows.sandbox="unelevated"'] : []),
    ...integrations,'app-server','--stdio']
  return {...cmd,env,args}
}

// One short-lived stdio server per task. Only the journal's native thread id
// crosses invocations. No second attempt is made if the connection drops.
export async function codexTurn(p, cmd, ctx) {
  const direct = ctx.executionMode === 'agent' || ctx.executionMode === 'access'
  if (!direct && ctx.config?.userProviders !== true) throw Error('provider')
  const fork = ctx.forkFrom != null && ctx.forkFrom !== ''
  if ((fork && (!validId(ctx.forkFrom) || ctx.resume)) || (ctx.resume && !validId(ctx.sessionId))) throw Error('session')
  if (cmd.signal?.aborted) throw Error('aborted')
  const deadline = performance.now() + cmd.timeoutMs
  const policy = executionPolicy(ctx.executionMode)
  const {sandbox,approvalPolicy,sandboxPolicy} = policy
  const reviewer = ctx.executionMode === 'agent' ? {approvalsReviewer:'user'} : {}
  const app = await launchCommand(p,cmd,policy,direct)
  const timeoutMs = deadline - performance.now()
  if (timeoutMs <= 0) throw Error('timeout')
  const source = fork ? ctx.forkFrom : ctx.resume ? ctx.sessionId : undefined
  const method = fork ? 'thread/fork' : ctx.resume ? 'thread/resume' : 'thread/start'
  const meter = usageMeter(!!source)
  let sessionId, turnId, usage, text, startedId, step = 1
  let denied = false
  const changes = new Map()
  const requests = new Set()
  function request(m,send) {
    const q = m.params
    if (ctx.executionMode !== 'agent' || !ctx.approveTool || !sessionId || !turnId ||
        q?.threadId !== sessionId || q.turnId !== turnId || typeof q.itemId !== 'string' || requests.has(m.id))
      return refuse(m,send)
    // Approve one concrete call, never a rule, session grant or permission set.
    // Do not grant a directory when no exact patch is available to review.
    let detail
    if (m.method === 'item/commandExecution/requestApproval' && typeof q.command === 'string' && q.command.trim())
      detail = {command:q.command,cwd:q.cwd === cmd.cwd ? '.' : q.cwd,network:q.networkApprovalContext}
    else if (m.method === 'item/fileChange/requestApproval' && !q.grantRoot && changes.has(q.itemId))
      detail = {changes:changes.get(q.itemId)}
    if (!detail) {
      if (m.method.endsWith('/requestApproval')) denied = true
      return refuse(m,send)
    }
    requests.add(m.id)
    ctx.onProgress?.('Codex 실행 승인 대기')
    void Promise.resolve(ctx.approveTool('Codex\n'+JSON.stringify(detail,null,2))).catch(()=>false).then(ok=>{
      const allowed = ok === true && !cmd.signal?.aborted
      if (!allowed) denied = true
      send({id:m.id,result:{decision:allowed ? 'accept' : 'decline'}})
    })
  }
  const early = []
  const onCancel = send => {
    if (sessionId && (turnId || startedId)) send({id:5,method:'turn/interrupt',params:{threadId:sessionId,turnId:turnId || startedId}})
  }
  function capture(item) {
    if (item?.type === 'agentMessage' && typeof item.text === 'string' && (!item.phase || item.phase === 'final_answer'))
      text = item.text
  }
  // Only a completed commentary message of this turn is a public interim
  // report. Reasoning, tool items, the final answer and the turn/completed
  // replay are never forwarded. Report each item once, and nothing after the
  // final answer.
  const reported = new Set()
  let lastReport
  function report(item) {
    if (item?.type !== 'agentMessage' || item.phase !== 'commentary' || typeof item.text !== 'string' ||
        text !== undefined) return
    const body = item.text.trim()
    if (!body || body === lastReport || (typeof item.id === 'string' && reported.has(item.id))) return
    if (typeof item.id === 'string') reported.add(item.id)
    lastReport = body
    ctx.onProgress?.(body,{kind:'report'})
  }
  function notification(type, params, finish) {
    if ((params.turnId ?? params.turn?.id) !== turnId) return
    if (type === 'thread/tokenUsage/updated') usage = meter(params.tokenUsage)
    else if (type === 'item/started') {
      const item = params.item
      if (ctx.executionMode === 'agent' && item?.type === 'fileChange' && Array.isArray(item.changes) && item.changes.length)
        changes.set(item.id,item.changes)
      ctx.onProgress?.('Codex 작업 중')
    }
    else if (type === 'item/completed') {
      report(params.item)
      capture(params.item)
    }
    else if (type === 'turn/completed') {
      if (params.turn.status !== 'completed' || params.turn.error) throw Error('incomplete')
      for (const item of params.turn.items ?? []) capture(item)
      if (!text) throw Error('empty')
      finish({text, sessionId, ...(usage && {usage}), ...(denied && {denied})})
    }
  }
  return jsonLines({...app,timeoutMs,onCancel},
    send => send({id:1,method:'initialize',params:{clientInfo:{name:'madang',version:'1.0.0'}}}),
    (m,send,finish) => {
      if (m.method) {
        if (m.id !== undefined) return request(m,send)
        const params = m.params
        if (source && step === 3 && m.method === 'thread/tokenUsage/updated' && params?.threadId === source)
          meter(params.tokenUsage,true)
        if (!sessionId || params?.threadId !== sessionId) return
        // Notifications can precede the turn/start response. Only accept events
        // matching the server-assigned turn, never replayed thread history.
        if (!turnId) {
          if (m.method === 'turn/started') startedId = params.turn?.id
          if (['thread/tokenUsage/updated','item/completed','turn/completed'].includes(m.method)) {
            if (early.length >= 64) throw Error('events')
            early.push([m.method,params])
          }
          return
        }
        return notification(m.method,params,finish)
      }
      if (m.id !== step || step > 4) return
      if (m.error || !m.result) throw Error('response')
      const result = m.result
      step++
      if (m.id === 1) {
        send({method:'initialized'})
        send({id:2,method:'config/read',params:{includeLayers:false,cwd:cmd.cwd}})
      } else if (m.id === 2) {
        const config = result.config
        if (!config || config.sandbox_mode !== sandbox || config.approval_policy !== approvalPolicy
          || (process.platform === 'win32' && config.windows?.sandbox !== 'unelevated')) throw Error('settings')
        if (!direct && (config.web_search !== 'disabled'
          || Object.values(config.mcp_servers ?? {}).some(x => x.enabled !== false)
          || ['plugins','apps','hooks'].some(k => config.features?.[k] === true))) throw Error('settings')
        send({id:3,method,params:{cwd:cmd.cwd,sandbox,approvalPolicy,...reviewer,
          ...(p.model && {model:p.model}),...(source && {threadId:source,excludeTurns:true})}})
      } else if (m.id === 3) {
        const id = result.thread?.id
        if (!validId(id) || (ctx.resume && id !== source) || (fork && (id === source ||
          (result.thread.forkedFromId && result.thread.forkedFromId !== source)))) throw Error('session')
        if (result.approvalPolicy !== approvalPolicy || result.sandbox?.type !== sandboxPolicy.type
          || (sandboxPolicy.type !== 'dangerFullAccess' && result.sandbox.networkAccess !== false)
          || (ctx.executionMode === 'agent' && result.approvalsReviewer !== 'user')
          || relative(cmd.cwd,result.cwd) !== '') throw Error('policy')
        sessionId = id
        ctx.onSession?.(id)
        if (cmd.signal?.aborted) return
        send({id:4,method:'turn/start',params:{threadId:id,cwd:cmd.cwd,approvalPolicy,...reviewer,
          sandboxPolicy,input:[{type:'text',text:ctx.prompt}],
          outputSchema:ctx.schema ?? RESULT_SCHEMA,...(p.model && {model:p.model}),...(p.effort && {effort:p.effort})}})
      } else {
        turnId = result.turn?.id
        if (typeof turnId !== 'string' || !turnId || (startedId && turnId !== startedId)) throw Error('turn')
        for (const [type,params] of early) notification(type,params,finish)
        early.length = 0
      }
    })
}
