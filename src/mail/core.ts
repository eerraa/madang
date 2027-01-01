import type { Mailbox } from '../mailbox';
export type Principal = 'pc' | 'cloud' | 'local';

export interface Env {
  MAILBOX: DurableObjectNamespace<Mailbox>;
  OAUTH_KV: KVNamespace;
  PUBLIC_ORIGIN: string;
  CALLBACK_HOSTS?: string;
  DOT_LABELS?: string;
  ALLOWED_CLIENT_DOMAINS?: string;
  DCR_ENABLED?: string;
  DEV_MODE?: string;
  CONSOLE_ENABLED?: string;
  OWNER_PASSPHRASE: string;
  PC_KEY: string;
  /** The public key of the PC that created the server (trust.ts). Missing on a server deployed without the PC program. */
  OWNER_KEY?: string;
}

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}
export type Outcome<T> = { ok: T } | { error: RpcError };

export const KINDS = ['INSTRUCTION', 'ANSWER', 'NOTICE', 'RELEASE', 'REPORT', 'QUESTION', 'ACK', 'DONE', 'BLOCKED'] as const;
// RELEASE is the PC's "you may finish now" signal for an agent parked on mail_wait.
export const PC_ONLY_KINDS = new Set(['INSTRUCTION', 'ANSWER', 'NOTICE', 'RELEASE']);
export const WAIT_DEFAULT_S = 40;
export const RECENT_WAIT = 90_000;
export const QUIET_AFTER = 30 * 60_000;
export const WAIT_MAX_S = 40; // a 50 s wait once failed on the ChatGPT side (pilot-cf2)
export const IDLE_DEFAULT_MIN = 30;
export const IDLE_MAX_MIN = 240;
export const JOB = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/;
export type DotIdentity = { dot: string; binding: string };
export type DotConnection = DotIdentity & { grantId: string };
export type DotGrant = DotIdentity & { id: string; version: string; pending: boolean; expiresAt?: number };
export const grantUnexpired = (g: DotGrant) => g.expiresAt === undefined || g.expiresAt > Date.now();
// messages.seq is AUTOINCREMENT. Use its high-water mark, including after
// pruning, in the very same INSERT to avoid rewriting every row and ID index.
export const NEXT_MESSAGE_ID = "'m'||(1+COALESCE((SELECT seq FROM sqlite_sequence WHERE name='messages'),0))";
export type DotRole = 'workers' | 'off';
export type RoleRecord = { binding: string; role: DotRole; revision: string };

// Rooms: a job the PC registered. `to=room` is a quiet post to the room history (no inbox, no wake).
export const ROOM_POST = 'room';
export const singleAgent = (label: string) => label !== 'pc' && label !== 'all' && label !== ROOM_POST;
export const VIEWS = ['inbox', 'room', 'handover'] as const;
// The PC can withdraw its own mail across PC labels. Other senders must match the original label.

export const ROOM_STATES = ['open', 'closed', 'archived'] as const;
// dotLook 1: the owner chooses for each Dot who looks at a worker's result before it counts (dot/look.ts). A Dot does nothing with
// these numbers and is told only the first.
export const CLOUD_PROTOCOLS = { dotWorkers: 4 };
export const PROTOCOLS = { ...CLOUD_PROTOCOLS, dotLook: 1 };
// Keys: issued by the PC, bound to one label and a set of rooms; the server stores only a hash.
// An agent key (principal local) sends material kinds as its own label and reads its own inbox and its rooms.
// A lead key (principal pc) acts for the owner, but only in its rooms. The PC_KEY secret is the unscoped root.
export const KEY_ID = /^[a-z0-9]{8,32}$/;
export const KEY_SCOPE = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/; // an exact room job, or a prefix written as "project/*"
export const KEY_KINDS = ['agent', 'lead'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];
export type KeyCheck = { keyId: string; kind: KeyKind } | { error: string } | null;
export const KEY_TTL_DEFAULT_H: Record<KeyKind, number> = { agent: 24, lead: 168 };
export const KEY_TTL_MAX_H = 720;
export const KEY_ROOMS_MAX = 20;
export const ALL_ROOMS = '*'; // lead keys only: every job
// Access at the mail_admin boundary. Handler checks (lease, operation,
// job and owner signature) still apply after this gate.
const scoped = {root: false, allJobs: false, grants: false} as const;
const root = {...scoped, root: true};
const acrossJobs = {...scoped, allJobs: true};
const withGrants = {...scoped, grants: true};
const rootWithGrants = {...root, grants: true};
const writes = {
  'work-assign': withGrants, 'work-answer': scoped, 'work-resume': withGrants, 'work-accept': scoped,
  'work-withdraw': scoped, 'work-replace-submission': scoped, 'work-record-loss': root,
};
export const WORK_WRITE_ACTIONS = Object.keys(writes) as (keyof typeof writes)[];
const actions = {
  'work-summary': scoped, 'work-read': scoped, 'work-request': scoped, ...writes,
  'audit': acrossJobs, 'deliveries': acrossJobs, 'subscriptions': acrossJobs, 'counters': acrossJobs,
  'archive-status': acrossJobs, 'archive-export': acrossJobs, 'archive-confirm': root, 'revoke-cloud': root,
  'revoke-dot': root, 'dot-role': rootWithGrants, 'dot-disconnect': rootWithGrants, 'room-register': scoped,
  'room-list': scoped, 'room-close': scoped, 'room-update': scoped, 'room-reopen': scoped, 'room-plan': root,
  'room-archive-export': scoped, 'room-archive-confirm': root, 'key-issue': scoped, 'key-issue-unused': scoped,
  'key-list': scoped, 'key-revoke': scoped, 'key-rooms': scoped, 'label-release': root,
  'subscription-extend': root, 'subscription-stop': root, 'lead-lease': root, 'lead-block': root,
  'lead-leases': root, 'lead-return': root, 'lead-transition': root,
  'dot-worker-list': scoped, 'dot-worker-spawn': withGrants,
  'dot-worker-send': withGrants, 'dot-worker-check': withGrants, 'dot-worker-retire': scoped,
  'dot-worker-maintenance': root, 'dot-look': root,
} as const;
export const ADMIN_ACTIONS = Object.keys(actions) as (keyof typeof actions)[];
export const ROOT_ONLY = new Set<string>(ADMIN_ACTIONS.filter(a=>actions[a].root));
export const ALL_JOBS = new Set<string>(ADMIN_ACTIONS.filter(a=>actions[a].allJobs));
export const NEEDS_GRANTS = new Set<string>(ADMIN_ACTIONS.filter(a=>actions[a].grants));

export interface AgentKey {
  dot?: string;
  firstUse: boolean;
  id: string;
  kind: KeyKind;
  label: string;
  rooms: string[];
  expiresAt: number;
}

/** True when one of the scope patterns covers this job. */
export function covers(rooms: string[], job: string): boolean {
  return rooms.some((p) => p === ALL_ROOMS || (p.endsWith('/*') ? job.startsWith(p.slice(0, -1)) : p === job));
}
export function inScope(key: AgentKey, job: string): boolean {
  return covers(key.rooms, job);
}
/** True when every job pattern p could reach is inside the scope (a lead may hand out only what it holds). */
export function within(scope: string[], p: string): boolean {
  if (scope.includes(ALL_ROOMS)) return true;
  if (p === ALL_ROOMS) return false;
  const base = p.endsWith('/*') ? p.slice(0, -1) : p;
  return scope.some((s) => (s.endsWith('/*') ? base.startsWith(s.slice(0, -1)) : !p.endsWith('/*') && s === p));
}
export function validScope(p: string, kind: KeyKind): boolean {
  if (p === ALL_ROOMS) return kind === 'lead';
  return KEY_SCOPE.test(p.endsWith('/*') ? p.slice(0, -2) : p);
}
export function strList(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.map(String))] : [];
}

/** Who a room message speaks for, from the credential and the kind only; never from the body. */
export function provenance(principal: unknown, kind: unknown): string {
  if (principal !== 'pc') return 'material';
  if (kind === 'INSTRUCTION') return 'owner_instruction';
  if (kind === 'ANSWER') return 'owner_answer';
  if (kind === 'NOTICE' || kind === 'RELEASE') return 'lifecycle';
  return 'material';
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const MAX_BODY = 16 * 1024;
// Stops a loop, not work: 18 busy Dot workers send about 400 an hour, all from one allowance.
export const SENDS_PER_HOUR = 1500;
export const BYTES_PER_DAY = 20 * 1024 * 1024;
export const STORE_CAP = 500 * 1024 * 1024;
// Messages stay on the server until the PC archives them (madang archive). They become due for
// archiving when older than KEEP_MESSAGES or when the store passes ARCHIVE_SOFT (oldest first, down
// to ARCHIVE_TARGET). Only a full store deletes unarchived mail, oldest first, so sending never stops.
export const ARCHIVE_SOFT = 400 * 1024 * 1024;
export const ARCHIVE_TARGET = 300 * 1024 * 1024;
export const EMERGENCY_TARGET = 450 * 1024 * 1024;
export const READ_BUDGET = 256 * 1024;
export const KEEP_MESSAGES = 365 * DAY;
export const KEEP_AUDIT = 90 * DAY;
export const KEEP_DELIVERIES = 7 * DAY;
// The subscriber cannot always choose a lifetime (ChatGPT gives its model no such input), so the default is
// the maximum. A subscription past its expiry gets no deliveries; its row stays (the root can extend it)
// until a later subscribe renews it. Access does not rest on expiry: every delivery checks the grant.
export const SUB_MAX = 30 * DAY;
export const SUB_DEFAULT = SUB_MAX;
export const SUB_MIN = HOUR;
export const VERIFY_CACHE = 5 * 60_000;
export const ROTATION = 10 * 60_000;
export const RETRY_S = [30, 120, 600, 1800, 3600];
export const EVENT = 'mail.received';

export const KEEP_DEAD_KEYS = 30 * DAY; // revoked or expired key rows; the label reservation stays
export const KEEP_WAIT_COUNTERS = 7 * DAY;

// Automatic lead leases: only the root PC broker asks, for one exact room and one local host session (subject).
// The key is an ordinary lead key bound to that session from its first use; lead_leases keeps the lease record
// and lead_blocks the subjects that may never get one again. Neither table is cleared with the key rows.
export const LEASE_TTL = 24 * HOUR;
export const LEASE_LABEL = /^auto_[0-9a-f]{24}$/;
export const LEASE_KEY_ID = /^[0-9a-f]{24}$/;
export const LEASE_SUBJECT = /^[0-9a-f]{64}$/;
export const KEEP_LEASES = 365 * DAY; // ended lease records; blocks stay for good

// Manual lead keys (key-issue kind lead) keep a classification in lead_manual that outlives their key rows, so a
// session bound to one can tell an ordinary end from a security revocation and the id is never issued again.
//   live      issued and not revoked; "expired" once expires_at has passed
//   returned  ended by lead-return, the normal end of the work
//   revoked   revoked any other way (key-revoke, replacement, room deletion, console reset)
// Nothing moves a key back towards a weaker state: revoked stays revoked, and an explicit key-revoke of a
// returned or expired key makes it revoked.
export type ManualState = 'live' | 'returned' | 'revoked';
export type LeadTransition = 'active' | 'expired' | 'returned' | 'revoked' | 'blocked' | 'unknown' | 'worker';
export const PRIOR_ALLOWED: readonly LeadTransition[] = ['expired', 'returned'];
// Labels of automatic leases: never a manual lead (key-issue refuses them).
export const LEASE_LABEL_SQL = "(label GLOB 'auto_[0-9a-f]*' AND length(label)=29)";

export const bad = (message: string, data?: unknown): { error: RpcError } => ({ error: { code: -32602, message, data } });
export const wrongDot = (dot: string) => forbidden(`this connection is bound to ${dot}`);
export const forbidden = (message: string, data?: unknown): { error: RpcError } => ({ error: { code: -32012, message, ...(data !== undefined && { data }) } });
export const conflict = (message: string, data?: unknown): { error: RpcError } => ({ error: { code: -32009, message, ...(data !== undefined && { data }) } });
export const iso = (ms: SqlStorageValue): string | null => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString());

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function bytesOf(s: string): number {
  return new TextEncoder().encode(s).length;
}

export type Row = Record<string, SqlStorageValue>;
export type AgentChange = {
  binding?: string;
  commit?: (id: string) => void;
  // Fields only this sender's answer carries. A repeated send does not get them again.
  reply?: () => Record<string, unknown>;
  // A result that comes back to its worker (dot/look.ts): how it is kept instead, or that it is kept already, and the
  // whole answer to its sender.
  as?: { kind: string; crid: string; strict: null };
  stored?: false;
  answer?: Record<string, unknown>;
};

export interface Waiter {
  targets: string[];
  principal: Principal;
  dot?: string;
  job: string | null;
  /** The key behind the waiting caller; key changes wake it so it can return release=true. */
  keyId: string | null;
  wake: () => void;
}

export interface Room {
  job: string;
  state: string;
  note: string | null;
  continues: string | null;
  createdAt: number;
  closedAt: number | null;
  /** Highest seq of this room that the global archive or the emergency prune deleted. */
  lostUpTo: number | null;
  archivedAt: number | null;
  archivedCount: number | null;
  archivedFrom: number | null;
  archivedTo: number | null;
}
