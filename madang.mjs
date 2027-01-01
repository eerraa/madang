#!/usr/bin/env node
// madang: PC client for the madang Worker.
// Config: MADANG_URL (MCP endpoint, default <home>/url). <home> is MADANG_HOME, else ~/.madang/client.
// Keys are read from files only; they are never taken from arguments or printed.
//
// For local command help, run madang help or madang help <command>.
// Credentials for commands that use the mailbox:
//   ILSON_AGENT set, nonempty  only the binding of ilson:<connection UUID>/<agent id>, even in the bridge.
//                             No --root. --as can only confirm the bound label. mail requires this harness.
//   Otherwise:
//   --root                    the root PC key from MADANG_KEY_FILE or <home>/pc-key; nothing else reads that file
//   otherwise a key file      chosen by --as <label>, then MADANG_AGENT, then the binding of this session's
//                             T3CODE_THREAD_ID, PASEO_AGENT_ID or Codex thread id (CODEX_THREAD_ID in a shell). The mcp
//                             bridge of a Codex client uses only the threadId Codex sends with each tool call, never
//                             T3CODE_THREAD_ID or PASEO_AGENT_ID. With none of these it stops before any network call
//                             and names the session's host id so the lead can enroll it.
//                             A label named by MADANG_AGENT (or by --as of the mcp bridge) is standing configuration,
//                             so it never follows a key that was bound to other sessions: such a key is refused.
//   Key files: <home>/keys/<keyId>.json (agent or lead keys). Bindings: <home>/bindings/<sha256(host:id)>.json -> keyId.
//
//   madang send --to sub1 --kind INSTRUCTION --job pilot3 --body "..." [--body-file f] [--crid id] [--supersedes m12] [--reply-to m9] [--from watcher]
//   madang send ... --job j --wait [--full] [--after N] [--timeout SECONDS] [--idle MINUTES]
//                                             report and wait in one call so the agent never stops listening
//   madang send ... --job j --to <label> --wait-reply [--timeout SECONDS] [--undelivered-after SECONDS]
//                                             a lead can run this in the background and hear when the agent answers
//   madang read [--full] [--for <label>] [--job j] [--after N] [--limit 20] [--view room|handover]
//                                             --for defaults to pc with the root key or a lead key, to the key's label with an agent key
//   madang wait [--full] [--for <label>] [--job j] [--after N] [--timeout SECONDS] [--idle MINUTES]
//                                             print one result on mail, release or timeout (default 3300 s) and exit; it stores
//                                             nothing: inbox read and wait give the next command in next (null on release),
//                                             so an agent need not remember the command or its position
//   madang wait --job j --instruction m1,m2 [--full] [--after N] [--timeout SECONDS]
//   madang status --job j --instruction m1 [--full]
//   madang mail read|wait|send|status ...            restricted ilson program entry (see mailArgs for its options)
//   madang run [--as <label>] --job j [--after N] [--timeout SECONDS] -- <command> [args...]
//                                             collect mail while the command runs; a superseding PC instruction that stands, or a RELEASE that releases, stops it
//   madang watch [--for <label>] [--job j] [--interval 10]  one line per new message; cursor kept in <home>/cursor-<for>[@<job, / as ~>.<hash>]
//                                             an agent key, and a lead key without the "*" scope, must name --job; only network
//                                             and server failures are retried: a refusal or a rejected request stops it
//   madang status [--job j] [--full]
//   madang doctor --job <job> [--full]       bound lead only, read-only room and outstanding work check
//   madang work summary --job j [--parent runId] [--state s] [--limit N] [--cursor N] [--root]
//   madang work read --job j --run runId [--after N] [--limit N] [--max-bytes N] [--root]
//   madang work assign|answer|resume|accept|withdraw|replace-submission --job j --request id [--root] < input.json
//   madang work record-loss --job j --request id --root < input.json
//   madang work maintenance [--paused true|false] [--attempt id --effect-review "..."] --root
//                                             managed work (mail_admin work-*, dot-worker-maintenance); stdin holds one JSON
//                                             object of the other request fields; without --root only this session's automatic
//                                             single-room lead lease is used
//   madang dot list|spawn|send|check|retire ...   background workers (see cli/dot-worker.mjs)
//                                             spawn: new gpt-6.2-astra or gpt-6.2-sol workers, which the Dot starts itself
//   madang room register <job> [--note "..."] [--continues <old job>] [--project <folder> | --no-project] [--full] | room update <job> --note "..."
//   madang room plan [--project <folder>] [--body-file <file> --revision <n>]    the plan of this folder's project, for the next lead
//   madang room list [--state open|closed|archived] [--cursor N] [--full] | room close <job> [--force] [--full] | room reopen <job> | room status <job> [--full]
//   madang room archive <job> [--dry-run] --root    save a closed room to <archive dir>/rooms/<job, / as ~>.jsonl, verify, confirm
//                                             in a room: send --to room posts quietly, --to <label> reaches that inbox
//   madang lead issue --label <name> --rooms <job[,project/*]|*> [--ttl 24] [--note "..."] [--bind t3:<id>|paseo:<id>|codex:<id>] --root
//   madang lead return --label <name> --root     normal end of an active manual lead
//   madang lead revoke --label <name> --root
//   madang key issue --label <agent> --rooms <job[,project/*]> [--ttl 24] [--note "..."] [--bind first|t3:<id>|paseo:<id>|codex:<id>|ilson:<id>]
//                                             first: the server binds the key to the first session to use it (CLI only)
//   madang key bind --label <agent> --to t3:<id>|paseo:<id>|codex:<id>|ilson:<id> | key list [--label l] [--after-key id] | key revoke --label <agent> or --id <keyId>
//   madang key rooms --label <agent> [--add a,b] [--remove c] | madang label release --label <x> --root
//                                             issuing never prints the token; revoking removes the local key file (a session still
//                                             bound to it is told to ask the lead again)
//   madang mcp [--as <agent>]                stdio MCP server for a local agent (never loads the root key); finds the key
//                                             through --as, MADANG_AGENT, or the binding of T3CODE_THREAD_ID / PASEO_AGENT_ID;
//                                             for a Codex client, the binding of the thread id of each call and no other
//   madang agent add <label> --job <job> [--bind first|t3:<id>|paseo:<id>|codex:<id>|ilson:<id>] [--ttl 24] [--note "..."]
//                                             a new agent key for one room (key issue-unused; --bind first by default)
//   madang agent list --job <job>            active agent keys covering the room
//   madang agent remove --job <job> (--key <keyId> | <label>)   revoke one active agent key scoped to exactly that room
//   madang agent brief <label> --job <job> [--via ilson]   a paste-ready worker brief (never a token)
//   madang dot enable|disable <label> --root  turn background workers on or off for a Dot with exactly one active
//                                             connection; reads the current revision from root mail_status first; never uses
//                                             the PC's own key, so on a server made with the Windows app change it in This PC settings
//   madang admin audit|deliveries [--limit N] | subscriptions | counters | archive-status
//   madang admin revoke-cloud [--dot <label>] --root   disconnect one Dot, or all when --dot is absent
//   madang admin subscription-extend --id <subscription id> [--days 30] --root   keep one of ChatGPT's event subscriptions alive
//   madang admin subscription-stop --id <subscription id> --root                 end one: mail to that label no longer wakes that conversation
//   madang archive [--up-to N] [--dry-run] --root   save due mail to <archive dir>/<from>-<to>.jsonl, verify, then free it
//                                             (archive dir: MADANG_ARCHIVE_DIR, default ./archive next to this script)
//
// One module per command in cli/; this file reads the command line and starts one.

import { adminCommand, labelCommand } from './cli/admin.mjs';
import { agentCommand } from './cli/agents.mjs';
import { globalArchive } from './cli/archive.mjs';
import { CLIENT_VERSION, args, client, print } from './cli/base.mjs';
import { bridge } from './cli/bridge.mjs';
import { call } from './cli/call.mjs';
import { acquireLead, ilson, leadPriorKeyId, leadSession } from './cli/credentials.mjs';
import { checkLead, doctor } from './cli/doctor.mjs';
import { dotCommand } from './cli/dot-role.mjs';
import { OVERVIEW, checkOrdinaryArgs, helpTopics, showHelp } from './cli/help.mjs';
import { keyCommand, leadCommand } from './cli/keys.mjs';
import { mailArgs, readCommand, sendCommand, statusCommand, waitMail, watchCommand } from './cli/mail.mjs';
import { roomCommand } from './cli/rooms.mjs';
import { runCommand } from './cli/run.mjs';
import { workCommand } from './cli/work.mjs';
import { clientHome } from './data-home.mjs';

const COMMANDS = {
  send: (a, { restricted }) => sendCommand(a, restricted),
  read: readCommand,
  wait: waitMail,
  watch: watchCommand,
  status: statusCommand,
  room: roomCommand,
  key: keyCommand,
  lead: leadCommand,
  label: labelCommand,
  archive: globalArchive,
  dot: dotCommand,
  agent: agentCommand,
  admin: adminCommand,
  mcp(a) {
    // The bridge never loads the root key; --root is ignored here.
    if (a.root) process.stderr.write('madang mcp: --root is ignored; the bridge only uses agent or lead key files\n');
    return bridge(a.as ?? '');
  },
};

async function main() {
  const [verb, ...rest] = process.argv.slice(2);
  const topics = helpTopics(verb, rest);
  if (topics !== null) return showHelp(topics);
  if (!verb) { console.error(OVERVIEW); process.exitCode = 2; return; }
  if (verb === '--version' && !rest.length) return console.log(CLIENT_VERSION);
  client.home = clientHome();
  if (verb === 'doctor') return doctor(rest);
  if (verb === 'dot' && ['list', 'spawn', 'send', 'check', 'watch', 'retire'].includes(rest[0])) {
    const { dotWorkerCommand } = await import('./cli/dot-worker.mjs');
    const { out, exit } = await dotWorkerCommand(rest, { home: client.home, checkLead, call, leadSession, priorKeyId: leadPriorKeyId });
    print(out);
    process.exitCode = exit;
    return;
  }
  if (verb === 'work') {
    const { out, exit } = await workCommand(rest);
    print(out);
    process.exitCode = exit;
    return;
  }
  const cmd = verb === 'mail' ? rest.shift() : verb;
  const separator = cmd === 'run' ? rest.indexOf('--') : -1;
  // Without -- there is nothing to run, whatever else was typed: madang run then says how it is used.
  const own = cmd === 'run' ? rest.slice(0, Math.max(separator, 0)) : rest;
  const a = verb === 'mail' ? mailArgs(cmd, own) : args(own);
  if (verb !== 'mail') checkOrdinaryArgs(cmd, own, a);
  if (ilson && a.root) throw new Error('--root is not allowed in an ilson session');
  if (process.env.MADANG_REMOTE_WORKER && (a.root || ['key','lead','dot','agent','label','room','archive'].includes(cmd)))
    throw new Error('Remote workers cannot administer Madang');
  if (a.instruction !== undefined && (!['status', 'wait', 'run'].includes(cmd) || typeof a.job !== 'string' || !a.job.trim() ||
      typeof a.instruction !== 'string' || !/^m[1-9]\d*(,m[1-9]\d*)*$/.test(a.instruction) || (cmd !== 'wait' && a.instruction.includes(','))))
    throw new Error('--instruction needs status, wait or run with --job and a valid message ID');
  if (a['strict-done'] && (cmd !== 'send' || a.kind !== 'DONE' || !a['reply-to'])) throw new Error('--strict-done requires DONE with --reply-to');
  if (!a.root && a.as===undefined && !['mail','mcp'].includes(verb)) {
    if (['send','read','status','wait','watch'].includes(cmd)) await acquireLead(a.job);
    // room register asks the Host itself: it also puts the room into the project of this folder.
    else if (cmd==='room' && ['update','status','close','reopen'].includes(a._[0])) await acquireLead(a._[1]);
    else if (cmd==='key' && ['issue','issue-unused'].includes(a._[0]) && typeof a.rooms==='string') await acquireLead(a.rooms);
    else if (cmd==='key' && ['list','revoke'].includes(a._[0])) await acquireLead(a.job);
    else if (cmd==='agent' && ['add','list','remove'].includes(a._[0])) await acquireLead(a.job);
  }
  if (cmd === 'run') return runCommand(a, separator < 0 ? [] : rest.slice(separator + 1));
  if (a['undelivered-after'] !== undefined && !(cmd === 'send' && a['wait-reply'])) throw new Error('--undelivered-after needs send --wait-reply');
  const command = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : undefined;
  if (command) return command(a, { restricted: verb === 'mail' });
  console.error('usage: madang <command> [options]. Unknown command; run madang help to list commands.');
  process.exitCode = 2;
}

main().catch((e) => {
  if(process.argv[2]==='status' && e.bindingError==='missing_key')
    console.error('madang: The bound key is no longer on this PC. For local lead work run doctor --job <job> to check eligibility. Workers must contact their lead.');
  else console.error(`madang: ${e.message}`);
  process.exitCode = e.exit === 2 ? 2 : 1;
});
