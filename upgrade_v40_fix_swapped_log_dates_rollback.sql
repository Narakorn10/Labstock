-- ROLLBACK of v40: puts the original (wrong) dates of logs 1-490 back from logs_timestamp_backup_v40, then drops that table.
-- Safe to run when v40 was never applied: does nothing. One DO block = all or nothing.
SET lock_timeout = '3s';

DO $$
DECLARE
  affected INTEGER;
BEGIN
  IF to_regclass('logs_timestamp_backup_v40') IS NULL THEN
    RETURN;
  END IF;
  UPDATE logs l SET "timestamp" = b.old_timestamp FROM logs_timestamp_backup_v40 b WHERE l.id = b.id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> (SELECT count(*) FROM logs_timestamp_backup_v40) THEN
    RAISE EXCEPTION 'v40 rollback: some backed up logs no longer exist, nothing changed';
  END IF;
  DROP TABLE logs_timestamp_backup_v40;
END $$;
