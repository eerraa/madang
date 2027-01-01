import { DOT_ROOT_ID } from '../dot/workers.mts';
import { JOB, type Principal } from './core';

export const CONTROL_PREFIX = '~agent/';
export const controlJob = (id:SqlStorageValue) => CONTROL_PREFIX + id;

export type Channel = 'room' | 'ordinary' | 'agent-control';
export type Actor = 'owner' | 'lead' | 'agent' | 'dot';
export function actor(principal: Principal, keyId?: string): Actor {
  if (principal === 'cloud') return 'dot';
  if (principal === 'local') return 'agent';
  return keyId ? 'lead' : 'owner';
}
export function channel(job:string, registered:boolean): Channel | null {
  if (JOB.test(job)) return registered ? 'room' : 'ordinary';
  return job.startsWith(CONTROL_PREFIX) && DOT_ROOT_ID.test(job.slice(CONTROL_PREFIX.length)) ? 'agent-control' : null;
}
