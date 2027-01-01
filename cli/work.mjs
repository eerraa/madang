// madang work: managed work.
import { JOB_NAME, utf8 } from './base.mjs';
import { args } from './base.mjs';
import { call, isTransient, lostAnswer } from './call.mjs';
import { credential, ilson } from './credentials.mjs';
import { checkLead } from './doctor.mjs';
import { LEAD_HINT } from './lead-auto.mjs';

export const WORK_USAGE = 'usage: madang work summary --job <job> [--parent <runId>] [--state <state>] [--limit N] [--cursor N] [--root]' +
  ' | work read --job <job> --run <runId> [--after N] [--limit N] [--max-bytes N] [--root]' +
  ' | work assign|answer|resume|accept|withdraw|replace-submission --job <job> --request <id> [--root] < input.json' +
  ' | work record-loss --job <job> --request <id> --root < input.json' +
  ' | work maintenance [--paused true|false] [--attempt <attemptId> --effect-review <text>] --root';

const WORK_WRITES = ['assign', 'answer', 'resume', 'accept', 'withdraw', 'replace-submission', 'record-loss'];

const WORK_OPTIONS = { summary: ['job', 'parent', 'state', 'limit', 'cursor'], read: ['job', 'run', 'after', 'limit', 'max-bytes'],
  maintenance: ['paused', 'attempt', 'effect-review'], ...Object.fromEntries(WORK_WRITES.map((w) => [w, ['job', 'request']])) };

// Caller fields from src/work/input.ts (body, runId, parentRunId and workFields).
// The command line supplies action, job and request. Reject all other fields.
const WORK_FIELDS = new Set(['body', 'runId', 'parentRunId', 'firstSeq', 'lastSeq', 'rootInstructionId', 'relationKind',
  'assigneeKind', 'assigneeId', 'materialIds', 'maxExternalRuns', 'deadlineAt', 'readOnly', 'sessionReuse', 'resultFormat',
  'verifyMode', 'hostId', 'grantRef', 'specRef', 'specHash', 'limits', 'replyTo', 'expectedPrevAttemptId', 'mode', 'answerId',
  'reason', 'acknowledgeDuplicateRisk', 'confirmIndependentEvidence', 'queryId', 'attemptId', 'resultId', 'submissionId',
  'snapshotHash', 'verificationId', 'cascade', 'expectedSubmissionId']);

const WORK_ROOT_ONLY = new Set(['record-loss', 'maintenance']);
const WORK_REQUEST = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
const WORK_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const WORK_STDIN_MAX = 256 * 1024;

class WorkExit extends Error {
  constructor(exit, error, extra = {}) { super(error); this.exit = exit; this.out = { ok: false, error, ...extra }; }
}

const workRefused = (exit, error, hint = LEAD_HINT[error]) => new WorkExit(exit, error, hint && { hint });
const workUsage = (message) => new WorkExit(2, 'usage', { message, usage: WORK_USAGE });

/** One JSON object from stdin, holding only caller fields. Nothing is read when stdin is a terminal. */
async function workStdin() {
  if (process.stdin.isTTY) throw workUsage('a work write reads one JSON object from stdin');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > WORK_STDIN_MAX) throw workUsage('stdin is larger than 256 KiB');
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(utf8(Buffer.concat(chunks))); }
  catch { throw workUsage('stdin must hold exactly one JSON object in UTF-8'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw workUsage('stdin must hold exactly one JSON object');
  const refused = Object.keys(input).filter((k) => !WORK_FIELDS.has(k));
  if (refused.length) {
    const name = /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(refused[0]) ? refused[0] : null;
    throw workUsage(name ? `stdin field ${name} is not accepted; action, job and request come from the command line`
      : 'stdin holds a field that is not accepted');
  }
  return input;
}

const workCount = (a, flag) => {
  if (a[flag] === undefined) return undefined;
  if (typeof a[flag] !== 'string' || !/^\d{1,9}$/.test(a[flag])) throw workUsage(`--${flag} needs a whole number`);
  return Number(a[flag]);
};

const workText = (a, flag, re = WORK_ID) => {
  if (a[flag] === undefined) return undefined;
  if (typeof a[flag] !== 'string' || !re.test(a[flag])) throw workUsage(`--${flag} needs a valid value`);
  return a[flag];
};

/**
 * The root key with --root; otherwise only this session's automatic single-room lead lease from the owner Host.
 */
async function workCredential(a, job) {
  if (a.root === true) {
    const cred = credential(a);
    return cred;
  }
  const checked = await checkLead(job, (error, exit = 1, hint) => {
    throw workRefused(exit, error, hint);
  });
  if (!checked) throw workRefused(1, 'lead_unavailable');
  const { cred, status } = checked;
  if (!status.lead?.automatic || status.job !== job || cred.key?.rooms?.length !== 1 || cred.key.rooms[0] !== job)
    throw workRefused(1, 'lead_required');
  return cred;
}

async function workCall(cred, action, input, write) {
  try {
    return await call('mail_admin', { action, ...input }, cred, AbortSignal.timeout(30000));
  } catch (e) {
    if (e?.code === 429) throw workRefused(1, 'server_busy');
    if (isTransient(e) || lostAnswer(e))
      throw new WorkExit(4, 'outcome_unknown', { next: write ? 'retry_same_request' : 'retry' });
    if (e?.code === 401 || e?.code === 403) throw workRefused(1, 'access_refused');
    const text = typeof e?.message === 'string' ? e.message : '';
    const error = /^[a-z][a-z_]{0,63}$/.test(text) ? text : 'work_refused';
    throw new WorkExit(/conflict|^invalid_/.test(error) ? 2 : 1, error,
      error === 'work_refused' && text ? { message: text.slice(0, 300) } : {});
  }
}

/**
 * madang work: one mail_admin work-* request per call. A write sends --job and --request from the command line and
 * the other fields from stdin. Without --root it uses the lead key the owner Host leases to this session for that
 * one room, exactly as dot spawn and send do; it never asks the Host broker to act and never names a subject.
 */
export async function workCommand(argv) {
  let request;
  try {
    if (ilson || process.env.MADANG_REMOTE_WORKER) throw workRefused(1, 'lead_required');
    const a = args(argv);
    const [sub, ...extra] = a._;
    if (!Object.hasOwn(WORK_OPTIONS, sub) || extra.length) throw workUsage('unknown work command');
    const allowed = [...WORK_OPTIONS[sub], 'root'];
    const unknown = Object.keys(a).find((k) => k !== '_' && !allowed.includes(k));
    if (unknown) throw workUsage(`work ${sub} does not take --${/^[a-z][a-z-]{0,39}$/.test(unknown) ? unknown : '?'}`);
    const flags = argv.filter((x) => x.startsWith('--'));
    if (new Set(flags).size !== flags.length) throw workUsage('each option may appear once');
    if (WORK_ROOT_ONLY.has(sub) && a.root !== true) throw workUsage(`work ${sub} needs the root key: add --root`);
    if (sub === 'maintenance') {
      const input = {};
      if (a.paused !== undefined) {
        if (a.paused !== 'true' && a.paused !== 'false') throw workUsage('--paused needs true or false');
        input.paused = a.paused === 'true';
      }
      const attemptId = workText(a, 'attempt');
      if (attemptId !== undefined) input.attemptId = attemptId;
      if (a['effect-review'] !== undefined) {
        const review = typeof a['effect-review'] === 'string' ? a['effect-review'].trim() : '';
        if (!review || review.length > 500) throw workUsage('--effect-review needs 1 to 500 characters');
        input.effectReview = review;
      }
      if ((input.attemptId === undefined) !== (input.effectReview === undefined))
        throw workUsage('--attempt and --effect-review go together');
      if (input.attemptId !== undefined && input.paused !== undefined)
        throw workUsage('record an effect review separately after pausing controls');
      return { out: await workCall(credential(a), 'dot-worker-maintenance', input, input.paused !== undefined || !!input.attemptId), exit: 0 };
    }
    const job = typeof a.job === 'string' && JOB_NAME.test(a.job) ? a.job : null;
    if (!job) throw workUsage(`work ${sub} needs --job <job>`);
    if (sub === 'summary') {
      const input = { job };
      const parentRunId = workText(a, 'parent');
      if (parentRunId !== undefined) input.parentRunId = parentRunId;
      const state = workText(a, 'state', /^[a-z_]{1,32}$/);
      if (state !== undefined) input.state = state;
      for (const [flag, field] of [['limit', 'limit'], ['cursor', 'cursor']]) {
        const n = workCount(a, flag);
        if (n !== undefined) input[field] = n;
      }
      if (input.limit === 0) throw workUsage('--limit must be at least 1');
      return { out: await workCall(await workCredential(a, job), 'work-summary', input, false), exit: 0 };
    }
    if (sub === 'read') {
      const runId = workText(a, 'run');
      if (runId === undefined) throw workUsage('work read needs --run <runId>');
      const input = { job, runId };
      for (const [flag, field] of [['after', 'afterSeq'], ['limit', 'limit'], ['max-bytes', 'maxBytes']]) {
        const n = workCount(a, flag);
        if (n !== undefined) input[field] = n;
      }
      if (input.limit === 0 || input.maxBytes === 0) throw workUsage('--limit and --max-bytes must be at least 1');
      return { out: await workCall(await workCredential(a, job), 'work-read', input, false), exit: 0 };
    }
    request = workText(a, 'request', WORK_REQUEST);
    if (request === undefined) throw workUsage(`work ${sub} needs --request <id> (8-128 characters; reuse it only to retry the same input)`);
    const input = await workStdin();
    const out = await workCall(await workCredential(a, job), `work-${sub}`, { ...input, job, request }, true);
    return { out, exit: 0 };
  } catch (e) {
    if (!(e instanceof WorkExit)) {
      const out = { ok: false, error: e?.bindingError ?? 'work_request_failed', ...(e?.message && { message: String(e.message).slice(0, 300) }) };
      return { out: request ? { ...out, request } : out, exit: 1 };
    }
    return { out: request ? { ...e.out, request } : e.out, exit: e.exit };
  }
}
