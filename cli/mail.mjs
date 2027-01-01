// madang send, read, wait, watch and status, and madang mail, the restricted form of them for an agent in Ilson.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLIENT_VERSION, LABEL, MATERIAL_KINDS, SEND_KINDS, bodyFile, client, exact, print, sleep } from './base.mjs';
import { admin, call, isTransient, sentPerhaps } from './call.mjs';
import { credential, defaultFor, ilson, leadPriorKeyId, leadSession } from './credentials.mjs';
import { WORKER_ID } from './dot-args.mjs';
import { brokerDotWorker } from './lead-auto.mjs';
import { isLong, mailView, repeats, statusView } from './views.mjs';
import { inspectInstruction, printInbox, waitCommand, waitInstructions, waitNumber, waitOptions } from './wait.mjs';

/** restricted: typed as madang mail send. */
export async function sendCommand(a, restricted) {
  const reply = a['wait-reply'];
  if (!SEND_KINDS.includes(a.kind)) throw new Error(`--kind must be one of ${SEND_KINDS.join(', ')}`);
  if (a.wait && reply) throw new Error('--wait and --wait-reply cannot be combined');
  for (const name of ['after', 'idle']) {
    if (a[name] !== undefined && !a.wait) throw new Error(`--${name} on send needs --wait`);
  }
  if (a.timeout !== undefined && !a.wait && !reply) throw new Error('--timeout on send needs --wait or --wait-reply');
  if (reply && (typeof a.to !== 'string' || !LABEL.test(a.to) || a.to === 'all' || a.to === 'room')) throw new Error('send --wait-reply needs --to <label>, not all or room');
  const options = a.wait || reply ? waitOptions(a) : null;
  const cred = credential(a);
  const body = a['body-file'] ? bodyFile(a['body-file']) : a.body, crid = a.crid ?? randomUUID();
  const out = await call(
      'mail_send',
      {
        to: a.to,
        kind: a.kind,
        job: a.job,
        body,
        clientRequestId: crid,
        ...(a.from ? { fromLabel: a.from } : {}),
        ...(a['strict-done'] || (restricted && a.kind === 'DONE' && a['reply-to']) ? { strictDone: true } : {}),
        ...(a.supersedes ? { supersedes: a.supersedes } : {}),
        ...(a['reply-to'] ? { replyTo: a['reply-to'] } : {}),
      },
      cred,
    ).catch((e) => {
      e.message += sentPerhaps(e, `--crid ${crid}`);
      throw e;
    });
  console.log(JSON.stringify(out));
  if (reply) {
    if (!Number.isSafeInteger(out.seq)) throw new Error('mail_send returned no message number');
    return waitCommand(a, cred, { ...options, after: out.seq }, out);
  }
  if (a.wait) return waitCommand(a, cred, options);
}

/**
 * What a handover page leaves to look up: which of its long instructions a DONE has finished, for that one may stand on a later page, and
 * what its Dot workers are called. An instruction whose end is not known stays whole, and a worker that the caller may not list keeps its ID.
 */
async function handover(a, { messages, more }, cred) {
  const ends = (d, m) => d.kind === 'DONE' && !d.superseded && (d.replyTo ? d.replyTo === m.id : d.seq > m.seq) && (m.to === 'all' || d.from === m.to);
  const long = messages.filter((m) => m.kind === 'INSTRUCTION' && !repeats(m) && isLong(m)), done = new Set(), names = new Map(), asked = [];
  for (const m of long) if (messages.some((d) => ends(d, m))) done.add(m.id);
  const rest = more ? long.map((m) => m.id).filter((id) => !done.has(id)) : [];
  while (rest.length) asked.push(call('mail_status', { job: a.job, instructions: rest.splice(0, 32) }, cred)
    .then((r) => { for (const i of r.instructions) if (i.state === 'done') done.add(i.id); }));
  const query = { job: a.job, includeRetired: true, includeTurns: false };
  // A lead lists its workers through the PC app of this PC.
  const list = async () => cred.root ? admin(cred, 'dot-worker-list', query) :
    brokerDotWorker({ home: client.home, session: leadSession(), priorKeyId: leadPriorKeyId(), action: 'dot-worker-list', payload: query });
  if ((cred.root || client.lead) && messages.some((m) => WORKER_ID.test(m.from) || WORKER_ID.test(m.to)))
    asked.push(list().then((r) => { for (const w of r.workers) names.set(w.id, w.alias); }));
  await Promise.allSettled(asked);
  return { done, names };
}

export async function readCommand(a) {
  const cred = credential(a);
  const out = await call(
    'mail_read',
    {
      for: defaultFor(a, cred),
      ...(a.job ? { job: a.job } : {}),
      ...(a.after !== undefined ? { afterSeq: waitNumber(a, 'after') } : {}),
      limit: Number(a.limit || 20),
      ...(a.view ? { view: a.view } : {}),
    },
    cred,
  );
  if (a.view === 'room' || a.view === 'handover')
    print(mailView(a, out, cred.key?.keyId, a.view === 'handover' && !a.full ? await handover(a, out, cred) : undefined));
  else printInbox(a, out);
}

/** The room that a wait or watch names. A key that is not for every room has to name one. */
function roomOfKey(a, cred, cmd) {
  const job = typeof a.job === 'string' ? a.job : null;
  if (!job && cred.key && !(cred.key.kind === 'lead' && cred.key.rooms?.includes('*'))) throw new Error(`${cmd} with this key needs --job <room>`);
  return job;
}

export async function waitMail(a) {
  const cred = credential(a);
  roomOfKey(a, cred, 'wait');
  if (a.instruction) return waitInstructions(a, cred, waitOptions(a), result => print(mailView(a, result)));
  return waitCommand(a, cred, waitOptions(a));
}

export async function watchCommand(a) {
  const cred = credential(a), job = roomOfKey(a, cred, 'watch');
  const label = defaultFor(a, cred);
  if (!LABEL.test(label) || job?.includes('\\')) throw new Error('invalid label or job for cursor');
  // "@" cannot occur in a label or a job, and the hash tells apart names that differ only in case,
  // so no two (label, job) pairs share a cursor file.
  const cursorFile = join(client.home, `cursor-${label}${job ? `@${job.replace(/\//g, '~')}.${exact(`${label}\n${job}`)}` : ''}`);
  mkdirSync(client.home, { recursive: true });
  let after = readCursor(cursorFile);
  const interval = Math.max(5, Number(a.interval || 10)) * 1000;
  for (;;) {
    try {
      const out = await call('mail_read', { for: label, ...(job ? { job } : {}), afterSeq: after, limit: 50 }, cred);
      if (out.gap) console.log(`${new Date().toISOString()} GAP before seq ${after}`);
      for (const m of out.messages) {
        const flat = m.body.replace(/\r?\n/g, ' | ');
        console.log(`${m.at} #${m.seq} ${m.id} ${m.kind} ${m.job} from=${m.principal}/${m.from}${m.replyTo ? ` re=${m.replyTo}` : ''}${m.superseded ? ' (superseded)' : ''} :: ${flat.slice(0, 600)}`);
      }
      after = out.nextSeq;
      writeFileSync(cursorFile, String(after));
      if (out.more) continue;
    } catch (e) {
      if (!isTransient(e)) {
        // The key was revoked or expired, may not read this inbox, or the request itself is wrong: retrying cannot help.
        console.log(`${new Date().toISOString()} STOPPED ${e.message}`);
        throw new Error(`watch stopped: ${e.message}`);
      }
      console.log(`${new Date().toISOString()} READ-ERROR ${e.message}`);
      await sleep(30_000);
    }
    await sleep(interval);
  }
}

export async function statusCommand(a) {
  const cred = credential(a);
  if (a.instruction) return print(statusView(a, { instruction: await inspectInstruction(a.job, a.instruction, cred) }, a.job));
  const status = await call('mail_status', typeof a.job === 'string' ? { job: a.job } : {}, cred);
  print(statusView(a, { ...status, clientVersion: CLIENT_VERSION, ...(ilson ? { hostId: `ilson:${ilson}` } : {}) }, a.job));
}

const readCursor = (file) => (existsSync(file) ? Number(readFileSync(file, 'utf8')) || 0 : 0);

// The owner fixes "mail" in the program entry. Validate the entire suffix before
// looking up a binding. Only these fields can reach the ordinary command handlers.
export function mailArgs(cmd, argv) {
  const forms = {
    status: { required: ['job', 'instruction'], optional: [] },
    read: { required: ['job'], optional: ['after', 'view'] },
    wait: { required: ['job', 'after'], optional: ['seconds'] },
    send: { required: ['job', 'to', 'kind', 'crid', 'body'], optional: ['reply-to'] },
  };
  if (!Object.hasOwn(forms, cmd)) throw new Error('usage: madang mail read|wait|send|status ...');
  const { required, optional } = forms[cmd];
  const a = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!flag.startsWith('--')) throw new Error('mail takes no extra positional arguments');
    const name = flag.slice(2);
    if (name === 'full') {
      if (name in a) throw new Error('repeated option --full');
      a.full = true;
      continue;
    }
    if (!required.includes(name) && !optional.includes(name)) throw new Error(`unknown option for mail ${cmd}`);
    if (name in a) throw new Error(`repeated option ${flag}`);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    a[name] = value;
  }
  for (const name of required)
    if (!(name in a)) throw new Error(`mail ${cmd} needs --${name}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/.test(a.job)) throw new Error('invalid --job');
  waitNumber(a, 'after');
  if (a.view && !['inbox', 'room', 'handover'].includes(a.view)) throw new Error('--view must be inbox, room or handover');
  if (cmd === 'wait') {
    a.timeout = a.seconds ?? '20';
    if (!/^\d+$/.test(a.timeout) || Number(a.timeout) < 1 || Number(a.timeout) > 540)
      throw new Error('--seconds must be a whole number from 1 to 540');
  }
  if (cmd === 'send') {
    if (!LABEL.test(a.to)) throw new Error('invalid --to label');
    if (!MATERIAL_KINDS.includes(a.kind)) throw new Error(`--kind must be one of ${MATERIAL_KINDS.join(', ')}`);
    if (a.crid.length > 128 || /[\s\x00-\x1f\x7f]/.test(a.crid)) throw new Error('invalid --crid');
    if (Buffer.byteLength(a.body) > 16384) throw new Error('--body exceeds 16384 bytes');
    if (a['reply-to'] && !/^m[1-9]\d*$/.test(a['reply-to'])) throw new Error('invalid --reply-to message id');
  }
  if (!ilson) throw new Error('mail requires ILSON_AGENT');
  return a;
}
