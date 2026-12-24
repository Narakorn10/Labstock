import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

// Central store count on the production schema (departments off) + v39.

const mocks = vi.hoisted(() => ({ getAuthenticatedUser: vi.fn(), roleHasMenu: vi.fn() }));

vi.mock("@/lib/db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});
vi.mock("@/lib/auth-utils", () => ({ getAuthenticatedUser: mocks.getAuthenticatedUser, roleHasMenu: mocks.roleHasMenu }));

import dbSql from "@/lib/db";
import { applyMigrationFile, applyProdSchema } from "@/test/department-fixtures";
import { GET, POST } from "./route";

const sql = dbSql as unknown as PgliteSql;
const staff = { username: "staff1", name: "Staff One", role: "User" };
const url = "http://localhost/api/central-counts";

beforeAll(async () => { await applyProdSchema(sql.db); }, 60_000);
afterAll(async () => { await sql.db.close(); });

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.getAuthenticatedUser.mockResolvedValue(staff);
  mocks.roleHasMenu.mockResolvedValue(true);
  await applyMigrationFile(sql.db, "upgrade_v39_central_counts.sql");
  await sql.db.exec(`
    DELETE FROM central_counts;
    DELETE FROM logs;
    DELETE FROM inventory;
    INSERT INTO inventory (id, item_id, lot_no, exp_date, quantity, received_on) VALUES
      (101, 'LAB-000001', 'L1', '2099-01-01', 3, '2026-09-01'),
      (102, 'LAB-000001', 'L2', '2099-06-01', 7, '2026-11-01'),
      (201, 'LAB-000002', 'M1', '2099-01-01', 5, '2026-09-01');
  `);
});

const expectedOne = [{ inventoryId: 101, qty: 3 }, { inventoryId: 102, qty: 7 }];
const shortage = { itemId: "LAB-000001", countedQty: 8, reason: "UNRECORDED_USE", changes: [{ inventoryId: 101, delta: -2 }], expectedLots: expectedOne };
const matched = { itemId: "LAB-000002", countedQty: 5, reason: null, changes: [], expectedLots: [{ inventoryId: 201, qty: 5 }] };

const post = async (entries: unknown[]) => {
  const response = await POST(new Request(url, { method: "POST", body: JSON.stringify({ entries }) }));
  return { status: response.status, body: await response.json() };
};
const rows = async <T>(query: string) => (await sql.db.query<T>(query)).rows;
const quantities = async () => (await rows<{ quantity: string }>("SELECT quantity FROM inventory ORDER BY id")).map((row) => Number(row.quantity));
const count = async (table: string) => (await rows(`SELECT 1 FROM ${table}`)).length;

describe("POST /api/central-counts", () => {
  it("records a matching count without touching stock or logs", async () => {
    const { body } = await post([matched]);
    expect(body).toEqual([{ itemId: "LAB-000002", status: "MATCHED" }]);
    expect(await quantities()).toEqual([3, 7, 5]);
    expect(await count("logs")).toBe(0);
    expect(await rows("SELECT counted_by FROM central_counts")).toEqual([{ counted_by: "Staff One (User)" }]);
  });

  it("adjusts stock and logs the new lot quantity with the Thai reason", async () => {
    const { body } = await post([shortage]);
    expect(body).toEqual([{ itemId: "LAB-000001", status: "ADJUSTED" }]);
    expect(await quantities()).toEqual([1, 7, 5]);
    const logs = await rows<{ lot_no: string; action: string; quantity: string }>("SELECT lot_no, action, quantity FROM logs");
    expect(logs).toHaveLength(1);
    expect(logs[0].lot_no).toBe("L1");
    expect(Number(logs[0].quantity)).toBe(1);
    expect(logs[0].action).toContain("ยอด 3 → 1");
    expect(logs[0].action).toContain("นับคลังกลาง: หยิบไปไม่ได้บันทึก");
  });

  it("adds a surplus to the chosen lot", async () => {
    const { body } = await post([{ ...shortage, countedQty: 12, reason: null, changes: [{ inventoryId: 102, delta: 2 }] }]);
    expect(body[0].status).toBe("ADJUSTED");
    expect(await quantities()).toEqual([3, 9, 5]);
  });

  it("writes nothing when the stock changed since the page was opened, and still saves the others", async () => {
    await sql.db.exec("UPDATE inventory SET quantity = 0 WHERE id = 101");
    const { body } = await post([shortage, matched]);
    expect(body[0].status).toBe("CHANGED");
    expect(body[0].lots).toEqual([{ inventoryId: 102, lotNo: "L2", expDate: "2099-06-01", receivedOn: "2026-11-01", qty: 7 }]);
    expect(body[1].status).toBe("MATCHED");
    expect(await quantities()).toEqual([0, 7, 5]);
    expect(await count("logs")).toBe(0);
    expect(await count("central_counts")).toBe(1);
  });

  it("writes nothing when stock changes between the check and the write", async () => {
    const real = sql.transaction;
    sql.transaction = (async (queries: Parameters<typeof real>[0]) => {
      await sql.db.exec("UPDATE inventory SET quantity = 2 WHERE id = 101");
      return real(queries);
    }) as typeof real;
    try {
      const { body } = await post([shortage]);
      expect(body[0].status).toBe("CHANGED");
    } finally {
      sql.transaction = real;
    }
    expect(await quantities()).toEqual([2, 7, 5]);
    expect(await count("logs")).toBe(0);
    expect(await count("central_counts")).toBe(0);
  });

  it("matches lots stored with trailing decimals", async () => {
    await sql.db.exec("UPDATE inventory SET quantity = 3.00 WHERE id = 101; UPDATE inventory SET quantity = 7.50 WHERE id = 102");
    const { body } = await post([{ ...shortage, countedQty: 8, changes: [{ inventoryId: 101, delta: -2.5 }], expectedLots: [{ inventoryId: 101, qty: 3 }, { inventoryId: 102, qty: 7.5 }] }]);
    expect(body[0].status).toBe("ADJUSTED");
  });

  it("does not keep a shortage reason on a surplus", async () => {
    await post([{ ...shortage, countedQty: 12, changes: [{ inventoryId: 102, delta: 2 }] }]);
    expect(await rows("SELECT reason FROM central_counts")).toEqual([{ reason: null }]);
  });

  it("reports a database failure as an error, not as a wrong number", async () => {
    const real = sql.transaction;
    sql.transaction = (async () => { throw new Error("connection lost"); }) as unknown as typeof real;
    try {
      const { body } = await post([shortage]);
      expect(body[0].status).toBe("ERROR");
    } finally {
      sql.transaction = real;
    }
  });

  it("records a match on a quantity with decimals", async () => {
    await sql.db.exec("UPDATE inventory SET quantity = 5.5 WHERE id = 201");
    const { body } = await post([{ ...matched, countedQty: 5.5, expectedLots: [{ inventoryId: 201, qty: 5.5 }] }]);
    expect(body[0].status).toBe("MATCHED");
  });

  it("changes stock once when the same request is sent twice", async () => {
    await post([shortage]);
    const { body } = await post([shortage]);
    expect(body[0].status).toBe("CHANGED");
    expect(await quantities()).toEqual([1, 7, 5]);
    expect(await count("logs")).toBe(1);
  });

  it("refuses a shortage without a reason and an unknown item", async () => {
    const { body } = await post([{ ...shortage, reason: null }, { ...matched, itemId: "NOPE" }]);
    expect(body.map((entry: { status: string }) => entry.status)).toEqual(["INVALID", "INVALID"]);
    expect(await quantities()).toEqual([3, 7, 5]);
  });

  it("refuses a vendor and a role without the menu", async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ ...staff, role: "Vendor" });
    expect((await post([shortage])).status).toBe(403);
    mocks.getAuthenticatedUser.mockResolvedValue(staff);
    mocks.roleHasMenu.mockResolvedValue(false);
    expect((await post([shortage])).status).toBe(403);
    expect(mocks.roleHasMenu).toHaveBeenCalledWith("User", "count_central");
    expect(await quantities()).toEqual([3, 7, 5]);
  });
});

describe("GET /api/central-counts", () => {
  const get = async () => (await GET(new Request(url))).json();

  it("returns lots in stock and the last counted time", async () => {
    await post([matched]);
    const state = await get();
    expect(state.ready).toBe(true);
    expect(state.lots["LAB-000001"].map((lot: { qty: number }) => lot.qty)).toEqual([3, 7]);
    expect(Object.keys(state.lastCounted)).toEqual(["LAB-000002"]);
  });

  it("says it is not enabled before the migration", async () => {
    await sql.db.exec("DROP TABLE central_counts");
    expect((await get()).ready).toBe(false);
    expect((await post([matched])).status).toBe(503);
  });
});
