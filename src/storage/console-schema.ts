// The tables of the Console, in the order in which a new store gets them.

/** Instructions that never ran, once their time is over: what console_unrun and its queries both say. */
export const UNRUN_TASKS = "state IN ('expired','queued','claimed','pc_wait')";

// Only tasks that may do more than read have a row in console_modes. For one of a Dot it says no more than that.
export const POLICY_SCHEMA = `
    CREATE TABLE console_modes(id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      job TEXT NOT NULL,mode TEXT NOT NULL);
    CREATE INDEX console_modes_job ON console_modes(job);
    -- The PC stop signal outlives the final report, which is a separate fact.
    CREATE TABLE console_revoked_runs(id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, at INTEGER NOT NULL);
    CREATE INDEX console_revoked_time ON console_revoked_runs(at);
    CREATE TABLE console_approvals(id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      job TEXT NOT NULL,digest TEXT NOT NULL,
      kind TEXT NOT NULL,summary TEXT NOT NULL,state TEXT NOT NULL,expires INTEGER NOT NULL,
      PRIMARY KEY(id,digest));
    CREATE INDEX console_approval_queue ON console_approvals(job,state,expires);
    -- A room page shows the latest 50 of them.
    CREATE INDEX console_approval_job ON console_approvals(job);
`;

export const HOST_SCHEMA = `
    CREATE TABLE console_hosts(host_id TEXT PRIMARY KEY,name TEXT,hash TEXT UNIQUE,catalog TEXT,seen INTEGER);
    CREATE TABLE console_projects(job TEXT PRIMARY KEY,host_id TEXT,project_id TEXT,active INTEGER,
      UNIQUE(host_id,project_id));
    -- Projects that lead rooms were put into from the command line. They stay in view without a PC that may work in their
    -- folder: a Dot and the leads need none. active goes on saying whether the PC's own agents may.
    CREATE TABLE console_project_paths(job TEXT PRIMARY KEY REFERENCES console_projects(job) ON DELETE CASCADE,folder TEXT NOT NULL);
    CREATE TABLE console_lead_projects(job TEXT PRIMARY KEY);
    CREATE TABLE console_project_state(host_id TEXT,project_id TEXT,state TEXT NOT NULL,
      alias TEXT,version TEXT NOT NULL,PRIMARY KEY(host_id,project_id));
    -- What a project was called when its PC took it off the list: its rooms stay in the records.
    CREATE TABLE console_project_names(host_id TEXT,project_id TEXT,name TEXT NOT NULL,PRIMARY KEY(host_id,project_id));
    CREATE TABLE console_project_resume(job TEXT PRIMARY KEY);
    CREATE TABLE console_extra_rooms(job TEXT PRIMARY KEY,default_job TEXT NOT NULL,name TEXT NOT NULL,
      request_id TEXT NOT NULL UNIQUE);
    CREATE INDEX console_extra_parent ON console_extra_rooms(default_job);
    CREATE VIEW console_room_projects AS
      SELECT job,host_id,project_id,active,job AS default_job,NULL AS room_name FROM console_projects
      UNION ALL SELECT e.job,p.host_id,p.project_id,p.active,p.job,e.name FROM console_extra_rooms e
        JOIN console_projects p ON p.job=e.default_job;
    CREATE TABLE console_folder_queries(host_id TEXT,parent_id TEXT,request_id TEXT UNIQUE,
      expires INTEGER,result TEXT,PRIMARY KEY(host_id,parent_id));
    CREATE TABLE console_folder_projects(host_id TEXT,project_id TEXT,name TEXT,available INTEGER,
      PRIMARY KEY(host_id,project_id));
    CREATE TABLE console_folder_creates(request_id TEXT PRIMARY KEY,host_id TEXT,parent_id TEXT,
      name TEXT,actor TEXT,session_hash TEXT,expires INTEGER,offered INTEGER DEFAULT 0,result TEXT);
    CREATE INDEX console_folder_creates_host ON console_folder_creates(host_id,expires);
    CREATE INDEX console_folder_creates_pending ON console_folder_creates(host_id) WHERE result IS NULL;
    CREATE TABLE console_bindings(job TEXT,label TEXT,provider_id TEXT,enabled INTEGER,
      PRIMARY KEY(job,label),UNIQUE(job,provider_id));
    -- Every sync asks for those a room can use. It also has one for each agent that is not installed on this PC.
    CREATE INDEX console_bound ON console_bindings(job) WHERE enabled=1;
    CREATE TABLE console_pair(host_id TEXT PRIMARY KEY,name TEXT,hash TEXT,proof TEXT,expires INTEGER,attempts INTEGER);
    CREATE TABLE console_pair_limits(ip TEXT PRIMARY KEY,until INTEGER,n INTEGER);
    CREATE TABLE console_presets(id TEXT PRIMARY KEY,host_id TEXT,provider_id TEXT,config TEXT);
    CREATE TABLE console_turns(id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      model TEXT,effort TEXT,resume INTEGER,progress TEXT);
`;

const FILE_SCHEMA = `
    CREATE TABLE console_files(id TEXT PRIMARY KEY,host_id TEXT NOT NULL,project_id TEXT NOT NULL,job TEXT NOT NULL,
      name TEXT NOT NULL,size INTEGER NOT NULL,parts INTEGER NOT NULL,got INTEGER NOT NULL DEFAULT 0,expires INTEGER NOT NULL,
      path TEXT,error TEXT);
    CREATE TABLE console_file_parts(id TEXT NOT NULL,n INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(id,n));
`;

export const CONSOLE_SCHEMA = `
    CREATE TABLE console_settings_requests(
      host_id TEXT, section TEXT, id TEXT UNIQUE, created INTEGER, PRIMARY KEY(host_id,section));
    CREATE TABLE console_branches(id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,source TEXT NOT NULL);
    CREATE TABLE console_usage(id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,counts TEXT NOT NULL);
    CREATE TABLE console_rooms(job TEXT PRIMARY KEY,device TEXT UNIQUE);
    CREATE TABLE console_history_marks(
      instruction TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, marked_at INTEGER NOT NULL);
    CREATE TABLE console_profiles(job TEXT,label TEXT,key_id TEXT,host TEXT,PRIMARY KEY(job,label));
    CREATE TABLE console_receipts(id TEXT PRIMARY KEY,job TEXT,actor TEXT,digest TEXT,receipt TEXT,at INTEGER);
    -- accepted: the DONE the owner accepted.
    CREATE TABLE console_tasks(id TEXT PRIMARY KEY,job TEXT,target TEXT,instruction TEXT,state TEXT,
      expires INTEGER,updated INTEGER,report TEXT,accepted TEXT);
    CREATE INDEX console_delivery_event ON deliveries(event_id);
    CREATE INDEX console_open_rooms ON rooms(created_at DESC,job) WHERE state='open';
    CREATE INDEX console_questions ON messages(job,seq) WHERE to_='pc' AND kind IN ('QUESTION','BLOCKED');
    CREATE INDEX key_external ON agent_keys(kind) WHERE hash<>'device-only' OR kind='lead';
    CREATE INDEX console_queue ON console_tasks(job,state,updated);
    CREATE INDEX console_unrun ON console_tasks(expires) WHERE ${UNRUN_TASKS};
    CREATE INDEX console_cancelled ON console_tasks(updated) WHERE state='cancelled';
    CREATE INDEX console_instruction ON console_tasks(instruction);
    CREATE INDEX console_thread_turns ON console_tasks(job,target,instruction);
    ${POLICY_SCHEMA}
    ${HOST_SCHEMA}
    ${FILE_SCHEMA}
`;
