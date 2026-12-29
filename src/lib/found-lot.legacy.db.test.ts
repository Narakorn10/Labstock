import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { PgliteSql } from "@/test/pglite-sql";

vi.mock("@/lib/db", async () => {
  const { createPgliteSql } = await import("@/test/pglite-sql");
  return { default: createPgliteSql() };
});

import dbSql from "@/lib/db";
import { applyProdSchema } from "@/test/department-fixtures";
import { saveFoundLot } from "./found-lot";

const sql = dbSql as unknown as PgliteSql;

beforeAll(async () => {
  await applyProdSchema(sql.db);
  await sql.db.exec("DELETE FROM inventory; INSERT INTO inventory (id, item_id, lot_no, exp_date, quantity, received_on) VALUES (901, 'LAB-000001', 'L1', '2099-01-01', 3, '2026-09-01')");
}, 60_000);
afterAll(async () => { await sql.db.close(); });

it("moves boxes to a found lot with departments off", async () => {
  const user = { username: "u1", name: "Tester", role: "User" };
  const result = await saveFoundLot(user, { itemId: "LAB-000001", lotNo: "N1", expDate: "2099-02-01", qty: 1, fromInventoryId: 901, expectedLots: [{ inventoryId: 901, qty: 3 }] }, { mode: "legacy" });
  expect(result.status).toBe("SAVED");
  expect(result.lots.map((lot) => [lot.lotNo, lot.qty])).toEqual([["L1", 2], ["N1", 1]]);
});
