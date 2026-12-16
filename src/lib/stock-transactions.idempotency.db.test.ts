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
import { notifyUsers } from "@/lib/notifications";
import { PURCHASE_ORDER_TEST_SCHEMA } from "@/test/pglite-sql";
import { runDispenseBatch, runReceiveBatch } from "./stock-transactions";

const sql = dbSql as unknown as PgliteSql;
const user = { username: "u1", name: "Tester", role: "User" };
const audit = { userAgent: "test", ipAddress: "127.0.0.1" };
const legacy = { mode: "legacy" } as const;
const notify = vi.mocked(notifyUsers);

let schemaReady = false;

// R1 lot L1: round A has 2, round B has 3 (5 in total).
async function seed() {
  if (!schemaReady) {
    await sql.db.exec(PURCHASE_ORDER_TEST_SCHEMA);
    schemaReady = true;
  }
  await sql.db.exec(`
    TRUNCATE logs, inventory, master_data, stock_request_keys RESTART IDENTITY CASCADE;
    INSERT INTO master_data (item_id, name, unit, is_active, min_threshold) VALUES ('R1','น้ำยา 1','กล่อง',TRUE,0);
    INSERT INTO inventory (item_id, lot_no, exp_date, quantity, received_on) VALUES
      ('R1','L1','2027-01-01',2,'2026-09-01'),
      ('R1','L1','2027-01-01',3,'2026-09-05');
  `);
  notify.mockClear();
}

const total = async () => Number((await sql.db.query<{ n: string }>("SELECT COALESCE(SUM(quantity),0) AS n FROM inventory")).rows[0].n);
const logCount = async () => Number((await sql.db.query<{ n: string }>("SELECT COUNT(*) AS n FROM logs")).rows[0].n);
const keyCount = async () => Number((await sql.db.query<{ n: string }>("SELECT COUNT(*) AS n FROM stock_request_keys")).rows[0].n);
const dispense = (qty: number, requestKey?: string | null) =>
  runDispenseBatch([{ itemId: "R1", lotNo: "L1", qty }], user, audit, legacy, { requestKey });
const receive = (qty: number, requestKey?: string | null) =>
  runReceiveBatch([{ itemId: "R1", lotNo: "L1", qty }], user, audit, legacy, { requestKey });

describe("dispense request key", () => {
  beforeEach(seed);

  it("changes stock once when the same key is sent twice, and answers the second time with the saved result", async () => {
    const first = await dispense(2, "key-1");
    const second = await dispense(2, "key-1");

    expect(await total()).toBe(3);
    expect(await logCount()).toBe(1);
    expect(await keyCount()).toBe(1);
    expect(first).not.toHaveProperty("duplicate");
    expect(second).toMatchObject({ success: true, message: first.message, duplicate: true });
  });

  it("answers a retry with the saved result even when the stock is now empty (not a stock error)", async () => {
    await dispense(5, "key-all");
    expect(await total()).toBe(0);

    await expect(dispense(5, "key-all")).resolves.toMatchObject({ success: true, duplicate: true });
    expect(await total()).toBe(0);
  });

  it("does not notify again for a replayed request", async () => {
    await dispense(1, "key-n");
    const callsAfterFirst = notify.mock.calls.length;
    await dispense(1, "key-n");
    expect(notify.mock.calls.length).toBe(callsAfterFirst);
  });

  it("keeps the first-use lot notice in the saved result", async () => {
    const first = await dispense(1, "key-lot");
    const second = await dispense(1, "key-lot");
    expect(first.firstUseLots.length).toBeGreaterThan(0);
    expect(second.firstUseLots).toEqual(first.firstUseLots);
  });

  it("refuses the same key with a different cart (422 code) and changes nothing", async () => {
    await dispense(1, "key-x");
    await expect(dispense(2, "key-x")).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect(await total()).toBe(4);
  });

  it("leaves no key behind when the dispense fails, so the same key can be retried", async () => {
    await expect(dispense(9, "key-fail")).rejects.toThrow(/REAGENT_STOCK_INSUFFICIENT/);
    expect(await keyCount()).toBe(0);
    expect(await total()).toBe(5);

    await sql.db.exec("UPDATE inventory SET quantity = quantity + 10 WHERE id = 1");
    await expect(dispense(9, "key-fail")).resolves.toMatchObject({ success: true });
    expect(await total()).toBe(6);
  });

  it("changes stock once when two requests with the same key arrive at the same time", async () => {
    const [a, b] = await Promise.all([dispense(2, "key-race"), dispense(2, "key-race")]);

    expect(await total()).toBe(3);
    expect(await logCount()).toBe(1);
    expect(await keyCount()).toBe(1);
    expect([a, b].filter((r) => "duplicate" in r && r.duplicate).length).toBe(1);
  });

  it("behaves as before without a key (two requests change stock twice)", async () => {
    await dispense(1);
    await dispense(1, null);
    expect(await total()).toBe(3);
    expect(await keyCount()).toBe(0);
  });

  it("works as before when the keys table does not exist yet (migration v38 not applied)", async () => {
    await sql.db.exec("DROP TABLE stock_request_keys");
    try {
      await expect(dispense(1, "key-nt")).resolves.toMatchObject({ success: true });
      await expect(dispense(1, "key-nt")).resolves.toMatchObject({ success: true });
      expect(await total()).toBe(3);
    } finally {
      await sql.db.exec(`
        CREATE TABLE stock_request_keys (
          id BIGSERIAL PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('dispense', 'receive')), department_id INTEGER NOT NULL DEFAULT 0,
          request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, username TEXT, response JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX stock_request_keys_unique_idx ON stock_request_keys (kind, department_id, request_key);
      `);
    }
  });

  it("deletes keys older than the retention time after a successful request", async () => {
    await dispense(1, "key-old");
    await sql.db.exec("UPDATE stock_request_keys SET created_at = now() - interval '8 days'");
    await dispense(1, "key-new");
    const keys = (await sql.db.query<{ request_key: string }>("SELECT request_key FROM stock_request_keys")).rows.map((r) => r.request_key);
    expect(keys).toEqual(["key-new"]);
  });
});

describe("receive request key", () => {
  beforeEach(seed);

  it("adds stock once when the same key is sent twice", async () => {
    const first = await receive(4, "rkey-1");
    const second = await receive(4, "rkey-1");

    expect(await total()).toBe(9);
    expect(second).toMatchObject({ success: true, message: first.message, duplicate: true });
  });

  it("uses a separate key space from dispense", async () => {
    await dispense(1, "same-key");
    await expect(receive(1, "same-key")).resolves.not.toHaveProperty("duplicate");
    expect(await total()).toBe(5);
  });

  it("adds stock once when two requests with the same key arrive at the same time", async () => {
    await Promise.all([receive(4, "rkey-race"), receive(4, "rkey-race")]);
    expect(await total()).toBe(9);
  });
});
