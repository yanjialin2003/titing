CREATE TABLE IF NOT EXISTS workflow_phases (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_phases_task_id ON workflow_phases(task_id);

CREATE TABLE IF NOT EXISTS workflow_artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  type TEXT NOT NULL,
  path TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_artifacts_task_type_path ON workflow_artifacts(task_id, type, path);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_artifacts_repo_branch_path ON workflow_artifacts(repo, branch, path);

CREATE TABLE IF NOT EXISTS pull_requests (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  url TEXT NOT NULL,
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  status TEXT NOT NULL,
  goal_completion INTEGER NOT NULL,
  risk_summary_json TEXT NOT NULL,
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pull_requests_url ON pull_requests(url);

CREATE TABLE IF NOT EXISTS pr_revisions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  pull_request_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  feedback_json TEXT NOT NULL,
  required_changes_json TEXT NOT NULL,
  constraints_json TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
