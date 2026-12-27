-- A failed job keeps its hold from this release on, so that nobody runs it again for an order that was
-- refunded. This sets the hold on the jobs that failed before. A job that no order started stays as it is.
-- The lock waits for an order that moves right now, such as a dispute that is won, and reads it again.
-- allow: the running release never takes a failed job, and its let-go only takes the hold off again
UPDATE jobs SET held = true WHERE status = 'failed' AND id IN (
  SELECT job_id FROM orders WHERE status <> 'paid' AND job_id IS NOT NULL
  FOR NO KEY UPDATE);
