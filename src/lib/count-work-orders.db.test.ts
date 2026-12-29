import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

vi.mock("./db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});

import dbSql from "./db";
import { cancelCountWorkOrder, confirmCountWorkOrder, CountConfirmError, getCountWorkOrder, listCountWorkOrders, listRecentlyCountedItems, saveCountWorkOrder } from "./count-work-orders";

const sql = dbSql as unknown as PgliteSql;
const owner = { username: "u1", name: "Tester", role: "User" };
const audit = { userAgent: "test", ipAddress: "127.0.0.1" };

// Slice of the production schema used by the count work-order flow.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS master_data (item_id TEXT PRIMARY KEY, name TEXT, unit TEXT, weekly_target NUMERIC, job_type TEXT, is_active BOOLEAN DEFAULT TRUE);
  CREATE TABLE IF NOT EXISTS inventory (id BIGSERIAL PRIMARY KEY, item_id TEXT, lot_no TEXT, quantity NUMERIC, exp_date DATE, received_on DATE);
  CREATE TABLE IF NOT EXISTS logs (id BIGSERIAL PRIMARY KEY, item_id TEXT, name TEXT, lot_no TEXT, action TEXT, quantity NUMERIC, username TEXT, user_agent TEXT, ip_address TEXT);
  CREATE TABLE IF NOT EXISTS count_work_orders (
    id BIGSERIAL PRIMARY KEY, owner_username TEXT NOT NULL, job_type TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'OPEN',
    created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), confirmed_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, cancelled_by TEXT);
  CREATE UNIQUE INDEX IF NOT EXISTS count_work_orders_one_open ON count_work_orders (LOWER(owner_username), job_type) WHERE status = 'OPEN';
  CREATE TABLE IF NOT EXISTS count_work_order_items (
    id BIGSERIAL PRIMARY KEY, work_order_id BIGINT NOT NULL REFERENCES count_work_orders(id), item_id TEXT NOT NULL, name TEXT, unit TEXT,
    weekly_target NUMERIC, counted_qty NUMERIC, required_qty NUMERIC, revision INTEGER DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(), UNIQUE (work_order_id, item_id));
  CREATE TABLE IF NOT EXISTS count_work_order_allocations (
    id BIGSERIAL PRIMARY KEY, work_order_item_id BIGINT NOT NULL, inventory_id BIGINT NOT NULL, qty NUMERIC NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(), UNIQUE (work_order_item_id, inventory_id));
  CREATE TABLE IF NOT EXISTS count_work_order_audit (
    id BIGSERIAL PRIMARY KEY, work_order_id BIGINT, work_order_item_id BIGINT, action TEXT, actor_username TEXT, after_data JSONB, created_at TIMESTAMPTZ DEFAULT NOW());
`;

let schemaReady = false;

// R1, R2, R3 each have a weekly target of 10 and one lot with 100 in stock.
// The user counted 4 / 6 / 7, so 6 / 4 / 3 must be dispensed.
async function seedOrder() {
  if (!schemaReady) {
    await sql.db.exec(SCHEMA);
    schemaReady = true;
  }
  await sql.db.exec(`
    TRUNCATE count_work_order_audit, count_work_order_allocations, count_work_order_items, count_work_orders, logs, inventory, master_data RESTART IDENTITY CASCADE;
    INSERT INTO master_data VALUES ('R1','น้ำยา 1','กล่อง',10,'เคมี'), ('R2','น้ำยา 2','กล่อง',10,'เคมี'), ('R3','น้ำยา 3','กล่อง',10,'เคมี');
    INSERT INTO inventory (item_id, lot_no, quantity) VALUES ('R1','L1',100), ('R2','L2',100), ('R3','L3',100);
  `);
  const saved = await saveCountWorkOrder(owner, "เคมี", [
    { itemId: "R1", countedQty: 4 }, { itemId: "R2", countedQty: 6 }, { itemId: "R3", countedQty: 7 },
  ], { mode: "legacy" });
  if (saved.id === null) throw new Error("seed: no order was created");
  return { ...saved, id: saved.id };
}

const alloc = (itemId: string, inventoryId: number, qty: number) => ({ itemId, inventoryId, qty });
const stock = async () => (await sql.db.query<{ item_id: string; quantity: string }>("SELECT item_id, quantity FROM inventory ORDER BY id")).rows
  .map((row) => `${row.item_id}=${Number(row.quantity)}`).join(",");
const status = async (id: number) => (await sql.db.query<{ status: string }>("SELECT status FROM count_work_orders WHERE id = $1", [id])).rows[0].status;
const logCount = async () => Number((await sql.db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM logs")).rows[0].n);

const failure = (error: unknown) => {
  expect(error).toBeInstanceOf(CountConfirmError);
  return error as CountConfirmError;
};
const reasons = (failed: Array<{ itemId: string; reason: string }>) => failed.map((item) => `${item.itemId}:${item.reason}`).sort().join(",");

describe("confirmCountWorkOrder (real Postgres)", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });

  it("confirms an order that needs several items refilled", async () => {
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R2", 2, 4), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(result.status).toBe("CONFIRMED");
    expect(result.dispensed.map((item) => item.itemId).sort()).toEqual(["R1", "R2", "R3"]);
    expect(await stock()).toBe("R1=94,R2=96,R3=97");
    expect(await status(id)).toBe("CONFIRMED");
    expect(await logCount()).toBe(3);
  });

  it("dispenses only the requested items and keeps the rest of the order open", async () => {
    const result = await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 4)], audit, { mode: "legacy" });
    expect(result.status).toBe("OPEN");
    expect(result.remaining.map((item) => item.itemId).sort()).toEqual(["R1", "R3"]);
    expect(await stock()).toBe("R1=100,R2=96,R3=100");
    expect(await status(id)).toBe("OPEN");

    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(await stock()).toBe("R1=94,R2=96,R3=97");
    expect(await status(id)).toBe("CONFIRMED");
  });

  it("does not dispense the same item twice when a partial confirm is replayed", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 4)], audit, { mode: "legacy" });
    const error = failure(await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 4)], audit, { mode: "legacy" }).catch((e) => e));
    expect(reasons(error.failed)).toBe("R2:NOT_PENDING");
    expect(await stock()).toBe("R1=100,R2=96,R3=100");
    expect(await logCount()).toBe(1);
  });

  it("dispenses complete items and reports a quantity that differs from what is required", async () => {
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R2", 2, 3)], audit, { mode: "legacy" });
    expect(result.dispensed.map((item) => item.itemId)).toEqual(["R1"]);
    expect(reasons(result.failed)).toBe("R2:QTY_MISMATCH");
    expect(result.remaining.map((item) => item.itemId).sort()).toEqual(["R2", "R3"]);
    expect(await stock()).toBe("R1=94,R2=100,R3=100");
    expect(await status(id)).toBe("OPEN");
  });

  it("throws with the reasons when nothing can be dispensed, without changing stock", async () => {
    const error = failure(await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 5)], audit, { mode: "legacy" }).catch((e) => e));
    expect(reasons(error.failed)).toBe("R1:QTY_MISMATCH");
    expect(error.remaining).toHaveLength(3);
    expect(await stock()).toBe("R1=100,R2=100,R3=100");
    expect(await status(id)).toBe("OPEN");
  });

  it("rejects an empty confirmation while items still need a refill", async () => {
    const error = failure(await confirmCountWorkOrder(owner, id, [], audit, { mode: "legacy" }).catch((e) => e));
    expect(error.failed).toHaveLength(0);
    expect(error.remaining).toHaveLength(3);
    expect(await stock()).toBe("R1=100,R2=100,R3=100");
  });

  it("reports items that are not part of the order", async () => {
    const error = failure(await confirmCountWorkOrder(owner, id, [alloc("R9", 1, 6)], audit, { mode: "legacy" }).catch((e) => e));
    expect(reasons(error.failed)).toBe("R9:NOT_PENDING");
    expect(await stock()).toBe("R1=100,R2=100,R3=100");
  });

  it("reports a lot that belongs to another reagent", async () => {
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 2, 6), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(reasons(result.failed)).toBe("R1:LOT_INVALID");
    expect(await stock()).toBe("R1=100,R2=100,R3=97");
  });

  it("dispenses the items that still have stock when another lot ran short", async () => {
    await sql.db.exec("UPDATE inventory SET quantity = 2 WHERE id = 3");
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(result.dispensed.map((item) => item.itemId)).toEqual(["R1"]);
    expect(result.failed).toEqual([expect.objectContaining({ itemId: "R3", reason: "INSUFFICIENT", requiredQty: 3, available: 2 })]);
    expect(await stock()).toBe("R1=94,R2=100,R3=2");
    expect(await status(id)).toBe("OPEN");
  });

  it("only lets the owner confirm", async () => {
    await expect(confirmCountWorkOrder({ ...owner, username: "someone-else" }, id, [alloc("R1", 1, 6)], audit, { mode: "legacy" })).rejects.toThrow("ไม่พบใบงาน");
    expect(await stock()).toBe("R1=100,R2=100,R3=100");
  });

  it("does not re-open a dispensed item when the order is recounted", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 4)], audit, { mode: "legacy" });
    const saved = await saveCountWorkOrder(owner, "เคมี", [{ itemId: "R1", countedQty: 4 }, { itemId: "R2", countedQty: 6 }, { itemId: "R3", countedQty: 7 }], { mode: "legacy" });
    expect(saved.id).toBe(id);
    expect(saved.alreadyDispensed).toEqual(["R2"]);
    const required = (await sql.db.query<{ required_qty: string }>("SELECT required_qty FROM count_work_order_items WHERE item_id = 'R2'")).rows[0].required_qty;
    expect(Number(required)).toBe(0);
    const error = failure(await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 4)], audit, { mode: "legacy" }).catch((e) => e));
    expect(reasons(error.failed)).toBe("R2:NOT_PENDING");
    expect(await stock()).toBe("R1=100,R2=96,R3=100");
  });

  it("does not keep the order open for a deactivated reagent", async () => {
    await sql.db.exec("UPDATE master_data SET is_active = FALSE WHERE item_id = 'R2'");
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(result.message).toBe("ยืนยันเบิกจากใบงานเรียบร้อยแล้ว");
    expect(await stock()).toBe("R1=94,R2=100,R3=97");
    expect(await status(id)).toBe("CONFIRMED");
  });

  it("closes an order whose only remaining item was deactivated, without touching stock", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(await status(id)).toBe("OPEN");
    await sql.db.exec("UPDATE master_data SET is_active = FALSE WHERE item_id = 'R2'");
    await confirmCountWorkOrder(owner, id, [], audit, { mode: "legacy" });
    expect(await status(id)).toBe("CONFIRMED");
    expect(await stock()).toBe("R1=94,R2=100,R3=97");
    expect(await logCount()).toBe(2);
  });

  it("never dispenses a deactivated reagent", async () => {
    await sql.db.exec("UPDATE master_data SET is_active = FALSE WHERE item_id = 'R2'");
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6), alloc("R2", 2, 4), alloc("R3", 3, 3)], audit, { mode: "legacy" });
    expect(reasons(result.failed)).toBe("R2:INACTIVE");
    expect(await stock()).toBe("R1=94,R2=100,R3=97");
    expect(await status(id)).toBe("CONFIRMED");
  });

  it("refuses to save a count for a deactivated reagent", async () => {
    await sql.db.exec("UPDATE master_data SET is_active = FALSE WHERE item_id = 'R2'");
    await expect(saveCountWorkOrder(owner, "เคมี", [{ itemId: "R2", countedQty: 1 }], { mode: "legacy" })).rejects.toThrow("REAGENT_INACTIVE");
  });
});

// ---- weekly rounds: a count work order must not carry refills from an earlier week -----------------------------
const other = { username: "u2", name: "Other", role: "User" };
const legacy = { mode: "legacy" as const };
const counts = (a: number, b: number, c: number) => [{ itemId: "R1", countedQty: a }, { itemId: "R2", countedQty: b }, { itemId: "R3", countedQty: c }];
// Push everything about an order (and its refill logs) 8 days back: always before this week's Monday.
const makeLastWeek = (orderId: number) => sql.db.exec(`
  UPDATE count_work_orders SET created_at = NOW() - INTERVAL '8 days', updated_at = NOW() - INTERVAL '8 days' WHERE id = ${orderId};
  UPDATE count_work_order_items SET updated_at = NOW() - INTERVAL '8 days' WHERE work_order_id = ${orderId};
  UPDATE count_work_order_allocations SET created_at = NOW() - INTERVAL '8 days'
    WHERE work_order_item_id IN (SELECT id FROM count_work_order_items WHERE work_order_id = ${orderId});
`);

describe("dispensing what there is when the stock is short (real Postgres)", () => {
  let id: number;
  // R1 needs 6: 2 usable boxes and 50 expired ones.
  beforeEach(async () => {
    id = (await seedOrder()).id;
    await sql.db.exec("UPDATE inventory SET quantity = 2 WHERE item_id = 'R1'; INSERT INTO inventory (item_id, lot_no, quantity, exp_date) VALUES ('R1','OLD',50,'2020-01-01')");
  });

  it("finishes the item with less, records the shortage and never dispenses it again this week", async () => {
    const result = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 2), alloc("R2", 2, 4), alloc("R3", 3, 3)], audit, legacy);
    expect(result.status).toBe("CONFIRMED");
    expect(result.dispensed.find((item) => item.itemId === "R1")!.qty).toBe(2);
    expect(await stock()).toBe("R1=0,R2=96,R3=97,R1=50");
    const after = (await sql.db.query<{ after_data: { shortItems: unknown } }>("SELECT after_data FROM count_work_order_audit WHERE action = 'CONFIRMED'")).rows[0].after_data;
    expect(after.shortItems).toEqual([{ itemId: "R1", requiredQty: 6, dispensedQty: 2 }]);
    expect((await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy)).alreadyDispensed.sort()).toEqual(["R1", "R2", "R3"]);
  });

  it("refuses less when the stock covers it, and more than needed always", async () => {
    const less = failure(await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 3)], audit, legacy).catch((e) => e));
    expect(reasons(less.failed)).toBe("R2:QTY_MISMATCH");
    const more = failure(await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 5)], audit, legacy).catch((e) => e));
    expect(reasons(more.failed)).toBe("R2:QTY_MISMATCH");
    expect(await logCount()).toBe(0);
  });

  it("refuses an expired lot, for a short amount and for the full one", async () => {
    for (const qty of [3, 6]) {
      const error = failure(await confirmCountWorkOrder(owner, id, [alloc("R1", 4, qty)], audit, legacy).catch((e) => e));
      expect(reasons(error.failed)).toBe("R1:LOT_EXPIRED");
    }
    expect(await stock()).toBe("R1=2,R2=100,R3=100,R1=50");
  });

  it("refuses more than the lot has", async () => {
    const error = failure(await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 3)], audit, legacy).catch((e) => e));
    expect(reasons(error.failed)).toBe("R1:INSUFFICIENT");
  });
});

describe("listCountWorkOrders dispensed counts (real Postgres)", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });
  const counted = async () => {
    const { itemCount, dispensedCount, neededCount, status: state } = (await listCountWorkOrders(owner, legacy))[0];
    return { itemCount, dispensedCount, neededCount, state };
  };

  it("counts an item taken from two lots once and leaves out items that needed nothing", async () => {
    await sql.db.exec("INSERT INTO inventory (item_id, lot_no, quantity) VALUES ('R1','L1B',100)");
    await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 10), legacy);
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 2), alloc("R1", 4, 4)], audit, legacy);
    expect(await counted()).toEqual({ itemCount: 3, dispensedCount: 1, neededCount: 2, state: "OPEN" });

    await cancelCountWorkOrder(owner, id, legacy);
    expect(await counted()).toEqual({ itemCount: 3, dispensedCount: 1, neededCount: 2, state: "CANCELLED" });
  });

  it("reports 0 dispensed for an order cancelled before any refill", async () => {
    await cancelCountWorkOrder(owner, id, legacy);
    expect(await counted()).toEqual({ itemCount: 3, dispensedCount: 0, neededCount: 3, state: "CANCELLED" });
  });
});

describe("count work orders restart every week", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });

  it("closes an open order last counted before this week and starts a new one, so last week's refill does not block this week", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy);
    await makeLastWeek(id);

    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);
    expect(saved.id).not.toBe(id);
    expect(saved.alreadyDispensed).toEqual([]);
    expect(saved.savedCount).toBe(3);
    expect(await status(id)).toBe("CANCELLED");
    expect(await status(saved.id!)).toBe("OPEN");
    const closeAudit = (await sql.db.query<{ actor_username: string; after_data: { reason?: string } }>(
      "SELECT actor_username, after_data FROM count_work_order_audit WHERE work_order_id = $1 AND action = 'AUTO_CLOSED_NEW_WEEK'", [id])).rows;
    expect(closeAudit).toHaveLength(1);
    expect(closeAudit[0].after_data.reason).toBeTruthy();

    const result = await confirmCountWorkOrder(owner, saved.id!, [alloc("R1", 1, 6)], audit, legacy);
    expect(result.dispensed.map((item) => item.itemId)).toEqual(["R1"]);
    expect(await stock()).toBe("R1=88,R2=100,R3=100");
  });

  it("keeps using the same order for a recount inside the same week", async () => {
    const again = await saveCountWorkOrder(owner, "เคมี", counts(3, 6, 7), legacy);
    expect(again.id).toBe(id);
    expect(await status(id)).toBe("OPEN");
  });

  it("only closes the order of the same owner and job type", async () => {
    await sql.db.exec(`INSERT INTO master_data VALUES ('R4','น้ำยา 4','กล่อง',10,'ภูมิคุ้มกัน'); INSERT INTO inventory (item_id, lot_no, quantity) VALUES ('R4','L4',100);`);
    await makeLastWeek(id);
    const otherJob = await saveCountWorkOrder(owner, "ภูมิคุ้มกัน", [{ itemId: "R4", countedQty: 4 }], legacy);
    expect(otherJob.id).not.toBe(id);
    expect(await status(id)).toBe("OPEN");
    const otherOwner = await saveCountWorkOrder(other, "เคมี", counts(4, 6, 7), legacy);
    expect(otherOwner.id).not.toBe(id);
    expect(await status(id)).toBe("OPEN");
  });
});

describe("the same reagent is not refilled twice in one week from different accounts", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });

  it("refuses the second refill and says when and from which order it was refilled", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy);
    const second = await saveCountWorkOrder(other, "เคมี", counts(4, 6, 7), legacy);
    expect(second.id).not.toBe(id);

    const error = failure(await confirmCountWorkOrder(other, second.id!, [alloc("R1", 1, 6)], audit, legacy).catch((e) => e));
    expect(reasons(error.failed)).toBe("R1:ALREADY_REFILLED");
    expect(error.failed[0].refilledOrderId).toBe(id);
    expect(Number.isNaN(Date.parse(String(error.failed[0].refilledAt)))).toBe(false);
    expect(await stock()).toBe("R1=94,R2=100,R3=100");
    expect(await logCount()).toBe(1);
  });

  it("still refills the other items of the second order and reports the refused one", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy);
    const second = await saveCountWorkOrder(other, "เคมี", counts(4, 6, 7), legacy);
    const result = await confirmCountWorkOrder(other, second.id!, [alloc("R1", 1, 6), alloc("R2", 2, 4)], audit, legacy);
    expect(result.dispensed.map((item) => item.itemId)).toEqual(["R2"]);
    expect(reasons(result.failed)).toBe("R1:ALREADY_REFILLED");
    expect(await stock()).toBe("R1=94,R2=96,R3=100");
  });

  it("does not count a refill made in an earlier week", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy);
    await makeLastWeek(id);
    const second = await saveCountWorkOrder(other, "เคมี", counts(4, 6, 7), legacy);
    const result = await confirmCountWorkOrder(other, second.id!, [alloc("R1", 1, 6)], audit, legacy);
    expect(result.dispensed.map((item) => item.itemId)).toEqual(["R1"]);
    expect(await stock()).toBe("R1=88,R2=100,R3=100");
  });

  it("dispenses once when both accounts confirm at the same moment", async () => {
    const second = await saveCountWorkOrder(other, "เคมี", counts(4, 6, 7), legacy);
    const outcomes = await Promise.all([
      confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy).catch((e) => e),
      confirmCountWorkOrder(other, second.id!, [alloc("R1", 1, 6)], audit, legacy).catch((e) => e),
    ]);
    expect(outcomes.filter((outcome) => outcome instanceof CountConfirmError)).toHaveLength(1);
    expect(await stock()).toBe("R1=94,R2=100,R3=100");
    expect(await logCount()).toBe(1);
  });

  it("tells the same account when an item was already refilled this week, with the time", async () => {
    await confirmCountWorkOrder(owner, id, [alloc("R2", 2, 4)], audit, legacy);
    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);
    expect(saved.alreadyDispensed).toEqual(["R2"]);
    expect(saved.alreadyDispensedDetails).toHaveLength(1);
    expect(saved.alreadyDispensedDetails[0]).toMatchObject({ itemId: "R2", workOrderId: id });
    expect(Number.isNaN(Date.parse(String(saved.alreadyDispensedDetails[0].refilledAt)))).toBe(false);
  });
});

describe("the user retries after a confirm whose response was lost", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });
  const all = [alloc("R1", 1, 6), alloc("R2", 2, 4), alloc("R3", 3, 3)];
  const openOrders = async () => Number((await sql.db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM count_work_orders WHERE status = 'OPEN'")).rows[0].n);

  it("dispenses once when the user retries after the whole order was confirmed", async () => {
    await confirmCountWorkOrder(owner, id, all, audit, legacy);
    expect(await status(id)).toBe("CONFIRMED");

    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);

    expect(saved.alreadyDispensed.sort()).toEqual(["R1", "R2", "R3"]);
    expect(await stock()).toBe("R1=94,R2=96,R3=97");
    expect(await logCount()).toBe(3);
  });

  it("leaves no empty open order behind after that retry", async () => {
    await confirmCountWorkOrder(owner, id, all, audit, legacy);
    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);
    expect(saved.id).toBeNull();

    expect(await openOrders()).toBe(0);
  });

  it("creates no order and returns no id when every item was already refilled this week", async () => {
    await confirmCountWorkOrder(owner, id, all, audit, legacy);
    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);

    expect(saved.id).toBeNull();
    expect(saved.savedCount).toBe(0);
    expect(saved.alreadyDispensed.sort()).toEqual(["R1", "R2", "R3"]);
    expect(saved.alreadyDispensedDetails.every((entry) => entry.workOrderId === id)).toBe(true);
  });

  it("still opens an order for an item that was not refilled yet and reports the others as refilled", async () => {
    await sql.db.exec(`INSERT INTO master_data VALUES ('R4','น้ำยา 4','กล่อง',10,'เคมี'); INSERT INTO inventory (item_id, lot_no, quantity) VALUES ('R4','L4',100);`);
    await confirmCountWorkOrder(owner, id, all, audit, legacy);
    const saved = await saveCountWorkOrder(owner, "เคมี", [...counts(4, 6, 7), { itemId: "R4", countedQty: 5 }], legacy);

    expect(saved.id).not.toBeNull();
    expect(saved.id).not.toBe(id);
    expect(saved.savedCount).toBe(1);
    expect(saved.alreadyDispensed.sort()).toEqual(["R1", "R2", "R3"]);
    expect(await openOrders()).toBe(1);
  });

  it("does not reopen an item refilled in an earlier week", async () => {
    await confirmCountWorkOrder(owner, id, all, audit, legacy);
    await makeLastWeek(id);
    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);

    expect(saved.id).not.toBeNull();
    expect(saved.savedCount).toBe(3);
    expect(saved.alreadyDispensed).toEqual([]);
  });
});

describe("an open order left over from an earlier week is read-only", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });

  it("refuses to dispense from it, with its own error code, and changes nothing", async () => {
    await makeLastWeek(id);
    const error = await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy).catch((e) => e);

    expect(error.code).toBe("COUNT_ORDER_EXPIRED");
    expect(await stock()).toBe("R1=100,R2=100,R3=100");
    expect(await logCount()).toBe(0);
    expect(await status(id)).toBe("OPEN");
  });

  it("does not block counting and dispensing the same reagent this week", async () => {
    await makeLastWeek(id);
    await confirmCountWorkOrder(owner, id, [alloc("R1", 1, 6)], audit, legacy).catch(() => undefined);
    const saved = await saveCountWorkOrder(owner, "เคมี", counts(4, 6, 7), legacy);
    const result = await confirmCountWorkOrder(owner, saved.id!, [alloc("R1", 1, 6)], audit, legacy);

    expect(result.dispensed.map((item) => item.itemId)).toEqual(["R1"]);
  });

  it("can still be cancelled", async () => {
    await makeLastWeek(id);
    await cancelCountWorkOrder(owner, id, legacy);
    expect(await status(id)).toBe("CANCELLED");
  });

  it("is marked expired in the list and the detail, and a current order is not", async () => {
    const flags = async () => ({
      detail: (await getCountWorkOrder(owner, id, legacy))!.expired,
      list: (await listCountWorkOrders(owner, legacy))[0].expired,
    });
    expect(await flags()).toEqual({ detail: false, list: false });
    await makeLastWeek(id);
    expect(await flags()).toEqual({ detail: true, list: true });
  });
});

describe("count days (real Postgres)", () => {
  let id: number;
  beforeEach(async () => { id = (await seedOrder()).id; });

  it("keeps the count time of an item that was not saved again", async () => {
    await sql.db.exec("UPDATE count_work_order_audit SET created_at = created_at - INTERVAL '2 hours'");
    const before = await getCountWorkOrder(owner, id, { mode: "legacy" });
    await saveCountWorkOrder(owner, "เคมี", [{ itemId: "R2", countedQty: 5 }], { mode: "legacy" });
    const after = await getCountWorkOrder(owner, id, { mode: "legacy" });
    const at = (order: typeof after, itemId: string) => new Date((order!.items as Array<{ itemId: string; countedAt: string }>).find((item) => item.itemId === itemId)!.countedAt).getTime();
    expect(at(after, "R1")).toBe(at(before, "R1"));
    expect(at(after, "R2")).toBeGreaterThan(at(before, "R2"));
  });

  it("takes the lot the user picked, not the one that expires first", async () => {
    await sql.db.exec("UPDATE inventory SET exp_date = '2099-01-01' WHERE id = 1; INSERT INTO inventory (id, item_id, lot_no, quantity, exp_date) VALUES (50, 'R1', 'B', 20, '2099-09-01')");
    await confirmCountWorkOrder(owner, id, [alloc("R1", 50, 6)], audit, { mode: "legacy" });
    const left = (await sql.db.query<{ id: number; quantity: string }>("SELECT id, quantity FROM inventory WHERE item_id = 'R1' ORDER BY id")).rows;
    expect(left.map((row) => [Number(row.id), Number(row.quantity)])).toEqual([[1, 100], [50, 14]]);
    expect((await sql.db.query<{ lot_no: string }>("SELECT lot_no FROM logs")).rows).toEqual([{ lot_no: "B" }]);
  });

  it("lists the items counted in the last 60 days", async () => {
    await sql.db.exec("UPDATE count_work_order_items SET created_at = NOW() - INTERVAL '59 days' WHERE item_id = 'R1'; UPDATE count_work_order_items SET created_at = NOW() - INTERVAL '61 days' WHERE item_id = 'R2'");
    expect(await listRecentlyCountedItems(owner, { mode: "legacy" })).toEqual(["R1", "R3"]);
  });
});
