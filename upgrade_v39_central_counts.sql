-- v39: history of central store counts (one row per reagent per save).
-- Used for "last counted" dates and for the reason of a shortage. Stock itself stays in inventory, changes are in logs.
-- department_id = 0 means "departments not in use" (legacy mode); otherwise the department of the writer.
-- Additive and idempotent: safe to run more than once. Existing tables and rows are not touched.
-- The app treats a missing table as "central count not enabled yet", so the code can be deployed before this file.
-- Rolling back: run upgrade_v39_central_counts_rollback.sql.
-- NOT run automatically. Apply with: node scripts/apply-migration.mjs upgrade_v39_central_counts.sql --confirm-host=<host>
SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS central_counts (
  id BIGSERIAL PRIMARY KEY,
  department_id INTEGER NOT NULL DEFAULT 0,
  item_id TEXT NOT NULL,
  system_qty NUMERIC NOT NULL,
  counted_qty NUMERIC NOT NULL CHECK (counted_qty >= 0),
  reason TEXT CHECK (reason IN ('UNRECORDED_USE', 'EXPIRED_DAMAGED', 'COUNT_ERROR')),
  lot_changes JSONB NOT NULL DEFAULT '[]'::jsonb,
  counted_by TEXT NOT NULL,
  counted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT central_counts_shortage_reason CHECK (counted_qty >= system_qty OR reason IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS central_counts_item_idx ON central_counts (department_id, LOWER(item_id), counted_at DESC);
