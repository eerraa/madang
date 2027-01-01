import {spawn} from 'node:child_process'
import {lstatSync, readFileSync, readdirSync, realpathSync} from 'node:fs'
import {join, relative, sep} from 'node:path'
import {directory, readRegular} from './work-copy.mjs'
import {digest, ensure, sha256} from './work-contract.mjs'

const guard = new URL('./ilson-managed-guard.mjs', import.meta.url).href
// Ilson's own entry point for the programs below: verifier, redrain and pi. Ilson keeps their
// code, input, output lines and exit codes. This side starts them under the pin and reads the result.
const hostChild = 'src/host-child.ts'
let warned = false
const binaryHash = path => sha256(readRegular(path, 256 * 1024 * 1024))

// Snapshot the executable, launcher, entry point, source tree and dependency
// inventory on explicit owner enrollment. Dependency content is checked by
// the load hook on each use, avoiding a full node_modules walk per command.
export function inspectInstallation(root, executable = process.execPath, dependencies = true) {
  directory(root)
  const node = realpathSync.native(executable)
  ensure(relative(node,executable) === '')
  const files = Object.create(null)
  function walk(path) {
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const child of readdirSync(path)) walk(join(path, child))
    } else {
      const name = relative(root, path).split(sep).join('/')
      files[name] = binaryHash(path)
    }
  }
  ensure(JSON.parse(readRegular(join(root,'package.json'), 262144)).name === 'ilson')
  for (const name of ['src','bin','package.json']) walk(join(root,name))
  ensure(files['src/cli.ts'] && files['bin/launcher.exe'])
  // An Ilson from before the shared entry point. Refuse every command, not only the ones that need the
  // file, so no task is bound that could not run. Nothing is lost: work waits until Ilson is updated.
  if (!files[hostChild]) {
    if (!warned) console.error('This Ilson installation is too old for this Madang: ' + hostChild +
      ' is missing. Install the current Ilson, then enroll again.')
    warned = true
    throw Error('ilson_update_required')
  }
  const core = digest(files)
  if (dependencies) walk(join(root,'node_modules'))
  return {root, node, nodeHash:binaryHash(node), core, files}
}

const commands = new Map([
  ['bind','managed-bind'], ['resume','managed-resume'], ['unbind','managed-unbind'],
  ['decision','managed-decision'], ['ack','host-events ack'], ['prepare','verify-prepare'],
  ['finalize','verify-finalize'], ['init','host-verifier init'], ['inspect','host-verifier inspect'],
  ['lock','acceptance-lock'], ['cancel','acceptance-cancel'],
])

function command(action, input) {
  if (action === 'registration') return [['host-registration'], null]
  if (action === 'state') return [['host-state','--run',input.runId], null]
  if (action === 'events') return [['host-events','--run',input.runId,'--attempt',input.attemptId,
    '--after-seq',String(input.afterSeq),'--limit','32'], null]
  ensure(commands.has(action))
  return [commands.get(action).split(' '), input]
}

export class LocalFailure extends Error {
  constructor(code, details) {
    super('Local management command failed')
    this.code = typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'unavailable'
    if (details?.settlement === 'incomplete' && typeof details.queryId === 'string') {
      this.settlement = 'incomplete'
      this.queryId = details.queryId
    }
  }
}

function ownerEnv(file, expected) {
  const env = {DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false', DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',
    MADANG_PINS:file, MADANG_PINS_DIGEST:expected}
  for (const k of ['SystemRoot','SystemDrive','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH','LOCALAPPDATA','TEMP','TMP','ILSON_HOME','DOTNET_CLI_HOME'])
    if (process.env[k]) env[k] = process.env[k]
  return env
}

export function localRunner(file, expected, signal, timeout = 8000) {
  const bytes = readFileSync(file)
  ensure(sha256(bytes) === expected)
  const {root,node,nodeHash,core} = JSON.parse(bytes)
  function verify() {
    const now = inspectInstallation(root, node, false)
    ensure(now.core === core && now.nodeHash === nodeHash && sha256(readFileSync(file)) === expected, 'installation_changed')
  }
  async function call(action, input) {
    signal?.throwIfAborted()
    verify()
    const verifier = action === 'exec' || action === 'job'
    // The verifier's owner-only pipe client is a module, not an HTTP endpoint. Redrain rechecks only a
    // permanently ended grant. Both keep the local connection and agent off the command line.
    const mode = verifier ? 'verifier' : action === 'redrain' ? 'redrain' : null
    const [args, data] = mode ? [[],
      verifier ? {...input, tool:action === 'exec' ? 'pc_exec' : 'pc_job'} : input] : command(action,input)
    const json = data === null ? '' : JSON.stringify(data)
    ensure(json.length <= 65536)
    const env = ownerEnv(file, expected)
    return new Promise((resolve,reject) => {
      const argv = mode ? [join(root,hostChild),mode] : ['--',join(root,'src','cli.ts'),...args,'--json']
      const child = spawn(node,['--no-warnings','--import',guard,...argv],
        {cwd:root, shell:false, windowsHide:true, env, signal, stdio:['pipe','pipe','pipe']})
      let size = 0, finished = false
      const chunks = [], errors = []
      function finish(error,value) {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (error) reject(new LocalFailure(error,value))
        else resolve(value)
      }
      function abort() {
        child.kill()
        finish('unavailable')
      }
      const timer = setTimeout(abort,timeout)
      child.on('error',abort)
      child.stdin.on('error',abort)
      for (const [stream, out] of [[child.stdout,chunks],[child.stderr,errors]]) {
        stream.on('error',abort)
        stream.on('data',chunk => {
          if ((size += chunk.length) > 1048576) return abort()
          out.push(chunk)
        })
      }
      child.once('close',code => {
        try {
          const reply = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(code && errors.length ? errors : chunks)))
          if (code !== 0 || reply?.ok !== true) return finish(reply?.code || 'unavailable',reply)
          finish(null,reply)
        } catch { finish('unavailable') }
      })
      child.stdin.end(json)
    })
  }
  function pi(input, options) {
    verify()
    const lifetime = AbortSignal.any([options.signal,...(signal ? [signal] : []),
      AbortSignal.timeout(Math.max(1,input.deadline-Date.now()))])
    lifetime.throwIfAborted()
    return new Promise((resolve,reject) => {
      const child = spawn(node,['--no-warnings','--import',guard,join(root,hostChild),'pi'],
        {cwd:root,windowsHide:true,env:ownerEnv(file,expected),stdio:['pipe','pipe','pipe']})
      let pending = '', final, kill, failed = false
      const abort = () => {
        if (failed) return
        failed = true
        child.stdin.end()
        kill = setTimeout(() => child.kill(),8000)
      }
      lifetime.addEventListener('abort',abort,{once:true})
      child.on('error',abort)
      child.stdin.on('error',abort)
      child.stderr.resume()
      child.stdout.setEncoding('utf8')
      child.stdout.on('data',chunk => {
        if (failed) return
        try {
          pending += chunk
          ensure(pending.length <= 262144)
          let i
          while ((i = pending.indexOf('\n')) !== -1) {
            ensure(!final)
            const packet = JSON.parse(pending.slice(0,i))
            pending = pending.slice(i+1)
            if (typeof packet.note === 'string' && packet.note.length <= 500) options.report(packet.note)
            else { ensure(packet.ok === true); final = packet }
          }
        } catch { abort() }
      })
      child.once('close', code => {
        clearTimeout(kill)
        lifetime.removeEventListener('abort',abort)
        if (code !== 0 || failed || !final || pending || lifetime.aborted) reject(new LocalFailure('execution_uncertain'))
        else resolve(final)
      })
      child.stdin.write(JSON.stringify(input)+'\n')
    })
  }
  return Object.assign(call,{verify,pi})
}
