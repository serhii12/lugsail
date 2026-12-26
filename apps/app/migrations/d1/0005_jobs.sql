-- The triggers hold the moves of JOB_MOVES. test/contracts/job-database.ts compares the two.
CREATE TABLE jobs ( -- allow: a job belongs to the row that caused it, and its id is the key
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cause TEXT NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  step INTEGER NOT NULL DEFAULT 0,
  run_after INTEGER NOT NULL,
  runner TEXT,
  lease_until INTEGER,
  failure TEXT CHECK (length(failure) BETWEEN 1 AND 64),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE (name, cause),
  CHECK ((status = 'running') = (runner IS NOT NULL)),
  CHECK ((runner IS NULL) = (lease_until IS NULL)),
  CHECK ((status IN ('done', 'failed')) = (finished_at IS NOT NULL)),
  CHECK ((status = 'failed') = (failure IS NOT NULL))
) STRICT;

CREATE INDEX jobs_due ON jobs (run_after) WHERE status = 'waiting';

CREATE INDEX jobs_running ON jobs (lease_until) WHERE status = 'running';

CREATE INDEX jobs_runner ON jobs (runner) WHERE runner IS NOT NULL;

CREATE INDEX jobs_finished ON jobs (finished_at) WHERE finished_at IS NOT NULL;

CREATE TRIGGER jobs_first BEFORE INSERT ON jobs
WHEN NEW.status <> 'waiting'
BEGIN
  SELECT RAISE(ABORT, 'A job starts as waiting.');
END;

CREATE TRIGGER jobs_moves BEFORE UPDATE OF status ON jobs
WHEN (OLD.status, NEW.status) NOT IN (VALUES
  ('waiting', 'running'),
  ('running', 'running'), ('running', 'waiting'), ('running', 'done'), ('running', 'failed')
)
BEGIN
  SELECT RAISE(ABORT, 'A job cannot move like this.');
END;

-- The ninth try never runs. It only says that all eight went silent.
CREATE TABLE job_steps ( -- allow: a step belongs to its job
  job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  timeout_ms INTEGER NOT NULL CHECK (timeout_ms BETWEEN 1 AND 600000),
  tries INTEGER NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 9),
  first_tried_at INTEGER,
  output TEXT CHECK (length(CAST(output AS BLOB)) <= 65536),
  PRIMARY KEY (job_id, position),
  CHECK (tries = 0 OR first_tried_at IS NOT NULL),
  CHECK (output IS NULL OR tries > 0)
) STRICT, WITHOUT ROWID;
