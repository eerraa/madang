import {spawn} from 'node:child_process'
import {codexTurn as appServerTurn} from './codex-turn.mjs'
import {claudeTurn} from './claude-turn.mjs'
import {existsSync, mkdirSync, statSync} from 'node:fs'
import {homedir, tmpdir} from 'node:os'
import {isAbsolute, join, normalize, relative, resolve} from 'node:path'
import {codexArgs, codexExecMessages, codexResult, prepareCodexFiles} from '../device/models.mjs'
import {childEnv, findExecutable, runProcess} from '../device/process.mjs'
import {parseResult, executionError} from '../device/task.mjs'
import {jsonLines} from './provider-rpc.mjs'
import {agySession, piSession} from './provider-sessions.mjs'
import {InputError} from './platform.mjs'

const names = {codex:'Codex', claude:'Claude Code', agy:'Antigravity', pi:'Pi'}
const efforts = {
  codex:['none','minimal','low','medium','high','xhigh','max','ultra','persistent'],
  claude:['low','medium','high','xhigh','max'],
  agy:['none','low','medium','high','xhigh','max'],
  pi:['off','minimal','low','medium','high','xhigh','max'],
}
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,119}$/
const sessionId = /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/
export function providerEfforts(host) {
  return Object.hasOwn(efforts, host) ? [...efforts[host]] : []
}
const homeKeys = {codex:'CODEX_HOME', claude:'CLAUDE_CONFIG_DIR', pi:'PI_CODING_AGENT_DIR'}
export function defaultHomes() {
  const defaults = {codex:'.codex', claude:'.claude', agy:'.gemini/antigravity-cli', pi:'.pi/agent'}
  return Object.fromEntries(Object.entries(defaults).map(([host, path]) => {
    const value = homeKeys[host] && process.env[homeKeys[host]]
    return [host,value ? resolve(value) : join(homedir(),path)]
  }))
}
const validModel = v => typeof v === 'string' && modelId.test(v) && !Object.hasOwn(Object.prototype,v) && v !== 'prototype'
const fileExists = p => { try { return statSync(p).isFile() } catch { return false } }
const isDir = p => { try { return statSync(p).isDirectory() } catch { return false } }

// The PC stores these options. The Worker only sends model and effort.
// The PC may select integrations for direct runs. Permissions and the wire format are fixed.
function localArgs(host, args) {
  const rules = {
    codex:{'--color':/^never$/, '--disable':/^(?:plugins|hooks|apps|multi_agent|multi_agent_v2|skill_mcp_dependency_install)$/,
      '--config':/^mcp_servers\.[A-Za-z0-9_-]{1,128}\.enabled=(?:true|false)$/},
    claude:{'--max-budget-usd':/^(?:[1-9]\d{0,3}(?:\.\d{1,2})?|0\.(?:[1-9]\d?|0[1-9]))$/, '--strict-mcp-config':null,'--no-chrome':null},
    agy:{'--disable-telemetry':null},
    pi:{'--offline':null, '--provider':/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/},
  }[host]
  if (!Array.isArray(args) || args.length > 16 || !args.every(a => typeof a === 'string'))
    throw new InputError('실행 인자 목록이 올바르지 않습니다.')
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (!Object.hasOwn(rules, flag) || (rules[flag] && (++i >= args.length || !rules[flag].test(args[i]))))
      throw new InputError(names[host] + '에서 허용하는 실행 인자와 값을 확인하세요. ' + Object.keys(rules).join(', '))
  }
  return [...args]
}

export function validateProvider(p) {
  if (!p || typeof p.host !== 'string' || !Object.hasOwn(names, p.host)
    || typeof p.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(p.id)
    || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 100 || /[\p{Cc}\p{Cf}\\/]/u.test(p.name)
    || (p.enabled !== undefined && typeof p.enabled !== 'boolean')) throw new InputError('도구 이름과 ID를 확인하세요.')
  const {host, id, executable = '', home = '', models = [], model = '', effort = '', modelEfforts = {}, manualOnly = false} = p
  for (const path of [executable, home]) {
    if (typeof path !== 'string' || (path && (!isAbsolute(path) || /[\p{Cc}"]/u.test(path) || /^[/\\]{2}/.test(path)
      || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path)))))
      throw new InputError('실행 파일과 홈은 PC의 절대 경로로 지정하세요.')
  }
  if (executable && (process.platform === 'win32' ? !/^[a-z]:[\\/].*\.exe$/i.test(executable) : /\.(bat|ps1|cmd|sh)$/i.test(executable))
    && !(host === 'pi' && /\.(?:m?js|cjs)$/i.test(executable))) throw new InputError('실행 파일(.exe) 또는 Pi의 CLI JS 파일을 선택하세요.')
  if (!Array.isArray(models) || models.length > 64 || !models.every(validModel) || (model !== '' && !validModel(model)))
    throw new InputError('모델 ID와 목록을 확인하세요. 최대 64개까지 등록할 수 있습니다.')
  const allowed = efforts[host]
  if (effort !== '' && !allowed.includes(effort)) throw new InputError(names[host] + '에서 지원하는 추론 수준을 선택하세요.')
  if (typeof manualOnly !== 'boolean' || !modelEfforts || typeof modelEfforts !== 'object'
      || ![Object.prototype,null].includes(Object.getPrototypeOf(modelEfforts)) || Object.keys(modelEfforts).length > 64)
    throw new InputError('수동 모델 설정을 확인하세요.')
  const overrides = Object.fromEntries(Object.entries(modelEfforts).map(([id,levels]) => {
    if (!validModel(id) || !Array.isArray(levels) || levels.length > 10 || !levels.every(x => allowed.includes(x)))
      throw new InputError(names[host] + '의 모델별 추론 수준을 확인하세요.')
    return [id,allowed.filter(x => levels.includes(x))]
  }))
  if (new Set([model,...models,...Object.keys(overrides)].filter(Boolean)).size > 64)
    throw new InputError('기본 모델과 추론 수준을 직접 지정한 모델을 포함해 최대 64개까지 등록할 수 있습니다.')
  return {id, name:p.name.trim(), host, executable:executable && normalize(executable), home:home && normalize(home),
    args:localArgs(host, p.args ?? []), models:[...new Set(models)], model, effort, enabled:p.enabled ?? true,
    modelEfforts:overrides, manualOnly}
}

function locate(host) {
  const path = findExecutable(host)
  if (path) return path
  const candidates = [join(homedir(), '.local', 'bin', host + '.exe')]
  if (process.env.LOCALAPPDATA) {
    const local = process.env.LOCALAPPDATA
    if (host === 'codex') candidates.push(join(local, 'Programs/OpenAI/Codex/bin/codex.exe'))
    if (host === 'agy') candidates.push(join(local, 'agy/bin/agy.exe'))
  }
  const npm = join(process.env.APPDATA || join(homedir(),'AppData/Roaming'), 'npm/node_modules')
  if (process.platform === 'win32') {
    const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    const platform = 'win32-' + process.arch
    if (host === 'codex') {
      const main = join(npm,'@openai/codex')
      const binary = join('vendor',triple,'codex/codex.exe')
      candidates.push(join(main,'node_modules/@openai/codex-' + platform,binary), join(main,binary))
    }
    if (host === 'claude') candidates.push(join(npm,'@anthropic-ai/claude-code/node_modules/@anthropic-ai/claude-code-' + platform,'claude.exe'))
  }
  if (host === 'pi') {
    for (const org of ['@earendil-works','@mariozechner']) candidates.push(join(npm, org, 'pi-coding-agent/dist/cli.js'))
  }
  return candidates.find(fileExists) || ''
}

export function providerAvailable(provider) {
  try {
    const p = validateProvider(provider)
    return p.enabled && fileExists(p.executable || locate(p.host)) && (!p.home || isDir(p.home))
  } catch { return false }
}

export async function detectProviders() {
  return Object.entries(names).map(([host, name]) => {
    const executable = locate(host)
    return validateProvider({id:host, host, name, executable, enabled:!!executable})
  })
}

function command(p) {
  const exe = p.executable || locate(p.host)
  if (!fileExists(exe) || (p.home && !isDir(p.home))) throw new InputError('실행 파일 또는 홈 폴더를 찾을 수 없습니다.')
  const env = childEnv()
  // A provider launched on behalf of a remote console is not a local lead.
  env.MADANG_REMOTE_WORKER = '1'
  const key = homeKeys[p.host]
  if (key && (p.home || process.env[key])) {
    // Windows environment variable names are case-insensitive.
    for (const k of Object.keys(env)) if (k.toUpperCase() === key) delete env[k]
    env[key] = p.home || defaultHomes()[p.host]
  }
  const homeArgs = []
  if (p.host === 'agy' && p.home) {
    // ACP rejects absolute app-data paths. Both of these switches are
    // relative to the child user's home, including during interactive login.
    if (relative(defaultHomes().agy,p.home) === '') {
      homeArgs.push('--gemini-dir','.gemini','--app-data-dir','antigravity-cli')
    } else {
      for (const k of Object.keys(env)) if (['HOME','USERPROFILE'].includes(k.toUpperCase())) delete env[k]
      env.HOME = env.USERPROFILE = p.home
      homeArgs.push('--gemini-dir','.','--app-data-dir','.')
    }
  }
  const js = p.host === 'pi' && /\.[cm]?js$/i.test(exe)
  return {file:js ? process.execPath : exe, args:js ? [exe] : [], homeArgs, env, cwd:tmpdir(), timeoutMs:18000}
}

export async function loginProvider(provider) {
  const p = validateProvider(provider)
  const cmd = command(p)
  const providerIndex = p.args.indexOf('--provider')
  const piProvider = providerIndex >= 0 ? p.args[providerIndex+1] : p.model.split('/')[0]
  if (p.host === 'pi' && (providerIndex < 0 && !p.model.includes('/') || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(piProvider)))
    throw new InputError('Pi 로그인에는 제공자/모델 형식의 모델 ID 또는 --provider 인자가 필요합니다.')
  const args = {codex:['login'], claude:['auth','login'], pi:['auth','login',piProvider],
    agy:p.home ? ['acp','--login',...cmd.homeArgs] : ['login']}[p.host]
  await new Promise((resolve, reject) => {
    const proc = spawn(cmd.file, [...cmd.args,...args], {cwd:cmd.cwd, env:cmd.env, shell:false, windowsHide:true, stdio:'ignore'})
    proc.once('error', () => reject(new InputError('로그인 프로그램을 시작할 수 없습니다.')))
    // It stays while the browser is open. One that fails has ended by then, and there is no window to wait for.
    const waits = setTimeout(resolve, 3000)
    proc.once('exit', code => {
      clearTimeout(waits)
      if (code) reject(new InputError('로그인 프로그램이 오류로 바로 끝났습니다. 터미널에서 이 도구에 직접 로그인해 까닭을 확인하세요.'))
      else resolve()
    })
    proc.unref()
  })
  return {ok:true, message:'로그인을 시작했습니다. 브라우저에서 완료한 뒤 모델을 다시 불러오세요.'}
}

const disabled = ['--disable','plugins','--disable','hooks','--disable','apps']
function addClaudeSettings(args, cmd, userProviders) {
  if (!userProviders) return
  const settings = join(cmd.env.CLAUDE_CONFIG_DIR || defaultHomes().claude,'settings.json')
  if (existsSync(settings)) args.push('--bare','--settings',settings)
}

// All discovery paths return only model ids and advertised level names. Never
// forward account, integration, credential or provider endpoint metadata.
async function queryModels(p, cmd, userProviders) {
  if (p.host === 'pi') return piSession(p, cmd)
  if (p.host === 'agy') {
    if (p.home) return agySession(p, cmd)
    const r = await runProcess({...cmd, args:['models']})
    if (r.code !== 0 || r.killed) throw Error('models')
    return agyModels(r.stdout)
  }
  if (p.host === 'codex') {
    const args = [...disabled,'app-server','--stdio']
    let configured
    return jsonLines({...cmd,args}, send => send({method:'initialize',params:{clientInfo:{name:'madang',version:'1.0.0'}},id:1}),
      (m,send,finish) => {
        if (m.id === 1) {
          send({method:'initialized'})
          if (userProviders) return send({method:'config/read',params:{includeLayers:false},id:3})
        } else if (m.id === 3) configured = m.result?.config?.model
        else if (m.id === 2) return finish(codexModels(m.result.data,configured))
        else return
        send({method:'model/list',params:{limit:100},id:2})
      })
  }
  const args = ['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--restricted',
    '--strict-mcp-config','--no-chrome','--disable-slash-commands','--tools','Read,Grep,Glob']
  addClaudeSettings(args,cmd,userProviders)
  return jsonLines({...cmd,args}, send => send({type:'control_request',request_id:'init',request:{subtype:'initialize'}}),
    (m,send,finish) => {
      if (m.type === 'control_response' && m.response.request_id === 'init')
        finish(claudeModels(m.response.response.models))
    })
}

export function codexModels(rows, configured) {
  const models = rows.map(x => ({model:x.model || x.id, levels:x.supportedReasoningEfforts?.map(y => y.reasoningEffort)}))
  const initial = rows.find(x => x.isDefault)
  return {models, defaultModel:validModel(configured) ? configured : initial?.model || initial?.id}
}

export function claudeModels(rows) {
  const models = rows.map(x => ({
    model:x.value, resolvedModel:x.resolvedModel,
    levels:x.supportsEffort === false ? [] : x.supportedEffortLevels,
  }))
  return {models,defaultModel:models.find(x => x.model === 'default')?.model}
}

export function agyModels(stdout) {
  const levelsByModel = new Map()
  for (const line of stdout.split(/\r?\n/)) {
    const [id, label] = line.split('\t')
    if (!label || !validModel(id)) continue
    const level = label.match(/\((none|low|medium|high|xhigh|max)\)$/i)?.[1].toLowerCase()
    const variant = level && id.endsWith('-' + level)
    const model = variant ? id.slice(0, -level.length - 1) : id
    if (!levelsByModel.has(model)) levelsByModel.set(model,[])
    if (variant) levelsByModel.get(model).push(level)
  }
  return {models:[...levelsByModel].map(([model,levels]) => ({model,levels}))}
}

export function mergeModels(p, catalog) {
  const allowed = providerEfforts(p.host)
  const found = catalog?.models.filter(x => validModel(x.model)) ?? []
  const initial = validModel(catalog?.defaultModel) ? catalog.defaultModel : ''
  const manual = new Set([p.model,...p.models,...Object.keys(p.modelEfforts)].filter(validModel))
  const ids = [...new Set([...manual,...found.map(x => x.model),initial].filter(validModel))]
  // Keep a known CLI default even when the discovered catalog is truncated.
  if (initial && ids.indexOf(initial) >= 64 && manual.size < 64) ids[63] = initial
  const models = ids.slice(0,64)
  const metadata = new Map()
  for (const {model,resolvedModel,levels} of found) {
    if (!Array.isArray(levels)) continue
    const ordered = allowed.filter(x => levels.includes(x))
    metadata.set(model,ordered)
    if (validModel(resolvedModel) && !metadata.has(resolvedModel)) metadata.set(resolvedModel,ordered)
  }
  for (const [id,levels] of Object.entries(p.modelEfforts)) metadata.set(id,levels)
  const modelEfforts = Object.fromEntries(models.filter(id => metadata.has(id)).map(id => [id,metadata.get(id)]))
  return {models, efforts:allowed, modelEfforts, discovered:found.length > 0,
    ...(models.includes(initial) && {defaultModel:initial})}
}

export async function listModels(provider, {signal,userProviders = true} = {}) {
  const p = validateProvider(provider)
  let catalog
  try {
    if (!p.manualOnly && !signal?.aborted) catalog = await queryModels(p, {...command(p),signal},userProviders)
  } catch { /* Preserve manual entries when offline or signed out. */ }
  return mergeModels(p,catalog)
}

async function codexTurn(p, cmd, ctx) {
  // The exec-only ignore-user-config option remains mandatory for isolated profiles.
  if (ctx.executionMode === 'agent' || ctx.executionMode === 'access' || ctx.config?.userProviders) return appServerTurn(p,cmd,ctx)
  if (ctx.forkFrom) throw Error('unsupported fork')
  const {schemaPath, outPath} = prepareCodexFiles(ctx)
  let thread = ctx.resume ? ctx.sessionId : null
  let last = ''
  const capture = codexExecMessages(ctx.onProgress)
  const args = codexArgs({cwd:cmd.cwd, model:p.model, schemaPath, outPath, resumeId:thread, executionMode:ctx.executionMode})
  // --color belongs to exec, including on an exec resume invocation.
  const isolatedArgs = p.args.filter((a,i) => a !== '--config' && p.args[i-1] !== '--config')
  args.splice(1, 0, ...isolatedArgs, ...(p.effort ? ['-c','model_reasoning_effort="' + p.effort + '"'] : []))
  if (cmd.signal?.aborted) return {interrupted:true}
  const r = await runProcess({...cmd,args,input:ctx.prompt,onLine:line => {
    let e
    try { e = JSON.parse(line) } catch { return }
    const id = e?.thread_id || e?.session_id
    if (typeof id === 'string' && sessionId.test(id) && id === (thread ??= id)) ctx.onSession?.(id)
    if (e?.type === 'item.started') ctx.onProgress?.('Codex 작업 중')
    last = capture(e) ?? last
  }})
  if (r.killed || (r.code !== 0 && !capture.over)) throw Error(r.killed || 'exit')
  return {text:codexResult(outPath,last), sessionId:thread}
}

const account = `Claude 계정의 결제나 상태 때문에 Claude Code가 일하지 못했습니다. Claude 계정에서 결제와 알림을 확인한 뒤 다시 맡기세요. 이미 수행한 작업은 남아 있을 수 있습니다.
Claude Code could not work because of the payment or the state of its Claude account. Check the payment and the notices of that account, then give the task again. Work already done may remain.`
// All but the first by the name that Claude Code gives the reason (SDKAssistantMessageError).
export const turnErrors = {
  budget: `Claude Code가 정해 둔 지출 한도(--max-budget-usd)에 닿아 멈췄습니다. PC의 마당 설정 ‘이 PC 에이전트’에서 한도를 올리거나 일을 더 작게 맡기세요. 이미 수행한 작업은 남아 있을 수 있습니다.
Claude Code stopped at its spending limit (--max-budget-usd). Raise it under “This PC agents” in Madang on the PC, or give a smaller task. Work already done may remain.`,
  authentication_failed: `Claude Code에 로그인되어 있지 않거나 로그인이 만료되었습니다. PC의 마당 설정 ‘이 PC 에이전트’에서 로그인한 뒤 다시 맡기세요.
Claude Code is not signed in, or its sign-in has expired. Sign in under “This PC agents” in Madang on the PC, then give the task again.`,
  rate_limit: `Claude Code의 사용 한도에 닿아 멈췄습니다. 한도가 풀린 뒤 다시 맡기거나 다른 에이전트에게 맡기세요. 이미 수행한 작업은 남아 있을 수 있습니다.
Claude Code stopped because it has reached its usage limit. Give the task again once the limit is lifted, or give it to another agent. Work already done may remain.`,
  billing_error: account,
  account_on_hold: account,
  model_not_found: `Claude Code가 고른 모델을 쓸 수 없습니다. 모델 이름이 틀렸거나 이 계정으로는 쓸 수 없는 모델입니다. 다른 모델을 골라 다시 맡기세요.
Claude Code cannot use the chosen model. Its name is wrong, or this account may not use it. Choose another model and give the task again.`,
  server_error: `Claude 서버가 요청을 처리하지 못했습니다. 설정 문제가 아니니 잠시 뒤 다시 맡기세요. 이미 수행한 작업은 남아 있을 수 있습니다.
Claude’s server could not handle the request. The settings are not the cause: give the task again in a while. Work already done may remain.`,
}

export async function runProvider(ctx) {
  if (ctx.signal?.aborted) return {interrupted:true}
  try {
    const p = validateProvider(ctx.profile)
    const denied = executionError(ctx.executionMode,p.host,ctx.config ?? {})
    if (denied) return {state:'BLOCKED',body:denied}
    if (!p.enabled || p.host !== ctx.host || !isAbsolute(ctx.profile.cwd) || !isDir(ctx.profile.cwd)
      || (ctx.resume && (typeof ctx.sessionId !== 'string' || !sessionId.test(ctx.sessionId)))) throw Error('profile')
    const cmd = {...command(p), cwd:ctx.profile.cwd, timeoutMs:ctx.timeoutMs ?? 3600000, signal:ctx.signal}
    mkdirSync(ctx.runDir, {recursive:true})
    const handler = {codex:codexTurn, claude:claudeTurn, agy:agySession, pi:piSession}[p.host]
    const turn = await handler(p, cmd, ctx)
    if (ctx.signal?.aborted || turn.interrupted) return {interrupted:true}
    if (turn.denied) return {state:'BLOCKED',body:'실행기 요청이 거부되었거나 이 환경에서 승인할 수 없습니다. 이미 수행한 작업은 남아 있을 수 있습니다.'}
    const result = parseResult(turn.text)
    if (!result) return {state:'BLOCKED', body:'에이전트가 올바른 형식의 결과를 반환하지 않았습니다.'}
    return {...result, sessionId:turn.sessionId, ...(turn.usage && {usage:turn.usage})}
  } catch (err) {
    if (ctx.signal?.aborted) return {interrupted:true}
    ctx.log?.('agent-failed',{host:ctx.host, reason:err.message})
    if (err.message === 'timeout') return {state:'BLOCKED',body:'실행 제한 시간을 초과했습니다.'}
    if (Object.hasOwn(turnErrors,err.message)) return {state:'BLOCKED',body:turnErrors[err.message]}
    if (ctx.executionMode) return {state:'BLOCKED',body:'도구가 선택한 실행 모드를 시작하거나 완료하지 못했습니다. 도구 버전, 로그인과 권한 설정을 확인하세요. 이미 수행한 작업은 남아 있을 수 있습니다.'}
    return {state:'BLOCKED',body:'에이전트 실행에 실패했습니다. PC에서 도구 설치, 로그인, 모델과 추론 수준을 확인하세요.'}
  }
}
