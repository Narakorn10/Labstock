-- ROLLBACK of v39: drops central_counts.
-- WARNING: this erases the count history (last counted dates and shortage reasons). Stock changes stay in inventory and logs.
-- The app treats a missing table as "central count not enabled", so rolling back is safe for the running code. Idempotent.
SET lock_timeout = '3s';

DROP TABLE IF EXISTS central_counts;
