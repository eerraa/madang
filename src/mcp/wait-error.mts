// Classifies an exception thrown across the mailbox Durable Object's wait RPC. Semantic refusals come
// back as Outcome values and never reach this module. The result and the log line carry only fixed
// categories, booleans and elapsed time: no error messages, IDs or user content.

export type WaitFailureReason = 'reset' | 'overloaded' | 'transient' | 'unknown';
export interface WaitFailure { reason: WaitFailureReason; retryable?: boolean }

// Cloudflare's message for a Durable Object reset by a code update, matched whole.
const RESET_MESSAGE = /^Durable Object reset because its code was updated\.$/;

function field(e: unknown, key: string): unknown {
  if ((typeof e !== 'object' && typeof e !== 'function') || e === null) return undefined;
  try { return (e as Record<string, unknown>)[key]; } catch { return undefined; }
}

export function classifyWaitError(e: unknown): WaitFailure {
  const retryable = field(e, 'retryable');
  if (field(e, 'overloaded') === true) return { reason: 'overloaded', retryable: false };
  const message = field(e, 'message');
  if (field(e, 'durableObjectReset') === true || (typeof message === 'string' && RESET_MESSAGE.test(message)))
    return { reason: 'reset', retryable: retryable !== false };
  if (retryable === true) return { reason: 'transient', retryable: true };
  return retryable === false ? { reason: 'unknown', retryable: false } : { reason: 'unknown' };
}

/** The Outcome error a failed wait returns; toolResult turns it into the MCP error text. */
export function waitFailureOutcome(f: WaitFailure): { error: { code: number; message: string; data: Record<string, unknown> } } {
  return {
    error: {
      code: -32603,
      message: 'mailbox_wait_failed',
      data: { source: 'mailbox', reason: f.reason, ...(f.retryable !== undefined && { retryable: f.retryable }) },
    },
  };
}

export function logWaitFailure(f: WaitFailure, elapsedMs: number): void {
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0;
  console.warn('mail_wait failed', { reason: f.reason, retryable: f.retryable ?? null, elapsedMs: ms });
}
