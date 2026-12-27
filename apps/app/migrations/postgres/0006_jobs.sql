-- The trigger holds the moves of JOB_MOVES. test/contracts/job-database.ts compares the two.
CREATE TABLE jobs (
  id text COLLATE "C" PRIMARY KEY,
  name text COLLATE "C" NOT NULL,
  cause text COLLATE "C" NOT NULL,
  input text NOT NULL,
  status text NOT NULL DEFAULT 'waiting',
  step integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL,
  runner uuid,
  lease_until timestamptz,
  failure text CHECK (char_length(failure) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (name, cause),
  CHECK ((status = 'running') = (runner IS NOT NULL)),
  CHECK ((runner IS NULL) = (lease_until IS NULL)),
  CHECK ((status IN ('done', 'failed')) = (finished_at IS NOT NULL)),
  CHECK ((status = 'failed') = (failure IS NOT NULL))
);

COMMENT ON TABLE jobs IS 'No scope: a job belongs to the row that caused it, and its ID is the key.';

CREATE INDEX jobs_due ON jobs (run_after) WHERE status = 'waiting';

CREATE INDEX jobs_running ON jobs (lease_until) WHERE status = 'running';

CREATE INDEX jobs_runner ON jobs (runner) WHERE runner IS NOT NULL;

CREATE INDEX jobs_finished ON jobs (finished_at) WHERE finished_at IS NOT NULL;

CREATE FUNCTION check_job_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'waiting' THEN
      RAISE EXCEPTION 'A job starts as waiting.' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (OLD.status, NEW.status) NOT IN (
    ('waiting', 'running'),
    ('running', 'running'), ('running', 'waiting'), ('running', 'done'), ('running', 'failed')
  ) THEN
    RAISE EXCEPTION 'A job cannot move like this.' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER jobs_moves BEFORE INSERT OR UPDATE OF status ON jobs
  FOR EACH ROW EXECUTE FUNCTION check_job_move();

-- The ninth try never runs. It only says that all eight went silent.
CREATE TABLE job_steps (
  job_id text COLLATE "C" NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  position integer NOT NULL,
  name text NOT NULL,
  timeout_ms integer NOT NULL CHECK (timeout_ms BETWEEN 1 AND 600000),
  tries integer NOT NULL DEFAULT 0 CHECK (tries BETWEEN 0 AND 9),
  first_tried_at timestamptz,
  output text CHECK (octet_length(output) <= 65536),
  PRIMARY KEY (job_id, position),
  CHECK (tries = 0 OR first_tried_at IS NOT NULL),
  CHECK (output IS NULL OR tries > 0)
);

COMMENT ON TABLE job_steps IS 'No scope: a step belongs to its job.';

GRANT SELECT, INSERT, DELETE,
  UPDATE (status, step, run_after, runner, lease_until, failure, finished_at, input)
  ON jobs TO lugsail_app;

GRANT SELECT, INSERT, UPDATE (tries, first_tried_at, output) ON job_steps TO lugsail_app;
