import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

// Saving a central count on the production schema + department migrations + v39 (PGlite).

vi.mock("./db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});

import dbSql from "./db";
import type { DepartmentScope } from "./scoped-db";
import { applyMigrationFile, DEPT_A, DEPT_B, seedTwoDepartments } from "@/test/department-fixtures";
import { saveCentralCounts, type CentralEntry } from "./central-count-store";

const sql = dbSql as unknown as PgliteSql;
const ONE_B: DepartmentScope = { mode: "one", departmentId: DEPT_B };
const user = { username: "u", name: "Counter", role: "User" } as Parameters<typeof saveCentralCounts>[0];

beforeAll(async () => {
  await seedTwoDepartments(sql);
  await applyMigrationFile(sql.db, "upgrade_v39_central_counts.sql");
}, 60_000);
afterAll(async () => { await sql.db.close(); });

// MB-000001 belongs to department B with one lot of 5.
let lotId = 0;
beforeEach(async () => {
  await sql.db.exec(`TRUNCATE central_counts, logs, inventory RESTART IDENTITY CASCADE;
    INSERT INTO inventory (item_id, lot_no, exp_date, quantity, received_on, department_id) VALUES ('MB-000001', 'LB1', '2027-01-01', 5, '2026-09-01', ${DEPT_B});`);
  lotId = 1;
});

const rows = async <T>(query: string) => (await sql.db.query<T>(query)).rows;
const stock = async () => (await rows<{ lot_no: string; quantity: string; department_id: number }>("SELECT lot_no, quantity, department_id FROM inventory ORDER BY id"))
  .map((row) => `${row.lot_no}=${Number(row.quantity)}@${row.department_id}`);
const entry = (patch: Partial<CentralEntry> = {}): CentralEntry => ({
  itemId: "MB-000001", countedQty: 8, reason: null, changes: [{ inventoryId: lotId, delta: 1 }],
  newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: 2 }], expectedLots: [{ inventoryId: lotId, qty: 5 }], ...patch,
});
const save = async (one: CentralEntry) => (await saveCentralCounts(user, [one], ONE_B))[0];

describe("saveCentralCounts with a surplus", () => {
  it("adds to the existing lot, creates the new one in the department and logs both", async () => {
    expect((await save(entry())).status).toBe("ADJUSTED");
    expect(await stock()).toEqual([`LB1=6@${DEPT_B}`, `N1=2@${DEPT_B}`]);
    const logs = await rows<{ lot_no: string; action: string; quantity: string }>("SELECT lot_no, action, quantity FROM logs ORDER BY lot_no");
    expect(logs.map((log) => log.lot_no)).toEqual(["LB1", "N1"]);
    expect(logs[1].action).toContain("พบเกิน (Lot ใหม่)");
    expect(logs[1].action).not.toContain("รับเข้า");
    const [count] = await rows<{ lot_changes: unknown[] }>("SELECT lot_changes FROM central_counts");
    expect(count.lot_changes).toHaveLength(2);
  });
  it("writes nothing the second time the same count arrives", async () => {
    await save(entry());
    expect((await save(entry())).status).toBe("CHANGED");
    expect(await stock()).toEqual([`LB1=6@${DEPT_B}`, `N1=2@${DEPT_B}`]);
  });
  it("adds no lot when stock moves between the first read and the write", async () => {
    const real = sql.transaction.bind(sql);
    const spy = vi.spyOn(sql, "transaction").mockImplementationOnce((async (queries: Parameters<typeof real>[0]) => {
      await sql.db.exec("UPDATE inventory SET quantity = 4");
      return real(queries);
    }) as typeof sql.transaction);
    expect((await save(entry())).status).toBe("CHANGED");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await stock()).toEqual([`LB1=4@${DEPT_B}`]);
    expect(await rows("SELECT 1 FROM logs")).toHaveLength(0);
    expect(await rows("SELECT 1 FROM central_counts")).toHaveLength(0);
    spy.mockRestore();
  });
  it("refuses a new lot that already exists today, in any department, and touches nothing", async () => {
    await sql.db.exec(`INSERT INTO inventory (item_id, lot_no, exp_date, quantity, received_on, department_id) VALUES ('MB-000001', 'n1', '2027-01-01', 9, CURRENT_DATE, ${DEPT_A})`);
    const result = await save(entry());
    expect(result.status).toBe("INVALID");
    expect(result.message).toContain("มีอยู่แล้ว");
    expect(await stock()).toEqual([`LB1=5@${DEPT_B}`, `n1=9@${DEPT_A}`]);
    expect(await rows("SELECT 1 FROM central_counts")).toHaveLength(0);
  });
  it("does not trust the client's numbers", async () => {
    for (const patch of [
      { newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: 3 }] },
      { newLots: [{ lotNo: "", expDate: "2027-12-31", qty: 2 }] },
      { newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: "2" as unknown as number }] },
      { newLots: "x" as unknown as [] },
    ]) expect((await save(entry(patch))).status).toBe("INVALID");
    expect(await stock()).toEqual([`LB1=5@${DEPT_B}`]);
  });
});
