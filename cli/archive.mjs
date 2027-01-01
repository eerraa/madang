// Mail saved on this PC before the server lets go of it.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SCRIPT, print } from './base.mjs';
import { admin } from './call.mjs';
import { credential, needRoot } from './credentials.mjs';

const archiveDir = () => process.env.MADANG_ARCHIVE_DIR || join(dirname(SCRIPT), 'archive');

export async function roomArchive(a, job) {
  needRoot(a, 'room archive');
  const cred = credential(a);
  const dir = join(archiveDir(), 'rooms');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.partial-${process.pid}.jsonl`);
  writeFileSync(tmp, '');
  let after = 0;
  let count = 0;
  let first = 0;
  let last = 0;
  for (;;) {
    const page = await admin(cred, 'room-archive-export', { job, afterSeq: after, limit: 100 });
    const rows = Array.isArray(page.messages) ? page.messages : [];
    if (rows.length) appendFileSync(tmp, rows.map((m) => JSON.stringify(m)).join('\n') + '\n');
    count += rows.length;
    if (rows.length) first ||= Number(rows[0].seq);
    if (rows.length) last = Number(rows.at(-1).seq);
    if (!page.more || !rows.length) break;
    after = Number(page.nextSeq ?? last);
  }
  const text = readFileSync(tmp, 'utf8');
  const saved = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (saved.length !== count || (count && (Number(saved[0].seq) !== first || Number(saved.at(-1).seq) !== last)) || saved.some((m) => m.job !== undefined && m.job !== job))
    throw new Error('room archive file check failed; nothing confirmed');
  // "/" becomes "~", which a job cannot contain. A file that already holds something else is never replaced
  // (an earlier export of this room, or a room whose name differs only in case on a folder that ignores case):
  // the name then gets "@<first>-<last>", and "@" cannot occur in a job either.
  // The file is created exclusively, so two archives running at once cannot take the same name either:
  // the server copy is deleted only after this PC holds a file that nothing else wrote over.
  const base = job.replace(/\//g, '~');
  let file;
  for (let n = 0; ; n++) {
    file = join(dir, n === 0 ? `${base}.jsonl` : `${base}@${first}-${last}${n > 1 ? `@${n - 1}` : ''}.jsonl`);
    try {
      writeFileSync(file, text, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (readFileSync(file, 'utf8') === text) break; // the same export is already saved under this name
    }
  }
  rmSync(tmp, { force: true });
  if (readFileSync(file, 'utf8') !== text) throw new Error('room archive file check failed after saving; nothing confirmed');
  console.log(`saved ${count} messages of room ${job} to ${file}`);
  if (a['dry-run']) return console.log('dry run: server copy kept');
  // The server deletes only if it still holds exactly this range: the same count with the same first and last seq.
  print(await admin(cred, 'room-archive-confirm', { job, count, ...(count ? { fromSeq: first, toSeq: last } : {}) }));
}

export async function globalArchive(a) {
  needRoot(a, 'archive');
  const cred = credential(a);
  const st = await admin(cred, 'archive-status');
  const upTo = a['up-to'] ? Number(a['up-to']) : st.dueUpToSeq;
  console.log(`store ${(st.totalBytes / 1048576).toFixed(1)} MiB of ${(st.capBytes / 1048576).toFixed(0)} MiB; due: ${st.dueCount} messages up to seq ${st.dueUpToSeq}`);
  if (!(upTo >= st.minSeqKept)) return console.log('nothing to archive');
  const dir = archiveDir();
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.partial-${process.pid}.jsonl`);
  rmSync(tmp, { force: true });
  let after = st.minSeqKept - 1;
  let first = 0;
  let last = 0;
  let count = 0;
  for (;;) {
    const page = await admin(cred, 'archive-export', { afterSeq: after, limit: 100 });
    const rows = page.messages.filter((m) => m.seq <= upTo);
    if (rows.length) appendFileSync(tmp, rows.map((m) => JSON.stringify(m)).join('\n') + '\n');
    for (const m of rows) {
      first ||= m.seq;
      last = m.seq;
      count++;
    }
    if (!page.more || page.nextSeq >= upTo || rows.length < page.messages.length) break;
    after = page.nextSeq;
  }
  const saved = readFileSync(tmp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (saved.length !== count || saved.at(-1)?.seq !== last) throw new Error('archive file check failed; nothing deleted');
  const file = join(dir, `${String(first).padStart(8, '0')}-${String(last).padStart(8, '0')}.jsonl`);
  renameSync(tmp, file);
  console.log(`saved ${count} messages (seq ${first}-${last}) to ${file}`);
  if (a['dry-run']) return console.log('dry run: server copy kept');
  const done = await admin(cred, 'archive-confirm', { upToSeq: last, count });
  console.log(`server freed ${done.deleted} messages, ${(done.freedBytes / 1024).toFixed(1)} KiB`);
}
