import {mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {RESULT_SCHEMA} from '../device/task.mjs'
import {jsonLines} from './provider-rpc.mjs'

function saveSession(ctx, id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{7,99}$/.test(id)
      || (ctx.resume && id !== ctx.sessionId)) throw Error('session')
  ctx.onSession?.(id)
  return id
}

function prompt(ctx) {
  return ctx.prompt + '\nReturn only one JSON object matching this schema:\n' + JSON.stringify(ctx.schema ?? RESULT_SCHEMA)
}

// Public interim text: plain text blocks of an assistant message that stops to
// call a tool. Thinking, tool calls, tool results and the final message are not.
function interimText(message) {
  if (message?.role !== 'assistant' || message.stopReason !== 'toolUse' || !Array.isArray(message.content)
      || !message.content.some(c => c?.type === 'toolCall')) return ''
  return message.content.filter(c => c?.type === 'text' && typeof c.text === 'string')
    .map(c => c.text.trim()).filter(Boolean).join('\n\n')
}

// Match Pi's supported-thinking-level calculation. A null mapping disables
// the level, and xhigh/max are opt-in. Older clients may supply no metadata.
function piLevels(model) {
  if (Array.isArray(model.supportedThinkingLevels)) return model.supportedThinkingLevels
  if (model.reasoning === false) return ['off']
  if (!model.reasoning && !model.thinkingLevelMap) return undefined
  return ['off','minimal','low','medium','high','xhigh','max'].filter(level => {
    const mapped = model.thinkingLevelMap?.[level]
    return mapped !== null && (!['xhigh','max'].includes(level) || mapped !== undefined)
  })
}
const piModel = x => typeof x?.provider === 'string' && x.provider && typeof x.id === 'string' && x.id
  ? x.provider + '/' + x.id : undefined

export function piSession(p, cmd, ctx) {
  const agent = ctx?.executionMode === 'agent'
  const native = agent || ctx?.executionMode === 'access'
  const args = [...cmd.args,'--no-approve',
    ...(native ? p.args : ['--no-mcp','--no-extensions','--offline','--no-skills','--no-prompt-templates',
      '--tools','read,grep,find,ls',...p.args.filter(a => a !== '--offline')]),
    ...(agent ? ['--extension',join(import.meta.dirname,'pi-approval.mjs')] : []),
    '--mode','rpc']
  if (!ctx) args.push('--no-session')
  else {
    if (ctx.resume) args.push('--session',ctx.sessionId)
    if (p.model) args.push('--model',p.model)
    if (p.effort) args.push('--thinking',p.effort)
  }
  let sessionId, finished = false, models, started = false, denied = false, lastReport
  const requests = new Set()
  const start = send => {
    if (started || !sessionId) throw Error('session')
    started = true
    send({id:'2',type:'prompt',message:prompt(ctx)})
  }
  return jsonLines({...cmd,args}, send => send({id:'1', type:ctx ? 'get_state' : 'get_available_models'}),
    (m, send, finish) => {
      if (m.type === 'response') {
        if (!ctx && m.id === 'state' && models) {
          return finish({models,defaultModel:piModel(m.data?.model)})
        }
        if (!m.success) throw Error('pi')
        if (m.id === '1') {
          if (!ctx) {
            models = m.data.models.map(x => ({model:piModel(x),levels:piLevels(x)}))
            return send({id:'state',type:'get_state'})
          }
          const model = m.data.model
          if (!model || (p.model && p.model !== model.id && p.model !== model.provider + '/' + model.id)
              || (p.effort && p.effort !== m.data.thinkingLevel)) throw Error('model')
          sessionId = saveSession(ctx, m.data.sessionId)
          if (agent) send({id:'gate',type:'get_commands'})
          else start(send)
        } else if (m.id === 'gate' && agent) {
          if (!m.data?.commands?.some(c => c.source === 'extension' && c.name === 'madang-approval-v1')) throw Error('extension')
          start(send)
        } else if (m.id === '2' && m.data.disposition !== 'started') throw Error('prompt')
        else if (m.id === '3' && finished) finish({text:m.data.text,sessionId,...(denied && {denied})})
      } else if (m.type === 'extension_ui_request' && ['select','input','confirm','editor'].includes(m.method)) {
        if (typeof m.id !== 'string' || !m.id || requests.has(m.id)) throw Error('request')
        requests.add(m.id)
        const reply = {type:'extension_ui_response',id:m.id}
        if (!agent || !started || finished || m.method !== 'confirm' || m.title !== 'Madang Pi' ||
            typeof m.message !== 'string' || !m.message.trim() || !ctx.approveTool) {
          denied = true
          return send({...reply,cancelled:true})
        }
        ctx.onProgress?.('Pi 실행 승인 대기')
        void Promise.resolve(ctx.approveTool('Pi\n'+m.message)).catch(()=>false).then(ok=>{
          const confirmed = ok === true && !cmd.signal?.aborted && !finished
          if (!confirmed) denied = true
          send({...reply,confirmed})
        })
      } else if (m.type === 'agent_end' && started && !finished) {
        const last = m.messages?.findLast(x => x.role === 'assistant')
        if (!last || last.stopReason !== 'stop') throw Error('incomplete')
        finished = true
        send({id:'3',type:'get_last_assistant_text'})
      } else if (m.type === 'message_end' && started && !finished) {
        const text = interimText(m.message)
        if (text && text !== lastReport) {
          lastReport = text
          ctx.onProgress?.(text,{kind:'report'})
        }
      } else if (m.type === 'tool_execution_start') ctx?.onProgress?.(native ? 'Pi 작업 중' : 'Pi 파일 확인 중')
    })
}

// ACP plan mode can still create plan files. Give it a bounded, disposable
// source copy and refuse every client-side filesystem, terminal or permission
// request. Exclude symlinks, generated output, hidden files and local config.
async function copySources(from, to, signal) {
  let count = 0, bytes = 0, inspected = 0
  const source = /\.(?:txt|md|rst|html?|css|scss|[mc]?[jt]sx?|vue|svelte|cs|cpp|c|hpp|h|java|kt|swift|go|rs|rb|php|py|sql|sh|ps1|dart|lua|zig)$/i
  const skip = /^(?:\.|node_modules$|vendor$|bin$|obj$|dist$|build$|target$|__pycache__$)|(?:secret|credential|password|private[_-]?key|token|\.config\.)/i
  async function visit(dir, out, depth) {
    if (depth > 12 || !relative(to,dir)) return
    for (const item of await readdir(dir,{withFileTypes:true})) {
      signal?.throwIfAborted()
      if (++inspected > 20000 || count >= 2000 || bytes >= 16 << 20) return
      if (skip.test(item.name) || item.isSymbolicLink()) continue
      const path = join(dir,item.name)
      if (item.isDirectory()) {
        if (!relative(path, await realpath(path))) await visit(path,join(out,item.name),depth+1)
      } else if (item.isFile() && source.test(item.name)) {
        const info = await stat(path)
        if (info.nlink !== 1 || info.size > 256 << 10 || relative(path, await realpath(path))) continue
        const text = await readFile(path)
        if (text.includes(0)) continue
        await mkdir(out,{recursive:true})
        await writeFile(join(out,item.name),text,{flag:'wx'})
        bytes += text.length
        count++
      }
    }
  }
  await visit(from, to, 0)
}

export async function agySession(p, cmd, ctx) {
  const agent = ctx?.executionMode === 'agent'
  const native = agent || ctx?.executionMode === 'access'
  const args = [...cmd.args,'acp','--stdio',ctx?.executionMode === 'access' ? '--dangerously-skip-permissions' : '--sandbox',
    ...(native ? [] : ['--include-default-customizations=false']),...p.args]
  if (p.home) args.push(...cmd.homeArgs)
  const temporary = native ? null : await mkdtemp(join(tmpdir(), 'madang-source-'))
  const cwd = temporary ?? cmd.cwd
  try {
    if (ctx && temporary) await copySources(cmd.cwd, temporary, cmd.signal)
    let sessionId, text = '', said = '', pending, nextId = 0, collecting = false
    let denied = false
    const requests = new Set()
    let defaultModel, remaining, requestedModel
    const models = []
    const changes = [['mode',native ? 'auto' : 'plan'],['model',p.model],['thought_level',p.effort]].filter(([,value]) => value)
    function request(send, method, params) {
      pending = method
      send({jsonrpc:'2.0',id:++nextId,method,params})
    }
    const init = {protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},
      clientInfo:{name:'madang',version:'1'}}
    return await jsonLines({...cmd,args,cwd}, send => request(send,'initialize',init), (m,send,finish) => {
      if (m.method) {
        if (m.id !== undefined) {
          if (m.method === 'session/request_permission' && native) {
            const q = m.params
            const call = q?.toolCall
            const options = Array.isArray(q?.options) ? q.options.filter(o=>o.kind === 'allow_once') : []
            const optionId = options.length === 1 ? options[0].optionId : null
            const respond = ok => {
              const allowed = ok === true && !cmd.signal?.aborted && collecting
              if (!allowed) denied = true
              const outcome = allowed ? {outcome:'selected',optionId} : {outcome:'cancelled'}
              send({jsonrpc:'2.0',id:m.id,result:{outcome}})
            }
            if (!agent || !collecting || !ctx.approveTool || q?.sessionId !== sessionId ||
                typeof optionId !== 'string' || !optionId || !call?.toolCallId || requests.has(m.id) ||
                (!call.rawInput && !call.content?.length && !call.title)) return respond(false)
            requests.add(m.id)
            ctx.onProgress?.('Antigravity 실행 승인 대기')
            const details = JSON.stringify({title:call.title,kind:call.kind,input:call.rawInput,content:call.content,locations:call.locations},null,2)
            void Promise.resolve(ctx.approveTool('Antigravity\n'+details)).catch(()=>false).then(respond)
            return
          }
          const reply = m.method === 'session/request_permission' ? {result:{outcome:{outcome:'cancelled'}}}
            : {error:{code:-32601,message:'Unsupported method'}}
          send({jsonrpc:'2.0',id:m.id,...reply})
        } else if (collecting && m.method === 'session/update' && m.params.sessionId === sessionId) {
          const event = m.params.update
          if (event.sessionUpdate === 'agent_message_chunk' && event.content?.type === 'text') {
            text += event.content.text
            if (text.length > 1 << 20) throw Error('length')
          } else if (event.sessionUpdate === 'tool_call') {
            // What it says before it uses a tool is no part of its result.
            if (text.trim()) said = text
            text = ''
            ctx.onProgress?.(native ? 'Antigravity 작업 중' : 'Antigravity 파일 확인 중')
          }
        }
        return
      }
      if (m.id !== nextId) return
      if (m.error || !m.result) {
        if (!ctx && remaining) return nextModel(send,finish)
        throw Error('acp')
      }
      if (pending === 'initialize') {
        const options = {cwd,mcpServers:[]}
        if (ctx?.resume) options.sessionId = ctx.sessionId
        return request(send,ctx?.resume ? 'session/load' : 'session/new',options)
      }
      if (pending === 'session/prompt') {
        if (m.result.stopReason !== 'end_turn') throw Error('incomplete')
        collecting = false
        return finish({text:text.trim() ? text : said,sessionId,...(denied && {denied})})
      }
      const config = m.result.configOptions
      if (!ctx) {
        const selected = config.find(x => x.id === 'model')
        if (!remaining) {
          sessionId = m.result.sessionId
          defaultModel = selected.currentValue
          remaining = [...new Set(selected.options.map(x => x.value).filter(id => typeof id === 'string' && id !== defaultModel))].slice(0,63)
        }
        if (!requestedModel || requestedModel === selected.currentValue) {
          const thought = config.find(x => x.id === 'thought_level')
          models.push({model:selected.currentValue,levels:thought?.options.map(x => x.value) ?? []})
        }
        return nextModel(send,finish)
      }
      if (!sessionId) sessionId = saveSession(ctx,m.result.sessionId ?? ctx.sessionId)
      if (pending === 'session/set_config_option') {
        const [id,value] = changes.shift()
        if (!config.some(x => x.id === id && x.currentValue === value)) throw Error('config')
      }
      if (changes.length) {
        const [configId,value] = changes[0]
        return request(send,'session/set_config_option',{sessionId,configId,value})
      }
      collecting = true
      request(send,'session/prompt',{sessionId,prompt:[{type:'text',text:prompt(ctx)}]})
    })

    // Probe only this ephemeral ACP session. Never submit a prompt for discovery.
    function nextModel(send, finish) {
      if (!remaining.length) return finish({models,defaultModel})
      requestedModel = remaining.shift()
      request(send,'session/set_config_option',{sessionId,configId:'model',value:requestedModel})
    }
  } finally {
    if (temporary) await rm(temporary,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}
