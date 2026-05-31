CREATE TABLE IF NOT EXISTS release_reviews (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  pull_request_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_release_reviews_task_id ON release_reviews(task_id);
