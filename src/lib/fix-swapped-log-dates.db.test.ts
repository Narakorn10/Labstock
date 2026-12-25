import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { applyMigrationFile, applyProdSchema } from "@/test/department-fixtures";

const MIGRATION = "upgrade_v40_fix_swapped_log_dates.sql";
const ROLLBACK = "upgrade_v40_fix_swapped_log_dates_rollback.sql";

describe("upgrade_v40_fix_swapped_log_dates", () => {
  let db: PGlite;

  // 490 rows over 6-29 May 2026 in id order, stored the way the import stored them (day and month swapped), then one
  // correct row. make_interval lets month 13-29 roll into 2027/2028 like the import did.
  beforeEach(async () => {
    db = new PGlite();
    await applyProdSchema(db);
    await db.exec(`
      DELETE FROM logs;
      INSERT INTO logs (id, "timestamp", item_id, action, quantity)
      SELECT n, ((DATE '2026-01-05' + make_interval(months => 5 + (n - 1) * 24 / 490)) + TIME '07:56' + make_interval(mins => n - 1)) AT TIME ZONE 'Asia/Bangkok',
        'LAB-000001', 'x', n
      FROM generate_series(1, 490) n;
      INSERT INTO logs (id, "timestamp", item_id, action, quantity) VALUES (491, '2026-06-01 21:38+07', 'LAB-000001', 'x', 491);
    `);
  }, 60_000);
  afterEach(async () => { await db.close(); });

  const all = async () => (await db.query<{ id: number; th: string; rest: string }>(
    `SELECT id, to_char("timestamp" AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI') AS th, item_id || action || quantity AS rest FROM logs ORDER BY id`,
  )).rows;
  const backup = async () => (await db.query<{ t: string | null }>("SELECT to_regclass('logs_timestamp_backup_v40')::text AS t")).rows[0].t;

  it("swaps day and month back, keeps the time and every other row and column", async () => {
    const before = await all();
    expect(before[0].th).toBe("2026-06-05 07:56");
    expect(before[489].th.slice(0, 10)).toBe("2028-05-05");
    await applyMigrationFile(db, MIGRATION);
    const after = await all();
    expect(after[0].th).toBe("2026-05-06 07:56");
    expect(after[489].th.slice(0, 10)).toBe("2026-05-29");
    // A row stored as 5 March 2027 is 15 May 2026.
    expect(after[before.findIndex((row) => row.th.startsWith("2027-03-05"))].th.slice(0, 10)).toBe("2026-05-15");
    expect(after[490]).toEqual(before[490]);
    expect(after.map((row) => [row.id, row.rest, row.th.slice(11)])).toEqual(before.map((row) => [row.id, row.rest, row.th.slice(11)]));
  });

  it("refuses a second run and leaves the repaired dates alone", async () => {
    await applyMigrationFile(db, MIGRATION);
    const repaired = await all();
    await expect(applyMigrationFile(db, MIGRATION)).rejects.toThrow(/already applied/);
    expect(await all()).toEqual(repaired);
  });

  it("changes nothing when the rows do not look like the swapped import", async () => {
    await db.exec(`UPDATE logs SET "timestamp" = "timestamp" + INTERVAL '1 day' WHERE id = 200`);
    const before = await all();
    await expect(applyMigrationFile(db, MIGRATION)).rejects.toThrow(/do not look like/);
    expect(await all()).toEqual(before);
    expect(await backup()).toBeNull();
  });

  it("changes nothing when the repaired dates would not be in id order", async () => {
    await db.exec(`UPDATE logs SET "timestamp" = '2028-05-05 10:00+07' WHERE id = 3`);
    const before = await all();
    await expect(applyMigrationFile(db, MIGRATION)).rejects.toThrow(/not in id order/);
    expect(await all()).toEqual(before);
    expect(await backup()).toBeNull();
  });

  it("changes nothing when a repaired date would fall outside 6-29 May 2026", async () => {
    await db.exec(`UPDATE logs SET "timestamp" = '2026-01-05 07:00+07' WHERE id = 1`); // would become 1 May, still in id order
    const before = await all();
    await expect(applyMigrationFile(db, MIGRATION)).rejects.toThrow(/outside 6-29 May 2026/);
    expect(await all()).toEqual(before);
    expect(await backup()).toBeNull();
  });

  it("rolls back to the exact old values, and does nothing when never applied", async () => {
    const before = await all();
    await applyMigrationFile(db, ROLLBACK);
    expect(await all()).toEqual(before);
    await applyMigrationFile(db, MIGRATION);
    await applyMigrationFile(db, ROLLBACK);
    expect(await all()).toEqual(before);
    expect(await backup()).toBeNull();
  });
});
