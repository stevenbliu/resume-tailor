-- Quality scores, side-by-side picks, company info, outcome tracking (DESIGN.md D22-D26).
ALTER TABLE resumes ADD COLUMN scores TEXT NOT NULL DEFAULT '{}';
ALTER TABLE resumes ADD COLUMN edited TEXT;
ALTER TABLE cover_letters ADD COLUMN scores TEXT NOT NULL DEFAULT '{}';
ALTER TABLE cover_letters ADD COLUMN edited TEXT;

ALTER TABLE jobs ADD COLUMN company_info TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN company_url TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN sent_resume_id TEXT;
ALTER TABLE jobs ADD COLUMN sent_letter_id TEXT;
ALTER TABLE jobs ADD COLUMN applied_at TEXT;

CREATE TABLE preferences (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'resume',
  a_id TEXT NOT NULL,
  b_id TEXT NOT NULL,
  winner TEXT NOT NULL CHECK (winner IN ('a', 'b', 'tie')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
