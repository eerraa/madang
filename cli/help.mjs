// The words of madang help, and the check of a command's options against them.
import { AGENT_USAGE } from './agents.mjs';
import { BOOL_FLAGS, SEND_KINDS, usageError } from './base.mjs';
import { USAGE as DOT_USAGE } from './dot-args.mjs';
import { WORK_USAGE } from './work.mjs';

// Local help: keep the overview short; show switches only for the requested command.
const CALLER = '[--as <label> | --root]';

const CLI_FORMS = {
  read: '[--job <room>] [--for <label>] [--after N] [--limit 1..50] [--view inbox|room|handover] [--full] ' + CALLER,
  send: '--job <room> --to <label> --kind <kind> (--body <text> | --body-file <file>) ' + CALLER +
    '\n  [--from <label>] [--crid <id>] [--supersedes <id>] [--reply-to <id>] [--strict-done]' +
    '\n  [--wait [--after N] [--idle MINUTES] | --wait-reply [--undelivered-after SECONDS]] [--timeout SECONDS] [--full]',
  wait: '[--job <room>] [--for <label>] [--after N] [--timeout SECONDS] [--idle MINUTES] [--full] ' + CALLER +
    '\n  To track work: madang wait --job <room> --instruction m1,m2 [--after N] [--timeout SECONDS] [--full] ' + CALLER,
  status: '[--job <room> [--instruction <id>]] [--full] ' + CALLER,
  watch: '[--job <room>] [--for <label>] [--interval SECONDS] ' + CALLER,
  run: '[--as <label>] --job <room> [--instruction <id>] [--after N] [--timeout SECONDS] -- <command> [args...]',
  room: { register: '<room> [--note <text>] [--continues <old-room>] [--project <folder> | --no-project] [--full] ' + CALLER,
    plan: '[--project <folder>] [--body-file <file> --revision <n>]',
    update: '<room> --note <text> ' + CALLER, list: '[--state open|closed|archived] [--cursor N] [--full] ' + CALLER,
    status: '<room> [--full] ' + CALLER, close: '<room> [--force] [--full] ' + CALLER, reopen: '<room> ' + CALLER,
    archive: '<room> [--dry-run] --root' },
  key: { issue: '--label <label> --rooms <list> [--ttl HOURS] [--note <text>] [--bind <host:id>|first] ' + CALLER,
    'issue-unused': '--label <label> --rooms <list> [--ttl HOURS] [--note <text>] [--bind <host:id>|first] ' + CALLER,
    bind: '--label <label> --to <host:id>', list: '[--label <label>] [--dot <label>] [--after-key <id>] [--job <room> | --as <label> | --root]',
    rooms: '--label <label> [--add <rooms>] [--remove <rooms>] ' + CALLER,
    revoke: '(--label <label> | --id <keyId>) [--job <room> | --as <label> | --root]' },
  agent: Object.fromEntries(Object.entries(AGENT_USAGE).map(([sub, line]) =>
    [sub, line.slice(('usage: madang agent ' + sub + ' ').length) + (sub === 'brief' ? '' : ' ' + CALLER)])),
  mail: { read: '--job <room> [--after N] [--view inbox|room|handover] [--full]', wait: '--job <room> --after N [--seconds 1..540] [--full]',
    send: '--job <room> --to <label> --kind <kind> --crid <id> --body <text> [--reply-to <id>] [--full]',
    status: '--job <room> --instruction <id> [--full]' },
  lead: { issue: '--label <label> --rooms <list> [--ttl HOURS] [--note <text>] [--bind <host:id>] --root',
    return: '--label <label> --root', revoke: '--label <label> --root' },
  label: { release: '--label <label> --root' },
  mcp: '[--as <label>]', doctor: '--job <room> [--full]', archive: '[--up-to N] [--dry-run] --root',
  dot: { ...Object.fromEntries(Object.entries(DOT_USAGE).map(([verb, line]) => [verb, line.slice(('madang dot ' + verb + ' ').length)])),
    enable: '<label> --root', disable: '<label> --root' },
  work: Object.fromEntries(WORK_USAGE.slice('usage: madang work '.length).split(' | work ').flatMap(line => {
    const split = line.indexOf(' ');
    return line.slice(0,split).split('|').map(action => [action,line.slice(split+1)]);
  })),
  admin: { audit: '[--limit 1..200] ' + CALLER, deliveries: '[--limit 1..200] ' + CALLER, subscriptions: CALLER, counters: CALLER,
    'archive-status': CALLER, 'revoke-cloud': '[--dot <label>] --root',
    'subscription-extend': '--id <subscriptionId> [--days 1..30] --root', 'subscription-stop': '--id <subscriptionId> --root' },
};

const DOT_DOCS = 'See docs/dot-commands.md for what the options mean, docs/lead-cli.md for a first task.';
const tasksNote = (who, more = '') => 'The <json file> of --tasks is one array of 1 to 8 tasks, sent in this order:\n' +
  '  [{"' + who + '":"parser","purpose":"...","material":"...","needs":"read","brief":"..."}, ...]\n' +
  'needs is read, run or edit. brief is the text itself, not a file name.' + more + '\n' + DOT_DOCS;

const CLI_NOTES = {
  read: 'Read mail oldest first. Process the page, then pass nextSeq as --after while more is true. When more, gap or superseded is absent, it is false.\nFor a truncated row, keep the same job and caller: read --view room --after <seq-1> --limit 1 --full.\nExample: madang read --as writer1 --job demo/review',
  send: 'Kinds: ' + SEND_KINDS.join(', ') + '. Link a completed task with --reply-to <id> --strict-done.',
  status: 'Without --job this returns connection status, not room status.',
  watch: 'Stream new mail until Ctrl+C. The default interval is 10 seconds; values below 5 use 5. Use read for a single page.',
  key: 'Issuing an existing label can replace its key; issue-unused refuses to replace one.',
  'key list': '--job selects an automatic lead lease, not a room filter. To list agents for one room, use madang agent list --job <room>.',
  'key revoke': '--job selects an automatic lead lease, not a room filter. For a key scoped to one room, use madang agent remove --job <room> --key <keyId>.',
  mail: 'Restricted Ilson entry. In the named program pass only arguments after mail; see docs/connect-agents.md.',
  mcp: 'Starts the stdio bridge for a bound session. See docs/connect-agents.md.',
  dot: DOT_DOCS,
  'dot spawn': tasksNote('name', ' "model" and "effort" are optional.'),
  'dot send': tasksNote('worker'),
  work: 'See “Managed assignments” in docs/reference.md. To give input.json in ' +
    "PowerShell: cmd.exe /d /c 'node madang.mjs work answer --job <job> --request <id> < input.json'",
  admin: 'See docs/reference.md for administrative actions.',
};

export const OVERVIEW = 'usage: madang <command> [options]\n' +
  'Mail:  send, read, wait, watch, status, run\nRooms and keys:  room, key, agent, lead, label\n' +
  'Other:  doctor, mcp, mail, dot, work, archive, admin, --version\n' +
  'Try madang help read or madang room register --help. From source, use node madang.mjs in place of madang.\n' +
  'First-time walkthrough: docs/start.md.';

const helpOwn = (o, k) => Object.hasOwn(o, k);

export function helpTopics(verb, rest) {
  if (verb === 'help') return rest;
  if ((verb === '--help' || verb === '-h') && !rest.length) return [];
  if (!verb || verb === 'mail') return null; // Never extend the named program's restricted argument grammar.
  const end = verb === 'run' ? rest.indexOf('--') : -1;
  const options = end < 0 ? rest : rest.slice(0, end);
  const group = helpOwn(CLI_FORMS, verb) && typeof CLI_FORMS[verb] === 'object';
  const short = options.at(-1) === '-h' && (options.length === 1 || (group && options.length === 2 && helpOwn(CLI_FORMS[verb], options[0])));
  if (!options.includes('--help') && !short) return null;
  return group && options[0] && !options[0].startsWith('-') ? [verb, options[0]] : [verb];
}

export function showHelp(topics) {
  if (!topics.length) return console.log(OVERVIEW);
  const [cmd, sub] = topics;
  if (!helpOwn(CLI_FORMS, cmd)) throw usageError('Unknown help topic. Run madang help to list commands.');
  const form = CLI_FORMS[cmd];
  if (topics.length > 2 || (sub !== undefined && (typeof form !== 'object' || !helpOwn(form, sub))))
    throw usageError('Unknown help topic. Run madang help ' + cmd + ' for the available syntax.');
  const lines = typeof form === 'string' ? ['madang ' + cmd + ' ' + form] :
    (sub === undefined ? Object.entries(form) : [[sub, form[sub]]]).map(([name, syntax]) => 'madang ' + cmd + ' ' + name + ' ' + syntax);
  const note = sub && helpOwn(CLI_NOTES, cmd + ' ' + sub) ? cmd + ' ' + sub : cmd;
  console.log('usage: ' + lines.join('\n       ') + (helpOwn(CLI_NOTES, note) ? '\n' + CLI_NOTES[note] : ''));
}

// The synopses above declare the options of every command. Reject misspellings before
// acquiring a room lease, opening a key or sending a request. Do not echo arbitrary values.
export function checkOrdinaryArgs(cmd, argv, a) {
  if (!helpOwn(CLI_FORMS, cmd)) return;
  const group = typeof CLI_FORMS[cmd] !== 'string';
  const sub = a._[0];
  const form = group ? (helpOwn(CLI_FORMS[cmd], sub) ? CLI_FORMS[cmd][sub] : null) : CLI_FORMS[cmd];
  const topic = cmd + (group && form ? ' ' + sub : '');
  const error = ['agent', 'dot'].includes(cmd) ? usageError : Error;
  const fail = message => { throw error(message + '. Try madang help ' + topic + '.'); };
  if (!form) fail('Expected madang ' + cmd + ' ' + Object.keys(CLI_FORMS[cmd]).join('|'));
  if (cmd === 'key' && a['if-unused'] !== undefined) throw new Error('use madang key issue-unused instead of --if-unused');
  const allowed = new Set(form.match(/--[a-z][a-z-]*/g) || []);
  if (cmd === 'mcp') allowed.add('--root'); // The bridge says itself that it ignores it.
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!flag.startsWith('--')) continue;
    if (!allowed.has(flag)) fail('Unknown option for ' + topic + (/^--[A-Za-z][A-Za-z0-9-]{0,30}$/.test(flag) ? ': ' + flag : ''));
    if (seen.has(flag)) fail('Repeated option ' + flag);
    seen.add(flag);
    if (!BOOL_FLAGS.has(flag.slice(2))) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--') ||
          (!value.trim() && ['--job','--as','--for','--label','--rooms','--to','--id','--after-key','--state','--continues','--project'].includes(flag)))
        fail(flag + ' needs a value');
    }
  }
  // A form begins with the name it needs, or takes one in place of an option: (--key <keyId> | <label>).
  const names = a._.slice(group ? 1 : 0), needed = form.startsWith('<');
  if (needed && !names.length) fail('Missing ' + form.split(' ')[0]);
  if (names.length > (needed || form.includes('| <') ? 1 : 0)) fail('Unexpected positional argument');
  // N stands for a whole number, 1..50 for one of these. A position (--after) can be a message ID too, so it is checked on its own.
  for (const [, name, least, most] of form.matchAll(/--(?!after )([a-z-]+) (?:N\b|(\d+)\.\.(\d+))/g))
    if (a[name] !== undefined && !(/^\d+$/.test(a[name]) && (!least || Number(a[name]) >= least && Number(a[name]) <= most)))
      fail('--' + name + ' must be a whole number' + (least ? ' from ' + least + ' to ' + most : ''));
  if (cmd === 'key' && ['list', 'revoke'].includes(sub) && a.job !== undefined && (a.root || a.as !== undefined))
    fail('--job selects an automatic lead, not a room filter; use madang agent ' + (sub === 'list' ? 'list --job <room>' : 'remove --job <room> --key <keyId>'));
  if (cmd === 'room' && sub === 'plan' && ((a['body-file'] === undefined) !== (a.revision === undefined) || a['body-file'] === '' || a.revision !== undefined && !/^\d{1,9}$/.test(a.revision)))
    fail('To write the plan, give --body-file <file> and --revision <the revision you read>');
  if (cmd === 'send') {
    if (a.job === undefined) fail('send needs --job <room>');
    if (a.to === undefined) fail('send needs --to <label>');
    if ((a.body === undefined) === (a['body-file'] === undefined)) fail('Supply exactly one of --body and --body-file');
    if (a['body-file'] === '') fail('--body-file needs a file path');
  }
  // A send with --wait must not deliver the message and only then discover that the wait is invalid.
  if (a.idle !== undefined && (!/^\d+$/.test(a.idle) || Number(a.idle) < 1 || Number(a.idle) > 240))
    fail('--idle must be a whole number from 1 to 240');
  if (cmd === 'watch' && a.interval !== undefined) {
    const seconds = Number(a.interval);
    // Node turns NaN and millisecond delays above the signed 32-bit limit into a 1 ms timer.
    if (!a.interval.trim() || !Number.isFinite(seconds) || seconds < 0 || seconds * 1000 > 0x7fffffff)
      fail('--interval must be seconds from 0 to 2147483.647');
  }
  if (cmd === 'read') {
    if (a.after !== undefined && (!/^m?\d+$/.test(a.after) || !Number.isSafeInteger(Number(a.after.replace('m', ''))))) fail('--after must be a number such as 57, or a message ID such as m57');
    if (a.view !== undefined && !['inbox','room','handover'].includes(a.view)) fail('--view must be inbox, room or handover');
  }
}
