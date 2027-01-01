// The Worker's way to the one Durable Object that holds everything.
import type {Env,DotGrant,DotConnection,KeyCheck,Outcome,Principal} from './mailbox';
import {env as moduleEnv} from 'cloudflare:workers';
import type {AdminAction} from './mcp/contracts';
import type {SignIn} from './access/trust';

export const ORIGIN = String((moduleEnv as unknown as Env).PUBLIC_ORIGIN).replace(/\/$/, '');

export const RESOURCE = `${ORIGIN}/mcp`;

export type Json = Record<string, unknown>;

/** The Durable Object's RPC surface, typed plainly (the generated RPC types collapse the Outcome union). */
interface MailboxApi {
  denyAgentReport(): Promise<void>;
  send(p: Principal, input: Json, keyId?: string, dot?: string): Promise<Outcome<Json>>;
  read(p: Principal, input: Json, keyId?: string, dot?: string): Promise<Outcome<Json>>;
  status(p: Principal, input: Json, keyId?: string, grants?: DotGrant[], connection?: DotConnection): Promise<Outcome<Json>>;
  admin(action: AdminAction, input: Json, keyId?: string): Promise<Outcome<Json>>;
  wait(p: Principal, input: Json, keyId?: string, dot?: string): Promise<Outcome<Json>>;
  verifyKey(token: string, session: string | null): Promise<KeyCheck>;
  revokeCloud(dot?: string): Promise<Outcome<Json>>;
  configuredDots(): Promise<string[]>;
  dotVersion(dot: string, connection?: DotConnection): Promise<string | null | false>;
  noteGrant(grant: DotGrant & {expiresAt: number}): Promise<void>;
  endGrant(id: string): Promise<void>;
  reserveDot(dot: string, version: string, request: string | null, binding: string): Promise<boolean>;
  rememberConsent(handle: string, cookie: string, requestHash: string, signIn: SignIn, scopes: string[]): Promise<'password' | 'locked' | 'closed' | 'full' | { code: string }>;
  forgetConsent(handle: string): Promise<void>;
  consentState(handle: string, cookies: string): Promise<'pending' | 'approved' | 'denied' | 'expired'>;
  finishConsent(handle: string, cookies: string, scopes: string[]): Promise<{ dot: string; version: string; request: string; binding: string } | null>;
  restoreCloud(): Promise<void>;
  checkOwner(ip: string, password: string): Promise<string>;
  authGate(ip: string, kind: 'view' | 'fail', record: boolean): Promise<boolean>;
  subscribe(p: Principal, grantId: string, params: Json, dot?: string): Promise<Outcome<Json>>;
  unsubscribe(p: Principal, params: Json, dot?: string): Promise<Outcome<Json>>;
}

export function mailbox(env: Env): MailboxApi {
  return env.MAILBOX.get(env.MAILBOX.idFromName('main')) as unknown as MailboxApi;
}
