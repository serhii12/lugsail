-- A person may run a failed job again, but never one on hold: its order is refunded or in dispute. The hold
-- counts before and after the change, so no one statement can take it off and start the job.
-- The order itself counts too. A release before 0009 can still take a hold off while this one rolls out.
-- allow: it takes all that the one before did, and one more move, which no running release makes
CREATE OR REPLACE FUNCTION check_job_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'waiting' THEN
      RAISE EXCEPTION 'A job starts as waiting.' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (OLD.status, NEW.status) = ('failed', 'waiting') THEN
    IF OLD.held OR NEW.held THEN
      RAISE EXCEPTION 'A failed job on hold stays failed.' USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (SELECT 1 FROM orders WHERE job_id = NEW.id AND status <> 'paid') THEN
      RAISE EXCEPTION 'The order of this job is not paid.' USING ERRCODE = 'check_violation';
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

-- The statement of 0009 once more. The release before 0009 still ran while that one rolled out, and it took
-- the hold off each job that failed.
-- The lock waits for an order that moves right now, such as a dispute that is won, and reads it again.
-- allow: the running release never takes a failed job, and its let-go only takes the hold off again
UPDATE jobs SET held = true WHERE status = 'failed' AND id IN (
  SELECT job_id FROM orders WHERE status <> 'paid' AND job_id IS NOT NULL
  FOR NO KEY UPDATE);
