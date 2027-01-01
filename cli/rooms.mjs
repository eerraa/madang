// madang room.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve as fullPath } from 'node:path';
import { brokerDotWorker } from './lead-auto.mjs';
import { roomArchive } from './archive.mjs';
import { bodyFile, client, print } from './base.mjs';
import { admin, call } from './call.mjs';
import { acquireLead, credential, leadPriorKeyId, leadSession, priorBinding, sessions } from './credentials.mjs';
import { roomListView, roomRegisterView, statusView } from './views.mjs';

// The folder whose Console project a new room goes into: the repository around the folder this lead works in, the main one for a
// linked worktree, else that folder itself.
function workFolder(start) {
  for (let dir = start; ; dir = dirname(dir)) {
    const git = join(dir, '.git');
    if (existsSync(git)) {
      let link;
      try { link = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$/.exec(readFileSync(git, 'utf8')); } catch { /* a folder */ }
      return link ? fullPath(dir, link[1]) : dir;
    }
    if (dirname(dir) === dir) return start;
  }
}

// Why a room went into no project.
const NO_PROJECT = {
  project_closed: 'The owner closed this project.', project_deleted: 'The owner removed this project.',
  folder: 'This folder cannot be a project. Name another one with --project <folder> when you open the next room.',
};

export async function roomCommand(a) {
  const [sub, job] = a._;
  const usage =
    'usage: madang room register <job> [--note ..] [--continues <old>] [--project <folder> | --no-project] [--full] | update <job> --note .. | plan [--project <folder>] [--body-file <file> --revision <n>] | list [--state open|closed|archived] [--cursor N] [--full] | close <job> [--force] [--full] | reopen <job> | status <job> [--full] | archive <job> [--dry-run] --root';
  if (sub === 'list') {
    const state = typeof a.state === 'string' ? a.state : undefined;
    if (state && !['open', 'closed', 'archived'].includes(state) || a.cursor !== undefined && !/^\d{1,9}$/.test(a.cursor)) throw new Error(usage);
    const query = { ...(state && { state }), ...(a.cursor !== undefined && { cursor: Number(a.cursor) }) };
    // A local lead's own key opens one room. The Host shows it every room, to find the one its work belongs in.
    const session = !a.root && a.as === undefined && leadSession();
    if (session && !priorBinding(sessions()).live) {
      try {
        // The broker appends private routing metadata to the server reply; even --full is a CLI display, not a broker dump.
        const { ok, error, message, subject, origin, endpoint, ...out } = await brokerDotWorker({ home: client.home, session, priorKeyId: leadPriorKeyId(), action: 'room-list', payload: query });
        if (!ok) throw new Error(message ?? error);
        return print(roomListView(a, out));
      } catch (e) {
        // Without automatic leads here, the key this session may have decides, or the lack of one is told.
        if (e.bindingError !== 'lead_unavailable') throw e;
      }
    }
    return print(roomListView(a, await admin(credential(a), 'room-list', query)));
  }
  if (sub === 'plan') {
    const session = leadSession();
    if (!session) throw new Error('room plan needs a lead session on the PC whose Madang serves this Console');
    const body = a['body-file'] === undefined ? undefined : bodyFile(a['body-file']);
    const { ok, subject, origin, endpoint, ...out } = await brokerDotWorker({ home: client.home, session, priorKeyId: leadPriorKeyId(), action: 'room-plan',
      payload: { folder: typeof a.project === 'string' ? fullPath(a.project) : workFolder(process.cwd()), ...(body !== undefined && { body, revision: Number(a.revision) }) } });
    // Another lead wrote since: its plan comes back, to be merged and sent again with that revision.
    print(out);
    if (!ok) process.exitCode = 1;
    return;
  }
  if (!job) throw new Error(usage);
  if (sub === 'register') {
    if (a.project !== undefined && a['no-project']) throw new Error('--project and --no-project exclude each other');
    const fields = { job, ...(typeof a.note === 'string' ? { note: a.note } : {}), ...(typeof a.continues === 'string' ? { continues: a.continues } : {}) };
    const session = !a.root && a.as === undefined && leadSession();
    if (session && !priorBinding(sessions()).live) {
      try {
        const folder = a['no-project'] ? undefined : typeof a.project === 'string' ? fullPath(a.project) : workFolder(process.cwd());
        const { ok, error, message, subject, origin, endpoint, ...room } = await brokerDotWorker({ home: client.home, session, priorKeyId: leadPriorKeyId(),
          action: 'room-register', payload: { ...fields, ...(folder && { folder }) } });
        if (!ok) throw new Error(message ?? error);
        // Its key marks the room as led at once, for other leads that look for one.
        await acquireLead(job).catch(() => {});
        const hint = room.projectReason && (NO_PROJECT[room.projectReason] ?? 'The project of this folder cannot be used now.') +
          ' The owner can connect the room to a project in the Work Console.' ||
          room.newProject && 'This folder had no project, so one was made for it. For another project use --project <folder>.';
        return print(roomRegisterView(a, { ...room, ...(hint && { hint }) }));
      } catch (e) {
        // Without automatic leads here, the key this session may have decides, or the lack of one is told.
        if (e.bindingError !== 'lead_unavailable') throw e;
      }
      await acquireLead(job);
    }
    if (a.project !== undefined) throw new Error('--project needs a lead session on the PC whose Madang serves this Console');
    return print(roomRegisterView(a, await admin(credential(a), 'room-register', fields)));
  }
  if (sub === 'update') {
    if (typeof a.note !== 'string') throw new Error('usage: madang room update <job> --note "..."');
    return print(await admin(credential(a), 'room-update', { job, note: a.note }));
  }
  if (sub === 'close') {
    const out = await admin(credential(a), 'room-close', { job, ...(a.force ? { force: true } : {}) });
    print(out);
    if (out.closed === false) {
      console.error('madang: room not closed: what is still open is listed above. Settle it, and wait for Dot workers that are starting or at work. --force ends all of it');
      process.exitCode = 1;
    }
    return;
  }
  if (sub === 'reopen') return print(await admin(credential(a), 'room-reopen', { job }));
  if (sub === 'status') return print(statusView(a, await call('mail_status', { job }, credential(a)), job));
  if (sub === 'archive') return roomArchive(a, job);
  throw new Error(usage);
}
