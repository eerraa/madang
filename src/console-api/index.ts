import { consoleAuth } from './auth';
import { ownerFile } from './files';
import { roomHistory } from './history';
import { pairProof } from './host';
import { acceptPair, createFolder, folders, hostAdmin, presets, project, projectChange } from './host-input';
import { Problem, check, permissionOf } from './policy';
import { answerMark, stillHolds } from './state.mts';
import texts from '../../host/instructions.json';
import type { Env } from '../mailbox';
import { applyDevice, deviceCommand, deviceView, prepareDevice, trustEnabled } from '../access/trust';
import { sha256Hex } from '../mail/webhook';
import { oldReceipt, ownerAction } from './actions';
import { type Console, type Hooks, type Page, type Session, type Work, confirmFor, consoleContext, pageContext, workContext } from './context';
import { deviceRequest } from './device';
import { dotWorkerRequest, openDotWorkers } from './dot-workers';
import { closedRooms, roomList } from './inbox';
import { pcAdmin } from './pc-admin';
import { decideApproval } from './permissions';
import { manageProject, manageRoom, projectSnapshot } from './projects';
import { roomContext } from './room-context';
import { olderMessages, roomView } from './room-view';
import { API, type Json, action, ok, parse, settingsRequest } from './schemas';

const api = API;

// The owner's devices: what is waiting, and what an approving one does about it.
async function deviceSecurity(x: Console, session: Session, confirm: () => void, body: unknown) {
  const { storage, sql, hooks, url, post } = x;
  if (!post) {
    const request = url.searchParams.get('request');
    const state = request === null ? undefined : await hooks.dotState(request);
    check(session.current(), 'unauthenticated', 401);
    return ok({ ...deviceView(sql, session.device!), ...(state && { dot: { ...state,
      instructions: texts['dot/START.md'], subscribe: texts['dot/SUBSCRIBE.md'] } }) });
  }
  const cmd = parse(deviceCommand, body), prepared = await prepareDevice(cmd, hooks);
  return storage.transactionSync(() => {
    check(session.current(), 'unauthenticated', 401);
    if (cmd.action === 'approve') confirm();
    applyDevice(sql, cmd, prepared);
    hooks.audit('console-security', { action: cmd.action, actor: session.actor });
    return ok({ ...deviceView(sql, session.device!), ...(prepared.free && { free: prepared.free }) });
  });
}

// The PCs of the owner, their folders and projects.
function hostRequest(p: Page, body: unknown): Response | undefined {
  const { storage, sql, hooks, path, post, one, hosts, files, session, actor } = p;
  if (!post && path === api + 'hosts') return ok(hosts.list());
  if (post && path === api + 'host-disable') {
    check(!trustEnabled(sql) || session.access === 'approve', 'device_access', 403);
    const {hostId} = parse(hostAdmin[1].pick({hostId:true}), body);
    return storage.transactionSync(() => {
      check(one('SELECT 1 FROM console_hosts WHERE host_id=?',hostId), 'host_not_found', 404);
      hosts.admin({op:'host-disable',hostId});
      hooks.audit('console-host-disable',{hostId,actor});
      return ok({hostId,disabled:true});
    });
  }
  if (post && path === api + 'folders') {
    const input = parse(folders, body);
    // With full access the list goes over every drive of the PC.
    check(!trustEnabled(sql) || session.access === 'approve' || permissionOf(hosts.catalog(input.hostId)) !== 'access', 'device_access', 403);
    const result = storage.transactionSync(() => hosts.folders(input));
    if (result.pending) hooks.hint(input.hostId);
    return ok(result);
  }
  if (post && path === api + 'file') {
    const input = parse(ownerFile,body);
    const result = storage.transactionSync(() => files.take(input, session.access));
    if (input.op === 'start') hooks.audit('console-file',{job:input.job,size:input.size,actor});
    if ('ready' in result && result.ready) hooks.hint();
    return ok(result);
  }
  if (post && path === api + 'new-folder') {
    // A direct file-system change of the owner, whatever the agents of that PC may do.
    // Only an explicitly enrolled approving browser can request it.
    check(session.access === 'approve' && session.hash, 'device_access', 403);
    const input = parse(createFolder, body);
    const result = storage.transactionSync(() => hosts.createFolder(input, actor, session.hash!));
    if ('error' in result && result.error) {
      const status = result.error === 'invalid' ? 400 : result.error === 'exists' ? 409 : result.error === 'expired' ? 410 : 503;
      throw new Problem(status, result.error);
    }
    if ('pending' in result && result.pending) hooks.hint(input.hostId);
    return ok(result);
  }
  if (post && path === api + 'settings-request') {
    const {hostId,section} = parse(settingsRequest,body);
    check(hosts.catalog(hostId),'연결된 PC를 확인하세요.',404);
    sql.exec('INSERT OR REPLACE INTO console_settings_requests(host_id,section,id,created) VALUES(?,?,?,?)',hostId,section,crypto.randomUUID(),Date.now());
    hooks.audit('console-settings-request',{hostId,section,actor});
    return ok();
  }
  if (post && path === api + 'project') {
    const input = parse(project,body);
    check(!input.restore || !trustEnabled(sql) || session.access === 'approve','device_access',403);
    return storage.transactionSync(() => ok(hosts.create(input, actor)));
  }
  if (post && path === api + 'presets') {
    storage.transactionSync(() => hosts.save(parse(presets, body)));
    return ok();
  }
}

// What a signed-in page asks.
async function pageRequest(w: Work, body: unknown): Promise<Response> {
  const { req, sql, storage, url, path, post, origin, hosts, hooks, dots } = w;
  // Finish asynchronous hashing before verifying the owner session so the
  // pairing confirmation and its authorization share one synchronous turn.
  const pairing = post && path === api + 'pair' ? parse(acceptPair, body) : null;
  const proof = pairing ? await pairProof(pairing.hostId, pairing.code) : '';
  const changeProject = post && path === api + 'project-manage' ? parse(projectChange,body) : null;
  const snapshot = changeProject && JSON.stringify(projectSnapshot(w, changeProject));
  const projectRevision = snapshot && await sha256Hex(snapshot);
  const requestDigest = post && path === api + 'security' ? await sha256Hex(path + '\n' + await req.clone().text()) : '';
  const session = await consoleAuth(req, sql, origin);
  if (session instanceof Response) return session;
  if (path === api + 'security') return deviceSecurity(w, session, confirmFor(w, session, requestDigest), body);
  const display = !post && path === api + 'room', polled = display || !post && path === api + 'rooms' && !url.searchParams.has('state');
  // An open page asks for these two every few seconds, and mostly nothing is new.
  if (polled && stillHolds(sql, url.searchParams.get('since') ?? '')) {
    // A list poll may also validate the mark of a quiet room. Return no room data and renew neither mark.
    const roomSince = !display && url.searchParams.get('roomSince');
    return ok({ same: true, ...(roomSince && stillHolds(sql, roomSince) && { roomSame: true }),
      ...(display && hooks.dotActivity(url.searchParams.get('job') ?? '')) });
  }
  // Only a verified session may incur grant reads. Recheck after I/O
  // without consuming the same device proof twice.
  const needsGrants = display || post && (path === api + 'dot-worker' ||
    path === api + 'actions' && ['resume','fork','answer'].includes(String((body as Json | null)?.op)));
  const grants = needsGrants ? await hooks.grants(undefined, display) : [];
  if (needsGrants) check(session.current(),'unauthenticated',401);
  const p = pageContext(w, session, grants, { display, ...(polled && { mark: answerMark(sql) }) }), { actor } = p;
  if (path===api+'history' || path.startsWith(api+'history-')) {
    // Non-project mail may include rooms never shared with a PC. Never
    // grant access through a device sync token or a view/work browser.
    check(!trustEnabled(sql) || session.access==='approve','device_access',403);
    return roomHistory(storage,{...hooks,roomNames:hosts.roomNames},dots,path.slice(api.length),url,post,body,actor);
  }
  if (pairing) {
    check(storage.transactionSync(() => hosts.confirm(pairing.hostId, proof, actor)), '연결 코드가 잘못되었거나 만료되었습니다.', 403);
    return ok();
  }
  const answered = hostRequest(p, body);
  if (answered) return answered;
  if (changeProject) return manageProject(p, { change: changeProject, snapshot: snapshot as string, revision: projectRevision as string });
  if (post && path === api + 'room-manage') return manageRoom(p, body);
  if (post && path === api + 'approval') return decideApproval(p, body);
  if (post && path === api + 'dot-worker') return dotWorkerRequest(p, body);
  if (!post && path === api + 'dot-open') return openDotWorkers(p);
  if (!post && path === api + 'rooms') return url.searchParams.get('state') === 'closed' ? closedRooms(p) : roomList(p);
  const a = post ? parse(action, body) : null;
  const job = a?.job ?? url.searchParams.get('job') ?? '';
  const c = p.room(job);
  check(c, '허용된 방이 아닙니다.', 403);
  const r = roomContext(p, job, c);
  if (!post && path === api + 'room-older') return olderMessages(r);
  if (!post && path === api + 'room') return roomView(r);
  if (!post && path.startsWith(api + 'actions/')) return oldReceipt(r, path.slice((api + 'actions/').length));
  check(a && path === api + 'actions', 'Unknown endpoint', 404);
  return ownerAction(r, a);
}

// A single owner's console. Only the PC can create a dedicated room and bind a dispatcher.
export async function consoleRequest(
  req: Request,
  env: Env,
  storage: DurableObjectStorage,
  dots: readonly string[],
  hooks: Hooks,
): Promise<Response> {
  if (env.CONSOLE_ENABLED !== '1' || new URL(req.url).origin !== new URL(env.PUBLIC_ORIGIN).origin) return new Response(null, { status: 404 });
  const x = consoleContext(req, env, storage, dots, hooks), { sql, path, post, origin } = x;
  try {
    if (path.startsWith(api + 'auth/') || path === api + 'session') {
      const response = await consoleAuth(req, sql, origin, env.OWNER_PASSPHRASE, fn => storage.transactionSync(fn));
      return response instanceof Response ? response : new Response(null, { status: 404 });
    }
    const body = post ? await (path.startsWith(api) ? req.clone() : req).json().catch(() => null) : null;
    if (path === '/console/admin') return await pcAdmin(x, body);
    const w = workContext(x, await sha256Hex(JSON.stringify(body)));
    return await (path.startsWith('/device/v1/') ? deviceRequest(w, body) : pageRequest(w, body));
  } catch (e) {
    if (e instanceof Problem) return Response.json({ error: e.message, ...e.detail }, { status: e.status });
    throw e;
  }
}
