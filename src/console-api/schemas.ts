import { hostAdmin, selection } from './host-input';
import { MODES, check } from './policy';
import { publicId } from './public-format.mts';
import { LABEL } from '../dot/labels.mts';
import { DOT_WORKER_EFFORTS, DOT_WORKER_ID, DOT_WORKER_MODELS } from '../dot/workers.mts';
import { JOB } from '../mail/core';
import { workFields } from '../work/input';
import { z } from 'zod';

/** Where the page asks. */
export const API = '/console/api/';
export type Json = Record<string, unknown>;
const jobName = z.string().regex(/^console\/[a-z][a-z0-9_-]{0,39}$/);
// Any room the Console shows, those made on the command line included.
export const roomJob = z.string().regex(JOB);
export const label = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
// A target or Dot label: configured Dot labels share the server-wide agent label rule.
export const agentLabel = z.string().regex(LABEL);
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const message = z.string().regex(/^m\d+$/);
export const admin = z.discriminatedUnion('op', [
  ...hostAdmin,
  z.strictObject({ op: z.literal('owner-state') }),
  z.strictObject({ op: z.literal('setup'), hash }),
  z.strictObject({ op: z.literal('revoke') }),
  z.strictObject({
    op: z.literal('review'), job: jobName,
    review: z.strictObject({snapshot:hash, planHash:hash, round:z.int().nonnegative(),
      checks:z.int().positive(), cases:z.int().positive()}),
  }),
]);
export const action = z.strictObject({
  job: roomJob,
  requestId: z.uuid(),
  expectedRevision: z.int().nonnegative(),
  // The permission that the page showed for this room.
  permission: z.enum(MODES).nullable(),
  relatedId: message.optional(),
  work: z.strictObject({runId:z.string(),...workFields}).optional(),
  op: z.enum(['send', 'note', 'answer', 'replace', 'withdraw', 'accept', 'resume', 'fork']),
  selections: z.array(selection).max(16).optional(),
  body: z.string(),
  targetIds: z.array(agentLabel).max(16),
});
export const claim = z.strictObject({ job: roomJob, labels: z.array(label).max(16) });
// Console Dot worker intents. Aliases, subjects, answers and counts are lead and CLI fields only.
export const dotWorkerBase = { job: roomJob, request: z.uuid() };
// The first result of this task is taken as it is, whatever the Dot's setting says.
export const recheck = z.literal(false).optional();
export const dotWorkerInput = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('spawn'), ...dotWorkerBase, dot: agentLabel,
    model: z.enum(DOT_WORKER_MODELS), effort: z.enum(DOT_WORKER_EFFORTS), brief: z.string(), recheck,
    // It leads: it may ask for parts of the task to be done by its own Dot and by these.
    lead: z.strictObject({ helpers: z.array(agentLabel).max(16) }).optional() }),
  z.strictObject({ op: z.literal('send'), ...dotWorkerBase, worker: z.string().regex(DOT_WORKER_ID), body: z.string(), recheck }),
  // Something more for what this one is at. expectedOpId: the work the owner saw it at, so that it never goes to another task.
  z.strictObject({ op: z.literal('add'), ...dotWorkerBase, worker: z.string().regex(DOT_WORKER_ID), expectedOpId: z.string().min(1).max(64), body: z.string() }),
  // Asks this one's Dot which of its workers are running.
  z.strictObject({ op: z.literal('check'), ...dotWorkerBase, worker: z.string().regex(DOT_WORKER_ID) }),
  // Ends a worker. force also ends unfinished work. expectedEnds: the mark of those that end with it, as the owner was told of them before they agreed (Ends, dot/agents.ts).
  z.strictObject({ op: z.literal('retire'), ...dotWorkerBase, worker: z.string().regex(DOT_WORKER_ID), expectedOpId: z.string().min(1).max(64), force: z.boolean(), expectedEnds: z.string().max(64) }),
]);
export const outcomeStatus = (code: number) => code === -32012 ? 403 : code === -32009 ? 409 : code === -32603 ? 500 : 400;
export const grant = z.strictObject({ job: roomJob, id: message, digest: hash });
export const approval = grant.extend({ decision: z.enum(['approve', 'deny']) });
export const proposal = grant.extend({
  kind: z.enum(['push', 'delete', 'deploy', 'edit', 'tool']),
  summary: z.string().max(4000).refine((s) => !!s.trim() && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)),
});
export const count = z.int().nonnegative().optional();
export const usage = z.strictObject({input: count, output: count, cached: count, cacheWrite: count, context: count, window: count});
export const settingsRequest = z.strictObject({
  hostId: publicId,
  section: z.enum(['providers','roots','policy','server']),
});
export const event = z.strictObject({
  usage: usage.optional(),
  reportNo: z.int().positive().optional(),
  job: roomJob,
  id: message,
  state: z.enum(['started', 'progress', 'uncertain', 'QUESTION', 'BLOCKED', 'DONE']),
  body: z.string().optional(),
});
export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  check(parsed.success, '잘못된 요청입니다.', 400);
  return parsed.data;
}
export const ok = (extra: Json = {}) => Response.json({ ok: true, ...extra });
