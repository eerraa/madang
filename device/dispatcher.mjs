// Claims tasks, runs each once in its turn, and delivers what became of it.
import {createHash, randomUUID} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {performOperation} from '../console-operations.mjs'
import {journalWrite, lock, openJournal} from './journal.mjs'
import {childEnv, findExecutable, runProcess} from './process.mjs'
import {DEVELOPMENT_SCHEMA, RESULT_SCHEMA, RESULT_STATES, buildPrompt, checkResult, checkTask, executionError, nativeMode, publicReport, truncateBody} from './task.mjs'

export const STATUS_INTERVAL_MS = 3000
export const REPORT_HOLD_MS = 20_000

const sleep = (ms, signal) => new Promise(resolve => {
  if (signal?.aborted) return resolve()
  const t = setTimeout(done, ms)
  function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve() }
  signal?.addEventListener('abort', done, {once: true})
})

// What a call to the server came to. Madang's server names what it refuses. An answer without that name comes from something in
// between, such as a proxy, a tunnel or the sign-in page of a network: the server has not seen the call.
export async function serverReply(res) {
  const {status} = res, json = await res.json().catch(() => null)
  if (res.ok && json) return {kind: 'ok', status, json}
  if (typeof json?.error !== 'string' || status >= 500 || status === 408 || status === 429) return {kind: 'retry', status}
  return {kind: status === 401 || status === 403 ? 'auth' : 'refused', status, json}
}

// Pin a session to the same local instance and workspace even if the owner
// later reuses its display label. Never persist CLI arguments or home paths.
function binding(profile, userProviders) {
  return createHash('sha256').update(JSON.stringify([
    profile.id, profile.host, profile.executable, profile.home, profile.args, profile.cwd, userProviders,
  ])).digest('hex')
}

export class Dispatcher {
  constructor({config, fetch = globalThis.fetch, runModel, log, now = Date.now,
    retryMs = 5000, requestTimeoutMs = 20_000, saved = () => {}}) {
    Object.assign(this, {config, fetchImpl: fetch, runModelFn: runModel, now, retryMs, requestTimeoutMs, saved})
    this.log = log ?? ((event, fields = {}) => process.stderr.write(JSON.stringify({t: new Date().toISOString(), event, ...fields}) + '\n'))
    this.queues = new Map()
    this.active = new Set()
    this.turns = new Map()
    this.chains = new Set()
    this.unsaved = new Map()
    this.reporting = null
    this.reportAgain = false
    this.reportAfterTarget = null
    this.stopping = false
    this.fatal = null
    this.stopController = new AbortController()
  }

  open() {
    mkdirSync(this.config.state, {recursive: true})
    this.unlock = lock(this.config.state)
    try {
      this.db = openJournal(this.config.state)
      this.recover()
    } catch (e) { this.close(); throw e }
  }

  close() {
    this.stopController.abort()
    try { this.db?.close() } finally { this.unlock?.() }
  }

  row(id) { return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id) }

  setState(id, state, extra = {}) {
    const sets = ['state=?', 'updated_at=?']
    const values = [state, this.now()]
    for (const [k, v] of Object.entries(extra)) { sets.push(`${k}=?`); values.push(v) }
    this.db.prepare(`UPDATE tasks SET ${sets.join(',')} WHERE id=?`).run(...values, id)
  }

  finalize(id, state, body) {
    this.setState(id, 'final', {result_state: state, result_body: truncateBody(body), body: ''})
    this.db.prepare('DELETE FROM operation_plans WHERE id=?').run(id)
    this.log('task-final', {id, state})
  }

  // A task and what its run came to are only in memory until they are noted here. A full disk, or a program that holds the file,
  // delays that and whatever waits behind it, but costs neither. After a stop there is no time left, and recover() tells it at the
  // next start. Meanwhile unsaved has the reason, and saved() is called when it is over.
  async save(id, write) {
    for (;;) {
      try {
        journalWrite(this.db, write)
        if (this.unsaved.delete(id)) this.saved()
        return
      } catch (e) {
        if (this.stopController.signal.aborted) throw e
        this.log('not-saved', {id, error: e.message})
        this.unsaved.set(id, e)
        await sleep(this.retryMs, this.stopController.signal)
      }
    }
  }

  recover() {
    // An interrupted start is tried again.
    this.db.exec("UPDATE tasks SET state='starting' WHERE state='started'")
    for (const {id} of this.db.prepare("SELECT id FROM tasks WHERE state='running'").all()) {
      this.finalize(id, 'uncertain', 'The device stopped while this task was running. Whether the model finished is unknown; the task will not run again on its own.')
      this.db.prepare("UPDATE sessions SET state='closed', updated_at=? WHERE task_id=? AND state='busy'").run(this.now(), id)
    }
    this.db.prepare("UPDATE sessions SET state='closed', updated_at=? WHERE state='busy'").run(this.now())
  }

  async post(path, payload, signal) {
    try {
      return await serverReply(await this.fetchImpl(new URL(path, this.config.origin), {
        method: 'POST', redirect: 'error', signal: signal ?? AbortSignal.timeout(this.requestTimeoutMs),
        headers: {authorization: `Bearer ${this.config.token}`, 'content-type': 'application/json', accept: 'application/json'},
        body: JSON.stringify(payload),
      }))
    } catch (e) { return {kind: 'retry', reason: e.name === 'TimeoutError' ? 'timeout' : 'network'} }
  }

  async event(id, state, body, signal, reportNo) {
    const payload = {job: this.config.job, id, state}
    if (reportNo) payload.reportNo = reportNo
    if (body !== undefined) payload.body = truncateBody(body)
    if (RESULT_STATES.includes(state)) {
      const usage = this.db.prepare('SELECT counts FROM host_usage WHERE id=?').get(id)
      if (usage) payload.usage = JSON.parse(usage.counts)
    }
    const r = await this.post('/device/v1/events', payload, signal)
    // A 2xx header alone does not acknowledge an event. A truncated response
    // leaves its outcome unknown; offer the same journaled event again.
    if (r.kind === 'ok' && r.json?.ok !== true)
      return r.json?.ok === false ? {kind: 'refused', status: r.status, json: r.json}
        : {kind: 'retry', status: r.status, reason: 'missing-receipt'}
    if (r.kind === 'auth') this.fail('auth')
    return r
  }

  async authorize(proposal, serialized, signal = this.stopController.signal) {
    const {job, id, digest} = proposal
    this.db.prepare('INSERT INTO operation_plans VALUES(?,?,?)').run(id, digest, serialized)
    // The exact local path remains part of the immutable digest. The web
    // console identifies the project by room and only needs relative paths.
    if (proposal.kind !== 'tool') proposal = {...proposal, summary: proposal.summary.replace(/^[^\n]*\n/, '')}
    let proposing = true
    let deadline = this.now() + 600_000
    const cancelled = {state: 'cancelled'}
    while (!signal.aborted && this.now() < deadline) {
      const r = proposing ? await this.post('/device/v1/propose', proposal)
        : await this.post('/device/v1/decision', {job, id, digest})
      if (r.kind === 'auth') this.fail('auth')
      if (r.kind === 'ok') {
        const data = r.json
        if (!data?.ok || !Number.isSafeInteger(data.expiresAt)) return cancelled
        if (['cancelled','expired','denied'].includes(data.state)) return {state: data.state}
        deadline = Math.min(deadline, data.expiresAt)
        if (data.state === 'approved') {
          if (!proposing) return {state: 'approved', expiresAt: deadline}
          proposing = false
          continue
        }
        if (data.state !== 'pending') return cancelled
        proposing = false
      } else if (r.kind !== 'retry') return cancelled
      await sleep(Math.min(this.retryMs, Math.max(0, deadline - this.now())), signal)
    }
    return signal.aborted ? cancelled : {state: 'expired'}
  }

  // Each provider request can approve only the original in-flight call.
  // Serialise requests per task and erase the local plan even on cancellation.
  toolApprover(row, signal) {
    let pending = Promise.resolve()
    return summary => {
      if (typeof summary !== 'string' || !summary.trim() || summary.length > 4000 ||
          /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(summary)) return Promise.resolve(false)
      const {job,id} = row
      pending = pending.then(async () => {
        if (signal.aborted || this.row(id)?.state !== 'running') return false
        const serialized = JSON.stringify({job,id,summary,nonce:randomUUID()})
        const digest = createHash('sha256').update(serialized).digest('hex')
        try {
          const result = await this.authorize({job,id,kind:'tool',summary,digest},serialized,signal)
          return result.state === 'approved' && !signal.aborted && result.expiresAt > this.now() &&
            this.row(id)?.state === 'running'
        } finally {
          this.db.prepare('DELETE FROM operation_plans WHERE id=? AND digest=?').run(id,digest)
        }
      }).catch(() => false)
      return pending
    }
  }

  // Serialize public reports. Bound the backlog and final flush so a disconnected
  // server cannot hold up the durable result. Generic activity is expendable.
  progressChannel(id, signal) {
    const queue = [], drain = new AbortController()
    const active = AbortSignal.any([signal, drain.signal])
    let sending = null, closed = false, lastSent = '', lastStatus = -Infinity, holdUntil = -Infinity
    let sequence = 0
    const send = async item => {
      const signal = AbortSignal.any([active, AbortSignal.timeout(Math.min(4000, this.requestTimeoutMs))])
      return this.event(id, 'progress', item.body, signal, item.reportNo)
    }
    const pump = async () => {
      try {
        await null
        while (queue.length && !active.aborted) {
          const item = queue.shift()
          if (closed && !item.report) continue
          if (item.body === lastSent) continue
          let r = await send(item)
          if (r.kind === 'retry' && item.report && !active.aborted) r = await send(item)
          if (r.kind === 'ok') lastSent = item.body
        }
      } catch { /* The durable result does not depend on it. */ } finally { sending = null }
    }
    const push = (text, options) => {
      if (closed || signal.aborted) return
      const report = options?.kind === 'report'
      const body = report ? publicReport(text) : typeof text === 'string' && text.trim() ? truncateBody(text, 300) : ''
      if (!body) return
      const now = performance.now()
      if (report) {
        holdUntil = now + REPORT_HOLD_MS
        if (queue.length && !queue.at(-1).report) queue.pop()
        if (queue.at(-1)?.body === body) return
      } else if (now < holdUntil || now - lastStatus < STATUS_INTERVAL_MS || queue.length) return
      lastStatus = now
      if (queue.length >= 16) queue.shift()
      queue.push({body, report, reportNo:report ? ++sequence : undefined})
      sending ??= pump()
    }
    const close = async () => {
      closed = true
      const timeout = setTimeout(() => drain.abort(), 5000)
      try { await sending } finally { clearTimeout(timeout) }
      queue.length = 0
    }
    return {push, close}
  }

  fail(reason) {
    if (this.fatal) return
    this.fatal = reason
    this.log('fatal', {reason})
    this.stopController.abort()
  }

  async claimOnce() {
    if (this.fatal || this.stopping) return
    const r = await this.post('/device/v1/claim', {job: this.config.job, labels: Object.keys(this.config.profiles)})
    if (this.stopping) return
    if (r.kind === 'auth') return this.fail('auth')
    if (r.kind !== 'ok') return this.log('claim-failed', {kind: r.kind, status: r.status, reason: r.reason})
    const tasks = r.json?.tasks
    if (!Array.isArray(tasks)) return this.log('claim-failed', {kind: 'bad-response'})
    for (const t of tasks.slice(0, 100)) if (!this.unsaved.has(t?.id)) this.save(t?.id, () => this.accept(t)).catch(() => {})
  }

  accept(t) {
    const check = checkTask(t, this.config)
    if (check.skip) return this.log('task-skipped', {reason: check.skip})
    if (this.row(t.id)) return
    const now = this.now()
    if (!check.error) {
      const p = this.config.profiles[t.target]
      const instance = binding(p, this.config.userProviders)
      const source = t.kind === 'ANSWER' ? t.instruction : t.forkOf
      const previous = source ? this.db.prepare('SELECT * FROM host_turns WHERE id=?').get(source) : null
      const priorMode = source && this.row(source)?.mode
      const bound = source && this.db.prepare('SELECT runId,grantRef FROM host_work WHERE id=?').get(source)
      if (source && previous?.binding !== instance) check.error = '원래 에이전트 또는 프로젝트가 변경되었습니다. 새 대화를 시작하세요.'
      else if (bound?.grantRef && (bound.runId !== t.runId || bound.grantRef !== t.grantRef))
        check.error = 'Managed work binding changed.'
      else if (source && (nativeMode(priorMode) || nativeMode(t.mode)) && priorMode !== t.mode)
        check.error = '실행 모드가 달라졌습니다. 새 대화를 시작하세요.'
      else {
        this.db.prepare('DELETE FROM host_work WHERE id=?').run(t.id)
        if (t.runId) this.db.prepare('INSERT INTO host_work VALUES(?,?,?,?,?)')
          .run(t.id,t.runId,t.attemptId,t.attemptNo,t.grantRef ?? '')
        if (t.forkOf) this.db.prepare('INSERT OR REPLACE INTO host_branches VALUES(?,?)').run(t.id,t.forkOf)
        this.db.prepare('INSERT OR REPLACE INTO host_turns VALUES(?,?,?,?,?)')
          .run(t.id, instance, previous?.model ?? t.model ?? p.model ?? '', previous?.effort ?? t.effort ?? p.effort ?? '', t.resume ? 1 : 0)
      }
    }
    const ins = this.db.prepare(`INSERT OR IGNORE INTO tasks(id, job, target, kind, instruction, body, expires_at, state, claimed_at, updated_at, mode)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    ins.run(t.id, t.job, String(t.target ?? '').slice(0, 64), String(t.kind ?? '').slice(0, 16), String(t.instruction ?? '').slice(0, 200),
      check.error ? '' : t.body, Number.isFinite(t.expiresAt) ? Math.trunc(t.expiresAt) : 0, 'claimed', now, now,
      !check.error && t.mode || 'read')
    this.log('task-claimed', {id: t.id, target: t.target, kind: t.kind})
    if (check.error) { this.finalize(t.id, 'BLOCKED', check.error); this.flushReports(); return }
    this.schedule(t.id)
  }

  schedule(id) {
    if (this.active.has(id) || this.stopping || this.fatal) return
    const row = this.row(id)
    if (!row) return
    this.active.add(id)
    const controller = new AbortController()
    this.turns.set(id, controller)
    const signal = AbortSignal.any([controller.signal, this.stopController.signal])
    const chain = (this.queues.get(row.target) ?? Promise.resolve())
      .then(() => this.process(id, signal))
      .catch(e => { this.log('task-error', {id, error: e.message}); return 'retry' })   // from what the journal says
      .then(outcome => {
        this.active.delete(id)
        this.turns.delete(id)
        this.chains.delete(chain)
        if (outcome === 'retry' && !this.stopping) setTimeout(() => this.schedule(id), this.retryMs).unref?.()
        this.flushReports()
      })
    this.chains.add(chain)
    this.queues.set(row.target, chain)
  }

  session(row) {
    return this.db.prepare('SELECT * FROM sessions WHERE job=? AND target=? AND instruction=?').get(row.job, row.target, row.instruction)
  }

  cancel(id) {
    this.turns.get(id)?.abort()
    this.db.prepare("UPDATE tasks SET state='cancelled',body='',updated_at=? WHERE id=? AND state IN ('claimed','starting','started')").run(this.now(), id)
  }

  // Returns 'retry' when the task must be tried again later; anything else ends this attempt.
  async process(id, signal = this.stopController.signal) {
    if (this.stopping) return 'stopped'
    let row = this.row(id)
    if (!row || !['claimed', 'starting', 'started'].includes(row.state)) return 'done'
    let profile = this.config.profiles[row.target]
    const turn = this.db.prepare('SELECT * FROM host_turns WHERE id=?').get(id)
    const work = this.db.prepare('SELECT runId,attemptId,attemptNo,grantRef FROM host_work WHERE id=?').get(id)
    if (!profile || turn?.binding !== binding(profile, this.config.userProviders)) {
      this.finalize(id, 'BLOCKED', 'The provider profile or workspace changed before this task started.')
      return 'done'
    }
    profile = {...profile, model: turn.model, effort: turn.effort}
    const denied = executionError(row.mode, profile.host, this.config)
    if (denied) {
      this.finalize(id, 'BLOCKED', denied)
      return 'done'
    }
    if (row.state !== 'started' && this.now() >= row.expires_at) {
      this.finalize(id, 'BLOCKED', 'The task expired before it started on this device.')
      return 'done'
    }
    const continues = row.kind === 'ANSWER'
    if (row.kind === 'NOTICE') {
      this.db.prepare("UPDATE sessions SET state='closed', updated_at=? WHERE job=? AND target=? AND instruction=? AND state='awaiting'")
        .run(this.now(), row.job, row.target, row.instruction)
      this.finalize(id, 'DONE', 'Notice recorded on this device. No model turn was run; a question still open for this instruction can no longer be answered here.')
      return 'done'
    }
    const existing = this.session(row)
    const branch = this.db.prepare('SELECT source FROM host_branches WHERE id=?').get(id)
    const parent = branch && this.session({...row, instruction:branch.source})
    if (branch && (row.kind !== 'INSTRUCTION' || !parent?.session_id || parent.state !== 'closed' ||
        this.row(parent.task_id)?.result_state !== 'DONE' || parent.host !== profile.host ||
        !(profile.host === 'claude' || (profile.host === 'codex' && this.config.userProviders)))) {
      this.finalize(id, 'BLOCKED', '원래 대화의 완료된 세션이 이 PC에 없어 분기할 수 없습니다.')
      return 'done'
    }
    const prior = turn.resume ? 'closed' : 'awaiting'
    const resumingBridge = work && existing?.session_id === work.runId && work.attemptNo > 1 &&
      this.db.prepare('SELECT 1 FROM host_work WHERE id=? AND runId=? AND grantRef=? AND attemptNo=?')
        .get(existing.task_id,work.runId,work.grantRef,work.attemptNo-1)
    if (continues && (!existing || existing.state !== prior || !existing.session_id ||
        (turn.resume && this.row(existing.task_id)?.result_state !== 'DONE' &&
          !(resumingBridge && this.row(existing.task_id)?.result_state === 'uncertain')))) {
      this.finalize(id, 'BLOCKED', 'No session on this device is waiting for an answer about this instruction.')
      return 'done'
    }
    if (row.kind === 'INSTRUCTION' && existing) {
      this.finalize(id, 'BLOCKED', 'This instruction already ran on this device; send a new instruction instead.')
      return 'done'
    }
    if (row.state !== 'started') {
      await this.save(id, () => this.setState(id, 'starting'))
      const r = await this.event(id, 'started')
      if (signal.aborted && !this.stopping) return 'done'
      if (r.kind === 'retry') { this.log('started-retry', {id, status: r.status, reason: r.reason}); return 'retry' }
      if (r.kind !== 'ok') {
        this.log('started-refused', {id, kind: r.kind, status: r.status})
        // An ordinary start is a one-shot grant. If the earlier receipt
        // was lost, the server may already be waiting for its result. A
        // rejected retry never authorizes execution; close the original turn
        // explicitly if the server still accepts its failure report.
        if (row.state === 'starting' && r.kind === 'refused' && r.status === 409) {
          this.finalize(id, 'BLOCKED', 'The server did not confirm the retried start. No agent was run on this PC; send a new task to try again.')
          return 'done'
        }
        // Leave an auth failure in 'starting' so a later run with a new token can try again.
        if (r.kind === 'refused') this.setState(id, 'refused', {body: ''})
        return 'done'
      }
      await this.save(id, () => this.setState(id, 'started'))
    }
    if (this.stopping) return 'stopped'
    row = this.row(id)
    row.resume = !!turn.resume
    const now = this.now()
    if (now >= row.expires_at) {
      this.finalize(id, 'BLOCKED', 'The task expired before it started on this device.')
      return 'done'
    }
    // The model, waits for approval and local operations all share the time of the task.
    if (row.expires_at - now <= 2147483647)
      signal = AbortSignal.any([signal, AbortSignal.timeout(row.expires_at - now)])
    const newSession = () => profile.host === 'claude' ? randomUUID() : null
    let sessionId
    if (continues) {
      sessionId = existing.session_id
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const c = this.db.prepare("UPDATE sessions SET state='busy', task_id=?, updated_at=? WHERE job=? AND target=? AND instruction=? AND state=?")
          .run(id, now, row.job, row.target, row.instruction, prior)
        if (c.changes !== 1) {
          this.db.exec('ROLLBACK')
          this.finalize(id, 'BLOCKED', 'No session on this device is waiting for an answer about this instruction.')
          return 'done'
        }
        this.setState(id, 'running')
        this.db.exec('COMMIT')
      } catch (e) { if (this.db.isTransaction) this.db.exec('ROLLBACK'); throw e }
    } else {
      sessionId = newSession()
      journalWrite(this.db, () => {
        this.db.prepare('INSERT INTO sessions(job, target, instruction, host, session_id, state, task_id, updated_at) VALUES(?,?,?,?,?,?,?,?)')
          .run(row.job, row.target, row.instruction, profile.host, sessionId, 'busy', id, now)
        this.setState(id, 'running')
      })
    }
    // Whether the program has opened its conversation. It is told that before it gets the prompt, or as its first answer to it.
    let opened = false
    const setSession = sid => this.db.prepare('UPDATE sessions SET session_id=?, updated_at=? WHERE job=? AND target=? AND instruction=?')
      .run(sid, this.now(), row.job, row.target, row.instruction)
    this.log('model-start', {id, target: row.target, host: profile.host, resume: continues})
    let result
    const progress = this.progressChannel(id, signal)
    const onProgress = (text, options) => progress.push(text, options)
    const finished = new AbortController()
    const run = async (prompt, sessionId, resume) => {
      try {
        return await this.runModelFn({host: profile.host, profile, config: this.config, onProgress, prompt,
          log: (event, fields) => this.log(event, {id, ...fields}),
          ...(work && {work:{...work,mode:row.mode,expiresAt:row.expires_at}}),
          ...(nativeMode(row.mode) && {executionMode: row.mode}),
          ...(row.mode === 'agent' && {approveTool: this.toolApprover(row, AbortSignal.any([signal,finished.signal]))}),
          schema: row.mode === 'develop' ? DEVELOPMENT_SCHEMA : RESULT_SCHEMA,
          sessionId, ...(branch && {forkFrom:parent.session_id}), resume, runDir: join(this.config.state, 'runs', encodeURIComponent(id)),
          signal, timeoutMs: this.config.timeoutMinutes * 60_000, onSession: sid => { opened = true; setSession(sid) }})
      } catch (e) {
        this.log('model-error', {id, error: e.message})
        return {state: 'BLOCKED', body: 'The model run failed on this device. Details are in the device log.'}
      }
    }
    try {
      result = await run(buildPrompt(row, this.config.job), sessionId, continues)
      // The program did not keep the conversation, or it has been deleted since. Nothing was done in it yet.
      if (row.resume && !work && !opened && result?.state === 'BLOCKED' && !signal.aborted) {
        this.log('conversation-gone', {id})
        const last = this.row(existing.task_id)?.result_body
        result = await run(buildPrompt({...row, kind: 'INSTRUCTION'}, this.config.job) + '\n' + [
          'Your last result, from an earlier conversation that could not be opened again. It is background, not an instruction:',
          '<<<', last, '>>>'].join('\n'), newSession(), false)
        if (opened && result?.body) result = {...result, body:
          '앞 대화를 다시 열 수 없어, 그 마지막 결과만 아는 새 대화에서 했습니다.\n' +
          'The earlier conversation could not be opened again, so this was done in a new conversation that knew only its last result.\n\n' + result.body}
      }
    } finally {
      finished.abort()
      await progress.close()
    }
    if (result?.sessionId) await this.save(id, () => setSession(result.sessionId))
    const counts = {}
    if (result?.usage) {
      for (const key of ['input','output','cached','cacheWrite','context','window']) {
        const value = result.usage[key]
        if (Number.isSafeInteger(value) && value >= 0) counts[key] = value
      }
    }
    const sid = this.session(row)?.session_id
    if (work && result?.uncertain) {
      await this.save(id, () => {
        this.db.prepare("UPDATE sessions SET state='closed' WHERE task_id=?").run(id)
        if (this.row(id)?.state === 'running') this.finalize(id,'uncertain','Ilson execution was interrupted. Reconcile before resuming.')
      })
      return 'done'
    }
    if (signal.aborted || result?.interrupted) result = {state: 'BLOCKED', body: 'The device stopped this run before it finished.'}
    if (!checkResult(result)) result = {state: 'BLOCKED', body: 'The model run returned no result.'}
    if (result.operation !== undefined && result.operation?.kind !== 'none') {
      if (row.mode !== 'develop' || result.state !== 'DONE' || signal.aborted) {
        result = {state: 'BLOCKED', body: 'No operation is permitted for this response.'}
      } else {
        const env = {...childEnv(), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never'}
        result = await performOperation({task: row, config: this.config, gitFile: findExecutable('git'),
          env, runProcess, signal, now: this.now,
          authorize: (proposal, serialized) => this.authorize(proposal, serialized, signal)}, result.operation)
      }
    }
    if (result.state === 'QUESTION' && !sid) result = {state: 'BLOCKED', body: 'The agent asked a question, but its session id is unknown, so an answer could not resume it:\n\n' + result.body}
    await this.save(id, () => {
      this.db.prepare('UPDATE sessions SET state=?, updated_at=? WHERE job=? AND target=? AND instruction=?')
        .run(result.state === 'QUESTION' ? 'awaiting' : 'closed', this.now(), row.job, row.target, row.instruction)
      if (Object.keys(counts).length) this.db.prepare('INSERT INTO host_usage VALUES(?,?)').run(id,JSON.stringify(counts))
      this.finalize(id, result.state, result.body)
    })
    return 'done'
  }

  async flushReports() {
    if (this.reporting) { this.reportAgain = true; return this.reporting }
    this.reporting = (async () => {
      await null
      const pass = async () => {
        for (;;) {
          if (this.fatal) return
          let rows = this.db.prepare("SELECT id, target, result_state, result_body FROM tasks WHERE state='final' ORDER BY updated_at").all()
          if (!rows.length) return
          // On an outage try only one failing POST per pass. Next pass give
          // untouched targets priority, without reordering one target's finals.
          if (this.reportAfterTarget != null) {
            const earlier = new Set()
            for (const row of rows) {
              earlier.add(row.target)
              if (row.target === this.reportAfterTarget) break
            }
            rows = rows.filter(row => !earlier.has(row.target)).concat(rows.filter(row => earlier.has(row.target)))
            this.reportAfterTarget = null
          }
          let progressed = false
          for (const r of rows) {
            const res = await this.event(r.id, r.result_state, r.result_body)
            if (res.kind === 'ok') { this.setState(r.id, 'reported'); progressed = true }
            else if (res.kind === 'refused') {
              this.log('result-refused', {id: r.id, status: res.status})
              // While the task still runs for the server, this agent gets nothing else. So it is told an end that it can take.
              if (r.result_state === 'DONE' || r.result_state === 'QUESTION')
                this.finalize(r.id, 'BLOCKED', `The server refused this result.\n(${r.result_state}: ${res.json.error ?? res.status})\n\n${r.result_body}`)
              else this.setState(r.id, 'dropped')
              progressed = true
            } else {
              if (res.kind === 'retry') this.reportAfterTarget = r.target
              this.log('result-retry', {id: r.id, kind: res.kind, status: res.status})
              return
            }
          }
          if (!progressed) return
        }
      }
      // Every waiter, including shutdown, must join the queued follow-up too.
      // Never expose a completed pass while another can still write the journal.
      try {
        do {
          this.reportAgain = false
          await pass()
        } while (this.reportAgain && !this.fatal)
        if (this.unsaved.delete('report')) this.saved()
      } catch (e) {
        // What the server has but this PC could not note is offered again, and the server takes it as the same result.
        this.log('report-not-noted', {error: e.message})
        this.unsaved.set('report', e)
      } finally { this.reporting = null }
    })()
    return this.reporting
  }

  async settle() {
    while (this.chains.size) await Promise.allSettled([...this.chains])
    // The finished tasks already signalled their finals. Join an in-flight
    // drain; do not turn shutdown into another immediate network retry.
    await (this.reporting ?? this.flushReports())
  }

  stop() {
    this.stopping = true
    this.stopController.abort()
  }
}
