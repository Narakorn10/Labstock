-- ROLLBACK of v38: drops stock_request_keys.
-- WARNING: this erases the saved request keys. Afterwards a retried request is no longer recognised as a duplicate.
-- The app treats a missing table as "no protection", so rolling back is safe for the running code. Idempotent.
SET lock_timeout = '3s';

DROP TABLE IF EXISTS stock_request_keys;
