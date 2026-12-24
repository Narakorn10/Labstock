// Reads and writes of the central store count. A save changes stock right away: the SQL only does so while the lots
// are still the ones the user saw, otherwise nothing is written and the item has to be counted again.

import type { AuthenticatedUser } from "@/lib/auth-utils";
import { CENTRAL_REASONS, checkChanges, totalQty, type CentralReason, type LotChange, type LotQty } from "@/lib/central-count";
import sql from "@/lib/db";
import type { RefillLot } from "@/lib/refill-allocation";
import { andDept, andDeptWrite, deptInsert, writeDepartmentId, type DepartmentScope } from "@/lib/scoped-db";
import { buildAdjustmentAction } from "@/lib/stock-adjustment-log";

export type CentralEntry = { itemId: string; countedQty: number; reason: CentralReason | null; changes: LotChange[]; expectedLots: LotQty[] };
export type SaveResult = { itemId: string; status: "MATCHED" | "ADJUSTED" | "CHANGED" | "INVALID" | "ERROR"; lots?: RefillLot[] };
export type CentralCountState = { ready: boolean; lots: Record<string, RefillLot[]>; lastCounted: Record<string, string> };

type LotRecord = { item_id: string; id: number; lot_no: string; exp_date: string | null; received_on: string | null; quantity: string };

const toLot = (row: LotRecord): RefillLot => ({
  inventoryId: Number(row.id), lotNo: row.lot_no, expDate: row.exp_date, receivedOn: row.received_on, qty: Number(row.quantity),
});

export async function centralCountReady(): Promise<boolean> {
  const rows = await sql`SELECT to_regclass('central_counts') IS NOT NULL AS ready` as Array<{ ready: boolean }>;
  return Boolean(rows[0]?.ready);
}

export async function getCentralCountState(scope: DepartmentScope): Promise<CentralCountState> {
  if (!(await centralCountReady())) return { ready: false, lots: {}, lastCounted: {} };
  const [lotRows, countRows] = await Promise.all([
    sql`
      SELECT m.item_id, i.id, i.lot_no, i.exp_date::text AS exp_date, i.received_on::text AS received_on, i.quantity
      FROM inventory i JOIN master_data m ON LOWER(m.item_id) = LOWER(i.item_id)${andDept(scope, "m")}
      WHERE i.quantity > 0${andDept(scope, "i")}
      ORDER BY i.exp_date ASC NULLS LAST, i.received_on ASC, i.id ASC
    `,
    sql`
      SELECT m.item_id, MAX(c.counted_at) AS counted_at
      FROM central_counts c JOIN master_data m ON LOWER(m.item_id) = LOWER(c.item_id)${andDept(scope, "m")}
      WHERE TRUE${andDept(scope, "c")}
      GROUP BY m.item_id
    `,
  ]);
  const lots: Record<string, RefillLot[]> = {};
  for (const row of lotRows as LotRecord[]) (lots[row.item_id] ??= []).push(toLot(row));
  const lastCounted: Record<string, string> = {};
  for (const row of countRows as Array<{ item_id: string; counted_at: string | Date }>) lastCounted[row.item_id] = new Date(row.counted_at).toISOString();
  return { ready: true, lots, lastCounted };
}

const lotKey = (lots: LotQty[]) => JSON.stringify(lots.map((lot) => [Number(lot.inventoryId), Number(lot.qty)]).sort((a, b) => a[0] - b[0]));

async function saveOne(user: AuthenticatedUser, entry: CentralEntry, scope: DepartmentScope): Promise<SaveResult> {
  const itemId = String(entry?.itemId || "").trim();
  const invalid: SaveResult = { itemId, status: "INVALID" };
  if (!itemId || !Array.isArray(entry.changes) || !Array.isArray(entry.expectedLots)) return invalid;

  const items = await sql`
    SELECT m.item_id, m.name FROM master_data m
    WHERE LOWER(m.item_id) = LOWER(${itemId}) AND m.is_active = TRUE${andDept(scope, "m")}
    LIMIT 1
  ` as Array<{ item_id: string; name: string }>;
  if (!items.length) return invalid;
  const item = items[0];

  const readLots = async () => (await sql`
    SELECT i.item_id, i.id, i.lot_no, i.exp_date::text AS exp_date, i.received_on::text AS received_on, i.quantity
    FROM inventory i
    WHERE LOWER(i.item_id) = LOWER(${item.item_id}) AND i.quantity > 0${andDept(scope, "i")}
    ORDER BY i.exp_date ASC NULLS LAST, i.received_on ASC, i.id ASC
  ` as LotRecord[]).map(toLot);

  const lots = await readLots();
  if (lotKey(lots) !== lotKey(entry.expectedLots)) return { itemId, status: "CHANGED", lots };
  if (checkChanges(entry.changes, lots, entry.countedQty, entry.reason)) return invalid;

  const systemQty = totalQty(lots);
  const adjusted = entry.changes.length > 0;
  const reason = entry.countedQty < systemQty && Object.hasOwn(CENTRAL_REASONS, entry.reason ?? "") ? entry.reason : null;
  const byId = new Map(lots.map((lot) => [lot.inventoryId, lot]));
  // The same text as a manual adjustment, so the history pages read it the same way.
  const changes = entry.changes.map((change) => {
    const lot = byId.get(change.inventoryId)!;
    const action = buildAdjustmentAction({
      oldQty: lot.qty, newQty: totalQty([lot, { qty: change.delta }]),
      oldLot: lot.lotNo, newLot: lot.lotNo, oldExp: lot.expDate, newExp: lot.expDate,
      reason: reason ? `นับคลังกลาง: ${CENTRAL_REASONS[reason]}` : "นับคลังกลาง: พบเกิน",
    });
    return { inventoryId: change.inventoryId, delta: change.delta, action };
  });
  const expected = JSON.stringify([...entry.expectedLots].map((lot) => ({ inventoryId: Number(lot.inventoryId), qty: Number(lot.qty) })).sort((a, b) => a.inventoryId - b.inventoryId));
  const countedBy = `${user.name} (${user.role})`;
  const insert = deptInsert(scope);

  // Same lock order as dispense and receive (item, then lots). The last statement sees what committed before the locks.
  const results = await sql.transaction([
    sql`SELECT m.item_id FROM master_data m WHERE LOWER(m.item_id) = LOWER(${item.item_id})${andDeptWrite(scope, "m")} FOR UPDATE`,
    sql`SELECT i.id FROM inventory i WHERE LOWER(i.item_id) = LOWER(${item.item_id})${andDeptWrite(scope, "i")} ORDER BY i.id FOR UPDATE`,
    sql`
      WITH current_lots AS (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('inventoryId', i.id, 'qty', i.quantity) ORDER BY i.id), '[]'::jsonb) AS lots
        FROM inventory i
        WHERE LOWER(i.item_id) = LOWER(${item.item_id}) AND i.quantity > 0${andDeptWrite(scope, "i")}
      ), claimed AS (
        INSERT INTO central_counts (item_id, system_qty, counted_qty, reason, lot_changes, counted_by${insert.column})
        SELECT ${item.item_id}, ${systemQty}::numeric, ${entry.countedQty}::numeric, ${reason}::text,
          ${JSON.stringify(entry.changes)}::jsonb, ${countedBy}${insert.value}
        FROM current_lots WHERE current_lots.lots = ${expected}::jsonb
        RETURNING id
      ), updated AS (
        UPDATE inventory i SET quantity = i.quantity + c.delta
        FROM claimed, jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) AS c("inventoryId" int, delta numeric, action text)
        WHERE i.id = c."inventoryId" AND LOWER(i.item_id) = LOWER(${item.item_id})${andDeptWrite(scope, "i")}
        RETURNING i.item_id, i.lot_no, i.quantity, c.action
      ), logged AS (
        INSERT INTO logs (item_id, name, lot_no, action, quantity, username${insert.column})
        SELECT item_id, ${item.name}, lot_no, action, quantity, ${countedBy}${insert.value} FROM updated
        RETURNING 1
      )
      SELECT id FROM claimed
    `,
  ]);
  if ((results[2] as unknown[]).length === 0) return { itemId, status: "CHANGED", lots: await readLots() };
  return { itemId, status: adjusted ? "ADJUSTED" : "MATCHED" };
}

/** One transaction per reagent, so one that fails never undoes or hides the others. */
export async function saveCentralCounts(user: AuthenticatedUser, entries: CentralEntry[], scope: DepartmentScope): Promise<SaveResult[]> {
  // Mode "all" (viewing every department) cannot write: throws DEPARTMENT_READ_ONLY before any SQL runs.
  writeDepartmentId(scope);
  const results: SaveResult[] = [];
  for (const entry of entries) {
    try {
      results.push(await saveOne(user, entry, scope));
    } catch (error) {
      console.error("Central count save failed:", entry?.itemId, error);
      results.push({ itemId: String(entry?.itemId || ""), status: "ERROR" });
    }
  }
  return results;
}
