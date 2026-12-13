import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

vi.mock("./db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});
vi.mock("@/lib/notifications", () => ({
  notifyUsers: vi.fn(async () => undefined),
  notifyUsersVendorScoped: vi.fn(async () => undefined),
}));

import dbSql from "./db";
import { PURCHASE_ORDER_TEST_SCHEMA } from "@/test/pglite-sql";
import { runDispenseBatch, runReceiveBatch } from "./stock-transactions";

const sql = dbSql as unknown as PgliteSql;
const user = { username: "u1", name: "Tester", role: "User" };
const audit = { userAgent: "test", ipAddress: "127.0.0.1" };
const scope = { mode: "legacy" as const };

const REFILL_ACTION = "เบิกเติมจากใบงานนับสต็อก";

let schemaReady = false;

// Row ids after seeding: 1,2 = lot L1 (two receive days), 3 = lot L2, 4 = lot L3 at quantity 0.
async function seed() {
  if (!schemaReady) {
    await sql.db.exec(PURCHASE_ORDER_TEST_SCHEMA);
    schemaReady = true;
  }
  await sql.db.exec(`
    TRUNCATE logs, inventory, master_data RESTART IDENTITY CASCADE;
    INSERT INTO master_data (item_id, name, unit, is_active, min_threshold) VALUES ('R1','น้ำยา 1','กล่อง',TRUE,0);
    INSERT INTO inventory (item_id, lot_no, exp_date, quantity, received_on) VALUES
      ('R1','L1','2027-01-01',5,'2026-09-01'),
      ('R1','L1','2027-01-01',5,'2026-09-05'),
      ('R1','L2','2026-12-01',10,'2026-09-02'),
      ('R1','L3','2026-12-02',0,'2026-09-03');
  `);
}

describe("runReceiveBatch newLots", () => {
  beforeEach(seed);

  it("reports a lot that no inventory row has ever carried, with the name from master_data", async () => {
    const result = await runReceiveBatch([{ itemId: "R1", lotNo: "L9", qty: 2 }], user, audit, scope);
    expect(result.newLots).toEqual([{ itemId: "R1", lotNo: "L9", name: "น้ำยา 1" }]);
  });

  it("does not report a lot that already has a row, on another receive day or at quantity 0", async () => {
    const result = await runReceiveBatch([
      { itemId: "R1", lotNo: "L1", qty: 1 },
      { itemId: "R1", lotNo: "L3", qty: 1 },
    ], user, audit, scope);
    expect(result.newLots).toEqual([]);
  });

  it("reports a new lot once when two lines of the same batch carry it", async () => {
    const result = await runReceiveBatch([
      { itemId: "R1", lotNo: "L9", qty: 1 },
      { itemId: "R1", lotNo: "L9", qty: 1 },
    ], user, audit, scope);
    expect(result.newLots).toEqual([{ itemId: "R1", lotNo: "L9", name: "น้ำยา 1" }]);
  });

  it("treats an item_id that differs only in case as the same item", async () => {
    const result = await runReceiveBatch([{ itemId: "r1", lotNo: "L1", qty: 1 }], user, audit, scope);
    expect(result.newLots).toEqual([]);
  });

  it("treats lot L1 and lot l1 as different lots", async () => {
    const result = await runReceiveBatch([{ itemId: "R1", lotNo: "l1", qty: 1 }], user, audit, scope);
    expect(result.newLots).toEqual([{ itemId: "R1", lotNo: "l1", name: "น้ำยา 1" }]);
  });
});

describe("runDispenseBatch firstUseLots", () => {
  beforeEach(seed);

  it("reports the first dispense of a lot, then not again", async () => {
    const first = await runDispenseBatch([{ inventoryId: 3, itemId: "R1", lotNo: "L2", qty: 1 }], user, audit, scope);
    expect(first.firstUseLots).toEqual([{ itemId: "R1", lotNo: "L2", name: "น้ำยา 1" }]);

    const second = await runDispenseBatch([{ inventoryId: 3, itemId: "R1", lotNo: "L2", qty: 1 }], user, audit, scope);
    expect(second.firstUseLots).toEqual([]);
  });

  it("does not report a lot that already has a counting-worksheet refill log", async () => {
    await sql.db.exec(`
      INSERT INTO logs (item_id, name, lot_no, action, quantity, username, user_agent, ip_address)
      VALUES ('R1','น้ำยา 1','L2','${REFILL_ACTION}',1,'seeder','seed','127.0.0.1')
    `);
    const result = await runDispenseBatch([{ inventoryId: 3, itemId: "R1", lotNo: "L2", qty: 1 }], user, audit, scope);
    expect(result.firstUseLots).toEqual([]);
  });

  it("reports the lot of the inventory row actually used, not the lot typed", async () => {
    const result = await runDispenseBatch([{ inventoryId: 3, itemId: "R1", lotNo: "L1", qty: 1 }], user, audit, scope);
    expect(result.firstUseLots).toEqual([{ itemId: "R1", lotNo: "L2", name: "น้ำยา 1" }]);
  });

  it("reports one lot once when two lines dispense it across two inventory rows", async () => {
    const result = await runDispenseBatch([
      { inventoryId: 1, itemId: "R1", lotNo: "L1", qty: 8 },
      { inventoryId: 2, itemId: "R1", lotNo: "L1", qty: 2 },
    ], user, audit, scope);
    expect(result.firstUseLots).toEqual([{ itemId: "R1", lotNo: "L1", name: "น้ำยา 1" }]);
  });

  it("does not report a lot whose only logs are other actions", async () => {
    await sql.db.exec(`
      INSERT INTO logs (item_id, name, lot_no, action, quantity, username, user_agent, ip_address)
      VALUES ('R1','น้ำยา 1','L2','รับเข้าสต๊อกหลัก',1,'seeder','seed','127.0.0.1')
    `);
    const result = await runDispenseBatch([{ inventoryId: 3, itemId: "R1", lotNo: "L2", qty: 1 }], user, audit, scope);
    expect(result.firstUseLots).toEqual([{ itemId: "R1", lotNo: "L2", name: "น้ำยา 1" }]);
  });
});
