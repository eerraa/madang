// What every command of the client uses.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const CLIENT_VERSION = '0.1.18';

/** The program as it is started, for a command shown to be run next. */
export const SCRIPT = join(import.meta.dirname, '..', 'madang.mjs');

/**
 * What one run of the command works with. home: its profile folder, resolved only for a command, never for local help or the version.
 * lead: the lease the Host gave this session, and leadBinding the manual key it stands in for.
 */
export const client = { home: undefined, lead: undefined, leadBinding: undefined };
export const BOOL_FLAGS = new Set(['no-project', 'root', 'force', 'dry-run', 'wait', 'wait-reply', 'strict-done', 'model-evidence', 'full']);

export function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) o._.push(a);
    else if (a === '--bind' && o.bind !== undefined && (o.bind === 'first' || argv[i + 1] === 'first'))
      throw new Error('--bind first cannot be combined with another --bind');
    else if (BOOL_FLAGS.has(a.slice(2))) o[a.slice(2)] = true;
    else o[a.slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i];
  }
  return o;
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const print = (o) => console.log(JSON.stringify(o));

// Display only: build copies at the named paths, never filter an unfamiliar object recursively.
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$/;
export const MATERIAL_KINDS = ['REPORT', 'QUESTION', 'ACK', 'DONE', 'BLOCKED'];
export const SEND_KINDS = ['INSTRUCTION', 'ANSWER', 'NOTICE', 'RELEASE', ...MATERIAL_KINDS];

/** Text that comes from outside, without its BOM. Bytes that are not UTF-8 throw: decoded anyway they would become other characters. */
export const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** What --body-file names. A NUL means UTF-16 here. */
export function bodyFile(path) {
  const bytes = readFileSync(path);
  let text;
  try { text = utf8(bytes); } catch { /* told below */ }
  if (text === undefined || text.includes('\0'))
    throw new Error('--body-file must be UTF-8 text, so nothing was sent. Save the file as UTF-8 and run the same command again; in Windows PowerShell use Set-Content -Encoding utf8.');
  return text;
}

/** A file name part that also tells apart names differing only in case (Windows folders ignore case). */
export const exact = (text) => sha256(text).slice(0, 10);

/** Write a file so readers see either the old or the new content, never a partial one. */
export function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export const list = (v) => String(typeof v === 'string' ? v : '').split(',').map((r) => r.trim()).filter(Boolean);

/** A usage error: exit code 2, before any network call. */
export function usageError(message) {
  return Object.assign(new Error(message), { exit: 2 });
}
export const JOB_NAME = /^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,95}$/;
