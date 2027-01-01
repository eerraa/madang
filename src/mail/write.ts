import { Principal, Outcome, canonical } from './core';
import type { MailService } from '../mailbox';
import { normalizeAgentResult } from '../dot/workers.mts';
import { sha256Hex } from './webhook';
import { mailIdentityFields, storeMessage } from './store';
import {agentReply} from '../dot/reply';
import {maybeCleanup} from '../cleanup';

export async function sendMail(s: MailService, principal: Principal, input: Record<string, unknown>, keyId?: string, dot = 'dot'): Promise<Outcome<Record<string, unknown>>> {
  const before = s.versions.get(dot);
  const fields = mailIdentityFields(input);
  // The only await comes first. Every check of room, key and limits below runs in the same synchronous
  // step as the insert, so a room cannot close or a key be revoked between the check and the write.
  const agentResult = input.agentResult == null ? undefined : normalizeAgentResult(input.agentResult);
  const strictDone = input.strictDone ?? undefined;
  const hash = await sha256Hex(canonical({ ...fields,
    ...(agentResult !== undefined && {agentResult}),
    ...(strictDone !== undefined && {strictDone}) }));
  const sent = storeMessage(s, principal, input, keyId, dot, before, hash, agentReply);
  if ('ok' in sent && !sent.ok.duplicate) maybeCleanup(s, Date.now());
  return sent;
}
