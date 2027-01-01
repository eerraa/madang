import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {claudeArgs} from '../device/models.mjs'
import {RESULT_SCHEMA} from '../device/task.mjs'
import {jsonLines} from './provider-rpc.mjs'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined

// Anthropic reports cache reads and cache writes separately from fresh input.
// The final result covers the whole turn, the last main message covers context.
function tokens(usage) {
  const result = {}
  const input = count(usage?.input_tokens)
  const cached = count(usage?.cache_read_input_tokens)
  const cacheWrite = count(usage?.cache_creation_input_tokens)
  const output = count(usage?.output_tokens)
  const total = count(input + (cached ?? 0) + (cacheWrite ?? 0))
  if (total !== undefined) result.input = total
  if (cached !== undefined) result.cached = cached
  if (cacheWrite !== undefined) result.cacheWrite = cacheWrite
  if (output !== undefined) result.output = output
  return result
}

function turnUsage(result, model, context) {
  const usage = tokens(result.usage)
  const models = result.modelUsage ?? {}
  const names = Object.keys(models)
  const last = Object.hasOwn(models, model) ? models[model] : names.length === 1 ? models[names[0]] : null
  const window = count(last?.contextWindow)
  if (window) usage.window = window
  if (context !== undefined) usage.context = context
  return Object.keys(usage).length ? {usage} : {}
}

export async function claudeTurn(p, cmd, ctx) {
  const {forkFrom, resume} = ctx
  const id = ctx.sessionId ?? randomUUID()
  if (typeof id !== 'string' || !uuid.test(id) || (resume && !ctx.sessionId) ||
      (forkFrom != null && (resume || typeof forkFrom !== 'string' || !uuid.test(forkFrom) ||
        forkFrom.toLowerCase() === id.toLowerCase()))) throw Error('session')
  if (cmd.signal?.aborted) throw Error('aborted')
  const agent = ctx.executionMode === 'agent'
  const native = agent || ctx.executionMode === 'access'
  const mode = agent ? 'auto' : 'bypassPermissions'
  const args = native ? [
    '-p','--output-format','stream-json','--json-schema',JSON.stringify(ctx.schema ?? RESULT_SCHEMA),
    '--permission-mode',mode,'--permission-prompts',agent ? 'host' : 'none',
    ...(agent ? ['--permission-prompt-tool','stdio'] : []),
    '--setting-sources','user',...(p.model ? ['--model',p.model] : []),
    resume ? '--resume' : '--session-id',id,
  ] : claudeArgs({model:p.model, sessionId:id, resume, schema:ctx.schema})
  args[args.indexOf('--output-format') + 1] = 'stream-json'
  const extra = native ? p.args : p.args.filter(a => a !== '--strict-mcp-config' && a !== '--no-chrome')
  args.push('--input-format','stream-json','--verbose','--include-partial-messages',...extra)
  if (forkFrom) args.push('--resume',forkFrom,'--fork-session')
  if (p.effort) args.push('--effort',p.effort)
  if (!native && ctx.config?.userProviders) {
    const settings = join(cmd.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude'),'settings.json')
    if (existsSync(settings)) args.push('--bare','--settings',settings)
  }

  let sent = false, lastProgress, context, model, initialized = false, denied = false, refusal
  const seen = new Set()
  function progress(text) {
    if (lastProgress !== text) ctx.onProgress?.(text)
    lastProgress = text
  }
  function block(kind) {
    if (kind === 'tool_use') progress('Claude Code 도구 사용 중')
    if (kind === 'thinking') progress('Claude Code 추론 중')
    if (kind === 'text') progress('Claude Code 응답 작성 중')
  }

  function onCancel(send) {
    if (sent) send({type:'control_request',request_id:'stop',request:{subtype:'interrupt'}})
  }
  return jsonLines({...cmd, args:[...(cmd.args ?? []), ...args], onCancel}, send => {
    send({type:'control_request', request_id:'init', request:{subtype:'initialize'}})
  }, (m, send, finish, fail) => {
    if (m.type === 'control_request') {
      const request_id = m.request_id
      if (typeof request_id !== 'string') throw Error('request')
      if (agent && initialized && ctx.approveTool && m.request?.subtype === 'can_use_tool') {
        const {tool_name,input} = m.request
        if (seen.has(request_id) || typeof tool_name !== 'string' || !input || typeof input !== 'object') throw Error('request')
        seen.add(request_id)
        progress('Claude Code 실행 승인 대기')
        const summary = 'Claude Code\n'+JSON.stringify({tool_name,input},null,2)
        void Promise.resolve(ctx.approveTool(summary)).catch(()=>false).then(ok=>{
          const allow = ok === true && !cmd.signal?.aborted
          if (!allow) denied = true
          send({type:'control_response',response:{subtype:'success',request_id,
            response:allow ? {behavior:'allow',updatedInput:input} : {behavior:'deny',message:'Not approved.'}}})
        })
        return
      }
      if (native && m.request?.subtype === 'can_use_tool') denied = true
      const response = m.request?.subtype === 'can_use_tool'
        ? {subtype:'success', request_id, response:{behavior:'deny',message:'Not permitted by this host.'}}
        : {subtype:'error', request_id, error:'Unsupported request.'}
      return send({type:'control_response',response})
    }
    if (m.type === 'control_response' && m.response?.request_id === 'init') {
      if (sent || m.response.subtype !== 'success') throw Error('initialize')
      sent = true
      send({type:'user',session_id:id,parent_tool_use_id:null,message:{role:'user',content:ctx.prompt}})
      return
    }
    if (m.parent_tool_use_id != null) return
    if (m.type === 'system' && m.subtype === 'init') {
      if (m.session_id !== id) throw Error('session')
      if (native && (!sent || m.permissionMode !== mode)) throw Error('mode')
      initialized = true
      model = m.model
      ctx.onSession?.(id)
      progress('Claude Code 작업 중')
    }
    if (!sent) {
      if (m.type === 'result') throw Error('initialize')
      return
    }
    if (m.type === 'stream_event' && m.event?.type === 'content_block_start') block(m.event.content_block?.type)
    if (m.type === 'assistant') {
      refusal = m.error
      const {input, output} = tokens(m.message?.usage)
      if (input !== undefined) {
        context = count(input + (output ?? 0))
        model = m.message.model ?? model
      }
      if (Array.isArray(m.message?.content)) for (const item of m.message.content) block(item?.type)
    }
    if (m.type !== 'result') return
    if (native && !initialized) throw Error('mode')
    if (native && m.permission_denials?.length) denied = true
    // The owner does something else about these (turnErrors in providers.mjs).
    if (m.subtype === 'error_max_budget_usd') return fail('budget')
    if (m.is_error && refusal) return fail(refusal)
    if (m.is_error || m.subtype !== 'success' || m.session_id !== id) throw Error('result')
    const text = m.structured_output != null ? JSON.stringify(m.structured_output) : m.result
    if (typeof text !== 'string' || !text.trim()) throw Error('result')
    finish({text, sessionId:id, ...turnUsage(m, model, context), ...(denied && {denied})})
  })
}
