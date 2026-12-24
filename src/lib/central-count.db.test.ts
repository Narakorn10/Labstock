import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { applyMigrationFile, applyProdSchema } from "@/test/department-fixtures";

const MIGRATION = "upgrade_v39_central_counts.sql";
const ROLLBACK = "upgrade_v39_central_counts_rollback.sql";

describe("upgrade_v39_central_counts", () => {
  const db = new PGlite();
  beforeAll(async () => { await applyProdSchema(db); }, 60_000);
  afterAll(async () => { await db.close(); });

  const exists = async () => (await db.query<{ t: string | null }>("SELECT to_regclass('central_counts')::text AS t")).rows[0].t;

  it("runs twice, rejects a shortage without a reason, and rolls back", async () => {
    await applyMigrationFile(db, MIGRATION);
    await applyMigrationFile(db, MIGRATION);
    const insert = (counted: number, reason: string | null) =>
      db.query("INSERT INTO central_counts (item_id, system_qty, counted_qty, reason, counted_by) VALUES ('LAB-000001', 10, $1, $2, 'u')", [counted, reason]);
    await expect(insert(8, null)).rejects.toThrow();
    await expect(insert(8, "BECAUSE")).rejects.toThrow();
    await insert(8, "UNRECORDED_USE");
    await insert(12, null);
    await applyMigrationFile(db, ROLLBACK);
    expect(await exists()).toBeNull();
  });
});
