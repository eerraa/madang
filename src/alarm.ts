import type {MailService} from './mailbox';
import {DAY} from './mail/core';
import {dueLooks} from './dot/look';
import {nextQuietDue} from './dot/quiet';
import {nextSeatDue} from './dot/seat';
import {openControls} from './dot/silent';
import {nextTeamDue} from './dot/team';
import {nextTendDue} from './dot/tend';
import {pendingConsoleControls} from './dot/queue';

// When the next open control ends, or something is to be done about a Dot that does not answer.
export function nextControlDue(s:MailService){
  const open=openControls(s);
  const review=s.get('control_pause')==='1'?null:s.sql.exec(`SELECT MIN(p.again) AS due ${dueLooks}`).toArray()[0].due;
  return Math.min(Number(review??Infinity),nextTendDue(s,open),...open.map(({due})=>due));
}

// The daily limit of the free plan refuses every read for hours, and with it the way to know what is due. Setting an alarm may still
// work, so the next look is LATER. Where that is refused as well, the next request that goes through sets it (keepAlarm).
// IDLE: an alarm is set even while nothing is due, so that none at all means that it was lost.
const LATER = 5 * 60_000, IDLE = 7 * DAY;

async function wakeBy(s: MailService, at: number): Promise<void> {
  const cur = await s.ctx.storage.getAlarm();
  if (cur === null || cur > at) await s.ctx.storage.setAlarm(Math.max(at, Date.now()));
}
export const lookLater = (s: MailService) => wakeBy(s, Date.now() + LATER);

export async function armAlarm(s: MailService): Promise<void> {
  try {
    // Take the minimum in each source first: del_due can seek to the first pending delivery, even with a long retry queue.
    const due = s.sql.exec(`SELECT (SELECT MIN(next_at) FROM deliveries WHERE state='pending') AS delivery,
      (SELECT MIN(d.expires) ${pendingConsoleControls}) AS control`).toArray()[0];
    const next = Math.min(...[due.delivery,due.control,nextControlDue(s),nextSeatDue(s),nextTeamDue(s),nextQuietDue(s)].map(n=>n==null ? Infinity : Number(n)));
    await wakeBy(s, Math.min(next, Date.now() + IDLE));
    s.armed = true;
  } catch (error) {
    s.armed = false;
    await lookLater(s).catch(() => {});
    throw error;
  }
}

/** After a request that went through. It looks only while the alarm may be lost: once the object has started, and after a failure. */
export async function keepAlarm(s: MailService): Promise<void> {
  if (s.armed) return;
  try {
    const at = s.armed === false ? null : await s.ctx.storage.getAlarm();
    // The limit may have come between saving a start and setting its alarm. Asked like this, it reads no row while nothing waits.
    const first = at !== null && at > Date.now() && s.sql.exec("SELECT next_at FROM deliveries WHERE state='pending' ORDER BY next_at LIMIT 1").toArray()[0];
    if (at === null || first && Number(first.next_at) < at) await armAlarm(s);
    else s.armed = true;
  } catch { /* The next request tries again. */ }
}
