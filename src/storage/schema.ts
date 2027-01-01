// The plan one lead leaves to the next, whole and as it stands: one row for each project, under its default room (rooms/plan.ts).
const PLANS = `
  CREATE TABLE project_plans(
    job TEXT PRIMARY KEY, revision INTEGER NOT NULL, plan TEXT NOT NULL, source TEXT NOT NULL, updated_at INTEGER NOT NULL);`;

/** Mail, keys and rooms. */
export const CORE_SCHEMA = `
      CREATE TABLE messages(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, job TEXT NOT NULL, principal TEXT NOT NULL,
        from_label TEXT NOT NULL, to_ TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
        supersedes TEXT, reply_to TEXT, client_request_id TEXT NOT NULL, body_hash TEXT NOT NULL,
        bytes INTEGER NOT NULL, created_at INTEGER NOT NULL, key_id TEXT, sender_binding TEXT, sender_dot TEXT,
        strict_done INTEGER CHECK (strict_done IN (0,1)), wake_binding TEXT, delivered_at INTEGER);
      -- A held result has a later delivery position; its original mail and archive sequence stay unchanged.
      CREATE TABLE mail_publications(
        seq INTEGER PRIMARY KEY, message_id TEXT UNIQUE NOT NULL REFERENCES messages(id) ON DELETE CASCADE, job TEXT NOT NULL);
      CREATE INDEX pub_job ON mail_publications(job,seq);
      CREATE UNIQUE INDEX msg_idem ON messages(principal, from_label, client_request_id);
      CREATE INDEX msg_to ON messages(to_, seq);
      CREATE INDEX msg_job ON messages(job, seq);
      -- Every index of a table costs one more written row for each new one, and the free plan has 100,000 a day.
      CREATE INDEX msg_superseding ON messages(supersedes) WHERE supersedes IS NOT NULL;
      CREATE TABLE subscriptions(
        id TEXT PRIMARY KEY, grant_id TEXT, event TEXT NOT NULL, args TEXT NOT NULL, url TEXT NOT NULL,
        secret TEXT NOT NULL, old_secret TEXT, old_until INTEGER, expires_at INTEGER NOT NULL,
        state TEXT NOT NULL, verified_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX sub_active ON subscriptions(expires_at) WHERE state='active';
      CREATE INDEX sub_updated ON subscriptions(updated_at DESC);
      CREATE INDEX sub_grant ON subscriptions(args,grant_id) WHERE grant_id IS NOT NULL;
      CREATE TABLE deliveries(
        subscription_id TEXT NOT NULL, event_id TEXT NOT NULL, body TEXT NOT NULL, attempt INTEGER NOT NULL,
        next_at INTEGER NOT NULL, state TEXT NOT NULL, last_status INTEGER, last_at INTEGER,
        PRIMARY KEY(subscription_id, event_id));
      CREATE INDEX del_due ON deliveries(state, next_at);
      CREATE INDEX del_last ON deliveries(last_at);
      CREATE TABLE delivery_deadlines(event_id TEXT PRIMARY KEY,expires INTEGER NOT NULL);
      CREATE TABLE audit(at INTEGER NOT NULL, principal TEXT, action TEXT NOT NULL, detail TEXT, result TEXT);
      -- Its rows are in the order of time already, so it needs no index.
      CREATE TABLE auth_events(ip TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX auth_ip ON auth_events(kind, ip, at);
      CREATE TABLE connector_consents(
        handle_hash TEXT PRIMARY KEY,cookie_name TEXT,cookie_hash TEXT,request_hash TEXT,
        destination TEXT,scopes TEXT,expires INTEGER,binding TEXT,approval TEXT,code TEXT,dot TEXT);
      CREATE TABLE state(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE agent_keys(id TEXT PRIMARY KEY, label TEXT NOT NULL, rooms TEXT NOT NULL, hash TEXT NOT NULL,
        note TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, last_used_at INTEGER,
        kind TEXT NOT NULL DEFAULT 'agent', first_use INTEGER NOT NULL DEFAULT 0, session_hash TEXT);
      CREATE INDEX key_label ON agent_keys(label);
      -- Every command of a lead brings a new key, and asks whether another one has it already.
      CREATE INDEX key_hash ON agent_keys(hash);
      CREATE TABLE rooms(job TEXT PRIMARY KEY, state TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, closed_at INTEGER,
        continues TEXT, lost_upto INTEGER, archived_at INTEGER, archived_count INTEGER, archived_from INTEGER, archived_to INTEGER);
      CREATE TABLE deleted_jobs(job TEXT PRIMARY KEY);
      ${PLANS}
      CREATE TABLE presence(job TEXT NOT NULL, label TEXT NOT NULL, principal TEXT NOT NULL, key_id TEXT,
        first_contact_at INTEGER NOT NULL, last_contact_at INTEGER NOT NULL, last_wait_at INTEGER, last_sent_at INTEGER,
        delivered_seq INTEGER NOT NULL, confirmed_seq INTEGER NOT NULL, reads INTEGER NOT NULL, sends INTEGER NOT NULL, idle_at INTEGER, busy INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(job,label));
      CREATE INDEX msg_reply ON messages(reply_to);
      -- A long-running task can have thousands of reports and no result. Seek only its linked DONEs.
      CREATE INDEX msg_linked_done ON messages(reply_to) WHERE kind='DONE' AND reply_to IS NOT NULL;
      -- What a room still has to do is asked with every command of a lead. These three find it without the rest of its mail.
      CREATE INDEX msg_told ON messages(job, seq) WHERE principal='pc' AND kind='INSTRUCTION';
      CREATE INDEX msg_asked ON messages(job, seq) WHERE kind IN ('QUESTION','BLOCKED');
      CREATE INDEX msg_lone_done ON messages(job, seq) WHERE kind='DONE' AND reply_to IS NULL;
      -- What the PC told a label last: asked by every wait of an agent, and for each label by every look at the room.
      CREATE INDEX msg_signal ON messages(job, to_, kind, seq) WHERE principal='pc' AND (kind='INSTRUCTION' OR kind='RELEASE');
      CREATE TABLE label_reservations(label TEXT PRIMARY KEY, created_at INTEGER NOT NULL, rooms TEXT NOT NULL);
      -- Who sent how much (mail/usage.ts).
      CREATE TABLE sent_totals(who TEXT NOT NULL, at INTEGER NOT NULL, sends INTEGER NOT NULL, total INTEGER NOT NULL, bytes INTEGER NOT NULL,
        PRIMARY KEY(who, at, sends)) WITHOUT ROWID;
      CREATE TABLE lead_leases(key_id TEXT PRIMARY KEY, subject TEXT NOT NULL, job TEXT NOT NULL, hash TEXT NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER, end_reason TEXT);
      CREATE UNIQUE INDEX lease_live ON lead_leases(subject, job) WHERE ended_at IS NULL;
      CREATE UNIQUE INDEX lease_hash ON lead_leases(hash);
      CREATE INDEX lease_job ON lead_leases(job, ended_at);
      CREATE TABLE lead_blocks(subject TEXT PRIMARY KEY, at INTEGER NOT NULL, reason TEXT NOT NULL, key_id TEXT);
      CREATE TABLE lead_manual(key_id TEXT PRIMARY KEY, label TEXT NOT NULL, expires_at INTEGER NOT NULL,
        state TEXT NOT NULL, at INTEGER NOT NULL);

      -- An answer the Dot refused, and what came of it: readable, but no longer part of the work.
      CREATE TABLE mail_set_aside(
        message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
`;
