// Waiting for mail and for what becomes of an instruction.
// Its time is measured: the clock of the PC may be set while it waits.
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SCRIPT, print } from './base.mjs';
import { call, isTransient } from './call.mjs';
import { defaultFor } from './credentials.mjs';
import { mailView } from './views.mjs';

export function nextWait(a, out) {
  if (out.release) return null;
  const bundled = process.platform==='win32' && process.execPath.toLowerCase()===join(dirname(SCRIPT),'node.exe').toLowerCase();
  // It has to run as it is in Git Bash and in PowerShell. Both take a quoted path as it is, unless $ or ` is in it. But
  // PowerShell starts a quoted program only with &, which Git Bash refuses. So that one gets no quotes where it needs none.
  const quote = path => /[$`]/.test(path) ? `'${path}'` : `"${path}"`;
  const program = process.execPath.replaceAll('\\','/');
  const command = [...(!bundled ? ['node'] : /^[\p{L}\p{N}:/._~-]+$/u.test(program) ? [program] :
    process.env.MSYSTEM ? [quote(program)] : ['&',quote(program)]), quote(SCRIPT), 'wait'];
  if (a.root) command.push('--root');
  else if (a.as) command.push('--as', a.as);
  if (typeof a.for === 'string') command.push('--for', a.for);
  if (typeof a.job === 'string' && a.job) command.push('--job', a.job);
  if (out.nextSeq != null) command.push('--after', out.nextSeq);
  return command.join(' ');
}

export function printInbox(a, out) {
  print(mailView(a, { ...out, next: nextWait(a, out) }));
}

export function waitNumber(a, name, fallback) {
  const value = a[name];
  if (value === undefined) return fallback;
  // Every message is named m57 elsewhere, so a position may be too.
  const digits = name === 'after' && typeof value === 'string' ? value.replace(/^m(?=\d)/, '') : value;
  const number = typeof digits === 'string' && /^\d+$/.test(digits) ? Number(digits) : NaN;
  if (name === 'timeout' && !(number >= 1 && number <= 86400)) throw new Error('--timeout must be a whole number from 1 to 86400');
  if (name === 'undelivered-after' && !(number >= 30 && number <= 3600)) throw new Error('--undelivered-after must be a whole number from 30 to 3600');
  if (!Number.isSafeInteger(number)) throw new Error(`--${name} must be a whole number >= 0`);
  return number;
}

export function waitOptions(a) {
  return {
    timeout: waitNumber(a, 'timeout', 3300), idle: waitNumber(a, 'idle'), after: waitNumber(a, 'after'),
    undeliveredAfter: waitNumber(a, 'undelivered-after', 300),
  };
}

const LONGEST_PAUSE = 30000;

export function inboxPoll(a, cred, idle, busy = false, request = call) {
  const input = { for: defaultFor(a, cred), ...(typeof a.job === 'string' && a.job ? { job: a.job } : {}) };
  if (idle !== undefined) input.maxIdleMinutes = idle;
  if (busy) input.busy = true;
  let pause = 5000;
  return {
    async page(after, timeoutSeconds, signal) {
      const page = await request('mail_wait', { ...input, ...(after !== undefined ? { afterSeq: after } : {}), timeoutSeconds }, cred, signal);
      pause = 5000;
      return page;
    },
    async retry(error, signal, until = Infinity) {
      if (!isTransient(error)) throw error;
      if (error.overloaded) pause = LONGEST_PAUSE; // Asking sooner would add to the load.
      if (!cred.quiet) console.error(`madang wait: ${error.message}`);
      await delay(Math.min(pause, Math.max(0, until - performance.now())), undefined, { signal }).catch((err) => {
        if (!signal.aborted) throw err;
      });
      pause = Math.min(LONGEST_PAUSE, pause * 2);
    },
  };
}

export async function inspectInstruction(job, instruction, cred, signal = AbortSignal.timeout(15000)) {
  const result = await call('mail_status', { job, instruction }, cred, signal);
  if (result.instruction?.job !== job || result.instruction.id !== instruction)
    throw Object.assign(new Error('missing instruction evidence, check server version'), { code: 'invalid-reply' });
  return result.instruction;
}

// One PC inbox for a set of assignments. Only return a cursor for mail included in this result.
// Recheck the server even on a quiet inbox: withdrawals and room-only DONEs do not wake pc.
export async function waitInstructions(a, cred, { after = 0, timeout, cancel, progress, firstPoll, request = call }, emit = print) {
  const ids = [...new Set(a.instruction.split(','))];
  if (ids.length > 32 || a.for !== undefined || a.idle !== undefined || defaultFor(a, cred) !== 'pc')
    throw new Error('wait --instruction needs the PC inbox and at most 32 instruction IDs');
  const poll = inboxPoll(a, cred, undefined, false, request);
  const deadline = performance.now() + timeout * 1000;
  const timer = AbortSignal.timeout(timeout * 1000);
  const signal = cancel ? AbortSignal.any([timer, cancel]) : timer;
  const messages = new Map();
  let instructions = [], gap = false, more = false, release = false;
  const finish = reason => emit({ reason, nextSeq: after, gap, more, release,
    timedOut: reason === 'timeout', instructions, messages: [...messages.values()] });
  while (!signal.aborted) {
    try {
      const rows = firstPoll ?? (await request('mail_status', { job: a.job, instructions: ids }, cred, signal)).instructions;
      firstPoll = undefined;
      if (!Array.isArray(rows) || rows.length !== ids.length || rows.some((r, i) => r?.id !== ids[i] || r.job !== a.job))
        throw Object.assign(new Error('missing instruction evidence, check server version'), { code: 'invalid-reply' });
      instructions = rows;
      const terminal = rows.every(r => r.state === 'done');
      const review = rows.some(r => r.incomplete || r.roomState !== 'open' ||
        !['undelivered', 'open', 'done'].includes(r.state) || (r.state === 'done' && !r.done?.explicit));
      if (progress && !gap && !terminal && !review && rows.some(r=>r.state==='done')) {
        try { await progress(rows); }
        catch (cause) { throw Object.assign(new Error('collection interrupted'),{progressError:cause}); }
      }
      const seconds = terminal || review ? 0 : Math.max(0, Math.min(40, Math.ceil((deadline - performance.now()) / 1000)));
      const page = await poll.page(after, seconds, signal);
      for (const m of page.messages) messages.set(m.id, m);
      after = page.nextSeq;
      gap ||= page.gap === true;
      more = !!page.more;
      release = !!page.release;
      if (gap || release || review) return finish('review');
      // From an earlier position the page also brings what has been answered since.
      if (page.messages.some(m => !m.superseded && !m.settled && ['QUESTION', 'BLOCKED'].includes(m.kind))) return finish('attention');
      if (messages.size >= 100 || (more && terminal)) return finish('page');
      if (terminal) return finish('done');
      if (!seconds && !page.messages.length) break;
    } catch (e) {
      if (e.progressError) throw e.progressError;
      if (signal.aborted) break;
      await poll.retry(e, signal, deadline);
    }
  }
  return finish('timeout');
}

/**
 * Stay alive until there is mail (a matching reply for --wait-reply), a release or the timeout, then print
 * one result and exit. An agent whose shell tool returns early starts this once and polls the running command.
 * It writes no file, so an agent that may not write outside its workspace can run it. The caller keeps the
 * position, as with mail_read; an agent key that passes none resumes after the last one it confirmed.
 */
export async function waitCommand(a, cred, { timeout, idle, after, undeliveredAfter }, sent) {
  const poll = inboxPoll(a, cred, idle);
  const others = [];
  let gap = false;
  const start = performance.now();
  const deadline = start + timeout * 1000;
  // Leave time to receive the first idle decision. A one-second wait needs an immediate check.
  const firstLimit = timeout === 1 ? 0 : Math.max(1, timeout - 2);
  const statusSecond = Math.max(1, Number(process.env.MADANG_TEST_STATUS_SECOND_MS) || 1000);
  let checkAt = sent ? start + undeliveredAfter * statusSecond : Infinity;
  let lastCheck = -Infinity;
  let recipient = null;
  // Ignore replies explicitly naming another instruction. A DONE answers a sent
  // instruction when it names it or names nothing (such a DONE finishes every earlier instruction to that
  // label); a DONE to another instruction is not its reply. Superseded mail never is. Other mail is kept in order.
  function replyIn(messages) {
    for (const message of messages) {
      if (message.from === a.to && !message.superseded && ['BLOCKED', 'QUESTION', 'DONE'].includes(message.kind) &&
          (a.kind !== 'INSTRUCTION' || message.replyTo == null || message.replyTo === sent.id))
        return message;
      others.push(message);
    }
    return null;
  }
  // Whether the sent instruction itself is superseded, read from the room. Anything else, a failed read included, is no.
  async function withdrawn() {
    try {
      const page = await call('mail_read', { for: 'pc', job: a.job, view: 'room', afterSeq: sent.seq - 1, limit: 1 }, cred,
        AbortSignal.any([AbortSignal.timeout(5000), signal]));
      return page.messages?.[0]?.id === sent.id && page.messages[0].superseded === true;
    } catch {
      return false;
    }
  }
  // lookup: that read until the loop has taken its answer. confirmed: it found the sent instruction superseded. From
  // then on the first poll asked after that (fresh) which ends the inbox mail without a reply ends the wait. A poll asked earlier
  // may bring a page the server built before a reply was sent, so it is handled as mail and does not end the wait.
  let lookup = null;
  let confirmed = false;
  let fresh = false;
  async function checkRecipient() {
    lastCheck = performance.now();
    checkAt = lastCheck + 60 * statusSecond;
    try {
      const status = await call('mail_status', { job: a.job }, cred, AbortSignal.timeout(5000));
      recipient = status.room?.agents?.find((agent) => agent.label === a.to) ?? null;
    } catch {
      recipient = null;
    }
  }
  // A stalled request must not keep the command alive past its own deadline.
  const stop = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(timeout * 1000), stop.signal]);
  let pending;
  let lastError;
  let out;
  // Print a result and leave nothing running: a look or a poll still in flight would keep the process alive.
  const finish = (result) => {
    stop.abort();
    return print(mailView(a, gap ? { ...result, gap } : result));
  };
  // What a page of the inbox ends a send's wait with, if anything. `fresh` is that of the poll which brought it.
  function answer(page) {
    gap ||= page.gap === true;
    after = page.nextSeq;
    const reply = replyIn(page.messages);
    if (reply) return { reply, others, nextSeq: reply.seq, timedOut: false };
    if (page.release) return { reply: null, others, nextSeq: after, timedOut: false, released: true };
    if (confirmed && fresh && !page.more) return { reply: null, others, nextSeq: after, timedOut: false, superseded: true, recipient };
    return null;
  }
  // The poll in flight, once it has ended while something else was awaited (a roster check): its
  // page is taken here, and what ends the wait in it, if anything, is returned. A final refusal is thrown. A poll
  // still out, or one that failed for now or with the deadline, is left to the loop.
  async function takeEnded() {
    const done = pending && await Promise.race([pending.then((page) => ({ page }), (error) => ({ error })), new Promise((resolve) => { setImmediate(resolve, null); })]);
    if (!done) return null;
    if (done.error) {
      if (isTransient(done.error) || (signal.aborted && done.error === signal.reason)) return null;
      stop.abort();
      throw done.error;
    }
    pending = undefined;
    out = done.page;
    lastError = undefined;
    return answer(out);
  }
  while (performance.now() < deadline) {
    if (performance.now() >= checkAt) {
      await checkRecipient();
      if (Array.isArray(recipient?.undelivered) && recipient.undelivered.includes(sent.id)) {
        // The roster may be older than a reply the poll brought while it was read: that page comes first.
        const ended = await takeEnded();
        if (ended) return finish(ended);
        return finish({ reply: null, others, nextSeq: after, timedOut: false, undelivered: true, recipient });
      }
      // A sent instruction that is no longer open was finished by a DONE (which may have gone to the room, where
      // this inbox does not show it) or was withdrawn or replaced. Only the instruction's own superseded flag
      // says which. The look at it runs beside the inbox poll and never holds it up.
      if (!confirmed && !lookup && a.kind === 'INSTRUCTION' && Array.isArray(recipient?.open) && !recipient.open.includes(sent.id))
        lookup = withdrawn().then((looked) => {
          // Recorded as soon as the look answers, also while the loop sleeps before a retry: every poll asked
          // from here on is fresh, and the roster has nothing more to say about a withdrawn instruction.
          if (looked) {
            confirmed = true;
            checkAt = Infinity;
          }
          return { looked };
        });
    }
    const left = Math.min(deadline, checkAt) - performance.now();
    if (left <= 0) continue;
    const pollLimit = sent && (out?.more || confirmed) ? 1 : 40;
    const timeoutSeconds = Math.min(pollLimit, out ? Infinity : firstLimit, Math.ceil(left / 1000));
    let timer;
    try {
      // Without --after the first call leaves the position to the server; every later call confirms the one it was given.
      if (!pending) {
        fresh = confirmed;
        pending = poll.page(after, timeoutSeconds, signal);
      }
      // A slow mail_wait must not postpone the check. Keep the same request while checking, and while looking.
      const racers = [pending];
      if (lookup) racers.push(lookup);
      if (checkAt < deadline) racers.push(new Promise((resolve) => { timer = setTimeout(resolve, left); }));
      const page = await Promise.race(racers);
      if (page === undefined) continue;
      if (page.looked !== undefined) {
        lookup = null;
        continue;
      }
      out = page;
      pending = undefined;
    } catch (e) {
      pending = undefined;
      if (signal.aborted && e === signal.reason) break;
      lastError = e.message;
      await poll.retry(e, signal, Math.min(deadline, checkAt)).catch((error) => {
        stop.abort();
        throw error;
      });
      continue;
    } finally {
      clearTimeout(timer);
    }
    lastError = undefined;
    if (sent) {
      const ended = answer(out);
      if (ended) return finish(ended);
      continue;
    }
    gap ||= out.gap === true;
    after = out.nextSeq;
    if (out.messages.length || out.release || gap) break;
  }
  if (sent) {
    // A poll that ended while the last check ran is not lost at the deadline: neither its page nor a final refusal.
    const ended = await takeEnded();
    if (ended) return finish(ended);
    if (performance.now() - lastCheck >= 60 * statusSecond) await checkRecipient();
    return finish({ reply: null, others, nextSeq: after, timedOut: true, recipient });
  }
  if (!out || lastError !== undefined) {
    out = { messages: [], nextSeq: after ?? 0, more: false, gap: false, timedOut: true, release: false, releaseReason: null, lastError };
  } else if (!out.messages.length && !out.release) {
    out.timedOut = true;
  }
  printInbox(a, gap ? { ...out, gap } : out);
}
