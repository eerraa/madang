import { DurableObject } from 'cloudflare:workers';
import { openStorage } from './storage/open';
import { NEEDS_GRANTS } from './mail/core';
import { heartbeat } from './console-api/state.mts';
import { adoptOwner, trustEnabled } from './access/trust';
import { resetAccess } from './console-api/auth';
export { KINDS, type Env, type DotRole, type DotConnection, type DotGrant, type Principal, type Outcome, type RpcError, type KeyCheck, type LeadTransition } from './mail/core';
import { verifyKey } from './access/keys';
import { DotGrants, configuredDots, dotVersion, stopDot, revokeCloud, reserveDot, restoreCloud, checkOwner, rememberConsent, forgetConsent, finishConsent, consentState, authGate } from './dot/connections';
import { subscribe, unsubscribe } from './mail/subscriptions';
import { runAlarm } from './mail/deliveries';
import { waitMail } from './mail/wait';
import { readMail } from './mail/read';
import { sendMail } from './mail/write';
import { mailAdmin } from './admin';
import { consoleFetch } from './console-api/service';
import { type DotConnection, Env, Waiter } from './mail/core';
import { dotLabels } from './dot/labels.mts';
import { DotActivity } from './dot/activity.mts';
import { armAlarm, keepAlarm } from './alarm';
import { mailStatus } from './rooms/status';

export class MailService {
  sql: SqlStorage;
  grants = new DotGrants(this);
  /** mail_wait calls parked in this instance; send() wakes the ones the new message is addressed to. */
  waiters = new Set<Waiter>();
  activity = new DotActivity();
  // A cloud call parked here can outlive both revocation and a new approval under the same label.
  versions: Map<string, string>;
  readonly dots: string[];
  readonly dotIn: string;
  /** Whether the next alarm is known to be set (alarm.ts). Unknown when the object has just started. */
  armed?: boolean;

  constructor(readonly ctx:DurableObjectState, readonly env:Env) {
    this.dots = dotLabels(env.DOT_LABELS);
    // LABEL admits no quotes or SQL syntax outside the quoted literal.
    this.dotIn = '(' + this.dots.map(label => "'" + label + "'").join(',') + ')';
    this.sql = ctx.storage.sql;
    openStorage(this);
    adoptOwner(this.sql, env.OWNER_KEY, () => resetAccess(this.sql, false));
    // Only continuously configured labels keep their grants. A label added back gets
    // a fresh version even if the old grant is still in KV or awaiting code exchange.
    const saved = this.get('dot_versions');
    const previous = new Map<string, string>(saved ? JSON.parse(saved) : []);
    this.versions = new Map(this.dots.map(label => [label, previous.get(label) ?? crypto.randomUUID()]));
    const current = JSON.stringify([...this.versions]);
    if (saved !== current) this.ctx.storage.transactionSync(() => {
      for (const label of previous.keys()) if (!this.versions.has(label)) stopDot(this, label);
      this.set('dot_versions', current);
    });
  }
  // ---------- small helpers ----------

  get(k: string): string | null {
    const r = this.sql.exec('SELECT v FROM state WHERE k=?', k).toArray()[0];
    return r ? String(r.v) : null;
  }
  set(k: string, v: string | number): void {
    this.sql.exec('INSERT INTO state(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v));
  }
  /** For what no answer to an open Console page is made of. */
  note(k: string, v: string | number): void {
    heartbeat(this.sql, () => this.set(k, v));
  }
  audit(principal: string | null, action: string, detail: unknown, result: string): void {
    heartbeat(this.sql, () => this.sql.exec(
      'INSERT INTO audit(at,principal,action,detail,result) VALUES(?,?,?,?,?)',
      Date.now(),
      principal,
      action,
      detail === undefined ? null : JSON.stringify(detail).slice(0, 500),
      result,
    ));
  }
}

/** What a function of the service takes after the service itself. */
type Args<F> = F extends (service: MailService, ...args: infer A) => unknown ? A : never;

const kept = async <T>(s: MailService, request: T | Promise<T>): Promise<T> => {
  const result = await request;
  await keepAlarm(s);
  return result;
};

// Only these methods cross the Durable Object RPC boundary.
export class Mailbox extends DurableObject<Env> {
  private service = new MailService(this.ctx,this.env);
  async consoleProofRequired() { return trustEnabled(this.service.sql); }
  async denyAgentReport() {
    this.service.audit('cloud','send',{error:'agent_report_invalid',reason:'invalid_schema'},'denied');
  }
  async verifyKey(...args:Args<typeof verifyKey>) { return verifyKey(this.service, ...args); }
  async fetch(...args:Args<typeof consoleFetch>) { return kept(this.service, consoleFetch(this.service, ...args)); }
  async send(...args:Args<typeof sendMail>) {
    const result = await sendMail(this.service, ...args);
    // A Dot agent's answer moves the time its control ends by itself, and may queue the next control.
    await ('ok' in result && args[0] === 'cloud' ? armAlarm : keepAlarm)(this.service);
    return result;
  }
  async wait(...args:Args<typeof waitMail>) { return kept(this.service, waitMail(this.service, ...args)); }
  async read(...args:Args<typeof readMail>) { return kept(this.service, readMail(this.service, ...args)); }
  async status(...args:Args<typeof mailStatus>) {
    const [principal, input, keyId, , connection] = args;
    const grants = principal === 'pc' && !keyId && !input.job ? await this.service.grants.live(undefined, true) : undefined;
    return kept(this.service, mailStatus(this.service, principal, input, keyId, grants, connection));
  }
  async admin(...args:Args<typeof mailAdmin>) {
    const [action, input, keyId] = args;
    delete input.grants;
    if (NEEDS_GRANTS.has(action)) {
      const dot = action.startsWith('dot-') && typeof input.dot === 'string' ? input.dot : undefined;
      input.grants = await this.service.grants.live(dot);
    }
    return kept(this.service, mailAdmin(this.service, action, input, keyId));
  }
  async configuredDots(...args:Args<typeof configuredDots>) { return configuredDots(this.service, ...args); }
  async dotVersion(dot: string, connection?: DotConnection) {
    if (connection && (connection.dot !== dot || !await this.service.grants.authenticate(connection))) return null;
    return dotVersion(this.service, dot);
  }
  async noteGrant(grant: Parameters<DotGrants['written']>[0]) { this.service.grants.written(grant); }
  async endGrant(id: string) { await this.service.grants.end(id); }
  async revokeCloud(...args:Args<typeof revokeCloud>) { return revokeCloud(this.service, ...args); }
  async reserveDot(...args:Args<typeof reserveDot>) { return reserveDot(this.service, ...args); }
  async restoreCloud(...args:Args<typeof restoreCloud>) { return restoreCloud(this.service, ...args); }
  async checkOwner(...args:Args<typeof checkOwner>) { return checkOwner(this.service, ...args); }
  async rememberConsent(...args:Args<typeof rememberConsent>) { return rememberConsent(this.service, ...args); }
  async forgetConsent(...args:Args<typeof forgetConsent>) { return forgetConsent(this.service, ...args); }
  async finishConsent(...args:Args<typeof finishConsent>) { return finishConsent(this.service, ...args); }
  async consentState(...args:Args<typeof consentState>) { return consentState(this.service, ...args); }
  async authGate(...args:Args<typeof authGate>) { return authGate(this.service, ...args); }
  async subscribe(...args:Args<typeof subscribe>) { return subscribe(this.service, ...args); }
  async unsubscribe(...args:Args<typeof unsubscribe>) { return unsubscribe(this.service, ...args); }
  async alarm(...args:Args<typeof runAlarm>) { return runAlarm(this.service, ...args); }
  webSocketMessage(ws: WebSocket) { ws.close(1008, 'Notifications only'); }
  webSocketClose(ws: WebSocket) { try { ws.close(1000); } catch { /* Already closed. */ } }
  webSocketError(ws: WebSocket) { try { ws.close(1011); } catch { /* Already closed. */ } }
}
