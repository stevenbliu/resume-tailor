ALTER TABLE jobs ADD COLUMN motivation TEXT NOT NULL DEFAULT '';

CREATE TABLE cover_letters (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  resume_id TEXT NOT NULL,
  content TEXT NOT NULL,
  flags TEXT NOT NULL DEFAULT '[]',
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  usage TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX cover_letters_job ON cover_letters(job_id);
