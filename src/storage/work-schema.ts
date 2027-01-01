// Managed work, on top of CORE_SCHEMA.
// - Bodies (instructions, answers, results) stay in messages, stored once. Columns that point at messages,
//   rooms, dot_roots, dot_operations, console_tasks or console_hosts are soft references without a foreign
//   key, because archive-confirm, emergencyPrune, room-archive-confirm and deleteConsoleRoom delete those
//   rows directly. Only relations between work_* tables are enforced.
// - The internal generation is exported to other products only as attemptNo.

/** Run states in which an external execution may still start or be alive. */
export const WORK_OPEN_STATES = ['binding_pending', 'assigned', 'running', 'awaiting_answer'] as const;
export const WORK_CLOSED_STATES = ['accepted', 'withdrawn', 'failed'] as const;
// Uncertain and pending review still require a decision.
export const WORK_STATES = [...WORK_OPEN_STATES, 'uncertain', 'pending_review', ...WORK_CLOSED_STATES] as const;
export const workClosed = (state: unknown) => WORK_CLOSED_STATES.some(s => s === state);
export const WORK_ATTEMPT_OUTCOMES = ['binding_pending', 'queued', 'claimed', 'running', 'awaiting_answer',
  'uncertain', 'submitted', 'rejected', 'failed', 'withdrawn', 'superseded'] as const;
export const WORK_EVENT_KINDS = ['approval_requested', 'approval_resolved', 'decision_needed', 'review_candidate',
  'follow_up_recommended', 'blocked', 'budget_exhausted', 'execution_interrupted'] as const;

const hex64 = (c: string) => `(length(${c})=64 AND ${c} NOT GLOB '*[^0-9a-f]*')`;
const id24 = (c: string, prefix: string) =>
  `(length(${c})=${prefix.length + 24} AND substr(${c},1,${prefix.length})='${prefix}' AND substr(${c},${prefix.length + 1}) NOT GLOB '*[^0-9a-f]*')`;
const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(',');

export const WORK_CLOSED_SQL = `(${list(WORK_CLOSED_STATES)})`;
export const WORK_ACTIVE_SQL = `(${list(WORK_STATES.filter(s=>!workClosed(s)))})`;
export const WORK_SCHEMA = `
CREATE TABLE work_runs(
  run_id TEXT PRIMARY KEY CHECK(${id24('run_id', 'wr_')}),
  job TEXT NOT NULL,
  root_instruction_id TEXT NOT NULL,
  root_instruction_seq INTEGER,
  root_instruction_hash TEXT,
  parent_run_id TEXT REFERENCES work_runs(run_id),
  relation_kind TEXT NOT NULL DEFAULT 'root' CHECK(relation_kind IN ('root','child','fork','replacement')),
  inherited_history INTEGER NOT NULL DEFAULT 0 CHECK(inherited_history IN (0,1)),
  controller_kind TEXT NOT NULL CHECK(controller_kind IN ('owner','lead')),
  controller_id TEXT NOT NULL,
  assignee_kind TEXT NOT NULL CHECK(assignee_kind IN ('dot_worker','local_agent','console_pc')),
  assignee_id TEXT NOT NULL,
  dot_root_id TEXT,
  session_reuse INTEGER NOT NULL DEFAULT 0 CHECK(session_reuse IN (0,1)),
  read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1)),
  result_format TEXT NOT NULL DEFAULT 'text' CHECK(result_format IN ('text','files')),
  host_id TEXT,
  grant_ref TEXT,
  grant_generation_digest TEXT CHECK(grant_generation_digest IS NULL OR ${hex64('grant_generation_digest')}),
  limit_follow_ups INTEGER CHECK(limit_follow_ups IS NULL OR limit_follow_ups>=0),
  limit_checks INTEGER CHECK(limit_checks IS NULL OR limit_checks>=0),
  limit_reviews INTEGER CHECK(limit_reviews IS NULL OR limit_reviews IN (0,1)),
  verify_mode TEXT NOT NULL CHECK(verify_mode IN ('required','optional','none')),
  spec_ref TEXT,
  spec_json TEXT,
  spec_hash TEXT CHECK(spec_hash IS NULL OR ${hex64('spec_hash')}),
  max_external_runs INTEGER NOT NULL CHECK(max_external_runs>=1 AND max_external_runs<=100),
  used_external_runs INTEGER NOT NULL DEFAULT 0 CHECK(used_external_runs>=0),
  deadline_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN (${list(WORK_STATES)})),
  current_attempt_id TEXT,
  current_generation INTEGER NOT NULL DEFAULT 0 CHECK(current_generation>=0),
  pending_answer_id TEXT,
  latest_report_id TEXT,
  latest_report_preview TEXT CHECK(latest_report_preview IS NULL OR length(latest_report_preview)<=500),
  latest_attention TEXT CHECK(latest_attention IS NULL OR latest_attention IN
    ('question','blocked','uncertain','follow_up_recommended','decision_needed','approval_pending','budget_exhausted')),
  latest_attention_message_id TEXT,
  history_incomplete INTEGER NOT NULL DEFAULT 0 CHECK(history_incomplete IN (0,1)),
  room_deleted INTEGER NOT NULL DEFAULT 0 CHECK(room_deleted IN (0,1)),
  event_gap INTEGER NOT NULL DEFAULT 0 CHECK(event_gap IN (0,1)),
  event_conflict INTEGER NOT NULL DEFAULT 0 CHECK(event_conflict IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  closed_at INTEGER,
  CHECK(used_external_runs<=max_external_runs),
  CHECK((relation_kind='root')=(parent_run_id IS NULL)),
  CHECK((current_attempt_id IS NULL)=(current_generation=0)),
  CHECK((spec_ref IS NULL)=(spec_json IS NULL) AND (spec_json IS NULL)=(spec_hash IS NULL)),
  CHECK(CASE verify_mode WHEN 'none' THEN spec_ref IS NULL ELSE spec_ref IS NOT NULL AND host_id IS NOT NULL END),
  CHECK(result_format<>'files' OR host_id IS NOT NULL),
  CHECK(grant_ref IS NULL OR host_id IS NOT NULL),
  CHECK((grant_ref IS NULL)=(limit_follow_ups IS NULL) AND (grant_ref IS NULL)=(limit_checks IS NULL)
    AND (grant_ref IS NULL)=(limit_reviews IS NULL)),
  CHECK(grant_generation_digest IS NULL OR grant_ref IS NOT NULL),
  CHECK(state<>'binding_pending' OR grant_ref IS NOT NULL)
);
CREATE INDEX wr_job_state ON work_runs(job,state);
CREATE INDEX wr_root_inst ON work_runs(root_instruction_id);
CREATE INDEX wr_parent ON work_runs(parent_run_id);
CREATE INDEX wr_assignee ON work_runs(job,assignee_kind,assignee_id,state);
CREATE INDEX wr_host ON work_runs(host_id,state);

CREATE TABLE work_materials(
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('instruction','material','answer','report','attention','ack')),
  added_at INTEGER NOT NULL,
  PRIMARY KEY(run_id,message_id)
);
CREATE INDEX wm_msg ON work_materials(message_id);

CREATE TABLE work_requests(
  controller_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL,
  input_hash TEXT NOT NULL CHECK(${hex64('input_hash')}),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','committed')),
  receipt_json TEXT,
  created_at INTEGER NOT NULL,
  committed_at INTEGER,
  PRIMARY KEY(controller_id,request_id),
  CHECK(status='pending' OR (receipt_json IS NOT NULL AND committed_at IS NOT NULL))
);

CREATE TABLE work_attempts(
  attempt_id TEXT PRIMARY KEY CHECK(${id24('attempt_id', 'wa_')}),
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation>=1),
  prev_attempt_id TEXT REFERENCES work_attempts(attempt_id),
  controller_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  cause TEXT NOT NULL CHECK(cause IN ('initial','confirmed_resume','explicit_resume','reassign')),
  resume_reason TEXT CHECK(resume_reason IS NULL OR resume_reason IN
    ('interruption_cleared','decision_resolved','follow_up_approved','explicit_uncertain_resume')),
  explicit_ack INTEGER CHECK(explicit_ack IS NULL OR explicit_ack IN (0,1)),
  decision_ref TEXT,
  risk_ack_json TEXT,
  answer_id TEXT,
  control_id TEXT UNIQUE,
  dot_op_id TEXT UNIQUE,
  console_task_id TEXT UNIQUE,
  dispatch_message_id TEXT,
  result_id TEXT UNIQUE,
  result_body_hash TEXT,
  result_submission_id TEXT REFERENCES work_submissions(submission_id),
  attribution TEXT NOT NULL DEFAULT 'unverified'
    CHECK(attribution IN ('verified_local','dot_binding','unverified','unknown')),
  outcome TEXT NOT NULL CHECK(outcome IN (${list(WORK_ATTEMPT_OUTCOMES)})),
  external_stop_state TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK(external_stop_state IN ('not_applicable','unknown','confirmed_stopped')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(run_id,generation),
  UNIQUE(run_id,prev_attempt_id),
  CHECK((generation=1)=(prev_attempt_id IS NULL)),
  CHECK(CASE cause
    WHEN 'confirmed_resume' THEN resume_reason IN ('interruption_cleared','decision_resolved','follow_up_approved') AND explicit_ack=0
    WHEN 'explicit_resume' THEN resume_reason='explicit_uncertain_resume' AND explicit_ack=1
    ELSE resume_reason IS NULL AND explicit_ack IS NULL END),
  CHECK(result_submission_id IS NULL OR result_id IS NOT NULL),
  FOREIGN KEY(controller_id,request_id) REFERENCES work_requests(controller_id,request_id)
);
CREATE UNIQUE INDEX wa_initial_once ON work_attempts(run_id) WHERE prev_attempt_id IS NULL;
CREATE INDEX wa_run ON work_attempts(run_id,generation DESC);
CREATE INDEX wa_answer ON work_attempts(answer_id);

CREATE TABLE work_bindings(
  request_id TEXT PRIMARY KEY,
  op TEXT NOT NULL CHECK(op IN ('bind','rebind','revoke','accepted')),
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  expected_attempt_id TEXT REFERENCES work_attempts(attempt_id),
  host_id TEXT NOT NULL,
  request_json TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK(${hex64('request_digest')}),
  acceptance_id TEXT REFERENCES work_acceptances(acceptance_id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN
    ('pending','binding_ready','binding_failed','revoked','completed','superseded')),
  reason_code TEXT,
  grant_generation_digest TEXT CHECK(grant_generation_digest IS NULL OR ${hex64('grant_generation_digest')}),
  response_digest TEXT CHECK(response_digest IS NULL OR ${hex64('response_digest')}),
  receipt_json TEXT,
  delivery_op_id TEXT UNIQUE,
  delivery_blocked INTEGER NOT NULL DEFAULT 0 CHECK(delivery_blocked IN (0,1)),
  created_at INTEGER NOT NULL,
  responded_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK((op='accepted')=(acceptance_id IS NOT NULL)),
  CHECK((op='rebind')=(expected_attempt_id IS NOT NULL)),
  CHECK(status IN ('pending','superseded') OR (response_digest IS NOT NULL AND responded_at IS NOT NULL)),
  CHECK(status<>'binding_ready' OR (op IN ('bind','rebind') AND grant_generation_digest IS NOT NULL)),
  CHECK(status<>'revoked' OR op='revoke'),
  CHECK(status<>'completed' OR op='accepted'),
  CHECK(status<>'binding_failed' OR reason_code IS NOT NULL),
  CHECK(delivery_op_id IS NULL OR status='binding_ready')
);
CREATE UNIQUE INDEX wb_pending_once ON work_bindings(attempt_id,op) WHERE status='pending';
CREATE INDEX wb_host ON work_bindings(host_id,status);
CREATE INDEX wb_run ON work_bindings(run_id,attempt_id);

CREATE TABLE work_submissions(
  submission_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  result_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  expected_submission_id TEXT REFERENCES work_submissions(submission_id),
  snapshot_hash TEXT NOT NULL CHECK(${hex64('snapshot_hash')}),
  snapshot_ref TEXT,
  request_digest TEXT NOT NULL CHECK(${hex64('request_digest')}),
  state TEXT NOT NULL DEFAULT 'current' CHECK(state IN ('current','replaced','invalidated')),
  recorded_at INTEGER NOT NULL,
  replaced_at INTEGER
);
CREATE UNIQUE INDEX wsub_current ON work_submissions(run_id,attempt_id) WHERE state='current';
CREATE UNIQUE INDEX wsub_successor ON work_submissions(expected_submission_id) WHERE expected_submission_id IS NOT NULL;
CREATE INDEX wsub_attempt ON work_submissions(run_id,attempt_id,result_id);

CREATE TABLE work_result_requests(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  result_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  expected_submission_id TEXT REFERENCES work_submissions(submission_id),
  state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','registered','superseded')),
  submission_id TEXT REFERENCES work_submissions(submission_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((state='registered')=(submission_id IS NOT NULL))
);
CREATE UNIQUE INDEX wrr_key ON work_result_requests(run_id,attempt_id,result_id,COALESCE(expected_submission_id,''));
CREATE UNIQUE INDEX wrr_open ON work_result_requests(run_id) WHERE state='open';

CREATE TABLE work_event_streams(
  host_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  acked_seq INTEGER NOT NULL DEFAULT 0 CHECK(acked_seq>=0),
  max_observed_seq INTEGER NOT NULL DEFAULT 0 CHECK(max_observed_seq>=0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(host_id,run_id,attempt_id),
  CHECK(max_observed_seq>=acked_seq)
);

CREATE TABLE work_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  v INTEGER NOT NULL CHECK(v=1),
  host_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq>=1),
  kind TEXT NOT NULL CHECK(kind IN (${list(WORK_EVENT_KINDS)})),
  payload_json TEXT NOT NULL CHECK(length(CAST(payload_json AS BLOB))<=4096),
  envelope_digest TEXT NOT NULL CHECK(${hex64('envelope_digest')}),
  stale_attempt INTEGER NOT NULL DEFAULT 0 CHECK(stale_attempt IN (0,1)),
  received_at INTEGER NOT NULL,
  UNIQUE(host_id,run_id,attempt_id,event_id),
  UNIQUE(host_id,run_id,attempt_id,seq),
  FOREIGN KEY(host_id,run_id,attempt_id) REFERENCES work_event_streams(host_id,run_id,attempt_id)
);
CREATE INDEX we_run_attempt ON work_events(run_id,attempt_id,seq);

CREATE TABLE work_event_conflicts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  conflict_kind TEXT NOT NULL CHECK(conflict_kind IN ('envelope_mismatch','seq_collision','event_id_seq_mismatch','seq_gap')),
  event_id TEXT NOT NULL,
  existing_event_id TEXT,
  seq INTEGER NOT NULL,
  expected_seq INTEGER,
  expected_digest TEXT,
  received_digest TEXT NOT NULL CHECK(${hex64('received_digest')}),
  stale_attempt INTEGER NOT NULL DEFAULT 0 CHECK(stale_attempt IN (0,1)),
  recorded_at INTEGER NOT NULL,
  CHECK((conflict_kind='seq_gap')=(expected_seq IS NOT NULL))
);
CREATE INDEX wec_run ON work_event_conflicts(run_id,attempt_id);

CREATE TABLE work_verifications(
  verification_id TEXT PRIMARY KEY CHECK(${id24('verification_id', 'wv_')}),
  host_id TEXT NOT NULL,
  verifier_ref TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL CHECK(${hex64('snapshot_hash')}),
  spec_hash TEXT NOT NULL CHECK(${hex64('spec_hash')}),
  check_id TEXT NOT NULL,
  check_no INTEGER NOT NULL CHECK(check_no>=1),
  revision TEXT,
  verdict TEXT NOT NULL CHECK(verdict IN ('passed','failed','incomplete')),
  reason_code TEXT CHECK(reason_code IS NULL OR reason_code IN ('missing','blocked','interrupted','awaiting_decision')),
  required_covered INTEGER NOT NULL CHECK(required_covered IN (0,1)),
  out_of_scope_count INTEGER NOT NULL CHECK(out_of_scope_count>=0),
  request_digest TEXT NOT NULL CHECK(${hex64('request_digest')}),
  recorded_at INTEGER NOT NULL,
  UNIQUE(host_id,receipt_id),
  UNIQUE(host_id,run_id,attempt_id,submission_id,spec_hash,check_id,check_no),
  CHECK((verdict='incomplete')=(reason_code IS NOT NULL))
);
CREATE INDEX wv_lookup ON work_verifications(run_id,attempt_id,submission_id,check_id,check_no);

CREATE TABLE work_state_queries(
  query_id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK(purpose IN ('resume','accept')),
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  host_id TEXT NOT NULL,
  result_id TEXT,
  submission_id TEXT REFERENCES work_submissions(submission_id),
  spec_hash TEXT CHECK(spec_hash IS NULL OR ${hex64('spec_hash')}),
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','answered','accepted','cancelled','expired','completed')),
  response_json TEXT,
  response_digest TEXT CHECK(response_digest IS NULL OR ${hex64('response_digest')}),
  matched INTEGER CHECK(matched IS NULL OR matched IN (0,1)),
  acceptance_id TEXT REFERENCES work_acceptances(acceptance_id),
  cancel_source TEXT CHECK(cancel_source IS NULL OR cancel_source IN ('host','server','owner')),
  local_settlement_pending INTEGER NOT NULL DEFAULT 0 CHECK(local_settlement_pending IN (0,1)),
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  decided_at INTEGER,
  CHECK(purpose='accept' OR (result_id IS NULL AND submission_id IS NULL AND spec_hash IS NULL)),
  CHECK(status NOT IN ('answered','accepted') OR response_digest IS NOT NULL),
  CHECK((status='accepted')=(acceptance_id IS NOT NULL)),
  CHECK((status='cancelled')=(cancel_source IS NOT NULL))
);
CREATE INDEX wsq_host ON work_state_queries(host_id,status);
CREATE INDEX wsq_run ON work_state_queries(run_id,attempt_id);

CREATE TABLE work_decisions(
  decision_ref TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  host_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('resume','accepted','cancelled')),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('owner','local_lead')),
  actor_id TEXT NOT NULL,
  query_id TEXT REFERENCES work_state_queries(query_id),
  proof_json TEXT,
  acknowledged_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK(action<>'cancelled' OR query_id IS NOT NULL),
  CHECK(action<>'accepted' OR proof_json IS NOT NULL)
);
CREATE INDEX wd_host ON work_decisions(host_id,acknowledged_at);

CREATE TABLE work_acceptances(
  acceptance_id TEXT PRIMARY KEY CHECK(${id24('acceptance_id', 'wac_')}),
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  result_id TEXT NOT NULL,
  result_body_hash TEXT,
  submission_id TEXT REFERENCES work_submissions(submission_id),
  snapshot_hash TEXT CHECK(snapshot_hash IS NULL OR ${hex64('snapshot_hash')}),
  spec_hash TEXT CHECK(spec_hash IS NULL OR ${hex64('spec_hash')}),
  query_id TEXT REFERENCES work_state_queries(query_id),
  controller_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('owner','lead')),
  actor_id TEXT NOT NULL,
  attribution_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(attribution_confirmed IN (0,1)),
  optional_checks_skipped INTEGER NOT NULL DEFAULT 0 CHECK(optional_checks_skipped IN (0,1)),
  disclosures_json TEXT,
  local_settlement_pending INTEGER NOT NULL DEFAULT 0 CHECK(local_settlement_pending IN (0,1)),
  accepted_at INTEGER NOT NULL,
  UNIQUE(run_id),
  CHECK((submission_id IS NULL)=(snapshot_hash IS NULL)),
  CHECK(submission_id IS NOT NULL OR result_body_hash IS NOT NULL),
  FOREIGN KEY(controller_id,request_id) REFERENCES work_requests(controller_id,request_id)
);

CREATE TABLE work_acceptance_checks(
  acceptance_id TEXT NOT NULL REFERENCES work_acceptances(acceptance_id) ON DELETE CASCADE,
  check_id TEXT NOT NULL,
  verification_id TEXT NOT NULL REFERENCES work_verifications(verification_id),
  check_no INTEGER NOT NULL CHECK(check_no>=1),
  receipt_id TEXT NOT NULL,
  verifier_ref TEXT NOT NULL,
  PRIMARY KEY(acceptance_id,check_id)
);

CREATE TABLE work_message_losses(
  run_id TEXT NOT NULL REFERENCES work_runs(run_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('instruction','material','answer','control','dispatch','result','report','attention')),
  attempt_id TEXT REFERENCES work_attempts(attempt_id) ON DELETE CASCADE,
  lost_at INTEGER NOT NULL,
  PRIMARY KEY(run_id,message_id)
);

-- A few rows for each worker at work. They are read through as a whole.
CREATE TABLE work_quota_reservations(
  holder_id TEXT NOT NULL,
  slot_kind TEXT NOT NULL CHECK(slot_kind IN (
    'control_ack',
    'control_done',
    'worker_ready',
    'worker_attention',
    'worker_done'
  )),
  principal TEXT NOT NULL CHECK(principal = 'cloud'),
  run_id TEXT,
  agent_id TEXT,
  reserved_count INTEGER NOT NULL CHECK(reserved_count >= 0),
  reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(holder_id, slot_kind)
) WITHOUT ROWID;
-- The owner's decision on what a run may have left behind (work/maintenance.ts).
CREATE TABLE work_effect_reviews(
  attempt_id TEXT PRIMARY KEY REFERENCES work_attempts(attempt_id),
  evidence TEXT NOT NULL, reviewed_at INTEGER NOT NULL);
`;

// The host registration, binding and query tables follow the managed work they reference.
export const WORK_INTEROP_SCHEMA = `
CREATE TABLE work_host_registrations(
  host_id TEXT PRIMARY KEY, credential TEXT NOT NULL, registration_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE work_host_limits(
  host_id TEXT PRIMARY KEY, until INTEGER NOT NULL, n INTEGER NOT NULL);
CREATE TABLE work_host_runs(
  run_id TEXT PRIMARY KEY REFERENCES work_runs(run_id) ON DELETE CASCADE, credential TEXT NOT NULL);
CREATE TRIGGER work_pin_host AFTER INSERT ON work_runs
WHEN NEW.host_id IS NOT NULL AND (NEW.grant_ref IS NOT NULL OR NEW.result_format='files')
BEGIN
  INSERT INTO work_host_runs(run_id,credential)
    SELECT NEW.run_id,credential FROM work_host_registrations WHERE host_id=NEW.host_id;
END;
CREATE TABLE work_query_actors(
  query_id TEXT PRIMARY KEY REFERENCES work_state_queries(query_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL, intent_digest TEXT NOT NULL);
CREATE UNIQUE INDEX work_query_live ON work_state_queries(run_id) WHERE status IN ('pending','answered');
CREATE UNIQUE INDEX work_one_replacement ON work_runs(parent_run_id)
  WHERE relation_kind='replacement' AND grant_ref IS NOT NULL;
`;
