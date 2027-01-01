// What one turn of Codex or Claude Code is started with, and where its result is read.
import {readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {RESULT_SCHEMA, nativeMode, parseResult} from './task.mjs'

const SESSION = /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/

// Codex exec JSONL emits one turn per process. Older CLIs omit phase,
// so an unmarked message may supply the result, never a public report.
// over: the turn has ended, so what fails in the program after that takes nothing from its result.
export function codexExecMessages(onProgress) {
  let final = false
  const reported = new Set()
  const capture = event => {
    const item = event?.item
    if (event?.type === 'turn.completed' || item?.phase === 'final_answer') capture.over = true
    if (event?.type !== 'item.completed' || item?.type !== 'agent_message' || typeof item.text !== 'string') return
    if (item.phase === 'commentary') {
      if (!final && !reported.has(item.id ?? item.text)) {
        reported.add(item.id ?? item.text)
        onProgress?.(item.text, {kind:'report'})
      }
    } else if (!item.phase || item.phase === 'final_answer') {
      final = true
      return item.text
    }
  }
  capture.over = false
  return capture
}

export function codexArgs({cwd, model, schemaPath, outPath, resumeId, executionMode}) {
  // Isolated exec has no approval channel. Never retry a sandbox refusal
  // with a wider policy. Interactive approvals use the Host app-server path.
  const sandbox = executionMode === 'access' ? 'danger-full-access' : executionMode === 'agent' ? 'workspace-write' : 'read-only'
  const safety = ['--skip-git-repo-check', '--ignore-user-config', ...(nativeMode(executionMode) ? [] : ['--ignore-rules']),
    '-c', 'sandbox_mode="'+sandbox+'"', '-c', 'approval_policy="never"',
    ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="unelevated"'] : []),
    '--output-schema', schemaPath, '-o', outPath, ...(model ? ['-m', model] : [])]
  if (resumeId) {
    if (!SESSION.test(resumeId)) throw Error('Bad session id')
    return ['exec', 'resume', '--json', ...safety, '--', resumeId, '-']
  }
  return ['exec', '--json', '--sandbox', sandbox, '-C', cwd, ...safety, '-']
}

export function claudeArgs({model, sessionId, resume, schema = RESULT_SCHEMA}) {
  if (!SESSION.test(sessionId)) throw Error('Bad session id')
  return ['-p', '--output-format', 'json', '--json-schema', JSON.stringify(schema),
    '--restricted', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--strict-mcp-config', '--disable-slash-commands', '--no-chrome',
    ...(model ? ['--model', model] : []),
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId])]
}

// Writes this turn's schema and discards any previous result before launch.
export function prepareCodexFiles({runDir, schema}) {
  const schemaPath = join(runDir, 'schema.json')
  const outPath = join(runDir, 'last-message.txt')
  writeFileSync(schemaPath, JSON.stringify(schema ?? RESULT_SCHEMA))
  rmSync(outPath, {force: true})
  return {schemaPath, outPath}
}

/** The text of the result: of the file, unless only the output of Codex has one. said: its last message there. */
export function codexResult(outPath, said) {
  let text = ''
  try { text = readFileSync(outPath, 'utf8') } catch { /* Not written. */ }
  return parseResult(text) ? text : said
}
