export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "initial-schema",
    sql: /* sql */ `
CREATE TABLE orgs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','reviewer','viewer')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, email)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE blobs (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('uploaded','processing','needs_review','reviewed','approved','failed','deleted')),
  category TEXT,
  category_confidence DOUBLE PRECISION,
  current_version_id TEXT,
  duplicate_of_document_id TEXT REFERENCES documents(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  notes TEXT
);
CREATE INDEX idx_documents_org_status ON documents(org_id, status, created_at DESC);
CREATE INDEX idx_documents_org_category ON documents(org_id, category);

CREATE TABLE document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  blob_id TEXT NOT NULL REFERENCES blobs(id),
  sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  page_count INTEGER,
  text_source TEXT,
  source TEXT NOT NULL DEFAULT 'upload',
  upload_note TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (document_id, version_no)
);
CREATE INDEX idx_versions_org ON document_versions(org_id, document_id);
CREATE INDEX idx_versions_sha ON document_versions(org_id, sha256);

CREATE TABLE pages (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  page_no INTEGER NOT NULL,
  width DOUBLE PRECISION NOT NULL,
  height DOUBLE PRECISION NOT NULL,
  text_source TEXT NOT NULL CHECK (text_source IN ('pdf_text','ocr','empty','mixed')),
  text TEXT NOT NULL DEFAULT '',
  lines_json TEXT NOT NULL DEFAULT '[]',
  char_count INTEGER NOT NULL DEFAULT 0,
  ocr_confidence DOUBLE PRECISION,
  image_blob_id TEXT REFERENCES blobs(id),
  created_at TEXT NOT NULL,
  UNIQUE (document_version_id, page_no)
);
CREATE INDEX idx_pages_version ON pages(document_version_id, page_no);

CREATE TABLE pipeline_runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued','running','needs_review','completed','failed','canceled')),
  stage TEXT,
  provider TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  schema_key TEXT,
  classification_json TEXT,
  requested_category TEXT,
  attempt_of_run_id TEXT REFERENCES pipeline_runs(id),
  triggered_by TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_runs_doc ON pipeline_runs(document_version_id, created_at DESC);
CREATE INDEX idx_runs_org_status ON pipeline_runs(org_id, status);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','leased','done','failed','dead','canceled','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after TEXT NOT NULL,
  lease_until TEXT,
  worker_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  duration_ms INTEGER
);
CREATE INDEX idx_jobs_ready ON jobs(status, run_after);
CREATE INDEX idx_jobs_run ON jobs(pipeline_run_id, stage);
CREATE INDEX idx_jobs_lease ON jobs(status, lease_until);

CREATE TABLE job_attempts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  worker_id TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  error TEXT
);
CREATE INDEX idx_attempts_job ON job_attempts(job_id, attempt_no);

CREATE TABLE extraction_schemas (
  key TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  document_type TEXT NOT NULL,
  label TEXT NOT NULL,
  json_schema TEXT NOT NULL,
  field_defs TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE document_categories (
  id TEXT PRIMARY KEY,
  org_id TEXT REFERENCES orgs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  schema_key TEXT,
  rules TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, key)
);

CREATE TABLE extraction_runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  schema_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('succeeded','failed','abstained')),
  raw_response TEXT,
  parsed_json TEXT,
  diagnostics_json TEXT,
  tokens_in INTEGER,
  tokens_out INTEGER,
  cost_usd DOUBLE PRECISION,
  latency_ms INTEGER,
  input_hash TEXT,
  created_at TEXT NOT NULL,
  error TEXT
);
CREATE INDEX idx_xruns_run ON extraction_runs(pipeline_run_id);
CREATE INDEX idx_xruns_org ON extraction_runs(org_id, created_at DESC);

CREATE TABLE extracted_fields (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  extraction_run_id TEXT NOT NULL REFERENCES extraction_runs(id) ON DELETE CASCADE,
  group_key TEXT,
  field_path TEXT NOT NULL,
  label TEXT NOT NULL,
  data_type TEXT NOT NULL,
  value_text TEXT,
  value_json TEXT,
  normalized_text TEXT,
  normalized_json TEXT,
  confidence DOUBLE PRECISION,
  method TEXT NOT NULL CHECK (method IN ('rule','model','ocr','human','derived')),
  evidence_status TEXT NOT NULL CHECK (evidence_status IN ('supported','weak','unsupported','none')),
  validation_status TEXT NOT NULL CHECK (validation_status IN ('valid','invalid','warning','unvalidated')),
  status TEXT NOT NULL CHECK (status IN ('extracted','needs_review','approved','rejected','abstained','superseded')),
  is_required INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (pipeline_run_id, field_path)
);
CREATE INDEX idx_fields_doc ON extracted_fields(document_version_id, field_path);
CREATE INDEX idx_fields_run ON extracted_fields(pipeline_run_id);
CREATE INDEX idx_fields_org_status ON extracted_fields(org_id, status);

CREATE TABLE field_evidence (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  field_id TEXT NOT NULL REFERENCES extracted_fields(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  page_no INTEGER,
  snippet TEXT NOT NULL,
  bbox_json TEXT,
  char_start INTEGER,
  char_end INTEGER,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('pdf_text','ocr','model_quote')),
  method TEXT NOT NULL,
  confidence DOUBLE PRECISION,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_evidence_field ON field_evidence(field_id);
CREATE INDEX idx_evidence_version ON field_evidence(document_version_id, page_no);

CREATE TABLE validation_results (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  rule_code TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('error','warning','info')),
  field_path TEXT,
  message TEXT NOT NULL,
  passed INTEGER NOT NULL,
  details_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_validations_run ON validation_results(pipeline_run_id);
CREATE INDEX idx_validations_doc ON validation_results(document_version_id, passed);

CREATE TABLE review_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  field_id TEXT REFERENCES extracted_fields(id) ON DELETE CASCADE,
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('approve_field','reject_field','correct_field','request_changes','approve_document','reject_document','note','reopen')),
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_reviews_doc ON review_decisions(document_version_id, created_at DESC);
CREATE INDEX idx_reviews_field ON review_decisions(field_id, created_at DESC);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  approved_by TEXT NOT NULL REFERENCES users(id),
  approved_at TEXT NOT NULL,
  note TEXT,
  snapshot_json TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT
);
CREATE INDEX idx_approvals_doc ON approvals(document_version_id, approved_at DESC);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  actor_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user','system','api_key')),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT,
  ip TEXT,
  correlation_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_org ON audit_events(org_id, created_at DESC);
CREATE INDEX idx_audit_entity ON audit_events(entity_id, created_at DESC);

CREATE TABLE metric_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL DEFAULT 'count',
  labels_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_metrics_org_name ON metric_events(org_id, name, created_at DESC);

CREATE TABLE evaluation_runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  dataset_key TEXT NOT NULL,
  dataset_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  cases_total INTEGER NOT NULL DEFAULT 0,
  cases_completed INTEGER NOT NULL DEFAULT 0,
  metrics_json TEXT,
  config_json TEXT,
  notes TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);

CREATE TABLE evaluation_cases (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  eval_run_id TEXT NOT NULL REFERENCES evaluation_runs(id) ON DELETE CASCADE,
  case_key TEXT NOT NULL,
  document_type TEXT NOT NULL,
  expected_json TEXT NOT NULL,
  actual_json TEXT,
  metrics_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('passed','failed','error','skipped')),
  error TEXT,
  latency_ms INTEGER,
  evidence_support_rate DOUBLE PRECISION,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_evalcases_run ON evaluation_cases(eval_run_id);

CREATE TABLE workers (
  id TEXT PRIMARY KEY,
  hostname TEXT NOT NULL,
  pid INTEGER NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('starting','idle','busy','stopping','stopped')),
  current_job_id TEXT,
  started_at TEXT NOT NULL,
  last_heartbeat_at TEXT NOT NULL,
  jobs_completed INTEGER NOT NULL DEFAULT 0,
  jobs_failed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE idempotency_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT,
  response_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, scope, key)
);

CREATE TABLE org_settings (
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, key)
);
`,
  },
  {
    version: 2,
    name: "job-cancellation-and-review-flags",
    sql: /* sql */ `
ALTER TABLE jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN approved_at TEXT;
ALTER TABLE documents ADD COLUMN approved_by TEXT;
ALTER TABLE documents ADD COLUMN review_required INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_documents_org_created ON documents(org_id, created_at DESC);
CREATE INDEX idx_jobs_pending_stage ON jobs(status, stage);
`,
  },
  {
    version: 3,
    name: "identity-lifecycle-and-scoped-api-keys",
    sql: /* sql */ `
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE api_keys ADD COLUMN scopes TEXT NOT NULL DEFAULT 'ingest,read';
CREATE UNIQUE INDEX idx_approvals_one_active_per_version
  ON approvals(document_version_id) WHERE revoked_at IS NULL;
CREATE TABLE login_attempts (
  email TEXT NOT NULL,
  ip TEXT NOT NULL,
  failed_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  locked_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, ip)
);
CREATE INDEX idx_login_attempts_updated ON login_attempts(updated_at);
`,
  },
  {
    version: 4,
    name: "production-completion",
    sql: /* sql */ `
ALTER TABLE users ADD COLUMN totp_secret_encrypted TEXT;
ALTER TABLE users ADD COLUMN totp_confirmed_at TEXT;
ALTER TABLE users ADD COLUMN recovery_codes_hash TEXT;
ALTER TABLE sessions ADD COLUMN mfa_verified INTEGER NOT NULL DEFAULT 1;
ALTER TABLE api_keys ADD COLUMN expires_at TEXT;
ALTER TABLE approvals ADD COLUMN signature TEXT;
ALTER TABLE blobs ADD COLUMN encryption_version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_rate_limits_updated ON rate_limits(updated_at);
CREATE TABLE audit_anchors (
  seq BIGINT GENERATED ALWAYS AS IDENTITY,
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_anchors_org ON audit_anchors(org_id, created_at);
CREATE INDEX idx_audit_anchors_seq ON audit_anchors(org_id, seq);
`,
  },
  {
    version: 5,
    name: "evaluation-report-json",
    sql: /* sql */ `
ALTER TABLE evaluation_runs ADD COLUMN report_json TEXT;
`,
  },
  {
    version: 6,
    name: "account-registration-password-reset-mfa-skip",
    sql: /* sql */ `
CREATE UNIQUE INDEX idx_users_email_lower_unique ON users (lower(email));
ALTER TABLE sessions ADD COLUMN mfa_enrollment_skipped INTEGER NOT NULL DEFAULT 0;
CREATE TABLE password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  requested_ip TEXT
);
CREATE INDEX idx_password_reset_user ON password_reset_tokens(user_id);
CREATE INDEX idx_password_reset_expires ON password_reset_tokens(expires_at);
`,
  },
  {
    version: 7,
    name: "email-verification-and-mfa-skip-window",
    sql: /* sql */ `
ALTER TABLE users ADD COLUMN email_verified_at TEXT;
ALTER TABLE users ADD COLUMN mfa_skip_expires_at TEXT;
UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL;
CREATE TABLE email_verification_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  requested_ip TEXT
);
CREATE INDEX idx_email_verification_user ON email_verification_tokens(user_id);
CREATE INDEX idx_email_verification_expires ON email_verification_tokens(expires_at);
`,
  },
  {
    version: 8,
    name: "tabular-documents-and-office-support",
    sql: /* sql */ `
ALTER TABLE pages DROP CONSTRAINT pages_text_source_check;
ALTER TABLE pages ADD CONSTRAINT pages_text_source_check CHECK (text_source IN ('pdf_text','ocr','empty','mixed','tabular'));
INSERT INTO document_categories (id, org_id, key, label, schema_key, rules, is_active, created_at)
SELECT 'cat_tabular_global', NULL, 'tabular', 'Tabular data', NULL, '{}', 1, now()::text
WHERE NOT EXISTS (SELECT 1 FROM document_categories WHERE org_id IS NULL AND key = 'tabular');
`,
  },
  {
    version: 9,
    name: "tabular-table-preview",
    sql: /* sql */ `
ALTER TABLE pages ADD COLUMN table_json TEXT;
`,
  },
];

