-- v38: request keys that stop a double-submitted dispense / receive from changing stock twice.
-- A browser sends one key per confirm attempt (clientRequestId). The server records key + result in the SAME
-- transaction as the stock change, so a retry after a lost response gets the saved result instead of a second change.
-- Additive and idempotent: safe to run more than once. Existing tables and rows are not touched.
-- department_id = 0 means "departments not in use" (legacy mode); otherwise the department of the writer.
-- The app treats a missing table as "no protection yet" and works as before, so the code can be deployed before or after this file.
-- Old rows are deleted by the app after 7 days (STOCK_REQUEST_KEY_TTL_DAYS in src/lib/stock-request-ledger.ts).
-- Rolling back: run upgrade_v38_stock_request_keys_rollback.sql.
-- NOT run automatically. Apply with: node scripts/apply-migration.mjs upgrade_v38_stock_request_keys.sql --confirm-host=<host>
SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS stock_request_keys (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dispense', 'receive')),
  department_id INTEGER NOT NULL DEFAULT 0,
  request_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  username TEXT,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS stock_request_keys_unique_idx ON stock_request_keys (kind, department_id, request_key);
CREATE INDEX IF NOT EXISTS stock_request_keys_created_at_idx ON stock_request_keys (created_at);
