import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

// Department (multi-lab) behaviour on the production schema + v30-v34 + v39 (PGlite).

const mocks = vi.hoisted(() => ({ getAuthenticatedUser: vi.fn() }));

vi.mock("@/lib/db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});
vi.mock("@/lib/auth-utils", () => ({ getAuthenticatedUser: mocks.getAuthenticatedUser, roleHasMenu: async () => true }));

import dbSql from "@/lib/db";
import { applyMigrationFile, DEPT_B, seedTwoDepartments } from "@/test/department-fixtures";
import { GET, POST } from "./route";

const sql = dbSql as unknown as PgliteSql;
const url = "http://localhost/api/central-counts";

beforeAll(async () => {
  await seedTwoDepartments(sql);
  await applyMigrationFile(sql.db, "upgrade_v39_central_counts.sql");
  await sql.db.exec(`
    DELETE FROM inventory;
    INSERT INTO inventory (id, item_id, lot_no, exp_date, quantity, received_on, department_id) VALUES
      (101, 'A-000002', 'A1', '2099-01-01', 3, '2026-09-01', 1),
      (201, 'MB-000001', 'B1', '2099-01-01', 5, '2026-09-01', ${DEPT_B});
  `);
  mocks.getAuthenticatedUser.mockResolvedValue({ username: "solo2", name: "Solo Two", role: "Technician", scope: DEPT_B });
}, 60_000);

afterAll(async () => { await sql.db.close(); });

const entry = (itemId: string, inventoryId: number, qty: number) =>
  ({ itemId, countedQty: qty - 1, reason: "COUNT_ERROR", changes: [{ inventoryId, delta: -1 }], expectedLots: [{ inventoryId, qty }] });

describe("central count with a department scope", () => {
  it("shows and changes only the user's department", async () => {
    const state = await (await GET(new Request(url))).json();
    expect(Object.keys(state.lots)).toEqual(["MB-000001"]);

    const response = await POST(new Request(url, { method: "POST", body: JSON.stringify({ entries: [entry("A-000002", 101, 3), entry("MB-000001", 201, 5)] }) }));
    expect((await response.json()).map((result: { status: string }) => result.status)).toEqual(["INVALID", "ADJUSTED"]);
    const stock = (await sql.db.query<{ quantity: string }>("SELECT quantity FROM inventory ORDER BY id")).rows.map((row) => Number(row.quantity));
    expect(stock).toEqual([3, 4]);
    expect((await sql.db.query("SELECT department_id FROM central_counts")).rows).toEqual([{ department_id: DEPT_B }]);
    expect((await sql.db.query("SELECT department_id FROM logs WHERE lot_no = 'B1'")).rows).toEqual([{ department_id: DEPT_B }]);
  });
});
