import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

// A lot found on the shelf while dispensing, on the production schema with departments on.

const mocks = vi.hoisted(() => ({ getAuthenticatedUser: vi.fn(), roleHasMenu: vi.fn() }));

vi.mock("@/lib/db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});
vi.mock("@/lib/auth-utils", () => ({ getAuthenticatedUser: mocks.getAuthenticatedUser, roleHasMenu: mocks.roleHasMenu }));

import dbSql from "@/lib/db";
import { applyMigrationFile, DEPT_B, seedTwoDepartments } from "@/test/department-fixtures";
import { POST } from "./route";

const sql = dbSql as unknown as PgliteSql;
const ITEM = "MB-000001";
const found = { itemId: ITEM, lotNo: "NEW1", expDate: "2099-03-01", qty: 2, fromInventoryId: null as number | null, expectedLots: [{ inventoryId: 201, qty: 5 }] };

beforeAll(async () => {
  await seedTwoDepartments(sql);
  await applyMigrationFile(sql.db, "upgrade_v39_central_counts.sql");
}, 60_000);
afterAll(async () => { await sql.db.close(); });

beforeEach(async () => {
  mocks.getAuthenticatedUser.mockResolvedValue({ username: "solo2", name: "Solo Two", role: "Technician", scope: DEPT_B });
  mocks.roleHasMenu.mockResolvedValue(true);
  await sql.db.exec(`
    DELETE FROM logs;
    DELETE FROM inventory;
    INSERT INTO inventory (id, item_id, lot_no, exp_date, quantity, received_on, department_id) VALUES
      (9101, 'A-000002', 'A1', '2099-01-01', 3, '2026-09-01', 1),
      (9201, '${ITEM}', 'B1', '2099-01-01', 5, '2026-09-01', ${DEPT_B}),
      (9202, '${ITEM}', 'USED', '2099-02-01', 0, '2026-08-01', ${DEPT_B});
    UPDATE inventory SET id = id - 9000;
  `);
});

const post = async (input: unknown) => {
  const response = await POST(new Request("http://localhost/api/central-counts/found-lot", { method: "POST", body: JSON.stringify(input) }));
  return { status: response.status, body: await response.json() };
};
const stock = async () => (await sql.db.query<{ lot_no: string; quantity: string; department_id: number }>("SELECT lot_no, quantity, department_id FROM inventory ORDER BY lot_no")).rows
  .map((row) => `${row.department_id}:${row.lot_no}=${Number(row.quantity)}`).join(",");
const logs = async () => (await sql.db.query<{ lot_no: string; action: string; username: string; department_id: number }>("SELECT lot_no, action, username, department_id FROM logs ORDER BY lot_no")).rows;
const UNTOUCHED = "1:A1=3,2:B1=5,2:USED=0";

describe("POST /api/central-counts/found-lot", () => {
  it("adds a lot the system never had, logs who did it and leaves the count history alone", async () => {
    const { body } = await post(found);
    expect(body.status).toBe("SAVED");
    expect(body.lots.find((lot: { inventoryId: number }) => lot.inventoryId === body.inventoryId)).toMatchObject({ lotNo: "NEW1", expDate: "2099-03-01", qty: 2 });
    expect(await stock()).toBe("1:A1=3,2:B1=5,2:NEW1=2,2:USED=0");
    const written = await logs();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ lot_no: "NEW1", username: "Solo Two (Technician)", department_id: DEPT_B });
    expect(written[0].action).toContain("ยอด 0 → 2");
    expect((await sql.db.query("SELECT 1 FROM central_counts")).rows).toHaveLength(0);
  });

  it("moves boxes booked under another lot: the total stays the same and both lots are logged", async () => {
    expect((await post({ ...found, fromInventoryId: 201 })).body.status).toBe("SAVED");
    expect(await stock()).toBe("1:A1=3,2:B1=3,2:NEW1=2,2:USED=0");
    const written = await logs();
    expect(written.map((row) => row.lot_no)).toEqual(["B1", "NEW1"]);
    expect(written[0].action).toContain("ยอด 5 → 3");
  });

  it("uses the row of a lot the system had already taken down to 0", async () => {
    const { body } = await post({ ...found, lotNo: "used", fromInventoryId: 201 });
    expect(body).toMatchObject({ status: "SAVED", inventoryId: 202 });
    expect(await stock()).toBe("1:A1=3,2:B1=3,2:USED=2");
  });

  it("writes nothing when the stock is no longer what the user saw, also when the request is sent twice", async () => {
    expect((await post({ ...found, expectedLots: [{ inventoryId: 201, qty: 4 }] })).body).toMatchObject({ status: "CHANGED", lots: [{ inventoryId: 201, qty: 5 }] });
    expect(await stock()).toBe(UNTOUCHED);
    await post(found);
    expect((await post(found)).body.status).toBe("CHANGED");
    expect(await stock()).toBe("1:A1=3,2:B1=5,2:NEW1=2,2:USED=0");
  });

  it.each([
    ["a lot that is already listed", { lotNo: " b1 " }],
    ["more boxes than the other lot has", { fromInventoryId: 201, qty: 6 }],
    ["an unknown source lot", { fromInventoryId: 999 }],
    ["a source lot of another department", { fromInventoryId: 101 }],
    ["an expired lot", { expDate: "2020-01-01" }],
    ["a Buddhist-era year", { expDate: "2570-01-01" }],
    ["no lot number", { lotNo: " " }],
    ["a quantity of 0", { qty: 0 }],
    ["a reagent of another department", { itemId: "A-000002", expectedLots: [{ inventoryId: 101, qty: 3 }] }],
  ])("refuses %s", async (_name, change) => {
    const { body } = await post({ ...found, ...change });
    expect(body.status).toBe("INVALID");
    expect(body.message).toBeTruthy();
    expect(await stock()).toBe(UNTOUCHED);
    expect(await logs()).toHaveLength(0);
  });

  it("explains a lot number that another department received today", async () => {
    await sql.db.exec(`INSERT INTO inventory (id, item_id, lot_no, exp_date, quantity, received_on, department_id) VALUES (103, '${ITEM}', 'NEW1', '2099-03-01', 1, CURRENT_DATE, 1)`);
    const { status, body } = await post(found);
    expect([status, body.status]).toEqual([200, "INVALID"]);
    expect(body.message).toContain("รับเข้าวันนี้แล้ว");
    expect(await logs()).toHaveLength(0);
  });

  it("needs the central count menu, and is closed to vendors", async () => {
    mocks.roleHasMenu.mockResolvedValue(false);
    expect((await post(found)).status).toBe(403);
    expect(mocks.roleHasMenu).toHaveBeenCalledWith("Technician", "count_central");
    mocks.roleHasMenu.mockResolvedValue(true);
    mocks.getAuthenticatedUser.mockResolvedValue({ username: "v", name: "V", role: "Vendor" });
    expect((await post(found)).status).toBe(403);
    mocks.getAuthenticatedUser.mockResolvedValue(null);
    expect((await post(found)).status).toBe(401);
    expect(await stock()).toBe(UNTOUCHED);
  });
});
