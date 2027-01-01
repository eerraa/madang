// Processes of the model CLIs: found without a shell, started hidden with a reduced environment, ended with their children.
import {spawn} from 'node:child_process'
import {statSync} from 'node:fs'
import {delimiter, isAbsolute, join} from 'node:path'

const ENV_KEEP = ['systemroot', 'systemdrive', 'windir', 'path', 'pathext', 'userprofile', 'homedrive', 'homepath', 'home',
  'appdata', 'localappdata', 'programdata', 'programfiles', 'programfiles(x86)', 'programw6432', 'commonprogramfiles',
  'commonprogramfiles(x86)', 'temp', 'tmp', 'username', 'userdomain', 'computername', 'os', 'processor_architecture',
  'number_of_processors', 'lang', 'lc_all', 'tz', 'codex_home', 'claude_config_dir', 'https_proxy', 'http_proxy',
  'no_proxy', 'ssl_cert_file', 'node_extra_ca_certs', 'xdg_config_home', 'xdg_data_home', 'xdg_state_home']

export function childEnv(source = process.env) {
  const env = {}
  for (const k of Object.keys(source)) if (ENV_KEEP.includes(k.toLowerCase())) env[k] = source[k]
  env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
  return env
}

export function findExecutable(name, env = process.env) {
  const file = process.platform === 'win32' ? name + '.exe' : name
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path')
  for (const dir of String(pathKey ? env[pathKey] : '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue
    const p = join(dir, file)
    try { if (statSync(p).isFile()) return p } catch {}
  }
  return null
}

// 'exit' means our CLI is gone; 'close' also waits for any inherited writer.
// Leave a short drain window for buffered output (including the final frame),
// then close only our pipe ends, never an unrelated helper or a recycled PID.
export function boundPipeDrain(child) {
  child.once('exit', () => {
    const pipes = [child.stdout, child.stderr].filter(stream => stream && !stream.destroyed)
    if (!pipes.length) return
    const timer = setTimeout(() => { for (const stream of pipes) stream.destroy() }, 800)
    timer.unref()
    child.once('close', () => clearTimeout(timer))
  })
}

function killTree(child) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore', shell: false}).on('error', () => child.kill())
  } else child.kill('SIGKILL')
}

export function runProcess({file, args, cwd, env, input, timeoutMs, signal, onLine, maxOutput = 8 << 20}) {
  return new Promise(resolve => {
    let child
    try {
      child = spawn(file, args, {cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']})
    } catch (error) { return resolve({code: null, error, stdout: '', stderr: '', killed: null}) }
    let stdout = '', stderr = '', partial = '', killed = null, done = false
    boundPipeDrain(child)
    const kill = reason => {
      if (!killed && child.exitCode === null && child.signalCode === null) { killed = reason; killTree(child) }
    }
    const timer = setTimeout(() => kill('timeout'), timeoutMs)
    const onAbort = () => kill('aborted')
    signal?.addEventListener('abort', onAbort, {once: true})
    const finish = r => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (partial && onLine) onLine(partial)
      resolve({...r, stdout, stderr, killed})
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', d => {
      if (stdout.length < maxOutput) stdout += d.slice(0, maxOutput - stdout.length)
      if (!onLine) return
      partial += d
      let i
      while ((i = partial.indexOf('\n')) >= 0) { onLine(partial.slice(0, i)); partial = partial.slice(i + 1) }
      if (partial.length > maxOutput) partial = ''
    })
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-8192) })
    child.stdin.on('error', () => {})
    child.on('error', error => finish({code: null, error}))
    child.on('close', (code, sig) => finish({code, signal: sig}))
    if (signal?.aborted) onAbort()
    child.stdin.end(input ?? '')
  })
}
