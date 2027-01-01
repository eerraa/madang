// madang run: a program that ends with its instruction.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { credential, defaultFor } from './credentials.mjs';
import { inboxPoll, inspectInstruction, nextWait, waitNumber } from './wait.mjs';

async function killTree(pid) {
  if (process.platform === 'win32') {
    const killed = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (killed.error) throw killed.error;
    if (killed.status !== 0) throw new Error(`taskkill exited with ${killed.status}`);
    return;
  }
  // The group can outlive the command if a grandchild ignores SIGTERM.
  try {
    process.kill(-pid, 'SIGTERM');
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await delay(100);
      process.kill(-pid, 0);
    }
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

export async function runCommand(a, command) {
  if (!command[0] || !a.job)
    throw new Error('usage: madang run [--as <label>] --job <job> [--after N] [--timeout SECONDS] -- <command> [args...]');
  let after = waitNumber(a, 'after');
  const timeout = waitNumber(a, 'timeout');
  const cred = credential(a);
  if (a.instruction) {
    const status = await inspectInstruction(a.job, a.instruction, cred);
    if (status.roomState !== 'open' || status.incomplete || !['open', 'undelivered'].includes(status.state) ||
        ![defaultFor(a, cred), 'all'].includes(status.to)) throw new Error('instruction is not active for this worker');
  }
  const poll = inboxPoll(a, cred, 240, true);
  const start = performance.now();
  const child = spawn(command[0], command.slice(1), { env:{...process.env,MADANG_REMOTE_WORKER:'1'}, stdio: ['ignore', 'inherit', 'inherit'], detached: process.platform !== 'win32' });
  await once(child, 'spawn');
  const stop = new AbortController();
  // No position yet (no --after and no page received): the next wait leaves it to the server too.
  const result = { messages: [], nextSeq: after ?? null, more: false, gap: false, release: false, releaseReason: null };
  let killing;
  let timedOut = false;
  function interrupt(reason) {
    if (stop.signal.aborted) return;
    stop.abort();
    timedOut = reason === 'timeout';
    killing = killTree(child.pid).catch((error) => {
      console.error(`madang run: cannot stop process tree: ${error.message}. Check the child processes and their effects before retrying.`);
      child.kill('SIGKILL');
    });
  }
  async function watch() {
    while (!stop.signal.aborted) {
      let page;
      try {
        page = await poll.page(after, 40, stop.signal);
      } catch (error) {
        if (!stop.signal.aborted) await poll.retry(error, stop.signal);
        continue;
      }
      result.messages.push(...page.messages);
      result.nextSeq = after = page.nextSeq;
      result.more = page.more === true;
      result.gap ||= page.gap === true;
      // The server decides a release: it knows whether a RELEASE in this mail still stands (not superseded, no
      // later PC instruction to this label), wherever the page ends. A RELEASE it does not report is mail.
      if (page.release && page.releaseReason !== 'idle') {
        result.release = true;
        result.releaseReason = page.releaseReason;
      }
      if (result.release || page.messages.some((message) => message.principal === 'pc' && !message.superseded &&
        (a.instruction ? message.supersedes === a.instruction && ['INSTRUCTION', 'NOTICE'].includes(message.kind)
          : message.kind === 'INSTRUCTION' && message.supersedes))) interrupt('mail');
    }
  }
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const timer = timeout && setTimeout(interrupt, timeout * 1000, 'timeout');
  const watching = watch().catch((error) => { result.watchError = error.message; });
  const [exitCode, signal] = await once(child, 'exit');
  stop.abort();
  clearTimeout(timer);
  await Promise.all([watching, killing]);
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
  const interrupted = Boolean(killing) && !timedOut;
  const run = { exitCode, signal, seconds: Math.round(performance.now() - start) / 1000, interrupted, timedOut };
  // A child may finish without a trailing newline.
  console.log('\n' + JSON.stringify({ run, ...result, next: nextWait(a, result) }));
  process.exitCode = timedOut ? 124 : interrupted ? 3 : exitCode ?? 1;
}
