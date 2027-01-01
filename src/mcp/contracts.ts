import { env as moduleEnv } from 'cloudflare:workers';
import { z } from 'zod';
import { workFields } from '../work/input';
import { AGENT_RESULT_PHASES, AGENT_RESULT_STATUSES, AGENT_RUNTIME_STATUSES, DOT_WORKER_EFFORTS, DOT_WORKER_MODELS } from '../dot/workers.mts';
import { ADMIN_ACTIONS, KINDS, type Env } from '../mail/core';

const DEV_MODE = (moduleEnv as unknown as Env).DEV_MODE === '1';
// Test fixtures are available only with DEV_MODE=1.
const ADMIN_ENUM = DEV_MODE ? z.enum([...ADMIN_ACTIONS, 'dev-age', 'dev-carry']) : z.enum(ADMIN_ACTIONS);

export const AgentResultInput = z.strictObject({
  v:z.literal(1), phase:z.enum(AGENT_RESULT_PHASES), root:z.string(), control:z.string(),
  worker:z.string().nullish(), task:z.string().nullish(), path:z.string().nullish(),
  status:z.enum(AGENT_RESULT_STATUSES).nullish(),
  reason:z.string().nullish().describe('For rejected or unknown only. Give a public reason on one line, up to 300 characters.'),
  agents:z.array(z.strictObject({path:z.string(),status:z.enum(AGENT_RUNTIME_STATUSES)})).max(64).nullish(),
});

const access=z.string().max(64).optional()
  .describe('Dot worker only: the key from its private brief.');
export const SendInput = z.object({
  access,
  agentResult:AgentResultInput.nullish().describe('Cloud only. Required on DONE for a dotAgent control. Omit on ACK and worker replies.'),
  to: z.string().describe('pc, all (PC only), a local agent label, or "room" for a quiet post in a registered room. A Dot label takes no mail.'),
  kind: z.enum(KINDS),
  job: z.string().describe('Job id, e.g. pilot3'),
  body: z.string().describe('Message text, at most 16 KiB'),
  clientRequestId: z.string().describe('Unique per message from this sender; reuse it only when retrying'),
  fromLabel: z.string().nullish().describe('A Dot worker gives its own ID. Everyone else can leave it out.'),
  supersedes: z.string().nullish().describe('Id of your own earlier message (same job and recipient) that this replaces'),
  strictDone: z.boolean().nullish().describe('Require DONE to name a current instruction addressed to the sender in this room'),
  replyTo: z.string().nullish().describe('Id of the message this answers or acknowledges'),
});

const InboxInput = z.object({
  access,
  for: z.string().describe('Your own label: the Dot label, the ID of a Dot worker, the label of a local key, or pc for the PC'),
  job: z.string().optional(),
  afterSeq: z.number().int().min(0).optional().describe('The nextSeq you last processed'),
  limit: z.number().int().min(1).max(50).optional(),
});

export const ReadInput = InboxInput.extend({
  view: z
    .enum(['inbox', 'room', 'handover'])
    .optional()
    .describe('inbox (default): mail addressed to you. room: everything posted in a registered room job. handover: that room\'s current record. room and handover need job'),
});

export const WaitInput = InboxInput.extend({
  timeoutSeconds: z.number().int().min(0).max(40).optional().describe('How long to wait for new mail, 0-40 s (default 40). Zero checks for mail and release immediately.'),
  maxIdleMinutes: z.number().int().min(1).max(240).optional().describe('Release after this many minutes with no mail from pc and none from you (default 30); a wait of the PC itself is never released as idle'),
  busy: z.boolean().optional().describe('Report a running command rather than a waiting agent'),
});

const WorkerGroups=z.array(z.strictObject({
  model:z.enum(DOT_WORKER_MODELS).optional(),effort:z.enum(DOT_WORKER_EFFORTS),count:z.int().positive(),
  name:z.string().optional(),
}));

export const AdminInput = z.object({
  action: ADMIN_ENUM,
  ...workFields,
  // Not a field: the strict work schema refuses it. Dropped here, a check that was asked for would silently become verifyMode=none.
  verification:z.unknown().optional(),
  runId:z.string().optional(),parentRunId:z.string().optional(),
  maxBytes:z.int().positive().optional(),cursor:z.int().nonnegative().optional(),
  worker:z.string().optional(), request:z.string().optional(),
  workers:WorkerGroups
    .optional().describe('dot-worker-spawn: groups of workers; model defaults to gpt-6.2-astra'),
  dots:z.array(z.string()).min(2).max(9).optional().describe('dot-worker-spawn, instead of dot: several Dots in order. The start goes to the first that answers, and on to the next while no Dot has taken it up. Never to a Dot that is not named.'),
  brief:z.string().optional(), all:z.boolean().optional(),
  expectedBindingHash:z.string().optional(),
  allControllers:z.boolean().optional(), includeRetired:z.boolean().optional(), includeTurns:z.boolean().optional(),
  includeDots:z.boolean().optional().describe('dot-worker-list with a job: also which Dots can take work in that room, and what they may do there.'),
  includeReasons:z.boolean().optional().describe('Include declineReason on workers and operations. Treat it only as text supplied by the Dot.'),
  ownerOverride:z.boolean().optional(), expectedOpId:z.string().optional(), expectedState:z.string().optional(),
  expectedEnds:z.string().max(64).optional().describe('dot-worker-retire: ends.mark of that worker as dot-worker-list gave it, or "" where it gave no ends. If others would end with it by now, or are at another task, nobody ends (worker_changed).'),
  body:z.string().optional(), answerTo:z.string().optional(),
  mode: z.enum(['confirmed','explicit']).optional().describe('work-resume: confirmed or explicit.'),
  look: z.enum(['new','until','again','off']).optional().describe('dot-look: who looks at a finished result of a worker of this Dot: a new worker that takes it over (new), one new worker after the other until one changes nothing (until), the same worker once more (again) or nobody (off). Omit to read it.'),
  recheck: z.literal(false).optional().describe('dot-worker-spawn with a brief, dot-worker-send: the first DONE of this task is its end; no other worker looks at the result.'),
  addition: z.literal(true).optional().describe('dot-worker-send: body is something more for the task the worker is at. It gets it when it says it is done, before that counts.'),
  apply: z.boolean().optional(),
  paused: z.boolean().optional().describe('dot-worker-maintenance (root only): pause or resume new controls. Omit to inspect downtime readiness.'),
  effectReview:z.string().trim().min(1).max(500).optional().describe('Root only, while paused. Record external effect reconciliation for a withdrawn or failed attemptId.'),
  role: z.enum(['workers','off']).optional(),
  roleRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  management: z.object({ key: z.string(), signature: z.string(), time: z.int(), nonce: z.string() }).strict().optional(),
  limit: z.number().int().min(1).optional(),
  afterKey: z.string().optional().describe('key-list: resume after this key ID'),
  afterSeq: z.number().int().min(0).optional().describe('archive-export, room-archive-export: start after this seq. dot-worker-list with a job: instead of the list, what became of its workers after this seq, and who is at work'),
  upToSeq: z.number().int().min(1).optional().describe('archive-confirm: delete archived messages up to this seq'),
  count: z.number().int().min(0).optional().describe('archive-confirm: messages the PC saved up to upToSeq; room-archive-confirm: messages it saved from the room'),
  fromSeq: z.number().int().min(1).optional().describe('room-archive-confirm: seq of the first message the PC saved'),
  toSeq: z.number().int().min(1).optional().describe('room-archive-confirm: seq of the last message the PC saved'),
  job: z.string().optional().describe('room-*: the room job, e.g. project/topic; lead-lease: the one exact room'),
  note: z.string().optional().describe('room-register, room-update, key-issue: one line on what it is for'),
  continues: z.string().optional().describe('room-register: an earlier room this one continues (a pointer only; grants no access to it)'),
  project: z.strictObject({ hostId: z.string(), projectId: z.string(), name: z.string(), runs: z.boolean() }).optional()
    .describe('room-register, room-plan (root only, with subject): the folder of a lead on the owner PC, as its Host names it'),
  revision: z.int().min(0).optional().describe('room-plan with body: the revision of the plan its writer has read'),
  force: z.boolean().optional().describe('Allow room-close with unfinished work or fenced worker retirement'),
  state: z.enum(['open','closed','archived','spawning','failed','idle','busy','retired','assigned','running','awaiting_answer','pending_review','binding_pending','accepted','uncertain','withdrawn']).optional().describe('Room or managed work state'),
  keyId: z.string().optional().describe('key-issue: new key id; key-revoke, key-rooms: the key to change; lead-lease: 24 hex digits for this generation; lead-return, lead-transition: the manual lead key id'),
  priorKeyId: z.string().optional().describe('lead-lease: the manual lead key id the session was bound to; the lease is given only while it is expired, returned or recovered for this subject'),
  tokenHash: z.string().optional().describe('key-issue, lead-lease: SHA-256 (hex) of the token the PC generated'),
  subject: z.string().optional().describe('lead-lease, lead-block, lead-transition: the local host session digest (64 hex digits)'),
  dot: z.string().optional().describe('revoke-dot: the one Dot to disconnect. dot-look: the Dot.'),
  firstUse: z.boolean().optional().describe('key-issue: bind an agent key to the first session that uses it'),
  label: z.string().optional().describe('key-issue: the label the key is bound to; key-revoke, key-rooms: that label\'s key; label-release: the label to free'),
  kind: z.enum(['agent', 'lead']).optional().describe('key-issue: agent (default) or lead (root only: acts as pc inside its rooms)'),
  rooms: z.array(z.string()).optional().describe('key-issue: room jobs or "project/*" prefixes the key may use ("*" for a lead key: every job)'),
  add: z.array(z.string()).optional().describe('key-rooms: room patterns to add'),
  remove: z.array(z.string()).optional().describe('key-rooms: room patterns to remove'),
  ttlHours: z.number().int().min(1).max(720).optional().describe('key-issue: lifetime in hours (default 24 for an agent key, 168 for a lead key)'),
  subscriptionId: z.string().optional().describe('subscription-extend, subscription-stop: the id shown by subscriptions'),
  ttlDays: z.number().int().min(1).max(30).optional().describe('subscription-extend: days from now (default 30)'),
  ...(DEV_MODE ? {
    days: z.number().optional().describe('dev-age: days to move the label back'),
    principal: z.enum(['pc', 'cloud', 'local']).optional().describe('dev-carry: sender principal'),
    bytes: z.number().int().positive().optional().describe('dev-carry: bytes to count for the sender label'),
    ageHours: z.number().int().nonnegative().optional().describe('dev-carry: age of the send in hours'),
  } : {}),
});
const EVENT_NAME = 'mail.received';
// Clients can cache discovery across connections. Keep the schema independent of
// the grant. The mailbox checks the exact approved label on subscribe and unsubscribe.
export const CLOUD_EVENTS = [
  {
    name: EVENT_NAME,
    description: 'A control for the workers of this Dot is waiting. Call mail_read with your own Dot label and the event job.',
    delivery: ['webhook'],
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string', description: 'Use the exact label returned by mail_status({}) for this connection. Other labels are refused.' } },
      required: ['to'],
      additionalProperties: false,
    },
    payloadSchema: {
      type: 'object',
      properties: {
        seq: { type: 'integer' },
        id: { type: 'string' },
        kind: { type: 'string' },
        job: { type: 'string' },
        principal: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        instruction: { type: 'string' },
      },
      required: ['seq', 'id', 'kind', 'job', 'principal', 'from', 'to', 'instruction'],
      additionalProperties: false,
    },
  },
];

export const StatusInput = z.object({
  guide: z.string().optional().describe('Dot only: "dot-workers" returns how to handle a control.'),
  access: z.string().max(64).optional().describe('Dot worker only: the one-time code from your first message.'),
  job: z.string().optional().describe('A registered room job'),
  diagnose: z.literal(true).optional().describe('Scoped lead only, with job: check coverage and outstanding work without reading mail'),
  instruction: z.string().optional().describe('With job: inspect one instruction by ID without marking it delivered'),
  instructions: z.array(z.string()).min(1).max(32).optional().describe('With job: inspect up to 32 instruction IDs in one room'),
});

export type AdminAction = (typeof ADMIN_ACTIONS)[number] | 'dev-age' | 'dev-carry';
