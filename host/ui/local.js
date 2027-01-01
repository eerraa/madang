// Local settings bridge. A launcher ticket (one use, in the fragment) becomes a session that lives
// only in this page's memory. After that exchange the browser keeps one non-extractable ECDSA key
// for this origin in IndexedDB, and the Host remembers its public half for 30 days from the last use, also
// across a restart. A reload, a bookmark or a new tab proves possession of it and gets a session. No ticket
// or session is ever stored, put in a cookie, the URL or history. Only an allowlisted tab name stays in this
// tab's history entry.
(() => {
  'use strict';
  const en = () => window.madangEnglish === true;
  const tr = (ko, english) => en() ? english : ko;
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;
  // Page tabs without a launcher section come back only through this entry.
  const TABS = new Set(['home', 'providers', 'roots', 'policy', 'dots', 'automation', 'security', 'server']);
  let ticket;
  {
    const match = location.hash.match(/^#local=([A-Za-z0-9_-]{43})(?:&section=(providers|policy|roots|server|home|security|permissions|dots|automation))?(?:&connect=([A-Za-z0-9_-]{0,40}))?$/);
    ticket = match?.[1];
    if (match?.[2]) window.madangSection = match[2];
    if (match?.[3] !== undefined) window.madangConnect = match[3];
  }
  // A reload keeps the tab that was open; anything else in the history entry is dropped.
  let kept = null;
  try {
    const tab = history.state?.madangTab;
    if (typeof tab === 'string' && TABS.has(tab)) kept = {madangTab: tab};
  } catch { /* No history state. */ }
  history.replaceState(kept, '', '/');

  // Why this tab has no access: 'missing' (opened without a link and no saved key) or 'expired' (the Host no
  // longer knows the saved key, or there is none and the session ended). Never used for other failures.
  function authError(kind) {
    const error = Error(kind === 'missing'
      ? tr('이 PC 설정을 열려면 마당 앱 폴더의 Madang.exe를 두 번 클릭하세요.', 'To open This PC settings, double-click Madang.exe in the Madang app folder.')
      : tr('이 PC 설정 접속이 만료되었습니다. 마당 앱 폴더의 Madang.exe를 두 번 클릭해 다시 여세요.', 'Access to This PC settings has expired. Double-click Madang.exe in the Madang app folder to open it again.'));
    error.auth = kind;
    return error;
  }
  function offlineError() {
    const error = Error(tr('이 PC의 마당에 연결할 수 없습니다. 꺼져 있다면 마당 앱 폴더의 Madang.exe로 켜세요.', 'Could not reach Madang on this PC. If it is stopped, start it with Madang.exe in the Madang app folder.'));
    error.offline = true;
    return error;
  }
  function serverError({status, data}) {
    // A sentence with a path or a number in it brings its English along.
    const error = Error((en() && data.en) || window.madangError?.(data.error) || data.error || tr('설정을 완료하지 못했습니다.', 'Could not finish setup.'));
    // The HTTP status and a short refusal code, so a caller can tell a refusal from an answer that never came.
    if (Number.isInteger(status)) error.status = status;
    if (typeof data.error === 'string' && /^[a-z_]{1,40}$/.test(data.error)) error.code = data.error;
    // What kind of failure the Host names beside its sentence (host/platform.mjs InputError). Decide on this, never on the text.
    if (typeof data.kind === 'string' && /^[a-z_]{1,40}$/.test(data.kind)) error.kind = data.kind;
    // A refused stop or restart says why (active, busy, unsupported) and how many tasks run.
    if (typeof data.reason === 'string') error.reason = data.reason;
    if (Number.isInteger(data.active)) error.active = data.active;
    return error;
  }

  // Same origin, no cookies, no cache, no redirects. Resolves with the status and the parsed answer.
  // signal goes only to the operation itself: aborting it never touches the exchange or a resume.
  async function request(op, token, body, signal) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let r;
    try {
      r = await fetch('/local/' + op, {headers, method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body), credentials: 'omit', redirect: 'error', cache: 'no-store', signal});
    } catch (e) {
      if (signal?.aborted || e?.name === 'AbortError') throw e;
      throw offlineError();
    }
    // A Host that is stopping or restarting. Its answer says nothing about this browser.
    if (r.status === 503) throw offlineError();
    let data;
    try { data = await r.json(); } catch { data = null; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      if (r.ok) throw serverError({data: {}});
      data = {};
    }
    return {status: r.status, ok: r.ok, data};
  }

  // ---------- the saved key (IndexedDB, this origin only) ----------

  const keySupport = () => {
    try {
      return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && !!crypto.subtle &&
        typeof TextEncoder !== 'undefined' && typeof btoa === 'function' && window.isSecureContext !== false;
    } catch { return false; }
  };
  const b64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let opening = null;
  function database() {
    opening ??= new Promise((resolve, reject) => {
      const open = indexedDB.open('madang-settings', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      open.onerror = () => reject(open.error || Error('IndexedDB'));
      open.onblocked = () => reject(Error('IndexedDB blocked'));
    }).catch(e => { opening = null; throw e; });
    return opening;
  }
  // One transaction on the single record; step(store, current, done) runs inside it, so a check and
  // its write cannot interleave with another tab.
  async function withKey(mode, step) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('keys', mode);
      const store = tx.objectStore('keys');
      let result = null;
      const get = store.get('current');
      get.onsuccess = () => { result = step(store, get.result ?? null) ?? null; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error || Error('IndexedDB'));
    });
  }
  const usable = k => !!k && typeof k.publicKey === 'string' && k.privateKey && typeof k.expiresAt === 'number' && k.expiresAt > Date.now();
  async function loadKey() {
    if (!keySupport()) return null;
    try {
      return await withKey('readwrite', (store, k) => {
        if (usable(k)) return k;
        if (k) store.delete('current');
        return null;
      });
    } catch { return null; }
  }
  // Keeps whichever key lasts longer, so an older tab never replaces a newer launch.
  async function storeKey(next) {
    await withKey('readwrite', (store, k) => {
      if (!usable(k) || k.expiresAt <= next.expiresAt) store.put(next, 'current');
    });
  }
  // Removes the key only if it is still the one the Host refused.
  async function forgetKey(publicKey) {
    try { await withKey('readwrite', (store, k) => { if (k?.publicKey === publicKey) store.delete('current'); }); } catch { /* Kept. */ }
  }

  const later = v => typeof v === 'number' && Number.isFinite(v) && v > Date.now();
  // After a fresh exchange: this browser's one key, made the first time. Failures only cost the reload convenience.
  async function remember(token) {
    if (!keySupport()) return;
    try {
      let key = await loadKey();
      if (!key) {
        const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify']);
        key = {publicKey: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), privateKey: pair.privateKey};
      }
      const {publicKey, privateKey} = key;
      const r = await request('remember', token, {publicKey});
      const expiresAt = r.data.expiresAt;
      if (!r.ok || !later(expiresAt)) return;
      await storeKey({publicKey, privateKey, expiresAt});
      refused = '';
      try { channel?.postMessage('key'); } catch { /* Another tab notices on focus. */ }
    } catch { /* The ticket's session still works in this tab. */ }
  }

  let refused = '';   // the saved public key the Host refused last; not tried again without a click
  // Proves possession of the saved key. Resolves with the session, or null when there is no usable key.
  async function resume() {
    const k = await loadKey();
    if (!k) return null;
    const turnedDown = () => { refused = k.publicKey; forgetKey(k.publicKey); return null; };
    const c = await request('challenge', null, {publicKey: k.publicKey});
    if (c.status === 403) return turnedDown();
    const challenge = c.data.challenge;
    if (!c.ok || typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(challenge)) throw serverError(c);
    let signature;
    try {
      signature = b64(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, k.privateKey,
        new TextEncoder().encode('madang-settings-v1\n' + location.origin + '\n' + challenge)));
    } catch { return turnedDown(); }
    const r = await request('resume', null, {publicKey: k.publicKey, challenge, signature});
    if (r.status === 403) return turnedDown();
    if (!r.ok || !TOKEN.test(r.data.session)) throw serverError(r);
    refused = '';
    if (later(r.data.expiresAt)) await storeKey({...k, expiresAt: r.data.expiresAt}).catch(() => { /* The date it had stays. */ });
    return r.data.session;
  }

  let had = false;    // this tab has had a session, so losing access now means it expired
  // A launch ticket first (a used or old one falls back to the saved key), then the saved key.
  async function acquire() {
    let tried = false;
    if (ticket) {
      const t = ticket;
      ticket = null;
      let r;
      try { r = await request('exchange', t, {}); } catch (e) { ticket = t; throw e; }
      if (r.ok && TOKEN.test(r.data.session)) {
        // Saved before the first settings call, so a reload right away can resume.
        await remember(r.data.session);
        had = true;
        return r.data.session;
      }
      if (r.status !== 403) { ticket = t; throw serverError(r); }
      tried = true;
    }
    const token = await resume();
    if (token) { had = true; return token; }
    throw authError(tried || had || refused ? 'expired' : 'missing');
  }

  // ---------- state shared with the page modules ----------

  let session = null;   // Promise of the in-memory session token
  let lost = null;      // the auth error once access is gone; calls then fail at once, without a request
  let regaining = null;
  const emit = (state, reason) => {
    try { window.dispatchEvent(new CustomEvent('madang-auth', {detail: {state, reason}})); } catch { /* No DOM. */ }
  };
  function markLost(error) {
    if (lost) return;
    lost = error;
    session = null;
    emit('lost', error.auth);
  }
  function ensure() {
    if (lost) return Promise.reject(lost);
    const current = session ??= acquire();
    current.catch(e => {
      if (session === current) session = null;
      if (e?.auth) markLost(e);
    });
    return current;
  }

  window.madangLocal = async (path, body, {signal} = {}) => {
    if (path === 'security' && body === undefined) body = {};
    for (let attempt = 0; ; attempt++) {
      const current = ensure();
      const token = await current;
      signal?.throwIfAborted();
      const r = await request(path, token, body, signal);
      if (r.ok) return r.data;
      if (r.status !== 403) throw serverError(r);
      // The Host refuses before acting, so one retry after a silent resume is safe.
      if (session === current) session = null;
      if (attempt > 0) {
        const error = authError('expired');
        markLost(error);
        throw error;
      }
    }
  };

  // Tries to get access back without reloading, so unsaved edits stay. Without force it runs only when
  // another tab has saved a key this tab has not been refused. Resolves with {ok, error}.
  function regain({force = false} = {}) {
    if (!lost) return Promise.resolve({ok: true});
    return regaining ??= (async () => {
      try {
        if (!force) {
          const k = await loadKey();
          if (!k || k.publicKey === refused) return {ok: false, error: lost};
        }
        const token = await acquire();
        session = Promise.resolve(token);
        lost = null;
        emit('restored');
        return {ok: true};
      } catch (error) {
        return {ok: false, error};
      } finally { regaining = null; }
    })();
  }
  window.madangAuth = {regain};

  // A newer launch in another tab, or coming back to this tab, can bring access back.
  let channel = null;
  try { channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('madang-settings') : null; } catch { channel = null; }
  if (channel) channel.onmessage = () => { if (lost) regain(); };
  try {
    window.addEventListener('focus', () => { if (lost) regain(); });
    document.addEventListener('visibilitychange', () => { if (lost && document.visibilityState === 'visible') regain(); });
  } catch { /* No DOM. */ }
})();
