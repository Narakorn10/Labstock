import type { NeonQueryFunctionInTransaction } from "@neondatabase/serverless";
import sql from "@/lib/db";
import { AppError } from "@/lib/errors";
import type { DepartmentScope } from "@/lib/scoped-db";
import type { StockRequestKind } from "@/lib/stock-request-key";

// How long a request key is remembered. Keep in step with the comment in upgrade_v38_stock_request_keys.sql.
export const STOCK_REQUEST_KEY_TTL_DAYS = 7;

export type StockRequestLookup =
  | { status: "none" }
  | { status: "unavailable" }
  | { status: "mismatch" }
  | { status: "match"; response: Record<string, unknown> };

/** 0 = departments not in use. Writers are never in mode "all" (writeDepartmentId throws first). */
export function ledgerDepartmentId(scope: DepartmentScope): number {
  return scope.mode === "one" ? scope.departmentId : 0;
}

function sqlState(err: unknown): string | null {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : null;
  return typeof code === "string" ? code : null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when the transaction was stopped because this key already exists (see claimStockRequest). */
export function isDuplicateRequestError(err: unknown): boolean {
  return errorText(err).includes("DUPLICATE_REQUEST");
}

/** Looks the key up BEFORE any stock work, so a retry gets the saved result instead of a stock error. */
export async function lookupStockRequest(
  kind: StockRequestKind,
  scope: DepartmentScope,
  requestKey: string,
  payloadHash: string
): Promise<StockRequestLookup> {
  try {
    const rows = await sql`
      SELECT payload_hash, response FROM stock_request_keys
      WHERE kind = ${kind} AND department_id = ${ledgerDepartmentId(scope)} AND request_key = ${requestKey}
      LIMIT 1
    `;
    if (rows.length === 0) return { status: "none" };
    if (rows[0].payload_hash !== payloadHash) return { status: "mismatch" };
    const stored = rows[0].response;
    const response = typeof stored === "string" ? JSON.parse(stored) : stored;
    return { status: "match", response: response as Record<string, unknown> };
  } catch (err) {
    // 42P01 = table missing (migration v38 not applied yet): work without protection, exactly as before.
    if (sqlState(err) === "42P01" || /stock_request_keys.*does not exist/i.test(errorText(err))) return { status: "unavailable" };
    throw err;
  }
}

/**
 * FIRST statement of the stock transaction. Inserts the key; if it already exists (two requests at once) the assert
 * fails, the whole transaction rolls back, and the caller answers with the saved result. A failed stock change rolls the
 * key back too, so the user can simply retry.
 */
export function claimStockRequest(
  transaction: NeonQueryFunctionInTransaction<false, false>,
  args: { kind: StockRequestKind; scope: DepartmentScope; requestKey: string; payloadHash: string; username: string; response: unknown }
) {
  return transaction`
    WITH claimed AS (
      INSERT INTO stock_request_keys (kind, department_id, request_key, payload_hash, username, response)
      VALUES (${args.kind}, ${ledgerDepartmentId(args.scope)}, ${args.requestKey}, ${args.payloadHash}, ${args.username}, ${JSON.stringify(args.response)}::jsonb)
      ON CONFLICT (kind, department_id, request_key) DO NOTHING
      RETURNING id
    )
    SELECT labstock_assert(EXISTS (SELECT 1 FROM claimed), 'DUPLICATE_REQUEST: ' || ${args.kind}) AS ok
  `;
}

/** Best effort: never lets cleanup fail a request that already succeeded. */
export async function pruneStockRequests(): Promise<void> {
  try {
    await sql`DELETE FROM stock_request_keys WHERE created_at < now() - make_interval(days => ${STOCK_REQUEST_KEY_TTL_DAYS})`;
  } catch {
    // ignored on purpose
  }
}

/**
 * After a failed transaction: if it failed only because another request with the same key won the race, return that
 * request's saved result. Null means "not a duplicate; rethrow the original error".
 */
export async function replayAfterRace(
  err: unknown,
  kind: StockRequestKind,
  scope: DepartmentScope,
  requestKey: string,
  payloadHash: string
): Promise<Record<string, unknown> | null> {
  if (!isDuplicateRequestError(err)) return null;
  const found = await lookupStockRequest(kind, scope, requestKey, payloadHash);
  if (found.status === "match") return found.response;
  if (found.status === "mismatch") throw new AppError("IDEMPOTENCY_KEY_REUSED");
  return null;
}
