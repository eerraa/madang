const MASTER_SCHEMA = `
    CREATE TABLE owner_master(id INTEGER PRIMARY KEY CHECK(id=1),salt TEXT,rounds INTEGER,verifier TEXT);
    CREATE TABLE master_attempts(id TEXT PRIMARY KEY,ip TEXT,at INTEGER);
    CREATE INDEX master_attempt_time ON master_attempts(at);`;

// device: the hex key ID of an enrolled browser, or 'owner'. recent: its proofs, each with the time its reservation ends.
// The two replay triggers count with twice the CLOCK_SKEW_MS of access/device-proof.ts. A store keeps the triggers it was made with.
const DEVICE_SCHEMA = `CREATE TABLE console_poll_nonces(
  device TEXT PRIMARY KEY, recent TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE console_device_nonces (device TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(device, nonce));
  CREATE INDEX console_device_nonce_expiry ON console_device_nonces(expires_at);
  CREATE TRIGGER console_poll_replay BEFORE INSERT ON console_device_nonces
      WHEN EXISTS(SELECT 1 FROM console_poll_nonces WHERE device=NEW.device AND
        json_extract(recent,'$."'||NEW.nonce||'"') >= NEW.expires_at-240000)
      BEGIN SELECT RAISE(IGNORE); END;`;

// connector_reservations holds one approval per label; its binding identifies the resulting grant.
const TRUST_SCHEMA = `
    CREATE TABLE connector_reservations(dot TEXT PRIMARY KEY,request TEXT NOT NULL UNIQUE,binding TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE trust_owner(id INTEGER PRIMARY KEY CHECK(id=1),key TEXT NOT NULL,locked INTEGER NOT NULL);
    CREATE TABLE trust_confirm(hash TEXT,job TEXT,message TEXT,digest TEXT,expires INTEGER,
      PRIMARY KEY(hash,job,message,digest));
    CREATE TABLE trust_nonces(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL);
    CREATE TRIGGER trust_poll_replay BEFORE INSERT ON trust_nonces
      WHEN EXISTS(SELECT 1 FROM console_poll_nonces WHERE device='owner' AND
        json_extract(recent,'$."'||NEW.nonce||'"') >= NEW.expires-240001)
      BEGIN SELECT RAISE(IGNORE); END;
    CREATE TABLE trust_requests(id TEXT PRIMARY KEY,kind TEXT,subject TEXT,name TEXT,code TEXT,
      created INTEGER,expires INTEGER,state TEXT,UNIQUE(kind,subject));
    CREATE TABLE trust_devices(id TEXT PRIMARY KEY,name TEXT,access TEXT,created INTEGER,used INTEGER);
    CREATE TABLE trust_events(at INTEGER,action TEXT,name TEXT);
    CREATE TABLE trust_prelogin(hash TEXT PRIMARY KEY,device TEXT,actor TEXT,passkey TEXT,expires INTEGER);
    CREATE TABLE trust_sessions(hash TEXT PRIMARY KEY,device TEXT NOT NULL);`;

export const AUTH_SCHEMA = `
    ${MASTER_SCHEMA}
    ${DEVICE_SCHEMA}
    ${TRUST_SCHEMA}
    CREATE TABLE console_meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE console_setup(hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE console_passkeys(id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL,
      counter INTEGER NOT NULL, transports TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER);
    CREATE TABLE console_flows(id TEXT PRIMARY KEY, kind TEXT NOT NULL, challenge TEXT NOT NULL,
      enroll_hash TEXT, gen INTEGER NOT NULL, ip TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE console_sessions(hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, actor TEXT NOT NULL,
      passkey_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, seen_at INTEGER NOT NULL);
    CREATE TABLE console_failures(ip TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX console_failures_ip ON console_failures(ip, at);`;
