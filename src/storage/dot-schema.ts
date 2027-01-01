// The tables of the Dots, their workers and leads. A new store needs no more of them than this, so none of their code is imported here.
// How each of them works is told where it is done; here is what its rows and columns hold.

// What an index and its queries both say is written once: SQLite uses a partial index only for a query that says the same.
const OPEN = "outcome='queued' OR outcome='claimed'";
/** Controls that are still open. */
export const OPEN_CONTROLS = `(${OPEN})`;
/** Starts that can still owe READY, whatever the worker does now. Only what never changes, so that ACK, delivery and READY do not rewrite the index. */
export const READY_CONTROLS = "task_id IS NULL AND kind='spawn' AND control_id IS NOT NULL";
/** Starts that came to nothing. */
export const FAILED_STARTS = "kind='spawn' AND outcome IN ('failed','rejected')";

// A path is unique among the live agents of a root only. The lists of states are those of dot/workers.mts.
const WORKERS = `
CREATE TABLE dot_roots(
  root_id TEXT PRIMARY KEY, dot TEXT NOT NULL, connection_id TEXT NOT NULL, role_revision TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','retired')), created_at INTEGER NOT NULL, retired_at INTEGER, retire_reason TEXT,
  agent_list TEXT, pending_stop TEXT);
CREATE UNIQUE INDEX dr_live ON dot_roots(connection_id) WHERE state='active';
CREATE TABLE dot_agents(
  agent_id TEXT PRIMARY KEY, root_id TEXT NOT NULL REFERENCES dot_roots(root_id),
  kind TEXT NOT NULL CHECK(kind IN ('root','worker')), controller TEXT, job TEXT, alias TEXT, task_name TEXT,
  path TEXT NOT NULL, requested_model TEXT, requested_effort TEXT,
  state TEXT NOT NULL CHECK(state IN ('spawning','idle','busy','failed','retired')),
  attention TEXT CHECK(attention IN ('question','blocked','uncertain')), attention_message_id TEXT, active_task_id TEXT,
  runtime_status TEXT CHECK(runtime_status IN ('running','completed','unknown')), last_seen_at INTEGER,
  created_at INTEGER NOT NULL, retired_at INTEGER, retire_reason TEXT,
  -- The worker that did the task whose result this one was called to check (dot/chain.ts).
  checks TEXT,
  -- The mark by which the owner's PC finds what a worker does there (dot/activity.mts).
  thread TEXT);
CREATE UNIQUE INDEX da_path_active ON dot_agents(root_id,path) WHERE retired_at IS NULL;
CREATE UNIQUE INDEX da_name_active ON dot_agents(job,alias,root_id)
  WHERE job IS NOT NULL AND alias IS NOT NULL AND retired_at IS NULL;
-- The alias first: otherwise it is taken for a room's live workers as well, and reads those that have ended.
CREATE INDEX da_names ON dot_agents(alias,job);
CREATE INDEX da_retired ON dot_agents(retired_at) WHERE retired_at IS NOT NULL;
CREATE TABLE dot_requests(
  controller TEXT NOT NULL, request TEXT NOT NULL, input_hash TEXT NOT NULL, kind TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(controller,request));
CREATE TABLE dot_operations(
  op_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES dot_agents(agent_id), root_id TEXT NOT NULL REFERENCES dot_roots(root_id),
  controller TEXT NOT NULL, request TEXT NOT NULL, ordinal INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL CHECK(kind IN ('spawn','dispatch','answer','check','retire')),
  target_op_id TEXT, job TEXT, task_id TEXT, answer_id TEXT UNIQUE, control_id TEXT UNIQUE,
  claim_id TEXT, report_id TEXT, result_id TEXT,
  -- The first DONE of this turn, kept as a progress report while the worker takes another look (dot/look.ts).
  look_id TEXT,
  -- Project at the first start. Never copied into mail or controls.
  folder TEXT,
  outcome TEXT NOT NULL CHECK(outcome IN ('queued','claimed','sent','done','rejected','failed','uncertain','withdrawn','retired')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, stop TEXT,
  FOREIGN KEY(controller,request) REFERENCES dot_requests(controller,request), UNIQUE(controller,request,ordinal));
CREATE INDEX do_agent ON dot_operations(agent_id);
CREATE INDEX do_task ON dot_operations(task_id);
CREATE INDEX do_result ON dot_operations(result_id);
`;

const CONTROLS = `
      CREATE TABLE dot_control_declines(
        op_id TEXT PRIMARY KEY REFERENCES dot_operations(op_id) ON DELETE CASCADE, reason TEXT NOT NULL);
      CREATE INDEX do_pending ON dot_operations(control_id) WHERE ${OPEN};
      CREATE INDEX do_unstarted ON dot_operations(updated_at) WHERE ${FAILED_STARTS};
      CREATE INDEX do_ready ON dot_operations(agent_id) WHERE ${READY_CONTROLS};
      -- One row for each control that starts a turn: the code its message carries and the key it was traded for.
      CREATE TABLE dot_access(
        control_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES dot_agents(agent_id) ON DELETE CASCADE,
        code TEXT NOT NULL UNIQUE, key TEXT, used_at INTEGER, reused_at INTEGER);`;

// What the Dot made of a request the owner wrote in the Console (dot/describe.ts).
const DESCRIPTIONS = `
  CREATE TABLE dot_descriptions(
    task_id TEXT PRIMARY KEY, job TEXT NOT NULL, agent_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('describing','described','question','refused','failed')),
    purpose TEXT, material TEXT, needs TEXT, question TEXT, reason TEXT, code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX dd_job ON dot_descriptions(job,created_at);
  CREATE INDEX dd_open ON dot_descriptions(agent_id) WHERE state='describing';`;

// A finished task, and the one with which a new worker took its result over (dot/look.ts).
const TAKEOVERS = `
  CREATE TABLE dot_takeovers(
    task_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    by_task_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE);
  -- A fresh look promised on an early DONE. Only admitted turns can be retried.
  CREATE TABLE dot_pending_looks(
    op_id TEXT PRIMARY KEY REFERENCES dot_operations(op_id) ON DELETE CASCADE, again INTEGER);
  -- What a lead added to a task at work, and the report that was answered with it.
  CREATE TABLE dot_added(
    task_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    controller TEXT NOT NULL, request TEXT NOT NULL, told_id TEXT, PRIMARY KEY(task_id,message_id));
  -- A task whose lead wants no second look: its first DONE is the end.
  CREATE TABLE dot_no_look(task_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);`;

// A task whose worker leads with whom it may ask besides, and one row per part it asked for (dot/team.ts).
// open: Madang still has something to do about it, the start or telling the lead.
const TEAMS = `
  CREATE TABLE dot_teams(
    task_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, job TEXT NOT NULL,
    lead_id TEXT NOT NULL REFERENCES dot_agents(agent_id), helpers TEXT NOT NULL, not_before INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    -- The revision of the project's plan this lead knows (rooms/plan.ts).
    plan_seen INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX dt_lead ON dot_teams(lead_id);
  CREATE INDEX dt_job ON dot_teams(job);
  CREATE TABLE dot_parts(
    ask_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, n INTEGER NOT NULL,
    task_id TEXT NOT NULL REFERENCES dot_teams(task_id) ON DELETE CASCADE, request TEXT NOT NULL UNIQUE,
    agent_id TEXT, mail_id TEXT, refused TEXT, notice_id TEXT, open INTEGER NOT NULL DEFAULT 1,
    -- The room the part is done in when it is not the lead's.
    part_job TEXT, PRIMARY KEY(ask_id,n));
  CREATE INDEX dp_job ON dot_parts(part_job) WHERE part_job IS NOT NULL;
  CREATE INDEX dp_open ON dot_parts(task_id) WHERE open=1;
  CREATE INDEX dp_task ON dot_parts(task_id);
  CREATE INDEX dp_mail ON dot_parts(mail_id);
  CREATE INDEX dp_agent ON dot_parts(agent_id);
  CREATE INDEX dp_notice ON dot_parts(notice_id) WHERE notice_id IS NOT NULL;`;

// Whatever waits for a place in ChatGPT, or without a reason for a silent Dot (dot/seat.ts).
// again: when the Dot is asked again. NULL while it has been asked. deadline: until when it may start at all, if there is such a time.
const SEATS = `
  CREATE TABLE dot_seats(
    agent_id TEXT PRIMARY KEY REFERENCES dot_agents(agent_id) ON DELETE CASCADE, op_id TEXT NOT NULL, dot TEXT NOT NULL,
    reason TEXT, report_id TEXT, tries INTEGER NOT NULL DEFAULT 1, again INTEGER, until INTEGER NOT NULL, deadline INTEGER);`;

// A Dot that does not answer (dot/silent.ts, dot/tend.ts).
// since: the last word before the silence, or the first signal nobody answered. heard: a word after that. probe: the check.
// next: when it is sent again. back and word: when the Dot answered it, and with which message.
// dot_choices: the Dots a start may go to, in order, and why one of them was passed over. open: nobody has taken it up yet.
const SILENT = `
  CREATE TABLE dot_silent(
    dot TEXT PRIMARY KEY, since INTEGER NOT NULL, heard INTEGER, probe TEXT, rings INTEGER NOT NULL DEFAULT 1, next INTEGER, back INTEGER, word TEXT);
  CREATE TABLE dot_choices(
    agent_id TEXT PRIMARY KEY REFERENCES dot_agents(agent_id) ON DELETE CASCADE, dots TEXT NOT NULL, skipped TEXT NOT NULL, open INTEGER NOT NULL DEFAULT 1);
  CREATE INDEX dc_open ON dot_choices(agent_id) WHERE open=1;`;

// A worker whose turn has ended without a DONE (dot/quiet.ts).
// heard: its last word on the task when that was seen. A later word or a new turn makes the row void. sign: the Dot's report.
const ENDED = `
  CREATE TABLE dot_ended(
    agent_id TEXT PRIMARY KEY REFERENCES dot_agents(agent_id) ON DELETE CASCADE, at INTEGER NOT NULL, heard INTEGER NOT NULL, sign TEXT NOT NULL);`;

// What became of the workers of a room, one row for each thing to know (dot/watch.ts). seq: a number of the mail's.
// ref: the result, the question or the Dot's report of a stop. The words stay with the mail, the reasons with the operation.
const WATCH = `
  CREATE TABLE dot_watch(
    job TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, agent_id TEXT NOT NULL, op_id TEXT, ref TEXT,
    PRIMARY KEY(job,seq)) WITHOUT ROWID;`;

export const DOT_SCHEMA = WORKERS + CONTROLS + DESCRIPTIONS + TAKEOVERS + TEAMS + SEATS + SILENT + ENDED + WATCH;
