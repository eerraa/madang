// What the device has begun and still has to report, kept in SQLite so that a restart runs nothing twice.
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

export function openJournal(dir) {
  mkdirSync(dir, {recursive: true})
  const db = new DatabaseSync(join(dir, 'journal.sqlite'))
  // The host retries a damaged journal on each sync; do not leave it open until GC.
  try { return prepareJournal(db) } catch (e) { db.close(); throw e }
}

function prepareJournal(db) {
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS tasks(
      id TEXT PRIMARY KEY, job TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL, instruction TEXT NOT NULL,
      body TEXT NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL,
      result_state TEXT, result_body TEXT, claimed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT 'read');
    CREATE INDEX IF NOT EXISTS tasks_pending_final ON tasks(updated_at) WHERE state='final';
    CREATE TABLE IF NOT EXISTS operation_plans(
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, serialized TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_branches(id TEXT PRIMARY KEY, source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_usage(id TEXT PRIMARY KEY, counts TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_work(
      id TEXT PRIMARY KEY, runId TEXT NOT NULL, attemptId TEXT NOT NULL, attemptNo INTEGER NOT NULL, grantRef TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS host_turns(
      id TEXT PRIMARY KEY, binding TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, resume INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(
      job TEXT NOT NULL, target TEXT NOT NULL, instruction TEXT NOT NULL, host TEXT NOT NULL,
      session_id TEXT, state TEXT NOT NULL, task_id TEXT NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(job, target, instruction));`)
  return db
}

// Keep each group of synchronous journal writes atomic, including failures at commit.
export function journalWrite(db, write) {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}

export function lock(dir) {
  // Keep the inode: removing a live SQLite lock file could create two owners.
  const db = new DatabaseSync(join(dir, 'device-lock.sqlite'))
  try { db.exec('BEGIN EXCLUSIVE') }
  catch (e) {
    db.close()
    if (e.errcode === 5 || e.errcode === 6)
      throw Object.assign(new Error('Another dispatcher uses this state directory'), {errcode: 5})
    throw e
  }
  return () => db.close()
}
