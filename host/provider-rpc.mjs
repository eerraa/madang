import {spawn} from 'node:child_process'
import {join} from 'node:path'
import {boundPipeDrain} from '../device/process.mjs'

// Native clients speak three different JSONL protocols. Keep local process
// diagnostics, configuration and arbitrary tool events off the wire to Madang.
export function jsonLines({file, args, cwd, env, timeoutMs, signal, onCancel}, start, receive) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('aborted'))
    const child = spawn(file, args, {env, cwd, shell:false, windowsHide:true, stdio:['pipe','pipe','ignore']})
    boundPipeDrain(child)
    let partial = '', done = false, closed = false
    const abort = () => cancel('aborted')
    const timer = setTimeout(() => cancel('timeout'), timeoutMs)
    function cancel(reason) {
      if (done) return
      try { onCancel?.(send) } catch { /* Fall through to process cleanup. */ }
      fail(reason)
    }
    function stop() {
      if (done) return false
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      child.stdin.end()
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        // End stdin first so the provider has a chance to flush session state.
        const grace = setTimeout(() => {
          if (child.exitCode !== null || child.signalCode !== null) return
          if (process.platform !== 'win32') return child.kill('SIGKILL')
          const kill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
          spawn(kill, ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true, shell:false, stdio:'ignore'})
            .on('error', () => child.kill())
        }, signal?.aborted && !onCancel ? 0 : 800)
        child.once('close', () => clearTimeout(grace))
      }
      return true
    }
    // The caller can remove a temporary workspace or resume a session as soon
    // as we return. Do not release it while the previous process is still live.
    function settle(callback) {
      if (!stop()) return
      if (closed || !child.pid) callback()
      else child.once('close',callback)
    }
    function fail(reason) { settle(() => reject(Error(reason))) }
    function finish(value) { settle(() => resolve(value)) }
    function send(value) { if (!done) child.stdin.write(JSON.stringify(value) + '\n') }
    // A program may print notices, or a bare value such as null, between its messages. Only an object is a message.
    function take(line) {
      let event
      try { event = JSON.parse(line) } catch { return }
      if (event === null || typeof event !== 'object') return
      try { receive(event, send, finish, fail) } catch { fail('protocol') }
    }
    child.on('error', () => fail('launch'))
    // The last message can come without the end of its line.
    child.on('close', () => { closed = true; if (!done) take(partial); fail('closed') })
    child.stdin.on('error', () => fail('stdin'))
    child.stdout.on('error', () => fail('stdout'))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      if (done) return
      partial += chunk
      if (partial.length > 8 << 20) return fail('line')
      let i
      while (!done && (i = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, i)
        partial = partial.slice(i + 1)
        take(line)
      }
    })
    signal?.addEventListener('abort', abort, {once:true})
    try { start(send) } catch { fail('protocol') }
  })
}
