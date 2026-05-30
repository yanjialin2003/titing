ALTER TABLE workflow_phases ADD COLUMN is_current INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_workflow_phases_task_current
ON workflow_phases(task_id, is_current, updated_at);
