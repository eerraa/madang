// The registered PCs, their published catalogs, project bindings and sync requests.
import type { z } from 'zod';
import { cancelTasks, check, isMode, narrower, permissionOf, restrict } from './policy';
import { trustEnabled } from '../access/trust';
import { sha256Hex } from '../mail/webhook';
import { heartbeat } from './state.mts';
import { displayRoomName } from '../rooms/rooms';
import { supportsEffort } from './model-choice';
import type { Catalog, FolderReply, FolderResult,
  createFolder, folders, hostAdmin, presets, project, requestPair, syncHost } from './host-input';

// How long a PC's list of folders is good for choosing from, and how long for showing.
const FOLDER_LIST = 90000, FOLDER_READ = 10000;
// A known destination wakes only that PC. The hint has no content: the PC asks with its own key.
export function hintHosts(ctx: DurableObjectState, hostId?: string) {
  const sockets = hostId === undefined ? ctx.getWebSockets() : ctx.getWebSockets('host:' + hostId);
  for (const ws of sockets) try { ws.send('sync'); } catch { /* The next heartbeat recovers missed hints. */ }
}

type Hooks = {
  reconcile?(job: string, now: number): void;
  reserve(label: string, job: string): void;
  audit(action: string, data: Record<string, unknown>): void;
};
const hostLifetime = 253402300799000; // Device-only identities follow explicit host revocation.
// The Console shows the rooms made on the command line too. Their row says so in `device`, also once they belong to a project.
export const CLI_ROOM = "device LIKE 'cli:%'";
// A project in view, by its default room.
export const inView = (active: string, job: string) => `(${active}=1 OR EXISTS(SELECT 1 FROM console_lead_projects WHERE job=${job}))`;
export const isCliRoom = (row: { device?: SqlStorageValue } | undefined) => String(row?.device ?? '').startsWith('cli:');
export const showCliRoom = (sql: SqlStorage, job: string) => {
  if (!job.startsWith('console/')) sql.exec("INSERT OR IGNORE INTO console_rooms(job,device) VALUES(?,?)", job, 'cli:' + job);
};
// A PC that the server can wake syncs every 40 s (nextSync in host/wake.mjs). `seen` can be 15 s older than its last sync, and a
// sync that gets no answer is tried again after up to 30 s. One such failure must not show the PC as away.
export const online = (seen: SqlStorageValue) => Number(seen) > Date.now() - 100_000;
// How long an eight-digit PC pairing code can be approved. The per-IP request
// throttle keeps its own shorter window.
export const PAIR_CODE_TTL = 15 * 60_000;
export const pairProof = (hostId: string, code: string) => sha256Hex('pair:' + hostId + ':' + code);
export function consoleHosts(sql: SqlStorage, hooks: Hooks, dots: readonly string[]) {
  const rows = (query: string, ...args: SqlStorageValue[]) => sql.exec(query, ...args).toArray();
  const one = (query: string, ...args: SqlStorageValue[]) => rows(query, ...args)[0];
  const host = (hostId: string) => one('SELECT * FROM console_hosts WHERE host_id=?', hostId);
  const catalog = (hostId: string): Catalog | null => JSON.parse(String(host(hostId)?.catalog ?? null));
  const availableHash = (value: string, hostId: string) =>
    !one('SELECT 1 FROM console_hosts WHERE hash=? AND host_id<>? LIMIT 1', value, hostId);

  function cancel(job: string, label: string | null = null) {
    const now = Date.now();
    cancelTasks(sql, now, {job,target:label});
    hooks.reconcile?.(job, now);
  }
  function admin(input: z.infer<(typeof hostAdmin)[number]>) {
    const { hostId } = input;
    const previous = host(hostId);
    if (input.op === 'host-status') return { exists: !!previous?.hash };
    if (input.op === 'host-disable' || (previous && previous.hash !== input.hash)) {
      for (const r of rows('SELECT job FROM console_room_projects WHERE host_id=? AND active=1', hostId)) cancel(String(r.job));
      sql.exec('DELETE FROM console_project_paths WHERE job IN (SELECT job FROM console_projects WHERE host_id=?)', hostId);
      sql.exec('UPDATE dot_operations SET folder=NULL WHERE folder IS NOT NULL AND job IN (SELECT job FROM console_room_projects WHERE host_id=?)', hostId);
      sql.exec('UPDATE console_projects SET active=0 WHERE host_id=?', hostId);
      sql.exec('DELETE FROM console_lead_projects WHERE job IN (SELECT job FROM console_projects WHERE host_id=?)', hostId);
      sql.exec('UPDATE console_hosts SET hash=NULL,catalog=NULL,seen=0 WHERE host_id=?', hostId);
      sql.exec('DELETE FROM console_presets WHERE host_id=?', hostId);
      sql.exec('DELETE FROM console_folder_queries WHERE host_id=?', hostId);
      sql.exec('DELETE FROM console_folder_projects WHERE host_id=?', hostId);
      for (const r of waitingFolders(hostId)) finishFolder(r, { error: 'expired' });
      sql.exec('DELETE FROM console_file_parts WHERE id IN (SELECT id FROM console_files WHERE host_id=?)', hostId);
      sql.exec('DELETE FROM console_files WHERE host_id=?', hostId);
    }
    sql.exec('DELETE FROM console_pair WHERE host_id=?', hostId);
    if (input.op === 'host-disable') return {};
    check(availableHash(input.hash, hostId), '이미 등록된 장치입니다.');
    sql.exec(`INSERT INTO console_hosts(host_id,name,hash,seen) VALUES(?,?,?,0)
      ON CONFLICT(host_id) DO UPDATE SET name=excluded.name,hash=excluded.hash`, hostId, input.name, input.hash);
    return {};
  }

  // Return a status instead of throwing so the caller commits attempt counters.
  function pair(input: z.infer<typeof requestPair>, proof: string, ip: string) {
    const now = Date.now();
    sql.exec('DELETE FROM console_pair_limits WHERE until<=?', now);
    sql.exec('DELETE FROM console_pair WHERE expires<=?', now);
    if (Number(one('SELECT COUNT(*) n FROM console_pair_limits').n) >= 500) return 429;
    sql.exec('INSERT INTO console_pair_limits(ip,until,n) VALUES(?,?,1) ON CONFLICT(ip) DO UPDATE SET n=n+1', ip, now + 300000);
    if (Number(one('SELECT n FROM console_pair_limits WHERE ip=?', ip).n) > 10) return 429;
    const current = one('SELECT * FROM console_pair WHERE host_id=?', input.hostId);
    if (current) return current.hash === input.hash && current.proof === proof ? 200 : 409;
    if (host(input.hostId) || !availableHash(input.hash, input.hostId)) return 409;
    if (Number(one('SELECT COUNT(*) n FROM console_pair').n) >= 100) return 429;
    sql.exec('INSERT INTO console_pair(host_id,name,hash,proof,expires,attempts) VALUES(?,?,?,?,?,0)', input.hostId, input.name, input.hash, proof, now + PAIR_CODE_TTL);
    return 200;
  }
  function confirm(hostId: string, proof: string, actor: string) {
    const r = one('SELECT * FROM console_pair WHERE host_id=? AND expires>? AND attempts<5', hostId, Date.now());
    if (!r || host(hostId)) return false;
    if (r.proof !== proof) {
      sql.exec('UPDATE console_pair SET attempts=attempts+1 WHERE host_id=?', hostId);
      return false;
    }
    admin({ op: 'host', hostId, name: String(r.name), hash: String(r.hash) });
    hooks.audit('console-pair', { hostId, actor });
    return true;
  }
  // The PC's catalog is authoritative for availability, never for the owner's
  // choices. A heartbeat must not reopen a closed or removed project.
  function choices(hostId:string, c:Pick<Catalog,'projects'>) {
    const pinned = rows(`SELECT f.project_id AS id,f.name,f.available FROM console_folder_projects f
      LEFT JOIN console_projects p USING(host_id,project_id)
      WHERE f.host_id=? AND ${inView('f.available','p.job')} ORDER BY f.rowid DESC`,hostId);
    const states = new Map(rows('SELECT * FROM console_project_state WHERE host_id=?',hostId)
      .map(s => [s.project_id,s]));
    const ids = new Set(pinned.map(p => p.id));
    const listed = new Set(c.projects.map(p => p.id));
    // noPc: only a lead put it here. The PC may not work in that folder.
    const projects:(Catalog['projects'][number] & {noPc?:true})[] = [], closedProjects:Catalog['projects'] = [], excludedProjects:Catalog['projects'] = [];
    for (const p of [...pinned,...c.projects.filter(p => !ids.has(p.id))]) {
      const s = states.get(p.id);
      const item = {id:String(p.id),name:String(s?.alias ?? p.name),...('available' in p && !p.available && !listed.has(String(p.id)) && {noPc:true as const})};
      if (s?.state === 'deleted') excludedProjects.push(item);
      else if (s?.state === 'closed') closedProjects.push(item);
      else projects.push(item);
    }
    return {projects,...(closedProjects.length && {closedProjects}),...(excludedProjects.length && {excludedProjects})};
  }
  function list() {
    return {
      hosts: rows('SELECT * FROM console_hosts WHERE hash IS NOT NULL ORDER BY rowid').map(h => {
        const c: Catalog | null = JSON.parse(String(h.catalog));
        return { hostId: String(h.host_id), name: String(h.name), online: online(h.seen), permission: permissionOf(c),
          providers: c?.providers ?? [], ...(c?.unreadable && { unreadable: c.unreadable }), ...choices(String(h.host_id), c ?? { projects: [] }) };
      }),
      presets: rows('SELECT config FROM console_presets ORDER BY rowid').map(r => JSON.parse(String(r.config))),
    };
  }
  // What a person calls each console room: its project (gone: the PC no longer lists it, null when its name is not known), its own name if it has one, and the PC.
  function roomNames() {
    const pcs = new Map(rows('SELECT host_id,name,catalog FROM console_hosts').map(h => {
      const c = h.catalog ? choices(String(h.host_id), JSON.parse(String(h.catalog))) : { projects: [], closedProjects: undefined, excludedProjects: undefined };
      return [h.host_id, { pc: String(h.name), names: new Map([...c.projects, ...c.closedProjects ?? [], ...c.excludedProjects ?? []].map(p => [p.id, p.name])) }];
    }));
    return new Map(rows(`SELECT r.job,r.host_id,r.project_id,r.room_name,n.name AS was FROM console_room_projects r
      LEFT JOIN console_project_names n USING(host_id,project_id)`).map(r => {
      const id = String(r.project_id), at = pcs.get(r.host_id), listed = at?.names.get(id);
      return [String(r.job), { project: listed ?? (r.was === null ? null : String(r.was)), ...(!listed && { gone: true }), workspace: id === 'pc-workspace', room: r.room_name === null ? null : String(r.room_name), pc: at?.pc ?? '' }];
    }));
  }
  // Enumeration is owner-initiated and single-level. The relay never receives
  // a path. A new request replaces an expired result, not a reply still in flight.
  function browse(input: z.infer<typeof folders>) {
    const { hostId, parentId = '' } = input;
    check(host(hostId)?.hash, '등록된 PC를 확인하세요.');
    const now = Date.now();
    sql.exec('DELETE FROM console_folder_queries WHERE expires<=?', now);
    // A list stays for a while so that a folder in it can be chosen, but only the page that waited for it reads it:
    // whoever opens the list again asks the PC again, which may allow other folders by now.
    sql.exec(`DELETE FROM console_folder_queries WHERE host_id=? AND parent_id=? AND expires<?
      AND NOT coalesce(json_extract(result,'$.unavailable'),result IS NULL)`, hostId, parentId, now + FOLDER_LIST - FOLDER_READ);
    const existing = one('SELECT result FROM console_folder_queries WHERE host_id=? AND parent_id=?', hostId, parentId);
    if (existing?.result) {
      const reply: FolderReply = JSON.parse(String(existing.result));
      check(!reply.unavailable, '이 폴더에 접근할 수 없습니다. 상위 폴더에서 다시 선택하세요.');
      return { folders: reply.folders, truncated: reply.truncated };
    }
    if (!existing) {
      check(Number(one('SELECT COUNT(*) n FROM console_folder_queries WHERE host_id=? AND result IS NULL', hostId).n) < 8,
        'PC가 다른 폴더를 확인하고 있습니다. 잠시 후 다시 시도하세요.', 429);
      sql.exec(`DELETE FROM console_folder_queries WHERE rowid IN
        (SELECT rowid FROM console_folder_queries WHERE host_id=? AND result IS NOT NULL ORDER BY rowid DESC LIMIT -1 OFFSET 15)`, hostId);
      sql.exec('INSERT INTO console_folder_queries(host_id,parent_id,request_id,expires) VALUES(?,?,?,?)', hostId, parentId, crypto.randomUUID(), now + 120000);
    }
    return { pending: true };
  }

  const waitingFolders = (hostId: string) => rows(
    'SELECT * FROM console_folder_creates WHERE host_id=? AND result IS NULL ORDER BY rowid', hostId);
  const hasPinSpace = (hostId: string) => Number(one(`SELECT
    (SELECT COUNT(*) FROM console_folder_projects WHERE host_id=?) +
    (SELECT COUNT(*) FROM console_folder_creates WHERE host_id=? AND result IS NULL AND expires>?) n`,
    hostId, hostId, Date.now()).n) < 200;
  // Queued writes are capabilities of the specific approving session. Lock,
  // sign-out, removal of a device or expiry must stop even an unacknowledged retry.
  const approved = (session: SqlStorageValue, actor: SqlStorageValue) => trustEnabled(sql) && !!one(`
    SELECT 1 FROM console_sessions s JOIN trust_sessions t USING(hash) JOIN trust_devices d ON d.id=t.device
    JOIN trust_owner o ON o.id=1 WHERE o.locked=0 AND s.hash=? AND s.actor=? AND s.expires_at>? AND d.access='approve'`,
    session, actor, Date.now());

  function finishFolder(r: ReturnType<typeof rows>[number], result: FolderResult) {
    sql.exec('UPDATE console_folder_creates SET result=? WHERE request_id=?', JSON.stringify(result), r.request_id);
    hooks.audit('console-folder-result', { actor: r.actor, hostId: r.host_id, requestId: r.request_id,
      ...('error' in result ? { error: result.error } : { projectId: result.folder.id }) });
  }
  function knownParent(c: Catalog, parentId: string) {
    const saved = one('SELECT available FROM console_folder_projects WHERE host_id=? AND project_id=?', c.hostId, parentId);
    if (saved) return !!saved.available;
    const page = one(`SELECT json_extract(result,'$.unavailable') AS denied FROM console_folder_queries
      WHERE host_id=? AND parent_id=? AND result IS NOT NULL AND expires>?`, c.hostId, parentId, Date.now());
    if (page) return !page.denied;
    return c.projects.some(p => p.id === parentId) || !!one(`
      SELECT 1 FROM console_folder_queries q,json_each(q.result,'$.folders') f
      WHERE q.host_id=? AND q.expires>? AND NOT coalesce(json_extract(q.result,'$.unavailable'),0)
      AND json_extract(f.value,'$.id')=? LIMIT 1`, c.hostId, Date.now(), parentId);
  }
  function enqueueFolder(input: z.infer<typeof createFolder>, actor: string, session: string): FolderResult | { pending: true } {
    const { hostId, parentId, name, requestId } = input;
    const now = Date.now();
    const previous = one('SELECT * FROM console_folder_creates WHERE request_id=?', requestId);
    if (previous && (previous.host_id !== hostId || previous.parent_id !== parentId || previous.name !== name ||
      previous.session_hash !== session || previous.actor !== actor)) return { error: 'invalid' };
    if (!approved(session, actor)) return { error: 'unavailable' };
    if (previous?.result) {
      const saved = JSON.parse(String(previous.result));
      return saved.error && Number(previous.expires) <= now ? { error: 'expired' } : saved;
    }
    if (previous) {
      if (Number(previous.expires) > now) return { pending: true };
      finishFolder(previous, { error: 'expired' });
      return { error: 'expired' };
    }
    const c = catalog(hostId);
    if (!c || !online(host(hostId)?.seen) || !knownParent(c, parentId))
      return { error: 'unavailable' };
    // Keep terminal receipts for a day. Never evict a live id to admit a new request.
    sql.exec('DELETE FROM console_folder_creates WHERE host_id=? AND expires<=?', hostId, now - 86400000);
    const waiting = waitingFolders(hostId).filter(r => Number(r.expires) > now);
    if (waiting.some(r => r.parent_id === parentId && String(r.name).toUpperCase() === name.toUpperCase()))
      return { error: 'exists' };
    if (waiting.length >= 8 || !hasPinSpace(hostId) ||
        Number(one('SELECT COUNT(*) n FROM console_folder_creates WHERE host_id=?', hostId).n) >= 512)
      return { error: 'unavailable' };
    sql.exec(`INSERT INTO console_folder_creates(request_id,host_id,parent_id,name,actor,session_hash,expires)
      VALUES(?,?,?,?,?,?,?)`, requestId, hostId, parentId, name, actor, session, now + 60000);
    hooks.audit('console-folder-request', { actor, hostId, requestId, parentId });
    return { pending: true };
  }

  function relayFolder(input: z.infer<typeof syncHost>, now: number) {
    const { hostId, createdFolder: reply } = input;
    const waiting = waitingFolders(hostId);
    if (!waiting.length) return;
    let next;
    for (const r of waiting) {
      if (Number(r.expires) <= now || !approved(r.session_hash, r.actor) ||
          one('SELECT 1 FROM console_folder_projects WHERE host_id=? AND project_id=? AND available=0', hostId, r.parent_id)) {
        finishFolder(r, { error: 'expired' });
      } else if (r.offered && reply && r.request_id === reply.requestId) {
        if ('error' in reply) finishFolder(r, { error: reply.error });
        else if (reply.folder.name !== r.name || reply.folder.id === r.parent_id) finishFolder(r, { error: 'invalid' });
        else {
          sql.exec('INSERT OR REPLACE INTO console_folder_projects(host_id,project_id,name,available) VALUES(?,?,?,1)', hostId, reply.folder.id, reply.folder.name);
          sql.exec('DELETE FROM console_folder_queries WHERE host_id=? AND parent_id=?', hostId, r.parent_id);
          finishFolder(r, { folder: reply.folder });
        }
      } else if (!next) {
        if (!r.offered) sql.exec('UPDATE console_folder_creates SET offered=1 WHERE request_id=?', r.request_id);
        next = { requestId: r.request_id, parentId: r.parent_id, name: r.name, expiresAt: r.expires };
      }
    }
    return next;
  }

  function selectFolder(hostId: string, projectId: string) {
    const saved = one('SELECT available FROM console_folder_projects WHERE host_id=? AND project_id=?', hostId, projectId);
    if (saved) {
      check(saved.available, 'PC에서 접근할 수 없는 폴더입니다.');
      return;
    }
    const item = one(`SELECT json_extract(f.value,'$.name') AS name FROM console_folder_queries q,
      json_each(q.result,'$.folders') f WHERE q.host_id=? AND q.expires>? AND json_extract(f.value,'$.id')=? LIMIT 1`,
      hostId, Date.now(), projectId);
    check(item?.name, 'PC와 프로젝트를 확인하세요. 폴더 목록을 새로 고쳐 보세요.');
    check(hasPinSpace(hostId),
      '직접 선택한 폴더는 PC마다 최대 200개까지 등록할 수 있습니다.');
    sql.exec('INSERT OR REPLACE INTO console_folder_projects(host_id,project_id,name,available) VALUES(?,?,?,1)', hostId, projectId, item.name);
    sql.exec('UPDATE console_projects SET active=1 WHERE host_id=? AND project_id=?', hostId, projectId);
  }
  function save(input: z.infer<typeof presets>) {
    // A catalog refresh can make a saved combination unavailable. Allow the
    // owner to keep or rename it while editing other presets, never to run it.
    const stored = rows('SELECT config FROM console_presets ORDER BY rowid').map(row => String(row.config));
    check(!input.before || JSON.stringify(input.before.map(p => JSON.stringify(p))) === JSON.stringify(stored),
      '다른 창에서 프리셋을 바꿨습니다. 닫고 다시 열어 고치세요.');
    const previous = new Map(rows('SELECT id,config FROM console_presets')
      .map(row => [String(row.id), JSON.parse(String(row.config)) as typeof input.presets[number]]));
    sql.exec('DELETE FROM console_presets');
    const cache = new Map<string, Catalog | null>();
    for (const p of input.presets) {
      if (!cache.has(p.hostId)) cache.set(p.hostId, catalog(p.hostId));
      const provider = cache.get(p.hostId)?.providers.find(v => v.id === p.providerId);
      const old = previous.get(p.id);
      const kept = old && old.hostId === p.hostId && old.providerId === p.providerId &&
        old.model === p.model && old.effort === p.effort;
      check(provider && (kept || supportsEffort(provider, p.model, p.effort)), '프리셋의 모델과 추론 수준을 확인하세요.', 400);
      sql.exec('INSERT INTO console_presets(id,host_id,provider_id,config) VALUES(?,?,?,?)', p.id, p.hostId, p.providerId, JSON.stringify(p));
    }
  }

  // Reconcile only on catalog changes or explicit project creation. Labels are
  // global mailbox identities, independent of a provider's display name.
  function bind(job: string, providers: Catalog['providers']) {
    const existing = rows(`SELECT b.*,p.host FROM console_bindings b JOIN console_profiles p USING(job,label) WHERE b.job=?`, job);
    for (const b of existing) {
      const p = providers.find(v => v.id === b.provider_id);
      if (b.enabled && (!p?.available || p.host !== b.host)) cancel(job, String(b.label));
      if (!p) {
        if (!b.enabled) continue;
        sql.exec('UPDATE console_bindings SET enabled=0 WHERE job=? AND label=?', job, b.label);
        continue;
      }
      if (p.host !== b.host) sql.exec('UPDATE console_profiles SET host=? WHERE job=? AND label=?', p.host, job, b.label);
      if (+p.available !== b.enabled)
        sql.exec('UPDATE console_bindings SET enabled=? WHERE job=? AND label=?', +p.available, job, b.label);
    }
    for (const p of providers) {
      if (existing.some(b => b.provider_id === p.id)) continue;
      const label = 'pc' + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
      check(!dots.includes(label) && !one('SELECT 1 FROM label_reservations WHERE label=?', label), '다시 시도하세요.');
      const key = crypto.randomUUID().replaceAll('-', '');
      hooks.reserve(label, job);
      sql.exec(`INSERT INTO agent_keys(id,kind,label,rooms,hash,note,created_at,expires_at)
        VALUES(?,'agent',?,?,'device-only','Host',?,?)`, key, label, JSON.stringify([job]), Date.now(), hostLifetime);
      sql.exec('INSERT INTO console_profiles(job,label,key_id,host) VALUES(?,?,?,?)', job, label, key, p.host);
      sql.exec('INSERT INTO console_bindings(job,label,provider_id,enabled) VALUES(?,?,?,?)', job, label, p.id, +p.available);
    }
  }
  function nameAvailable(parent: string, name: string, except = '') {
    const key = name.toLowerCase();
    return !['기본 방', 'default room', 'main room'].includes(key) &&
      !rows('SELECT name FROM console_extra_rooms WHERE default_job=? AND job<>?',parent,except)
        .some(row => displayRoomName(String(row.name)).toLowerCase() === key);
  }
  // placed: a folder the PC itself names for a lead's room, and whether its agents may work there.
  function create(input: z.infer<typeof project>, actor: string, placed?: { name: string; runs: boolean }) {
    const { hostId, projectId, roomName, requestId } = input;
    const c = catalog(hostId);
    check(c, 'PC와 프로젝트를 확인하세요.');
    const state = one('SELECT state FROM console_project_state WHERE host_id=? AND project_id=?',hostId,projectId);
    check(state?.state !== 'closed','project_closed');
    if (state?.state === 'deleted') {
      check(input.restore,'project_deleted');
      sql.exec('DELETE FROM console_project_state WHERE host_id=? AND project_id=?',hostId,projectId);
    }
    const listed = c.projects.some(p => p.id === projectId);
    const known = one(`SELECT ${inView('0','p.job')} AS lead FROM console_projects p WHERE host_id=? AND project_id=?`, hostId, projectId);
    if (!listed && placed) {
      if (!one('SELECT 1 FROM console_folder_projects WHERE host_id=? AND project_id=?', hostId, projectId)) {
        check(hasPinSpace(hostId), 'too_many_folders');
        sql.exec('INSERT INTO console_folder_projects(host_id,project_id,name,available) VALUES(?,?,?,?)', hostId, projectId, placed.name, +placed.runs);
      }
    } else if (!listed && !known?.lead) selectFolder(hostId, projectId);
    const existing = one(`SELECT p.job,p.active,r.state FROM console_projects p
      JOIN rooms r USING(job) WHERE host_id=? AND project_id=?`, hostId, projectId);
    if (existing) {
      check((existing.active || known?.lead || placed) && existing.state === 'open', '사용할 수 없는 방입니다.');
      if (placed) sql.exec('INSERT OR IGNORE INTO console_lead_projects(job) VALUES(?)', existing.job);
      if (!roomName) return { job: existing.job };
    }
    const runs = existing ? !!existing.active : listed || !placed || placed.runs;
    function openRoom() {
      const job = 'console/p' + crypto.randomUUID().replaceAll('-', '');
      sql.exec("INSERT INTO rooms(job,state,note,created_at) VALUES(?,'open','Owner console',?)", job, Date.now());
      sql.exec('INSERT INTO console_rooms(job,device) VALUES(?,?)', job, 'host:' + job);
      // Without a PC that may work here its agents have no place in the room. They get it as soon as the PC may (sync).
      if (runs) bind(job, c!.providers);
      hooks.audit('console-project', { actor, hostId, projectId, job });
      return job;
    }
    const defaultJob = existing?.job ?? openRoom();
    if (!existing) {
      sql.exec('INSERT INTO console_projects(job,host_id,project_id,active) VALUES(?,?,?,?)', defaultJob, hostId, projectId, +runs);
      if (placed) sql.exec('INSERT INTO console_lead_projects(job) VALUES(?)', defaultJob);
    }
    if (!roomName) return { job: defaultJob };
    const previous = one('SELECT * FROM console_extra_rooms WHERE request_id=?', requestId!);
    if (previous) {
      check(previous.default_job === defaultJob && displayRoomName(String(previous.name)) === roomName, '이미 사용된 요청 번호입니다.');
      check(one("SELECT 1 FROM rooms WHERE job=? AND state='open'",previous.job),'사용할 수 없는 방입니다.');
      return { job: previous.job };
    }
    check(nameAvailable(String(defaultJob),roomName),
      '이미 사용 중인 방 이름입니다. 다른 이름을 입력하세요.');
    const job = openRoom();
    sql.exec('INSERT INTO console_extra_rooms(job,default_job,name,request_id) VALUES(?,?,?,?)', job, defaultJob, roomName, requestId!);
    return { job };
  }

  // The workers of a lead's room go on with what they were given.
  function connect(job: string, hostId: string, projectId: string, name: string, actor: string, placed?: { name: string; runs: boolean }) {
    const parent = String(create({ hostId, projectId }, actor, placed).job);
    check(nameAvailable(parent, name, job), 'room_name_taken');
    const old = one('SELECT default_job FROM console_extra_rooms WHERE job=?', job);
    if (old && old.default_job !== parent) disconnect(job);
    sql.exec('INSERT OR REPLACE INTO console_extra_rooms(job,default_job,name,request_id) VALUES(?,?,?,?)', job, parent, name, 'cli:' + job);
    if (one('SELECT active FROM console_projects WHERE job=?', parent).active) bind(job, catalog(hostId)!.providers);
    return parent;
  }
  function disconnect(job: string) {
    cancel(job);
    sql.exec('UPDATE console_bindings SET enabled=0 WHERE job=?', job);
    sql.exec('UPDATE dot_operations SET folder=NULL WHERE job=? AND folder IS NOT NULL', job);
    sql.exec('DELETE FROM console_extra_rooms WHERE job=?', job);
  }

  function sync(input: z.infer<typeof syncHost>, token: string, wakeCloud: (job: string, now: number) => void) {
    const { hostId, catalog: c } = input;
    const h = host(hostId), now = Date.now();
    check(h?.hash === token, 'Device unavailable', 403);
    check(!c || c.hostId === hostId, 'PC 이름을 확인하세요.', 400);
    if (input.folderReply) {
      const reply = input.folderReply;
      // Late replies from an earlier request must not replace a fresh listing.
      sql.exec(`UPDATE console_folder_queries SET result=?,expires=?
        WHERE host_id=? AND request_id=? AND result IS NULL AND expires>?`,
        JSON.stringify(reply), now + (reply.unavailable ? 15000 : FOLDER_LIST), hostId, reply.requestId, now);
    }
    let availabilityChanged = false;
    for (const f of input.folderAvailability ?? []) {
      const update = sql.exec('UPDATE console_folder_projects SET available=? WHERE host_id=? AND project_id=? AND available<>?',
        +f.available, hostId, f.id, +f.available);
      if (update.rowsWritten) availabilityChanged = true;
      if (f.name) sql.exec('UPDATE console_folder_projects SET name=? WHERE host_id=? AND project_id=? AND name<>?', f.name, hostId, f.id, f.name);
    }
    const creation = relayFolder(input, now);
    const folderProjects = rows('SELECT project_id,name,available FROM console_folder_projects WHERE host_id=?', hostId)
      .map(r => ({ id: String(r.project_id), available: !!r.available, name: String(r.name) }));
    const json = c && JSON.stringify(c);
    if ((c && json !== h.catalog) || availabilityChanged || (input.folderAvailability?.length && !h.catalog)) {
      const previous: Catalog | null = JSON.parse(String(h.catalog));
      const next = c ?? previous;
      check(next, 'PC 정보를 먼저 전송하세요.');
      // An asynchronous model discovery or display-name change does not alter
      // the job bindings. Avoid rewriting every project on those updates.
      const changed = !previous || previous.providers.length !== next.providers.length ||
        next.providers.some(p => !previous.providers.some(v => v.id === p.id && v.host === p.host && v.available === p.available));
      const projects = new Set(next.projects.map(p => p.id));
      const narrowed = narrower(permissionOf(previous), permissionOf(next));
      const before = previous ? choices(hostId, previous) : null;
      const called = new Map([...before?.projects ?? [], ...before?.closedProjects ?? [], ...before?.excludedProjects ?? []].map(p => [p.id, p.name]));
      for (const f of folderProjects) if (f.available) projects.add(f.id);
      for (const r of rows('SELECT * FROM console_room_projects WHERE host_id=?', hostId)) {
        const job = String(r.job);
        const active = projects.has(String(r.project_id));
        if (r.active && !active) cancel(job);
        else if (narrowed) {
          restrict(sql, job, now);
          hooks.reconcile?.(job, now);
        }
        // The room can stay in view for its leads: the PC's agents leave it.
        if (r.active && !active) sql.exec('UPDATE console_bindings SET enabled=0 WHERE job=? AND enabled=1', job);
        if (r.job === r.default_job && !!r.active !== active)
          sql.exec('UPDATE console_projects SET active=? WHERE job=?', +active, job);
        const name = r.job === r.default_job && r.active && !active && called.get(String(r.project_id));
        if (name) sql.exec('INSERT OR REPLACE INTO console_project_names(host_id,project_id,name) VALUES(?,?,?)', hostId, r.project_id, name);
        if (active && (changed || !r.active)) bind(job, next.providers);
      }
      for (const p of rows('SELECT * FROM console_presets WHERE host_id=?', hostId)) {
        if (!next.providers.some(v => v.id === p.provider_id))
          sql.exec('DELETE FROM console_presets WHERE id=?', p.id);
      }
      if (json) sql.exec('UPDATE console_hosts SET name=?,catalog=? WHERE host_id=?', next.name, json, hostId);
    }
    // An active model host syncs every 2.5 s. Keep the heartbeat well
    // inside the online window without rewriting it on every sync. An open page hears at once of a PC that was away.
    const seen = () => sql.exec('UPDATE console_hosts SET seen=? WHERE host_id=?', now, hostId);
    if (!online(h.seen)) seen();
    else if (now - Number(h.seen) >= 15_000) heartbeat(sql, seen);
    const rooms = new Map<string, { job: string; projectId: string; bindings: { id: string; providerId: string }[] }>();
    // Drive the heartbeat from open rooms. Joining the UNION view by host
    // visits closed rooms and their entire task history on every poll.
    // A project only leads use counts too, for the mail its Dots wait for. No agent of the PC has a binding in it.
    for (const r of rows(`SELECT r.job,p.project_id,b.label,b.provider_id FROM rooms r
      CROSS JOIN console_rooms c ON c.job=r.job
      LEFT JOIN console_extra_rooms e ON e.job=r.job
      CROSS JOIN console_projects p ON p.job=COALESCE(e.default_job,r.job)
      LEFT JOIN console_bindings b INDEXED BY console_bound ON b.job=r.job AND b.enabled=1
      WHERE p.host_id=? AND ${inView('p.active','p.job')} AND r.state='open'`, hostId)) {
      const job = String(r.job);
      if (!rooms.has(job)) rooms.set(job, { job, projectId: String(r.project_id), bindings: [] });
      if (r.label) rooms.get(job)!.bindings.push({ id: String(r.label), providerId: String(r.provider_id) });
    }
    // Paths are a separate snapshot. A late sync cannot put back a closed project's folder.
    if (input.projectPaths) {
      const open = new Set([...rooms.values()].map(r => r.projectId));
      const paths = new Map(input.projectPaths.filter(p => p.id !== 'pc-workspace' && open.has(p.id)).map(p => [p.id,p.folder]));
      for (const p of rows(`SELECT p.job,p.project_id,f.folder FROM console_projects p
        LEFT JOIN console_project_paths f USING(job) WHERE p.host_id=?`,hostId)) {
        const folder = paths.get(String(p.project_id));
        if (folder && p.folder !== folder) sql.exec('INSERT OR REPLACE INTO console_project_paths(job,folder) VALUES(?,?)',p.job,folder);
        if (!folder && p.folder) sql.exec('DELETE FROM console_project_paths WHERE job=?',p.job);
      }
    }
    const pending: string[] = [];
    for (const r of rows(`SELECT DISTINCT job,state='pc_wait' AS cloud FROM console_tasks
      WHERE job IN (SELECT value FROM json_each(?)) AND state IN ('queued','pc_wait','claimed')
        AND (state<>'claimed' OR updated<?)`, JSON.stringify([...rooms.keys()]), now - 30000)
    ) {
      const job = String(r.job);
      // Dot can run with no local CLI configured. In that case no local agent
      // will ever send a claim, so a heartbeat must release its waiting mail.
      if (r.cloud) wakeCloud(job, now);
      else pending.push(job);
    }
    // A recently closed room can still have a running task on this PC.
    // Start with recent stop signals, not every task ever seen on this host.
    const cancelled = [...new Set(rows(`SELECT t.id FROM (
        SELECT id FROM console_tasks INDEXED BY console_cancelled WHERE state='cancelled' AND updated>?1
        UNION ALL SELECT id FROM console_revoked_runs INDEXED BY console_revoked_time WHERE at>?1) stop
      CROSS JOIN console_tasks t ON t.id=stop.id
      WHERE EXISTS (
        SELECT 1 FROM console_projects p WHERE p.job=COALESCE(
          (SELECT default_job FROM console_extra_rooms WHERE job=t.job),t.job) AND p.host_id=?)`,
      now - 86400000, hostId).map(r => r.id))];
    const query = one(`SELECT request_id,parent_id FROM console_folder_queries
      WHERE host_id=? AND result IS NULL AND expires>? ORDER BY rowid LIMIT 1`, hostId, now);
    return { rooms: [...rooms.values()], pending, cancelled,
      needCatalog: !json && !isMode(JSON.parse(String(h.catalog))?.permission),
      ...(creation && { createFolder: creation }),
      ...(query && { folderRequest: { requestId: query.request_id, parentId: query.parent_id || undefined } }),
      ...(folderProjects.length && { folderProjects }) };
  }
  // The default room of a project, whether it is in view or not.
  const projectRoom = (hostId: string, projectId: string) => {
    const p = one('SELECT job FROM console_projects WHERE host_id=? AND project_id=?', hostId, projectId);
    return p && String(p.job);
  };
  return { admin, pair, confirm, projectRoom, list, roomNames, choices, save, create, connect, disconnect, nameAvailable, sync, catalog, folders: browse, createFolder: enqueueFolder };
}
