-- allow: the next statement puts the guard back in the same step
DROP TRIGGER jobs_moves;

-- A person may run a failed job again, but never one on hold: its order is refunded or in dispute. The hold
-- counts before and after the change, so no one statement can take it off and start the job.
-- The order itself counts too. A release before 0009 can still take a hold off while this one rolls out.
-- allow: it takes all that the one before did, and one more move, which no running release makes
CREATE TRIGGER jobs_moves BEFORE UPDATE OF status ON jobs
WHEN (OLD.status, NEW.status) NOT IN (VALUES
  ('waiting', 'running'),
  ('running', 'running'), ('running', 'waiting'), ('running', 'done'), ('running', 'failed')
) AND NOT (OLD.status = 'failed' AND NEW.status = 'waiting' AND OLD.held = 0 AND NEW.held = 0
  AND NOT EXISTS (SELECT 1 FROM orders WHERE job_id = NEW.id AND status <> 'paid'))
BEGIN
  SELECT RAISE(ABORT, 'A job cannot move like this.');
END;

-- The statement of 0009 once more. The release before 0009 still ran while that one rolled out, and it took
-- the hold off each job that failed.
-- allow: the running release never takes a failed job, and its let-go only takes the hold off again
UPDATE jobs SET held = 1 WHERE status = 'failed' AND id IN (
  SELECT job_id FROM orders WHERE status <> 'paid' AND job_id IS NOT NULL);
