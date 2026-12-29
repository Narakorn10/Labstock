// A lot that is on the shelf but not in the system, found while dispensing from a count. The system either never had
// the boxes (stock goes up) or holds them under another lot (they are moved, the total stays the same).
// Nothing is written to central_counts: this is not a count of the whole reagent, so "last counted" must not change.

import type { AuthenticatedUser } from "@/lib/auth-utils";
import { bangkokToday } from "@/lib/bangkok-date";
import { badNewLots, totalQty, type LotQty } from "@/lib/central-count";
import sql from "@/lib/db";
import type { RefillLot } from "@/lib/refill-allocation";
import { andDept, andDeptWrite, deptInsert, writeDepartmentId, type DepartmentScope } from "@/lib/scoped-db";
import { buildAdjustmentAction } from "@/lib/stock-adjustment-log";

/** fromInventoryId: the lot the system holds these boxes under; null when the system never had them. */
export type FoundLot = { itemId: string; lotNo: string; expDate: string; qty: number; fromInventoryId: number | null; expectedLots: LotQty[] };
export type FoundLotResult = { status: "SAVED" | "CHANGED" | "INVALID"; lots: RefillLot[]; inventoryId?: number; message?: string };

type LotRecord = { id: number; lot_no: string; exp_date: string | null; received_on: string | null; quantity: string };

const lotKey = (lots: LotQty[]) => JSON.stringify(lots.map((lot) => [Number(lot.inventoryId), Number(lot.qty)]).sort((a, b) => a[0] - b[0]));

export async function saveFoundLot(user: AuthenticatedUser, input: FoundLot, scope: DepartmentScope): Promise<FoundLotResult> {
  // Mode "all" (viewing every department) cannot write: throws DEPARTMENT_READ_ONLY before any SQL runs.
  writeDepartmentId(scope);
  const invalid = (message: string, lots: RefillLot[] = []): FoundLotResult => ({ status: "INVALID", lots, message });
  const itemId = String(input?.itemId || "").trim();
  if (!itemId || !Array.isArray(input.expectedLots) || badNewLots([input])) return invalid("กรอกเลข Lot วันหมดอายุ (ปี ค.ศ.) และจำนวนเต็มให้ครบ");
  const lotNo = input.lotNo.trim();
  const { expDate, qty } = input;
  if (expDate < bangkokToday()) return invalid("Lot นี้หมดอายุแล้ว เบิกไม่ได้");

  const items = await sql`
    SELECT m.item_id, m.name FROM master_data m
    WHERE LOWER(m.item_id) = LOWER(${itemId}) AND m.is_active = TRUE${andDept(scope, "m")}
    LIMIT 1
  ` as Array<{ item_id: string; name: string }>;
  if (!items.length) return invalid("ไม่พบน้ำยานี้ หรือถูกปิดใช้งานแล้ว");
  const item = items[0];

  const readLots = async (): Promise<RefillLot[]> => (await sql`
    SELECT i.id, i.lot_no, i.exp_date::text AS exp_date, i.received_on::text AS received_on, i.quantity
    FROM inventory i
    WHERE LOWER(i.item_id) = LOWER(${item.item_id}) AND i.quantity > 0${andDept(scope, "i")}
    ORDER BY i.exp_date ASC NULLS LAST, i.received_on ASC, i.id ASC
  ` as LotRecord[]).map((row) => ({ inventoryId: Number(row.id), lotNo: row.lot_no, expDate: row.exp_date, receivedOn: row.received_on, qty: Number(row.quantity) }));

  const lots = await readLots();
  if (lotKey(lots) !== lotKey(input.expectedLots)) return { status: "CHANGED", lots };
  if (lots.some((lot) => lot.lotNo.trim().toLowerCase() === lotNo.toLowerCase())) return invalid("Lot นี้มีในระบบแล้ว ให้เลือกจากรายการ Lot", lots);
  const from = input.fromInventoryId == null ? null : lots.find((lot) => lot.inventoryId === Number(input.fromInventoryId));
  if (from === undefined) return invalid("ไม่พบ Lot ที่จะย้ายยอดออก", lots);
  if (from && from.qty < qty) return invalid(`Lot ${from.lotNo} ในระบบมี ${from.qty} น้อยกว่าจำนวนที่จะย้าย`, lots);

  // Across departments on purpose: (item, lot, received day) is unique in the whole table. A row of this department at
  // quantity 0 is used again below, so only the others are in the way.
  const taken = await sql`
    SELECT 1 FROM inventory t
    WHERE LOWER(t.item_id) = LOWER(${item.item_id}) AND LOWER(TRIM(t.lot_no)) = LOWER(${lotNo}) AND t.received_on = CURRENT_DATE
      AND NOT EXISTS (
        SELECT 1 FROM inventory i
        WHERE LOWER(i.item_id) = LOWER(${item.item_id}) AND LOWER(TRIM(i.lot_no)) = LOWER(${lotNo}) AND i.quantity = 0${andDeptWrite(scope, "i")}
      )
  ` as unknown[];
  if (taken.length) return invalid("Lot นี้ถูกรับเข้าวันนี้แล้ว ให้บันทึกที่หน้ารับเข้า", lots);

  // The same text as a manual adjustment, so the history pages read it the same way. Not the receiving text: usage
  // reports count that one as stock received.
  const addedAction = buildAdjustmentAction({ oldQty: 0, newQty: qty, reason: from ? `เบิกจากใบงานนับ: ย้ายยอดจาก Lot ${from.lotNo}` : "เบิกจากใบงานนับ: พบ Lot ที่ไม่มีในระบบ" });
  const movedAction = from ? buildAdjustmentAction({ oldQty: from.qty, newQty: totalQty([from, { qty: -qty }]), reason: `เบิกจากใบงานนับ: ย้ายยอดไป Lot ${lotNo}` }) : "";
  const expected = JSON.stringify([...input.expectedLots].map((lot) => ({ inventoryId: Number(lot.inventoryId), qty: Number(lot.qty) })).sort((a, b) => a.inventoryId - b.inventoryId));
  const savedBy = `${user.name} (${user.role})`;
  const insert = deptInsert(scope);

  // Same lock order as dispense, receive and central count (item, then lots). The last statement sees what committed
  // before the locks and writes nothing when the lots are no longer the ones the user saw.
  const results = await sql.transaction([
    sql`SELECT m.item_id FROM master_data m WHERE LOWER(m.item_id) = LOWER(${item.item_id})${andDeptWrite(scope, "m")} FOR UPDATE`,
    sql`SELECT i.id FROM inventory i WHERE LOWER(i.item_id) = LOWER(${item.item_id})${andDeptWrite(scope, "i")} ORDER BY i.id FOR UPDATE`,
    sql`
      WITH unchanged AS (
        SELECT 1 AS ok WHERE (
          SELECT COALESCE(jsonb_agg(jsonb_build_object('inventoryId', i.id, 'qty', i.quantity) ORDER BY i.id), '[]'::jsonb)
          FROM inventory i
          WHERE LOWER(i.item_id) = LOWER(${item.item_id}) AND i.quantity > 0${andDeptWrite(scope, "i")}
        ) = ${expected}::jsonb
      ), used_up AS (
        -- The system took this lot down to 0 earlier: its row is used again.
        SELECT i.id FROM inventory i
        WHERE LOWER(i.item_id) = LOWER(${item.item_id}) AND LOWER(TRIM(i.lot_no)) = LOWER(${lotNo}) AND i.quantity = 0${andDeptWrite(scope, "i")}
        ORDER BY i.received_on DESC, i.id DESC LIMIT 1
      ), reused AS (
        UPDATE inventory i SET quantity = ${qty}::numeric, exp_date = ${expDate}::date
        FROM unchanged, used_up WHERE i.id = used_up.id
        RETURNING i.id, i.item_id, i.lot_no, i.quantity
      ), inserted AS (
        INSERT INTO inventory (item_id, lot_no, exp_date, quantity, received_on${insert.column})
        SELECT ${item.item_id}, ${lotNo}, ${expDate}::date, ${qty}::numeric, CURRENT_DATE${insert.value}
        FROM unchanged WHERE NOT EXISTS (SELECT 1 FROM used_up)
        RETURNING id, item_id, lot_no, quantity
      ), moved AS (
        UPDATE inventory i SET quantity = i.quantity - ${qty}::numeric
        FROM unchanged
        WHERE i.id = ${from?.inventoryId ?? null}::int AND LOWER(i.item_id) = LOWER(${item.item_id})${andDeptWrite(scope, "i")}
        RETURNING i.item_id, i.lot_no, i.quantity
      ), found AS (
        SELECT * FROM reused UNION ALL SELECT * FROM inserted
      ), logged AS (
        INSERT INTO logs (item_id, name, lot_no, action, quantity, username${insert.column})
        SELECT item_id, ${item.name}, lot_no, action, quantity, ${savedBy}${insert.value} FROM (
          SELECT item_id, lot_no, ${movedAction}::text AS action, quantity FROM moved
          UNION ALL
          SELECT item_id, lot_no, ${addedAction}::text, quantity FROM found
        ) AS written
        RETURNING 1
      )
      SELECT id FROM found
    `,
  ]);
  const saved = (results[2] as Array<{ id: number }>)[0];
  const after = await readLots();
  return saved ? { status: "SAVED", lots: after, inventoryId: Number(saved.id) } : { status: "CHANGED", lots: after };
}
