-- v40: repairs the dates of the imported history in logs (id 1-490, 6-29 May 2026).
-- The import read day/month/year as month/day/year: 15/5/2026 became 2027-03-05 (month 15 rolls into the next year), so
-- 359 rows sat in the future and the 90-day usage counted all of them. Evidence: every row is stored on the 5th of a
-- month, and with day and month swapped back all 490 rows are in id order and end before id 491 (1 June 2026).
-- Changes ONLY logs.timestamp of those rows. The old values are kept in logs_timestamp_backup_v40.
-- NOT safe to repeat by formula, so it refuses to run when the backup table exists or the rows do not look as expected.
-- One DO block = all or nothing. Rolling back: upgrade_v40_fix_swapped_log_dates_rollback.sql.
-- NOT run automatically. Apply with: node scripts/apply-migration.mjs upgrade_v40_fix_swapped_log_dates.sql --confirm-host=<host>
SET lock_timeout = '3s';

DO $$
DECLARE
  affected INTEGER;
BEGIN
  IF to_regclass('logs_timestamp_backup_v40') IS NOT NULL THEN
    RAISE EXCEPTION 'v40: logs_timestamp_backup_v40 exists, this migration was already applied';
  END IF;

  PERFORM 1 FROM logs WHERE id <= 490 ORDER BY id FOR UPDATE;

  IF (SELECT count(*) FROM logs WHERE id BETWEEN 1 AND 490) <> 490
    OR EXISTS (
      SELECT 1 FROM logs WHERE id <= 490
        AND ("timestamp" IS NULL OR extract(day FROM "timestamp" AT TIME ZONE 'Asia/Bangkok') <> 5)
    )
    OR (SELECT max("timestamp") FROM logs WHERE id <= 490) < '2028-01-01'
  THEN
    RAISE EXCEPTION 'v40: logs 1-490 do not look like the swapped import, nothing changed';
  END IF;

  CREATE TABLE logs_timestamp_backup_v40 (id INTEGER PRIMARY KEY, old_timestamp TIMESTAMPTZ NOT NULL);
  INSERT INTO logs_timestamp_backup_v40 (id, old_timestamp) SELECT id, "timestamp" FROM logs WHERE id <= 490;

  -- Stored month, counted from January 2026 = 1, is the real day; the stored day (5) is the real month.
  UPDATE logs l
  SET "timestamp" = (
    make_date(2026, 5, (extract(year FROM s.th)::int - 2026) * 12 + extract(month FROM s.th)::int) + s.th::time
  ) AT TIME ZONE 'Asia/Bangkok'
  FROM (SELECT id, old_timestamp AT TIME ZONE 'Asia/Bangkok' AS th FROM logs_timestamp_backup_v40) s
  WHERE l.id = s.id;
  GET DIAGNOSTICS affected = ROW_COUNT;

  IF affected <> 490
    OR EXISTS (
      SELECT 1 FROM logs WHERE id <= 490
        AND ("timestamp" AT TIME ZONE 'Asia/Bangkok')::date NOT BETWEEN '2026-05-06' AND '2026-05-29'
    )
    OR EXISTS (
      SELECT 1 FROM (SELECT "timestamp" AS t, lag("timestamp") OVER (ORDER BY id) AS previous FROM logs WHERE id <= 491) o
      WHERE o.t < o.previous
    )
  THEN
    RAISE EXCEPTION 'v40: repaired dates are outside 6-29 May 2026 or not in id order, nothing changed';
  END IF;
END $$;
