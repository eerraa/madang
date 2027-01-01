// Dot worker journal. No credentials, brief text or binding hashes in SQLite.
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const REGISTRY_FILE = 'dot-intents.sqlite';
const APPLICATION_ID = 0x4d444449; // "MDDI"
const SCHEMA_VERSION = 1;
export class DotIntentsError extends Error {
  constructor(code, exit = 1) {
    super(code);
    this.code = code;
    this.refusal = code;
    this.exit = exit;
  }
}

const fail = (code, exit = 1) => { throw new DotIntentsError(code, exit); };
const invalid = (what) => fail('invalid_' + what, 2);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const busy = (error) => /busy|locked/i.test(String(error?.message ?? '')) || ['SQLITE_BUSY', 'SQLITE_LOCKED'].includes(error?.errstr ?? error?.code);

const CONNECTION = /^[0-9a-f]{64}$/;
const JOB = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,95}$/;
const PIN = /^[0-9a-f]{64}$/;
// Reject, rather than mask, credential-shaped identifiers.
const credential = /(?:^|\/)(?:mdg_[a-z0-9]{8,32}_|(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{10,}|github_pat_)/i;
const valid = (re, v) => typeof v === 'string' && re.test(v) && !credential.test(v);

function strict(input, keys, what) {
  if (!isObject(input)) invalid(what);
  for (const k of Object.keys(input)) if (!keys.includes(k)) invalid(what);
}

export function normalizeOrigin(origin) {
  if (typeof origin !== 'string' || !origin || origin.length > 2048) invalid('origin');
  let url;
  try { url = new URL(origin); } catch { invalid('origin'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname ||
      url.origin === 'null') invalid('origin');
  return url.origin;
}

function homeOf(home) {
  if (typeof home !== 'string' || !home || !isAbsolute(home) || /[\0]/.test(home)) invalid('home');
  return home;
}

// ---------- the database ----------

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dot_intents (
  origin TEXT NOT NULL,
  controller TEXT NOT NULL,
  request TEXT NOT NULL,
  kind TEXT NOT NULL,
  worker_id TEXT,
  job TEXT,
  input_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  control_id TEXT,
  task_id TEXT,
  result_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (origin, controller, request)
);
`;

const registryFile = (home) => join(homeOf(home), REGISTRY_FILE);
function inspectFile(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink()) fail('registry_not_file');
  return true;
}

// Returns false for a database that is still empty (another process may be creating it).
function guard(db, writable) {
  const app = db.prepare('PRAGMA application_id').get().application_id;
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (app === APPLICATION_ID && version === SCHEMA_VERSION) return true;
  const tables = db.prepare('SELECT count(*) AS n FROM sqlite_master').get().n;
  if (app !== 0 || version !== 0 || tables !== 0) fail('registry_mismatch');
  if (!writable) return false;
  db.exec(SCHEMA);
  db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${SCHEMA_VERSION};`);
  return true;
}

// Write: one IMMEDIATE transaction, which serializes writers across processes.
function writeRegistry(home, work) {
  const dir = homeOf(home);
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (info && (!info.isDirectory() || info.isSymbolicLink())) fail('home_not_directory');
  if (!info) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = registryFile(dir);
  inspectFile(file);
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 15000; PRAGMA synchronous = FULL;');
  } catch { db?.close(); fail('registry_unavailable'); }
  try {
    try { db.exec('BEGIN IMMEDIATE'); } catch (error) { fail(busy(error) ? 'registry_busy' : 'registry_unavailable'); }
    try {
      guard(db, true);
      const result = work(db);
      db.exec('COMMIT');
      return result;
    } finally { if (db.isTransaction) db.exec('ROLLBACK'); }
  } catch (error) {
    if (error instanceof DotIntentsError) throw error;
    fail(busy(error) ? 'registry_busy' : 'registry_failed');
  } finally { db.close(); }
}

function readRegistry(home, work) {
  const file = registryFile(home);
  if (!inspectFile(file)) return;
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 15000');
  } catch { db?.close(); fail('registry_unavailable'); }
  try {
    db.exec('BEGIN');
    try {
      if (guard(db, false)) return work(db);
    } finally { if (db.isTransaction) db.exec('ROLLBACK'); }
  } catch (error) {
    if (error instanceof DotIntentsError) throw error;
    fail(busy(error) ? 'registry_busy' : 'registry_unavailable');
  } finally { db.close(); }
}

// ---------- Dot worker intents ----------

export const INTENT_KINDS = Object.freeze(['spawn', 'send', 'answer', 'retire', 'check']);
const INTENT_REQUEST = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INTENT_WORKER = /^dw[0-9a-f]{24}$/;
// A state is a plain word ('pending', 'preview', 'drift', 'spawning', 'idle', ...). Binding hashes and other guard
// material never go here; they live in the preview and retire guard files below.
const INTENT_STATE = /^[a-z][a-z_]{0,31}$/;
const INTENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:\-]{0,63}$/;
const INTENT_FIELDS = { workerId: 'worker_id', job: 'job', state: 'state', controlId: 'control_id', taskId: 'task_id',
  resultId: 'result_id' };

function intentKey(origin, controller, request) {
  const o = normalizeOrigin(origin);
  if (typeof controller !== 'string' || !CONNECTION.test(controller)) invalid('controller');
  if (typeof request !== 'string' || !INTENT_REQUEST.test(request)) invalid('request');
  return [o, controller, request];
}

function intentField(key, value) {
  if (value === null || value === undefined) return null;
  const ok = key === 'workerId' ? valid(INTENT_WORKER, value) : key === 'job' ? valid(JOB, value) && !value.startsWith('~')
    : key === 'state' ? typeof value === 'string' && INTENT_STATE.test(value) : valid(INTENT_ID, value);
  if (!ok) invalid('intent');
  return value;
}

const intentOf = (r) => r && {
  origin: r.origin, controller: r.controller, request: r.request, kind: r.kind, workerId: r.worker_id, job: r.job,
  inputHash: r.input_hash, state: r.state, controlId: r.control_id, taskId: r.task_id, resultId: r.result_id,
  createdAt: r.created_at, updatedAt: r.updated_at,
};
const SELECT_ONE = 'SELECT * FROM dot_intents WHERE origin = ? AND controller = ? AND request = ?';

function newIntent(origin, input) {
  strict(input, ['controller', 'request', 'kind', 'workerId', 'job', 'inputHash', 'state', 'controlId', 'taskId',
    'resultId'], 'intent');
  const key = intentKey(origin, input.controller, input.request);
  if (!INTENT_KINDS.includes(input.kind)) invalid('intent');
  if (typeof input.inputHash !== 'string' || !PIN.test(input.inputHash)) invalid('intent');
  const fields = Object.fromEntries(Object.keys(INTENT_FIELDS).map((k) => [k, intentField(k, input[k])]));
  if (!fields.state) invalid('intent');
  return { key, kind: input.kind, inputHash: input.inputHash, fields };
}

function insertIntent(db, { key, kind, inputHash, fields }) {
  const now = Date.now();
  db.prepare(`INSERT INTO dot_intents (origin, controller, request, kind, worker_id, job, input_hash, state,
      control_id, task_id, result_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(...key, kind, fields.workerId, fields.job, inputHash, fields.state,
      fields.controlId, fields.taskId, fields.resultId, now, now);
  return { created: true, intent: intentOf(db.prepare(SELECT_ONE).get(...key)) };
}

// Records new intents together, or returns the existing one for each request that is known. The same request with another
// input is a request_conflict (exit 2) and records none, so a reused --request can never stand for a different command.
export function saveIntents(home, origin, inputs) {
  const rows = inputs.map((input) => newIntent(origin, input));
  return writeRegistry(home, (db) => rows.map((row) => {
    const found = db.prepare(SELECT_ONE).get(...row.key);
    if (!found) return insertIntent(db, row);
    if (found.kind !== row.kind || found.input_hash !== row.inputHash) fail('request_conflict', 2);
    return { created: false, intent: intentOf(found) };
  }));
}

export const saveIntent = (home, origin, input) => saveIntents(home, origin, [input])[0];

// Records a new intent, or returns the last one recorded for the same kind and input while that is still pending. Two at once get the same.
export function joinIntent(home, origin, input) {
  const row = newIntent(origin, input), [o, controller] = row.key;
  return writeRegistry(home, (db) => {
    const last = db.prepare(`SELECT * FROM dot_intents WHERE origin = ? AND controller = ? AND kind = ? AND input_hash = ?
      ORDER BY rowid DESC LIMIT 1`).get(o, controller, row.kind, row.inputHash);
    return last?.state === 'pending' ? { created: false, intent: intentOf(last) } : insertIntent(db, row);
  });
}

export function getIntent(home, origin, controller, request) {
  const key = intentKey(origin, controller, request);
  return readRegistry(home, (db) => intentOf(db.prepare(SELECT_ONE).get(...key))) ?? null;
}

// Updates the given fields of an existing intent; kind and input hash never change. Returns it with `was`, its state until then, or
// null when there is none. Each update has a later time than the one before, so that one of another process never goes unseen.
export function updateIntent(home, origin, controller, request, patch) {
  strict(patch, Object.keys(INTENT_FIELDS), 'intent');
  const key = intentKey(origin, controller, request);
  const sets = Object.keys(patch).map((k) => [INTENT_FIELDS[k], intentField(k, patch[k])]);
  if (sets.some(([c, v]) => c === 'state' && !v)) invalid('intent');
  return writeRegistry(home, (db) => {
    const found = db.prepare(SELECT_ONE).get(...key);
    if (!found) return null;
    const sql = sets.map(([c]) => `${c} = ?`).concat('updated_at = ?').join(', ');
    db.prepare(`UPDATE dot_intents SET ${sql} WHERE origin = ? AND controller = ? AND request = ?`)
      .run(...sets.map(([, v]) => v), Math.max(Date.now(), found.updated_at + 1), ...key);
    return { ...intentOf(db.prepare(SELECT_ONE).get(...key)), was: found.state };
  });
}

// ---------- Dot worker guards ----------
//
// Local guard records the CLI must keep exactly across retries, outside the intent journal: the binding hash a
// `spawn` preview was shown for, and the target and fence (workerId, expectedState, expectedOpId) of a forced retire.
// Each lives in a small JSON file under home with owner-only permissions (0o600), keyed by
// sha256(origin, controller, request); nothing here is a credential, a body or a raw Dot thread id. A write that
// fails throws registry_failed so the caller can fail closed.

export const PREVIEW_FILE = 'dot-spawn-previews.json';
export const RETIRE_FILE = 'dot-retire-targets.json';
const BINDING_HASH = /^[A-Za-z0-9_-]{8,128}$/;
const OP_ID = /^[A-Za-z0-9][A-Za-z0-9_.:\-]{0,63}$/;
const WORKER_STATES = Object.freeze(['spawning', 'idle', 'busy', 'failed', 'retired']);

const guardKey = (origin, controller, request) => {
  const key = intentKey(origin, controller, request);
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
};

function readGuards(home, file) {
  if (!inspectFile(join(homeOf(home), file))) return {};
  let raw;
  try { raw = readFileSync(join(homeOf(home), file), 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return {};
    fail('registry_failed');
  }
  try {
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) && data.v === 1 && data.records &&
      typeof data.records === 'object' && !Array.isArray(data.records) ? data.records : fail('registry_failed');
  } catch (e) { if (e instanceof DotIntentsError) throw e; fail('registry_failed'); }
}

// Guard writers share the journal writer lock so simultaneous read/modify/rename cycles cannot lose records.
function writeGuards(home, file, records) {
  const dir = homeOf(home);
  const now = Date.now();
  const target = join(dir, file), temp = `${target}.${process.pid}.${now}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(temp, JSON.stringify({ v: 1, records }), { mode: 0o600, flag: 'wx', flush: true });
    try { chmodSync(temp, 0o600); } catch { /* Windows keeps the user-only profile ACL. */ }
    renameSync(temp, target);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* nothing to clean */ }
    fail('registry_failed');
  }
}

// Records the binding hash a spawn preview of `request` was shown for. Throws on any failure.
export function savePreview(home, origin, controller, input) {
  strict(input, ['request', 'inputHash', 'bindingHash'], 'intent');
  const { request, inputHash, bindingHash } = input;
  if (typeof inputHash !== 'string' || !PIN.test(inputHash)) invalid('intent');
  if (typeof bindingHash !== 'string' || !BINDING_HASH.test(bindingHash)) invalid('intent');
  const key = guardKey(origin, controller, request);
  return writeRegistry(home, () => {
    const records = readGuards(home, PREVIEW_FILE);
    if (records[key] && records[key].inputHash !== inputHash) fail('request_conflict', 2);
    delete records[key]; // Break timestamp ties in favor of this preview.
    records[key] = { request, inputHash, bindingHash, drifted: false, at: Date.now() };
    writeGuards(home, PREVIEW_FILE, records);
    return records[key];
  });
}

function checkedPreview(record, request) {
  if (!record) return null;
  if (record.request !== request || !valid(PIN, record.inputHash) || !valid(BINDING_HASH, record.bindingHash) ||
      typeof record.drifted !== 'boolean' || !Number.isSafeInteger(record.at)) fail('registry_failed');
  return record;
}

// The preview record for this request, or null.
export function getPreview(home, origin, controller, request) {
  const r = readGuards(home, PREVIEW_FILE)[guardKey(origin, controller, request)];
  return checkedPreview(r, request);
}

// The newest preview record (drifted or not) for this input, within maxAgeMs, whose key matches
// this origin and controller, or null.
export function findPreview(home, origin, controller, { inputHash, maxAgeMs } = {}) {
  if (typeof inputHash !== 'string' || !PIN.test(inputHash)) invalid('intent');
  const since = Number.isSafeInteger(maxAgeMs) && maxAgeMs > 0 ? Date.now() - maxAgeMs : 0;
  const records = readGuards(home, PREVIEW_FILE);
  const rows = Object.entries(records).filter(([k, r]) => r && r.inputHash === inputHash && r.at >= since &&
    typeof r.request === 'string' && INTENT_REQUEST.test(r.request) && guardKey(origin, controller, r.request) === k)
    .map(([, r]) => r).reverse().sort((a, b) => b.at - a.at);
  return checkedPreview(rows[0], rows[0]?.request);
}

// Marks the preview of `request` as drifted: its binding hash may never be applied again. Throws on any failure.
export function markPreviewDrifted(home, origin, controller, request) {
  const key = guardKey(origin, controller, request);
  return writeRegistry(home, () => {
    const records = readGuards(home, PREVIEW_FILE);
    if (!records[key]) return null;
    records[key] = { ...records[key], drifted: true };
    writeGuards(home, PREVIEW_FILE, records);
    return records[key];
  });
}

// Records the exact target and fence of a retire request, so a retry sends the same pair. Throws on any failure.
export function saveRetireTarget(home, origin, controller, { request, workerId, expectedState, expectedOpId }) {
  if (typeof workerId !== 'string' || !/^dw[0-9a-f]{24}$/.test(workerId)) invalid('intent');
  if (!WORKER_STATES.includes(expectedState)) invalid('intent');
  if (expectedOpId != null && (typeof expectedOpId !== 'string' || !OP_ID.test(expectedOpId))) invalid('intent');
  const key = guardKey(origin, controller, request);
  return writeRegistry(home, () => {
    const records = readGuards(home, RETIRE_FILE);
    if (records[key]) {
      const old = records[key];
      if (old.workerId !== workerId || old.expectedState !== expectedState || old.expectedOpId !== (expectedOpId ?? null))
        fail('request_conflict', 2);
      return old;
    }
    records[key] = { request, workerId, expectedState, expectedOpId: expectedOpId ?? null, at: Date.now() };
    writeGuards(home, RETIRE_FILE, records);
    return records[key];
  });
}

export function getRetireTarget(home, origin, controller, request) {
  const r = readGuards(home, RETIRE_FILE)[guardKey(origin, controller, request)];
  return r && r.request === request && valid(INTENT_WORKER, r.workerId) && WORKER_STATES.includes(r.expectedState) &&
    (r.expectedOpId === null || valid(OP_ID, r.expectedOpId)) ? r : null;
}
