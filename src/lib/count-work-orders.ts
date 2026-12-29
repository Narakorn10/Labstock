import sql from "@/lib/db";
import type { AuthenticatedUser } from "@/lib/auth-utils";
import { AppError } from "@/lib/errors";
import { CountConfirmError, type ConfirmFailure, type ConfirmRemaining } from "@/lib/count-work-orders-errors";
import { andDept, andDeptWrite, deptInsert, deptWhereWrite, writeDepartmentId, type DepartmentScope } from "@/lib/scoped-db";

// Monday 00:00 of the current week in Thai time, as a timestamptz. A count round is one such week: an order left open
// from an earlier week is closed on the next count, and only refills made since this moment count as "already refilled".
const WEEK_START = sql`(DATE_TRUNC('week', NOW() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok')`;

export type CountWorkOrderStatus = "OPEN" | "CONFIRMED" | "CANCELLED";
export type CountInput = { itemId: string; countedQty: number };
/** An item of the order that was already refilled this week: when, and from which order. */
export type AlreadyRefilled = { itemId: string; workOrderId: number; refilledAt: string };
export type AllocationInput = { itemId: string; inventoryId: number; qty: number };

export function requiredQty(weeklyTarget: number, countedQty: number) {
  return Math.max(Number(weeklyTarget) - Number(countedQty), 0);
}

export function normalizeAllocations(allocations: AllocationInput[]) {
  const grouped = new Map<string, AllocationInput>();
  for (const raw of allocations) {
    const itemId = String(raw.itemId || "").trim();
    const inventoryId = Number(raw.inventoryId);
    const qty = Number(raw.qty);
    if (!itemId || !Number.isInteger(inventoryId) || inventoryId <= 0 || !Number.isFinite(qty) || qty <= 0) {
      throw new AppError("VALIDATION_FAILED", { message: "ข้อมูล Lot สำหรับการเบิกไม่ถูกต้อง", detail: "ข้อมูล Lot สำหรับการเบิกไม่ถูกต้อง" });
    }
    const key = `${itemId.toLowerCase()}:${inventoryId}`;
    const current = grouped.get(key);
    grouped.set(key, { itemId: current?.itemId || itemId, inventoryId, qty: (current?.qty || 0) + qty });
  }
  return [...grouped.values()];
}

function assertLabUser(user: AuthenticatedUser) {
  if (user.role === "Vendor") throw new AppError("FORBIDDEN", { message: "Vendor ไม่มีสิทธิ์เข้าถึงใบงานนับสต็อก", detail: "Vendor ไม่มีสิทธิ์เข้าถึงใบงานนับสต็อก" });
}

export async function listCountWorkOrders(user: AuthenticatedUser, scope: DepartmentScope) {
  assertLabUser(user);
  const isReviewer = user.role === "Admin" || user.role === "Manager";
  return sql`
    SELECT w.id, w.owner_username AS "ownerUsername", w.job_type AS "jobType", w.status,
           w.created_at AS "createdAt", w.updated_at AS "updatedAt", w.confirmed_at AS "confirmedAt",
           (w.status = 'OPEN' AND w.updated_at < ${WEEK_START}) AS expired,
           COUNT(i.id)::int AS "itemCount",
           COUNT(i.id) FILTER (WHERE d.dispensed)::int AS "dispensedCount",
           -- Dispensing sets required_qty to 0, so dispensed items are added back here.
           COUNT(i.id) FILTER (WHERE d.dispensed OR i.required_qty > 0)::int AS "neededCount"
    FROM count_work_orders w
    LEFT JOIN count_work_order_items i ON i.work_order_id = w.id
    LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM count_work_order_allocations a WHERE a.work_order_item_id = i.id) AS dispensed) d ON TRUE
    WHERE (${isReviewer} OR LOWER(w.owner_username) = LOWER(${user.username}))${andDept(scope, "w")}
    GROUP BY w.id
    ORDER BY CASE w.status WHEN 'OPEN' THEN 0 ELSE 1 END, w.updated_at DESC
  `;
}

/** Items anyone in the department put in a count order in the last 60 days: the reagents that are counted for a refill. */
export async function listRecentlyCountedItems(user: AuthenticatedUser, scope: DepartmentScope): Promise<string[]> {
  assertLabUser(user);
  const rows = await sql`
    SELECT MIN(i.item_id) AS item_id
    FROM count_work_order_items i JOIN count_work_orders w ON w.id = i.work_order_id
    WHERE i.created_at >= NOW() - INTERVAL '60 days'${andDept(scope, "w")}
    GROUP BY LOWER(i.item_id) ORDER BY 1
  ` as Array<{ item_id: string }>;
  return rows.map((row) => row.item_id);
}

export async function saveCountWorkOrder(user: AuthenticatedUser, jobType: string, inputs: CountInput[], scope: DepartmentScope) {
  assertLabUser(user);
  // Mode "all" (viewing every department) cannot write: throws DEPARTMENT_READ_ONLY before any SQL runs.
  writeDepartmentId(scope);
  const dept = deptInsert(scope);
  const normalized = inputs.map((entry) => ({ itemId: String(entry.itemId || "").trim(), countedQty: Number(entry.countedQty) }))
    .filter((entry) => entry.itemId && Number.isFinite(entry.countedQty) && entry.countedQty >= 0);
  if (normalized.length === 0 || normalized.length !== inputs.length) throw new AppError("VALIDATION_FAILED", { message: "กรุณาระบุยอดนับที่ถูกต้องอย่างน้อยหนึ่งรายการ", detail: "กรุณาระบุยอดนับที่ถูกต้องอย่างน้อยหนึ่งรายการ" });
  const duplicate = new Set<string>();
  for (const item of normalized) {
    const key = item.itemId.toLowerCase();
    if (duplicate.has(key)) throw new AppError("VALIDATION_FAILED", { message: "พบรายการนับซ้ำในใบงาน", detail: "พบรายการนับซ้ำในใบงาน" });
    duplicate.add(key);
  }
  const safeJobType = String(jobType || "").trim();
  const payload = JSON.stringify(normalized);
  // Departments on: an item outside the user's department (or one that does not exist) looks the same to them.
  if (scope.mode === "one") {
    const known = await sql`
      SELECT LOWER(item_id) AS item_key FROM master_data
      WHERE LOWER(item_id) IN (SELECT LOWER(TRIM(entry->>'itemId')) FROM JSONB_ARRAY_ELEMENTS(${payload}::jsonb) entry)${andDept(scope)}
    ` as Array<{ item_key: string }>;
    const knownKeys = new Set(known.map((row) => row.item_key));
    const foreign = normalized.find((entry) => !knownKeys.has(entry.itemId.toLowerCase()));
    if (foreign) throw new AppError("ITEM_NOT_IN_DEPARTMENT", { message: `รายการนี้ไม่อยู่ในงานของคุณ (${foreign.itemId})`, detail: `ITEM_NOT_IN_DEPARTMENT: ${foreign.itemId}` });
  }
  const inactive = await sql`
    SELECT item_id FROM master_data
    WHERE is_active = FALSE AND LOWER(item_id) IN (SELECT LOWER(TRIM(entry->>'itemId')) FROM JSONB_ARRAY_ELEMENTS(${payload}::jsonb) entry)${andDept(scope)}
  ` as Array<{ item_id: string }>;
  if (inactive.length) {
    const text = `น้ำยาถูกปิดใช้งานแล้ว (${inactive.map((row) => row.item_id).join(", ")}) กรุณารีเฟรชหน้าแล้วนับใหม่`;
    throw new AppError("REAGENT_INACTIVE", { message: text, detail: `REAGENT_INACTIVE: ${text}` });
  }
  const [, resultRows] = await sql.transaction([sql`
    -- A new week starts a new round: an open order of this owner and job type that was last counted before this
    -- week's Monday is closed (CANCELLED, no data is deleted) and a fresh one is opened by the statement below.
    WITH closed AS (
      UPDATE count_work_orders SET status = 'CANCELLED', cancelled_at = NOW(), cancelled_by = 'system', updated_at = NOW()
      WHERE status = 'OPEN' AND LOWER(owner_username) = LOWER(${user.username}) AND job_type = ${safeJobType}
        AND updated_at < ${WEEK_START} AND ${deptWhereWrite(scope, "count_work_orders")}
      RETURNING id
    ), closed_audit AS (
      INSERT INTO count_work_order_audit (work_order_id, action, actor_username, after_data)
      SELECT id, 'AUTO_CLOSED_NEW_WEEK', ${user.username}, jsonb_build_object('reason', 'ใบงานค้างข้ามสัปดาห์ ปิดอัตโนมัติเมื่อเริ่มนับรอบใหม่')
      FROM closed
    )
    SELECT COUNT(*)::int AS closed FROM closed
  `, sql`
    WITH input_items AS (
      SELECT TRIM(entry->>'itemId') AS item_id, (entry->>'countedQty')::NUMERIC AS counted_qty
      FROM JSONB_ARRAY_ELEMENTS(${payload}::jsonb) entry
    ), already_dispensed AS (
      -- Items this owner already refilled THIS WEEK for this job type, from any of their orders (open or closed): they keep
      -- their result, and recounting them must neither re-open a refill nor create an order that can never be dispensed.
      SELECT DISTINCT ON (LOWER(ei.item_id)) ei.item_id, w.id AS work_order_id, a.created_at AS refilled_at
      FROM count_work_orders w
      JOIN count_work_order_items ei ON ei.work_order_id = w.id
      JOIN input_items x ON LOWER(x.item_id) = LOWER(ei.item_id)
      JOIN count_work_order_allocations a ON a.work_order_item_id = ei.id AND a.created_at >= ${WEEK_START}
      WHERE LOWER(w.owner_username) = LOWER(${user.username}) AND w.job_type = ${safeJobType} AND ${deptWhereWrite(scope, "w")}
      ORDER BY LOWER(ei.item_id), a.created_at DESC
    ), order_row AS (
      INSERT INTO count_work_orders (owner_username, job_type${dept.column})
      SELECT ${user.username}, ${safeJobType}${dept.value}
      -- Only when something is left to count: if every item was already refilled this week no order is opened.
      WHERE EXISTS (SELECT 1 FROM input_items x WHERE NOT EXISTS (SELECT 1 FROM already_dispensed d WHERE LOWER(d.item_id) = LOWER(x.item_id)))
      ON CONFLICT (LOWER(owner_username), job_type) WHERE status = 'OPEN'
      DO UPDATE SET updated_at = NOW()
      -- Qualified on purpose: EXCLUDED is also in scope here, so a bare department_id would be ambiguous.
      -- An OPEN order of another department (same owner and job type) is left alone: RETURNING is empty and the save fails below.
      WHERE ${deptWhereWrite(scope, "count_work_orders")}
      RETURNING id
    ), saved AS (
      INSERT INTO count_work_order_items (work_order_id, item_id, name, unit, weekly_target, counted_qty, required_qty, revision)
      SELECT o.id, m.item_id, m.name, m.unit, COALESCE(m.weekly_target, 0), x.counted_qty,
             GREATEST(COALESCE(m.weekly_target, 0) - x.counted_qty, 0), 1
      FROM order_row o JOIN input_items x ON TRUE
      JOIN master_data m ON LOWER(m.item_id) = LOWER(x.item_id)${andDept(scope, "m")}
      WHERE (${safeJobType} = '' OR m.job_type = ${safeJobType})
        AND NOT EXISTS (SELECT 1 FROM already_dispensed d WHERE LOWER(d.item_id) = LOWER(m.item_id))
      ON CONFLICT (work_order_id, item_id) DO UPDATE SET
        counted_qty = EXCLUDED.counted_qty, required_qty = EXCLUDED.required_qty,
        revision = count_work_order_items.revision + 1, updated_at = NOW()
      RETURNING id, work_order_id, item_id, counted_qty, required_qty, revision
    ), audit AS (
      INSERT INTO count_work_order_audit (work_order_id, work_order_item_id, action, actor_username, after_data)
      SELECT work_order_id, id, 'COUNT_SAVED', ${user.username}, jsonb_build_object('countedQty', counted_qty, 'requiredQty', required_qty, 'revision', revision)
      FROM saved
    )
    SELECT (SELECT id FROM order_row) AS id, COUNT(*)::int AS "savedCount",
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('itemId', item_id, 'workOrderId', work_order_id, 'refilledAt', refilled_at)), '[]'::jsonb) FROM already_dispensed) AS "alreadyDispensed"
    FROM saved
  `]);
  const result = resultRows[0] as { id: number | null; savedCount: number; alreadyDispensed: AlreadyRefilled[] } | undefined;
  const alreadyDispensedDetails = (result?.alreadyDispensed || []).map((entry) => ({ ...entry, workOrderId: Number(entry.workOrderId) }));
  const alreadyDispensed = alreadyDispensedDetails.map((entry) => entry.itemId);
  if (Number(result?.savedCount || 0) + alreadyDispensed.length !== normalized.length) throw new AppError("VALIDATION_FAILED", { message: "ไม่พบรายการหรือรายการไม่ตรงกับหน่วยงานของใบงาน", detail: "ไม่พบรายการหรือรายการไม่ตรงกับหน่วยงานของใบงาน" });
  return { id: result?.id == null ? null : Number(result.id), savedCount: Number(result!.savedCount), alreadyDispensed, alreadyDispensedDetails };
}

export async function getCountWorkOrder(user: AuthenticatedUser, id: number, scope: DepartmentScope) {
  assertLabUser(user);
  const isReviewer = user.role === "Admin" || user.role === "Manager";
  const orders = await sql`
    SELECT id, owner_username AS "ownerUsername", job_type AS "jobType", status, created_at AS "createdAt", updated_at AS "updatedAt",
      (status = 'OPEN' AND updated_at < ${WEEK_START}) AS expired
    FROM count_work_orders WHERE id = ${id} AND (${isReviewer} OR LOWER(owner_username) = LOWER(${user.username}))${andDept(scope)} LIMIT 1
  `;
  if (!orders[0]) return null;
  const items = await sql`
    SELECT i.id, i.item_id AS "itemId", i.name, i.unit, i.weekly_target AS "weeklyTarget", i.counted_qty AS "countedQty", i.required_qty AS "requiredQty", i.revision,
      (SELECT MAX(au.created_at) FROM count_work_order_audit au WHERE au.work_order_item_id = i.id AND au.action = 'COUNT_SAVED') AS "countedAt",
      NOT EXISTS (SELECT 1 FROM master_data m WHERE LOWER(m.item_id) = LOWER(i.item_id) AND m.is_active = FALSE) AS "isActive",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('inventoryId', a.inventory_id, 'qty', a.qty, 'lotNo', inv.lot_no, 'createdAt', a.created_at) ORDER BY a.id)
        FROM count_work_order_allocations a LEFT JOIN inventory inv ON inv.id = a.inventory_id WHERE a.work_order_item_id = i.id), '[]'::jsonb) AS allocations
    FROM count_work_order_items i WHERE i.work_order_id = ${id} ORDER BY i.item_id
  `;
  return { ...(orders[0] as { id: number; ownerUsername: string; jobType: string; status: CountWorkOrderStatus; expired: boolean }), items };
}

export async function cancelCountWorkOrder(user: AuthenticatedUser, id: number, scope: DepartmentScope) {
  assertLabUser(user);
  const updated = await sql`
    UPDATE count_work_orders SET status = 'CANCELLED', cancelled_at = NOW(), cancelled_by = ${user.username}, updated_at = NOW()
    WHERE id = ${id} AND status = 'OPEN' AND LOWER(owner_username) = LOWER(${user.username})${andDeptWrite(scope)} RETURNING id
  `;
  if (!updated[0]) throw new AppError("COUNT_ORDER_NOT_FOUND", { message: "ไม่พบใบงานที่เปิดอยู่หรือคุณไม่ใช่ผู้สร้าง", detail: "ไม่พบใบงานที่เปิดอยู่หรือคุณไม่ใช่ผู้สร้าง" });
  await sql`INSERT INTO count_work_order_audit (work_order_id, action, actor_username) VALUES (${id}, 'CANCELLED', ${user.username})`;
}

export async function getFreshLots(user: AuthenticatedUser, workOrderId: number, scope: DepartmentScope) {
  const workOrder = await getCountWorkOrder(user, workOrderId, scope);
  if (!workOrder) return null;
  const lots = await sql`
    SELECT i.id AS "inventoryId", i.item_id AS "itemId", i.lot_no AS "lotNo", i.quantity AS qty,
      TO_CHAR(i.exp_date, 'YYYY-MM-DD') AS "expDate", TO_CHAR(i.received_on, 'YYYY-MM-DD') AS "receivedOn"
    FROM inventory i JOIN count_work_order_items w ON LOWER(w.item_id) = LOWER(i.item_id)
    WHERE w.work_order_id = ${workOrderId} AND i.quantity > 0${andDept(scope, "i")}
    ORDER BY i.item_id, i.exp_date ASC NULLS LAST, i.received_on ASC, i.id ASC
  `;
  return lots;
}

export type ConfirmResult = {
  success: true; status: "CONFIRMED" | "OPEN"; message: string;
  dispensed: Array<{ itemId: string; name: string; qty: number }>; failed: ConfirmFailure[]; remaining: ConfirmRemaining[];
};

// These live in a leaf file so api-response.ts can import CountConfirmError without a cycle (scoped-db -> api-response).
export { CountConfirmError } from "@/lib/count-work-orders-errors";
export type { ConfirmFailure, ConfirmFailureReason, ConfirmRemaining } from "@/lib/count-work-orders-errors";

export async function confirmCountWorkOrder(user: AuthenticatedUser, id: number, allocations: AllocationInput[], audit: { userAgent: string; ipAddress: string }, scope: DepartmentScope): Promise<ConfirmResult> {
  assertLabUser(user);
  // Mode "all" (viewing every department) cannot write: throws DEPARTMENT_READ_ONLY before any SQL runs.
  writeDepartmentId(scope);
  const dept = deptInsert(scope);
  const normalized = normalizeAllocations(allocations);
  const payload = JSON.stringify(normalized);
  // Each requested item is checked on its own: items whose lots fully cover the required quantity are dispensed
  // (less is accepted only when the usable stock is short; the item is then finished and the shortage is not kept),
  // the rest are reported with a reason and stay in the open order. A dispensed item is zeroed so a replay cannot
  // dispense it twice. Deactivated reagents are never dispensed and do not hold the order open.
  // The advisory lock (released at commit) makes two confirms of the same department wait for each other, so the
  // "already refilled this week" check below sees the other account's refill instead of racing with it.
  const [, resultRows] = await sql.transaction([sql`SELECT pg_advisory_xact_lock(HASHTEXT(${`count-refill:${writeDepartmentId(scope) ?? 0}`}))`, sql`
    WITH locked_order AS (
      -- An order from an earlier week is read-only: its counts are stale and dispensing it would use up this week's refill.
      SELECT id, job_type FROM count_work_orders WHERE id = ${id} AND status = 'OPEN' AND updated_at >= ${WEEK_START} AND LOWER(owner_username) = LOWER(${user.username})${andDeptWrite(scope)} FOR UPDATE
    ), requested AS (
      SELECT LOWER(TRIM(entry->>'itemId')) AS item_key, TRIM(entry->>'itemId') AS raw_item_id,
        (entry->>'inventoryId')::BIGINT AS inventory_id, (entry->>'qty')::NUMERIC AS qty
      FROM JSONB_ARRAY_ELEMENTS(${payload}::jsonb) entry
    ), requested_totals AS (
      SELECT item_key, MIN(raw_item_id) AS raw_item_id, SUM(qty) AS qty FROM requested GROUP BY item_key
    ), pending AS (
      SELECT LOWER(i.item_id) AS item_key, i.id AS work_item_id, i.required_qty, i.item_id, i.name
      FROM count_work_order_items i JOIN locked_order o ON o.id = i.work_order_id WHERE i.required_qty > 0
        AND NOT EXISTS (SELECT 1 FROM master_data m WHERE LOWER(m.item_id) = LOWER(i.item_id) AND m.is_active = FALSE)
    ), locked_inventory AS (
      SELECT inv.id, inv.item_id, inv.lot_no, inv.quantity, inv.exp_date FROM inventory inv WHERE inv.id IN (SELECT inventory_id FROM requested)${andDeptWrite(scope, "inv")} FOR UPDATE
    ), item_checks AS (
      SELECT t.item_key, COALESCE(p.item_id, m.item_id, t.raw_item_id) AS item_id, COALESCE(p.name, m.name) AS name,
        p.work_item_id, p.required_qty, t.qty AS requested_qty, rf.refilled_at, rf.refilled_order_id,
        (SELECT COALESCE(SUM(li.quantity), 0) FROM locked_inventory li JOIN requested r ON r.inventory_id = li.id
          WHERE r.item_key = t.item_key AND LOWER(li.item_id) = t.item_key) AS available,
        CASE
          WHEN m.is_active = FALSE THEN 'INACTIVE'
          WHEN p.item_key IS NULL THEN 'NOT_PENDING'
          WHEN rf.refilled_at IS NOT NULL THEN 'ALREADY_REFILLED'
          WHEN t.qty > p.required_qty OR (t.qty < p.required_qty AND st.usable >= p.required_qty) THEN 'QTY_MISMATCH'
          WHEN EXISTS (SELECT 1 FROM requested r LEFT JOIN locked_inventory li ON li.id = r.inventory_id AND LOWER(li.item_id) = r.item_key
            WHERE r.item_key = t.item_key AND li.id IS NULL) THEN 'LOT_INVALID'
          WHEN EXISTS (SELECT 1 FROM requested r JOIN locked_inventory li ON li.id = r.inventory_id
            WHERE r.item_key = t.item_key AND li.exp_date < (NOW() AT TIME ZONE 'Asia/Bangkok')::date) THEN 'LOT_EXPIRED'
          WHEN EXISTS (SELECT 1 FROM requested r JOIN locked_inventory li ON li.id = r.inventory_id
            WHERE r.item_key = t.item_key AND li.quantity < r.qty) THEN 'INSUFFICIENT'
        END AS reason
      FROM requested_totals t
      LEFT JOIN pending p ON p.item_key = t.item_key
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(s.quantity), 0) AS usable FROM inventory s
        WHERE LOWER(s.item_id) = t.item_key AND s.quantity > 0
          AND (s.exp_date IS NULL OR s.exp_date >= (NOW() AT TIME ZONE 'Asia/Bangkok')::date)${andDeptWrite(scope, "s")}
      ) st ON TRUE
      -- Same reagent, same job type and department, refilled from ANOTHER count order since Monday: never refill it twice.
      LEFT JOIN LATERAL (
        SELECT a.created_at AS refilled_at, w2.id AS refilled_order_id
        FROM count_work_order_allocations a
        JOIN count_work_order_items i2 ON i2.id = a.work_order_item_id
        JOIN count_work_orders w2 ON w2.id = i2.work_order_id
        JOIN locked_order lo ON lo.id <> w2.id AND lo.job_type = w2.job_type
        WHERE LOWER(i2.item_id) = t.item_key AND a.created_at >= ${WEEK_START}${andDept(scope, "w2")}
        ORDER BY a.created_at DESC LIMIT 1
      ) rf ON TRUE
      LEFT JOIN LATERAL (SELECT md.item_id, md.name, md.is_active FROM master_data md WHERE LOWER(md.item_id) = t.item_key${andDept(scope, "md")} LIMIT 1) m ON TRUE
    ), ok_items AS (
      SELECT * FROM item_checks WHERE reason IS NULL
    ), ok_requested AS (
      SELECT r.* FROM requested r JOIN ok_items o ON o.item_key = r.item_key
    ), remaining AS (
      SELECT p.item_id, p.name, p.required_qty FROM pending p WHERE NOT EXISTS (SELECT 1 FROM ok_items o WHERE o.item_key = p.item_key)
    ), allocations_saved AS (
      INSERT INTO count_work_order_allocations (work_order_item_id, inventory_id, qty)
      SELECT o.work_item_id, r.inventory_id, r.qty FROM ok_requested r JOIN ok_items o ON o.item_key = r.item_key
      ON CONFLICT (work_order_item_id, inventory_id) DO UPDATE SET qty = EXCLUDED.qty
      RETURNING inventory_id
    ), deducted AS (
      UPDATE inventory inv SET quantity = inv.quantity - r.qty FROM ok_requested r
      WHERE inv.id = r.inventory_id${andDeptWrite(scope, "inv")}
      RETURNING inv.item_id, inv.lot_no, r.qty
    ), logs_saved AS (
      INSERT INTO logs (item_id, name, lot_no, action, quantity, username, user_agent, ip_address${dept.column})
      SELECT d.item_id, o.name, d.lot_no, 'เบิกเติมจากใบงานนับสต็อก', d.qty, ${user.name + ' (' + user.role + ')'}, ${audit.userAgent}, ${audit.ipAddress}${dept.value}
      FROM deducted d JOIN ok_items o ON o.item_key = LOWER(d.item_id)
    ), closed AS (
      UPDATE count_work_orders SET status = 'CONFIRMED', confirmed_at = NOW(), updated_at = NOW()
      WHERE id IN (SELECT id FROM locked_order) AND NOT EXISTS (SELECT 1 FROM remaining)
      RETURNING id
    ), dispensed_items AS (
      UPDATE count_work_order_items i SET required_qty = 0, updated_at = NOW() FROM ok_items o
      WHERE i.id = o.work_item_id
      RETURNING i.id
    ), audit_saved AS (
      INSERT INTO count_work_order_audit (work_order_id, action, actor_username, after_data)
      SELECT ${id}, CASE WHEN EXISTS (SELECT 1 FROM closed) THEN 'CONFIRMED' ELSE 'PARTIAL_CONFIRMED' END, ${user.username},
        jsonb_build_object('allocationCount', (SELECT COUNT(*) FROM allocations_saved), 'remainingItems', (SELECT COUNT(*) FROM remaining),
          'dispensedItems', (SELECT COALESCE(jsonb_agg(item_id), '[]'::jsonb) FROM ok_items),
          'shortItems', (SELECT COALESCE(jsonb_agg(jsonb_build_object('itemId', item_id, 'requiredQty', required_qty, 'dispensedQty', requested_qty)), '[]'::jsonb) FROM ok_items WHERE requested_qty < required_qty),
          'failedItems', (SELECT COALESCE(jsonb_agg(jsonb_build_object('itemId', item_id, 'reason', reason)), '[]'::jsonb) FROM item_checks WHERE reason IS NOT NULL))
      WHERE EXISTS (SELECT 1 FROM ok_items) OR EXISTS (SELECT 1 FROM closed)
    )
    SELECT (SELECT COUNT(*) FROM locked_order)::int AS "owned", (SELECT COUNT(*) FROM closed)::int AS "closed",
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('itemId', item_id, 'name', name, 'qty', requested_qty)), '[]'::jsonb) FROM ok_items) AS "dispensed",
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('itemId', item_id, 'name', name, 'reason', reason, 'requiredQty', required_qty,
        'requestedQty', requested_qty, 'available', available, 'refilledAt', refilled_at, 'refilledOrderId', refilled_order_id)), '[]'::jsonb) FROM item_checks WHERE reason IS NOT NULL) AS "failed",
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('itemId', item_id, 'name', name, 'requiredQty', required_qty)), '[]'::jsonb) FROM remaining) AS "remaining"
  `]);
  const result = resultRows[0] as { owned: number; closed: number; dispensed: ConfirmResult["dispensed"]; failed: ConfirmFailure[]; remaining: ConfirmRemaining[] } | undefined;
  if (!result?.owned) {
    const stale = await sql`
      SELECT 1 FROM count_work_orders WHERE id = ${id} AND status = 'OPEN' AND updated_at < ${WEEK_START}
        AND LOWER(owner_username) = LOWER(${user.username})${andDeptWrite(scope)}
    `;
    if (stale[0]) throw new AppError("COUNT_ORDER_EXPIRED", { detail: `COUNT_ORDER_EXPIRED: ${id}` });
  }
  if (!result?.owned) throw new AppError("COUNT_ORDER_NOT_FOUND", { message: "ไม่พบใบงานที่เปิดอยู่หรือคุณไม่ใช่ผู้สร้าง", detail: "ไม่พบใบงานที่เปิดอยู่หรือคุณไม่ใช่ผู้สร้าง" });
  const dispensed = result.dispensed.map((item) => ({ ...item, qty: Number(item.qty) }));
  const failed = result.failed.map((item) => ({
    ...item, requiredQty: item.requiredQty === null ? null : Number(item.requiredQty), requestedQty: Number(item.requestedQty), available: Number(item.available),
    refilledOrderId: item.refilledOrderId == null ? null : Number(item.refilledOrderId),
  }));
  const remaining = result.remaining.map((item) => ({ ...item, requiredQty: Number(item.requiredQty) }));
  if (Number(result.closed) === 1) {
    return { success: true, status: "CONFIRMED", message: "ยืนยันเบิกจากใบงานเรียบร้อยแล้ว", dispensed, failed, remaining };
  }
  if (dispensed.length > 0) {
    return { success: true, status: "OPEN", message: `เบิกสำเร็จ ${dispensed.length} รายการ ใบงานยังเปิดอยู่ (เหลืออีก ${remaining.length} รายการ)`, dispensed, failed, remaining };
  }
  throw new CountConfirmError("ไม่มีรายการที่เบิกได้ กรุณาตรวจสอบรายการที่แจ้ง", failed, remaining);
}
