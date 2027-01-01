import type {MailService} from '../mailbox';
import {dotStarts} from '../console-api/agent';
import {consoleHosts} from '../console-api/host';
import {consolePolicy} from '../console-api/policy';
import {managedReference} from '../work/store';
import {reserveLabel} from '../access/keys';
import {one} from '../storage/rows';

export function ownerRules(s:MailService) {
  const audit=(action:string,data:Record<string,unknown>)=>s.audit('pc',action,data,'ok');
  return {policy:consolePolicy(s.sql,{audit,isLive:()=>false,enabled:()=>false}),
    hosts:consoleHosts(s.sql,{audit,reserve:(label,room)=>reserveLabel(s,label,[room],Date.now())},s.dots)};
}
// Whether what a lead asks for may go to a Dot now, as if the owner sent it from the Console.
export const ownerStarts=(s:MailService)=>dotStarts(s.sql,s.dots);

// What a Dot may do on the PC is set in Ilson. Madang only keeps which tasks may do more than read: theirs have a row.
export function pinDotTask(s:MailService,job:string,id:string,readOnly=false) {
  if(!readOnly)s.sql.exec("INSERT INTO console_modes(id,job,mode) VALUES(?,?,'dot')",id,job);
}
export const dotReads=({sql}:Pick<MailService,'sql'>,task:SqlStorageValue)=>
  managedReference(sql,task) || !one(sql,'SELECT 1 FROM console_modes WHERE id=?',task);
