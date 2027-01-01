import { z } from 'zod';
import { check } from '../console-api/policy';
import { master, matches, prepareMaster, saveMaster } from './master.mts';
import { safeEqual } from '../mail/webhook';
import { CLOCK_SKEW_MS, pollNonce } from './device-proof';

const owner = (sql: SqlStorage) => {
  return sql.exec('SELECT key,locked FROM trust_owner WHERE id=1').toArray()[0];
};
/** The server belongs to a PC: whatever is new gets in only when that PC or a registered device allows it. A server deployed without
 *  the PC program has no owner key and goes by the master password alone. */
export const trustEnabled = (sql: SqlStorage) => !!owner(sql);
/** OWNER_KEY, the public key of the PC that created the server, comes with the deployment, so only the Cloudflare account can change
 *  it. `changed` runs when another PC takes over: what the former one let in has to be let in again. */
export function adoptOwner(sql: SqlStorage, key: string | undefined, changed: () => void) {
  if (key === undefined || owner(sql)?.key === key) return;
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw Error('OWNER_KEY is not valid');
  sql.exec('INSERT OR REPLACE INTO trust_owner(id,key,locked) VALUES(1,?,0)', key);
  sql.exec("DELETE FROM trust_devices;DELETE FROM console_meta WHERE k='approvalPasskey'");
  changed();
}
export const trustLocked = (sql: SqlStorage) => !!owner(sql)?.locked;
/** Both in one look: undefined where trust is not enabled. */
export const trustState = (sql: SqlStorage) => {
  const row = owner(sql);
  return row && { locked: !!row.locked };
};
export function trustEvent(sql: SqlStorage, action: string, name: string) {
  sql.exec('INSERT INTO trust_events(at,action,name) VALUES(?,?,?)', Date.now(), action, name);
  sql.exec('DELETE FROM trust_events WHERE rowid <= (SELECT MAX(rowid)-200 FROM trust_events)');
}
export function forgetSessions(sql: SqlStorage) {
  sql.exec(
    'DELETE FROM trust_prelogin;DELETE FROM trust_requests;DELETE FROM trust_sessions;DELETE FROM trust_confirm;DELETE FROM connector_reservations;',
  );
  sql.exec("DELETE FROM console_meta WHERE k='invite'");
  stopAccepting(sql);
}
// A sign-in page of ChatGPT gets in only while the owner has the connection window open, on the PC or on a registered device.
// Requests made meanwhile have the kind 'window' and end with it at the latest.
const ACCEPT_MS = 300000;
const ACCEPT_MOST = 5;
const stopAccepting = (sql: SqlStorage) => sql.exec("DELETE FROM console_meta WHERE k='acceptUntil'");
export function acceptUntil(sql: SqlStorage) {
  const until = Number(sql.exec("SELECT v FROM console_meta WHERE k='acceptUntil'").toArray()[0]?.v ?? 0);
  return until > Date.now() && trustEnabled(sql) && !trustLocked(sql) ? until : 0;
}
const windowRequests = (sql: SqlStorage) => sql.exec(`SELECT r.id,r.code,c.destination FROM trust_requests r
  JOIN connector_consents c ON c.approval=r.id WHERE r.kind='window' AND r.state='pending' AND r.expires>? ORDER BY r.created`,
  Date.now()).toArray().map(({ id, code, destination }) => ({ id, code, ...(JSON.parse(String(destination)) as SignIn) }));
const accepting = (sql: SqlStorage) => {
  const until = acceptUntil(sql);
  // Time left, not a time of day: the two clocks may differ.
  return { left: until && until - Date.now(), requests: until ? windowRequests(sql) : [] };
};
/** Who asks for a connection and where the sign-in goes. An app without a verified domain has only the name it gives itself. */
export type SignIn = { app: string; verified: boolean; to: string };
export const signInText = (s: SignIn) => s.app + ' → ' + s.to;
export function browserAccess(sql: SqlStorage, device: string) {
  return sql.exec('SELECT name,access FROM trust_devices WHERE id=?', device).toArray()[0];
}
export const cleanName = (s: string) =>
  s
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 80);
function enqueue(sql: SqlStorage, kind: string, subject: string, name: string, most = 24, expiresAt = Date.now() + 300000) {
  const now = Date.now();
  sql.exec('DELETE FROM trust_requests WHERE expires<=?', now);
  const old = sql
    .exec('SELECT id,code,expires AS expiresAt,state FROM trust_requests WHERE kind=? AND subject=?', kind, subject)
    .toArray()[0];
  if (old)
    return old.state === 'pending'
      ? { id: String(old.id), code: String(old.code), expiresAt: Number(old.expiresAt) }
      : null;
  if (Number(sql.exec("SELECT COUNT(*) n FROM trust_requests WHERE kind=? AND state='pending'", kind).one().n) >= most) return null;
  const id = crypto.randomUUID();
  // This is a human comparison code. Decisions require a signed owner request with the full request ID.
  let code: string;
  do {
    code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  } while (sql.exec('SELECT 1 FROM trust_requests WHERE code=?', code).toArray().length);
  sql.exec("INSERT INTO trust_requests(id,kind,subject,name,code,created,expires,state) VALUES(?,?,?,?,?,?,?,'pending')", id, kind, subject, name, code, now, expiresAt);
  trustEvent(sql, 'request', name);
  return { id, code, expiresAt };
}
export function windowRequest(sql: SqlStorage, binding: string, name: string) {
  const until = acceptUntil(sql);
  return until ? enqueue(sql, 'window', binding, cleanName(name), ACCEPT_MOST, until) : null;
}
export function consumeConnector(sql: SqlStorage, id: string, binding: string) {
  if (!trustEnabled(sql) || trustLocked(sql)) return false;
  return !!sql
    .exec(
      `DELETE FROM trust_requests WHERE id=? AND kind='window' AND subject=? AND state='approved'
      AND expires>? RETURNING id`,
      id,
      binding,
      Date.now(),
    )
    .toArray().length;
}
// "Open the work console" in the settings of the PC: its link carries a token that registers the browser it opens in, once.
const INVITE_MS = 600000;
function takeInvite(sql: SqlStorage, hash: string) {
  const row = sql.exec("SELECT v FROM console_meta WHERE k='invite'").toArray()[0];
  const [saved, until] = row ? (JSON.parse(String(row.v)) as [string, number]) : ['', 0];
  if (saved !== hash || until <= Date.now()) return false;
  sql.exec("DELETE FROM console_meta WHERE k='invite'");
  return true;
}
function register(sql: SqlStorage, device: SqlStorageValue, name: string, access: string, now: number) {
  check(Number(sql.exec('SELECT COUNT(*) n FROM trust_devices').one().n) < 32, '기기를 최대 32개까지 등록할 수 있습니다.');
  sql.exec('INSERT INTO trust_devices(id,name,access,created,used) VALUES(?,?,?,?,?)', device, name, access, now, 0);
}
/** invite: the hash of the token in the link, '' without one. */
export function browserRequest(sql: SqlStorage, device: string, action: unknown, name: unknown, invite = '') {
  if (action === 'cancel') {
    sql.exec("DELETE FROM trust_requests WHERE kind='browser' AND subject=? AND state='pending'", device);
    return { state: 'new' };
  }
  if (browserAccess(sql, device)) return { state: 'approved' };
  if (action === 'request') {
    const label = typeof name === 'string' ? cleanName(name) : '';
    check(label, '기기 이름을 입력하세요.', 400);
    if (invite && takeInvite(sql, invite)) {
      sql.exec("DELETE FROM trust_requests WHERE kind='browser' AND subject=?", device);
      register(sql, device, label, 'approve', Date.now());
      trustEvent(sql, 'approve', label);
      return { state: 'approved' };
    }
    sql.exec("DELETE FROM trust_requests WHERE kind='browser' AND subject=? AND state='denied'", device);
    const pending = enqueue(sql, 'browser', device, label);
    check(pending, '대기 목록이 가득 찼습니다. 5분 뒤 다시 신청하세요.', 429);
    return { state: 'pending', code: pending.code, expiresAt: pending.expiresAt };
  }
  check(action === 'status', '잘못된 요청입니다.', 400);
  const row = sql
    .exec("SELECT state,code,expires FROM trust_requests WHERE kind='browser' AND subject=?", device)
    .toArray()[0];
  if (!row) return { state: 'new' };
  if (Number(row.expires) <= Date.now()) return { state: 'expired' };
  return row.state === 'pending' ? { state: 'pending', code: row.code, expiresAt: row.expires } : { state: 'denied' };
}

const id = z.string().min(1).max(2048);
const access = z.enum(['view', 'read', 'work', 'approve']);
export function confirmRequired(sql: SqlStorage) {
  return (
    trustEnabled(sql) && !!sql.exec("SELECT 1 FROM console_meta WHERE k='approvalPasskey' AND v='1'").toArray().length
  );
}
// What a registered device may do too, once its owner has confirmed it where confirmation is due (console.ts).
export const deviceCommand = z.union([
  z.strictObject({ action: z.enum(['accept', 'accept-close']) }),
  z.strictObject({ action: z.enum(['deny', 'remove']), id }),
  z.strictObject({ action: z.literal('approve'), id, access }),
  // A Dot gets its label here: it is part of what the owner confirms.
  z.strictObject({ action: z.literal('approve'), id, dot: z.string().min(1).max(64) }),
]);
type DeviceCommand = z.infer<typeof deviceCommand>;
const security = z.union([
  ...deviceCommand.options.map((o) => o.extend({ op: z.literal('security') })),
  z.strictObject({ op: z.literal('security'), action: z.literal('invite'), hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({
    op: z.literal('security'),
    action: z.enum(['lock', 'unlock', 'logout-all', 'require-passkey', 'optional-passkey']).optional(),
  }),
  // What the open connection window asks every few seconds: its requests, or how far the Dot it has just allowed is.
  z.strictObject({ op: z.literal('security'), action: z.literal('accept-status'), request: z.uuid().optional() }),
  z.strictObject({ op: z.literal('security'), action: z.enum(['disconnect', 'remove-passkey']), id }),
  z.strictObject({
    op: z.literal('security'),
    action: z.literal('recover'),
    password: z.string().max(256),
    confirmation: z.string().max(256),
  }),
]);
const proof = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  time: z.int(),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
function decode(s: string) {
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}
export type DeviceControls = {
  freeDots(): Promise<string[]>;
  /** Checks that the label is free, and gives what puts it on the request inside the transaction. */
  joinDot(request: string, dot: string): Promise<() => void>;
  dotState(request: string): Promise<{ label: string; connected: boolean; subscribed: boolean } | null>;
};
type Controls = DeviceControls & {
  reconcile(job: string, now: number): void;
  connectors(): { id: string; name: string }[];
  disconnect(id: string): boolean;
  reset(clear: boolean): void;
};
// A role change uses the same registered PC key and nonce ledger as other
// settings. It can never use a browser session.
export async function verifyRoleManagement(sql: SqlStorage, origin: string, payload: Record<string, unknown>, raw: unknown) {
  const signed = proof.parse(raw);
  return verifyManagement(sql, origin, payload, signed);
}

async function verifyManagement(sql: SqlStorage, origin: string, payload: Record<string, unknown>,
  management: z.infer<typeof proof>, readOnly = false) {
  const { key, time, nonce, signature } = management;
  const checkKey = () => {
    check(
      Math.abs(Date.now() - time) <= CLOCK_SKEW_MS && owner(sql)?.key === key,
      '주인 PC의 키와 시간을 확인하세요.',
      403,
    );
  };
  checkKey();
  const data = new TextEncoder().encode(JSON.stringify([origin, time, nonce, payload]));
  const valid = await crypto.subtle
    .importKey('raw', decode(key), 'Ed25519', false, ['verify'])
    .then((k) => crypto.subtle.verify('Ed25519', k, decode(signature), data))
    .catch(() => false);
  check(valid, '소유자 PC 서명을 확인하세요.', 403);
  checkKey();
  // It changes nothing and is asked every two seconds, so it is not written down: repeated within its two minutes, it only
  // gives the same view again.
  if (readOnly) return checkKey;
  const now = Date.now();
  sql.exec('DELETE FROM trust_nonces WHERE expires<=?', now);
  // The open security tab also polls every six seconds. Keep its signed
  // reads in one row. All commands still take the ordinary path. Its
  // expiry is exclusive, hence one more.
  let taken: boolean | undefined;
  if (payload.op === 'security' && !payload.action) {
    taken = !sql.exec('SELECT 1 FROM trust_nonces WHERE nonce=?', nonce).toArray().length
      ? pollNonce(sql, 'owner', nonce, time, now) : false;
  }
  check(
    taken ?? sql.exec('INSERT OR IGNORE INTO trust_nonces(nonce,expires) VALUES(?,?) RETURNING nonce', nonce, time + CLOCK_SKEW_MS + 1).toArray().length,
    '이미 사용한 요청입니다.',
    403,
  );
  return checkKey;
}

/** The commands the PC and a registered device share. prepare: what they need from outside, before the transaction. */
export async function prepareDevice(cmd: DeviceCommand, controls: DeviceControls) {
  return {
    free: cmd.action === 'accept' ? await controls.freeDots() : undefined,
    join: cmd.action === 'approve' && 'dot' in cmd ? await controls.joinDot(cmd.id, cmd.dot) : undefined,
  };
}
/** Inside the transaction. Returns the name for the record. */
export function applyDevice(sql: SqlStorage, cmd: DeviceCommand, { join }: Awaited<ReturnType<typeof prepareDevice>>) {
  const now = Date.now();
  // While access is locked a lost device can still be removed.
  check(cmd.action === 'remove' || !trustLocked(sql), '원격 접속이 잠겨 있습니다.');
  sql.exec('DELETE FROM trust_requests WHERE expires<=?', now);
  let name = '';
  switch (cmd.action) {
    case 'accept': {
      const until = now + ACCEPT_MS;
      sql.exec("INSERT OR REPLACE INTO console_meta(k,v) VALUES('acceptUntil',?)", String(until));
      // Those still waiting get the new time too, but never more than their sign-in has.
      sql.exec(`UPDATE trust_requests SET expires=MIN(?,(SELECT c.expires FROM connector_consents c WHERE c.approval=trust_requests.id))
        WHERE kind='window' AND state='pending'`, until);
      break;
    }
    case 'accept-close':
      stopAccepting(sql);
      sql.exec("DELETE FROM trust_requests WHERE kind='window' AND state='pending'");
      break;
    case 'approve':
    case 'deny': {
      const request = sql.exec("SELECT * FROM trust_requests WHERE id=? AND state='pending'", cmd.id).toArray()[0];
      check(request, '만료되거나 처리된 요청입니다.');
      name = String(request.name);
      if (cmd.action === 'deny') sql.exec("UPDATE trust_requests SET state='denied' WHERE id=?", cmd.id);
      else if (request.kind === 'window') {
        check(join && acceptUntil(sql), '연결 요청을 다시 확인하세요.', 400);
        join();
        // The page has a moment to go on. One connection for each time the owner opens the window: the others are refused.
        sql.exec("UPDATE trust_requests SET state='approved',expires=? WHERE id=?", now + 120000, cmd.id);
        sql.exec("UPDATE trust_requests SET state='denied' WHERE kind='window' AND state='pending'");
        stopAccepting(sql);
      } else {
        check('access' in cmd, '기기 권한을 선택하세요.', 400);
        register(sql, request.subject, name, cmd.access, now);
        sql.exec('DELETE FROM trust_requests WHERE id=?', cmd.id);
      }
      break;
    }
    case 'remove': {
      const row = sql.exec('DELETE FROM trust_devices WHERE id=? RETURNING name', cmd.id).toArray()[0];
      check(row, '이미 해제된 기기입니다.');
      name = String(row.name);
      sql.exec('DELETE FROM console_sessions WHERE hash IN (SELECT hash FROM trust_sessions WHERE device=?)', cmd.id);
      sql.exec('DELETE FROM trust_sessions WHERE device=?', cmd.id);
      sql.exec('DELETE FROM trust_prelogin WHERE device=?', cmd.id);
      break;
    }
  }
  if (cmd.action !== 'accept-close') trustEvent(sql, cmd.action, name);
}
const waitingBrowsers = (sql: SqlStorage) => sql.exec(`SELECT id,name,code,created AS createdAt,expires AS expiresAt FROM trust_requests
  WHERE kind='browser' AND state='pending' AND expires>? ORDER BY created DESC`, Date.now()).toArray();
const devices = (sql: SqlStorage) =>
  sql.exec('SELECT id,name,access,created AS createdAt,used AS lastUsed FROM trust_devices ORDER BY created DESC').toArray();
/** Browsers that wait to be let in, for the mark in the console. */
export const waitingCount = (sql: SqlStorage) => waitingBrowsers(sql).length;
/** What a registered device sees under "Devices" and in the connection window. */
export const deviceView = (sql: SqlStorage, self: string) => ({
  requests: waitingBrowsers(sql),
  devices: devices(sql).map((d) => ({ ...d, self: d.id === self })),
  accept: accepting(sql),
  confirm: confirmWay(sql),
});

// A registered device confirms each thing it lets in: with a passkey or the master password, for the exact request it sends
// next. Whoever holds the unlocked phone for a moment has neither.
const CONFIRM_MS = 30000;
export const confirmWay = (sql: SqlStorage) => confirmRequired(sql) ? 'passkey'
  : sql.exec('SELECT 1 FROM console_passkeys LIMIT 1').toArray().length ? 'either' : 'password';
export function giveConfirmation(sql: SqlStorage, session: string, digest: string, job = '', message = '') {
  const now = Date.now();
  sql.exec('DELETE FROM trust_confirm WHERE expires<=?', now);
  sql.exec('INSERT OR REPLACE INTO trust_confirm(hash,job,message,digest,expires) VALUES(?,?,?,?,?)', session, job, message, digest, now + CONFIRM_MS);
}
/** Used up by asking. */
export const confirmed = (sql: SqlStorage, session: string, digest: string, job = '', message = '') =>
  !!sql.exec('DELETE FROM trust_confirm WHERE hash=? AND job=? AND message=? AND digest=? AND expires>? RETURNING message',
    session, job, message, digest, Date.now()).toArray().length;

export async function securityAdmin(
  sql: SqlStorage,
  origin: string,
  raw: Record<string, unknown>,
  installSecret: string,
  controls: Controls,
  commit: (fn: () => Response) => Response,
) {
  const { management, ...payload } = raw;
  const p = proof.safeParse(management),
    input = security.safeParse(payload);
  check(p.success && input.success, 'PC 관리 서명과 요청을 확인하세요.', 403);
  const cmd = input.data;
  const checkKey = await verifyManagement(sql, origin, payload, p.data, cmd.action === 'accept-status');
  if (cmd.action === 'accept-status')
    return Response.json({ ok: true, locked: trustLocked(sql), accept: accepting(sql),
      ...(cmd.request !== undefined && { dot: await controls.dotState(cmd.request) }) });
  const shared = cmd.action === 'accept' || cmd.action === 'accept-close' || cmd.action === 'approve' || cmd.action === 'deny' ||
    cmd.action === 'remove' ? cmd : null;
  const prepared = shared && await prepareDevice(shared, controls);
  let replacement: Awaited<ReturnType<typeof prepareMaster>> | undefined;
  if (cmd.action === 'recover') {
    const pw = cmd.password;
    check(
      pw === cmd.confirmation &&
        pw.trim() &&
        [...pw].length >= 16 &&
        [...pw].length <= 128 &&
        !/[\uD800-\uDFFF\r\n\0]/u.test(pw),
      '새 비밀번호를 16~128자로 입력하고 확인하세요.',
      400,
    );
    check(
      !(installSecret && (await safeEqual(pw, installSecret))) && !(await matches(master(sql), pw)),
      '새 비밀번호를 사용하세요.',
      400,
    );
    replacement = await prepareMaster(pw);
  }
  return commit(() => {
    checkKey();
    const now = Date.now();
    sql.exec('DELETE FROM trust_requests WHERE expires<=?', now);
    let name = '';
    if (shared) applyDevice(sql, shared, prepared!);
    else switch (cmd.action) {
      case 'invite':
        sql.exec("INSERT OR REPLACE INTO console_meta(k,v) VALUES('invite',?)", JSON.stringify([cmd.hash, now + INVITE_MS]));
        break;
      case 'lock': {
        sql.exec('UPDATE trust_owner SET locked=1');
        controls.reset(false);
        sql.exec("UPDATE console_approvals SET state='cancelled' WHERE state IN ('pending','approved')");
        // Leave uncertain tasks visible. Locking access cannot establish an unknown execution outcome.
        const cancelled = sql.exec(
          "UPDATE console_tasks SET state='cancelled',updated=? WHERE state IN ('awaiting','queued','claimed','started','pc_wait') RETURNING job",
          now,
        ).toArray();
        for (const job of new Set(cancelled.map(t=>String(t.job)))) controls.reconcile(job, now);
        sql.exec(
          "UPDATE deliveries SET state='cancelled' WHERE state IN ('pending','pc_wait') AND event_id IN (SELECT 'evt_'||id FROM console_tasks WHERE state='cancelled')",
        );
        break;
      }
      case 'unlock':
        sql.exec('UPDATE trust_owner SET locked=0');
        break;
      case 'logout-all':
        controls.reset(false);
        break;
      case 'require-passkey':
        check(sql.exec('SELECT 1 FROM console_passkeys LIMIT 1').toArray().length, '패스키를 먼저 등록하세요.');
        sql.exec("INSERT OR REPLACE INTO console_meta(k,v) VALUES('approvalPasskey','1')");
        sql.exec('DELETE FROM trust_confirm');
        break;
      case 'optional-passkey':
        sql.exec("DELETE FROM console_meta WHERE k='approvalPasskey'");
        sql.exec('DELETE FROM trust_confirm');
        break;
      case 'recover':
        sql.exec("DELETE FROM console_meta WHERE k='approvalPasskey'");
        controls.reset(true);
        sql.exec('DELETE FROM trust_devices');
        saveMaster(sql, replacement!);
        break;
      case 'remove-passkey': {
        check(
          !confirmRequired(sql) || Number(sql.exec('SELECT COUNT(*) n FROM console_passkeys').one().n) > 1,
          '먼저 승인 시 패스키 확인을 끄세요.',
        );
        const row = sql.exec('DELETE FROM console_passkeys WHERE id=? RETURNING name', cmd.id).toArray()[0];
        check(row, '이미 삭제된 패스키입니다.');
        name = String(row.name);
        sql.exec('DELETE FROM console_sessions WHERE passkey_id=?', cmd.id);
        sql.exec('DELETE FROM trust_prelogin WHERE passkey=?', cmd.id);
        break;
      }
      case 'disconnect':
        check(controls.disconnect(cmd.id), '연결을 확인하세요.');
        name = cmd.id;
        break;
    }
    if (!shared && cmd.action && cmd.action !== 'invite') trustEvent(sql, cmd.action, name);
    if (cmd.action === 'accept' || cmd.action === 'accept-close')
      return Response.json({ ok: true, locked: trustLocked(sql), accept: accepting(sql), ...(prepared?.free && { free: prepared.free }) });
    return Response.json({
      ok: true,
      configured: !!master(sql),
      locked: trustLocked(sql),
      confirmPasskey: confirmRequired(sql),
      requests: waitingBrowsers(sql),
      devices: devices(sql),
      passkeys: sql.exec('SELECT id,name FROM console_passkeys ORDER BY created_at DESC').toArray(),
      events: sql.exec('SELECT at,action,name FROM trust_events ORDER BY rowid DESC LIMIT 60').toArray(),
      connectors: controls.connectors(),
      accept: accepting(sql),
    });
  });
}
