// Answers of the server as a command prints them. Nothing is decided here.
import { isRecord } from './base.mjs';

function shareJob(out, row, requested) {
  if (typeof requested === 'string' && row.job === requested && (!Object.hasOwn(out, 'job') || out.job === requested)) {
    out.job = requested;
    delete row.job;
  }
}

function previewBody(body) {
  // The public scope can be longer than the preview. Start with the actual task, never in the middle of a character.
  const text = body.startsWith('MADANG-SCOPE-V1:') ? body.replace(/^[^\r\n]*(?:\r\n|[\r\n]|$)/, '') : body;
  let preview = '', n = 0;
  for (const {segment} of new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(text)) {
    preview += segment;
    if (++n === 160) break;
  }
  return preview;
}

export const isLong = m => typeof m.body === 'string' && Buffer.byteLength(m.body) > 400;
/** Madang wrote this instruction: it repeats the brief and the result of the task that takesOver names, which is not a claim in the body. */
export const repeats = m => m.kind === 'INSTRUCTION' && typeof m.takesOver === 'string' && m.takesOver.length > 0;

/** done and names: what the reader of a handover looked up, the finished instructions and what the workers are called. */
export function mailView(a, result, ownKeyId, { done, names } = {}) {
  if (a.full) return result;
  const out = {...result};
  for (const flag of ['gap', 'more', 'incomplete']) if (out[flag] === false) delete out[flag];
  const message = row => {
    if (!isRecord(row)) return row;
    const m = {...row};
    const directive = m.kind === 'INSTRUCTION' || m.kind === 'ANSWER';
    const own = typeof ownKeyId === 'string' && ownKeyId !== '' && m.keyId === ownKeyId;
    const repeated = ['room', 'handover'].includes(a.view) && repeats(m);
    if ((repeated || (a.view === 'room' ? directive && own : done?.has(m.id))) && isLong(m) &&
        !['bodyPreview', 'bodyBytes', 'truncated'].some(k => Object.hasOwn(m, k))) {
      m.bodyPreview = repeated ? `Looks at ${m.takesOver} again.` : previewBody(m.body);
      m.bodyBytes = Buffer.byteLength(m.body);
      m.truncated = true;
      delete m.body;
    }
    const alias = names?.get(m.from) ?? names?.get(m.to);
    if (alias) m.alias = alias;
    for (const k of ['keyId', 'connectionId', 'senderDot']) delete m[k];
    if (m.principal === 'pc' && m.from === 'pc') delete m.principal;
    if (m.superseded === false) delete m.superseded;
    for (const k of ['supersedes', 'replyTo']) if (m[k] === null) delete m[k];
    if (!directive || m.deliveredAt !== null) delete m.deliveredAt;
    shareJob(out, m, a.job);
    return m;
  };
  // These envelopes are different protocols. A field from another one is an opaque extension here.
  if (a['wait-reply']) {
    if (Array.isArray(out.others)) out.others = out.others.map(message);
    if (isRecord(out.reply)) out.reply = message(out.reply);
  } else if (Array.isArray(out.messages)) out.messages = out.messages.map(message);
  if (a.instruction && Array.isArray(out.instructions)) out.instructions = out.instructions.map(row => {
    if (!isRecord(row)) return row;
    const evidence = {...row};
    shareJob(out, evidence, a.job);
    return evidence;
  });
  return out;
}

export function roomListView(a, result) {
  if (a.full) return result;
  const {cursor, ...out} = result;
  if (out.more === false) delete out.more;
  if (cursor !== undefined) out.next = `room list${typeof a.state === 'string' ? ' --state ' + a.state : ''} --cursor ${cursor}`;
  if (Array.isArray(out.rooms)) out.rooms = out.rooms.map(row => {
    if (!isRecord(row)) return row;
    const r = {...row};
    for (const k of ['createdAt', 'closedAt', 'messages', 'lastSeq']) delete r[k];
    for (const k of ['project', 'name', 'continues', 'lead']) if (r[k] === null) delete r[k];
    if (r.incomplete === false) delete r.incomplete;
    return r;
  });
  return out;
}

export function roomRegisterView(a, result) {
  if (a.full || result.continues !== null) return result;
  const {continues, ...out} = result;
  return out;
}

export function statusView(a, result, job) {
  if (a.full || !job) return result;
  const out = {...result};
  for (const k of ['label', 'kind', 'expiresAt', 'protocols']) delete out[k];
  if (!a.instruction && isRecord(out.room)) {
    const room = {...out.room};
    shareJob(out, room, job);
    if (room.incomplete === false) delete room.incomplete;
    if (Array.isArray(room.agents)) room.agents = room.agents.map(row => {
      if (!isRecord(row)) return row;
      const member = {...row};
      for (const k of ['deliveredSeq', 'confirmedSeq', 'reads', 'sends']) if (member[k] === 0) delete member[k];
      for (const k of ['open', 'undelivered']) if (Array.isArray(member[k]) && !member[k].length) delete member[k];
      return member;
    });
    out.room = room;
  }
  if (a.instruction && isRecord(out.instruction)) {
    out.instruction = {...out.instruction};
    shareJob(out, out.instruction, job);
  }
  return out;
}
