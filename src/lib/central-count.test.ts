import { describe, expect, it } from "vitest";
import { checkChanges, defaultChanges } from "./central-count";
import type { RefillLot } from "./refill-allocation";

const today = "2026-12-24";
const A: RefillLot = { inventoryId: 1, lotNo: "A", expDate: "2027-01-01", receivedOn: "2026-09-01", qty: 3 };
const B: RefillLot = { inventoryId: 2, lotNo: "B", expDate: "2027-06-01", receivedOn: "2026-11-01", qty: 7 };
const expiredA = { ...A, expDate: "2026-12-01" };

describe("defaultChanges", () => {
  it("takes a shortage from the lot that expires first", () => {
    expect(defaultChanges([B, A], 8, "UNRECORDED_USE", today)).toEqual([{ inventoryId: 1, delta: -2 }]);
    expect(defaultChanges([A, B], 5, "UNRECORDED_USE", today)).toEqual([{ inventoryId: 1, delta: -3 }, { inventoryId: 2, delta: -2 }]);
  });

  it("skips expired lots for unrecorded use until nothing else is left", () => {
    expect(defaultChanges([expiredA, B], 8, "UNRECORDED_USE", today)).toEqual([{ inventoryId: 2, delta: -2 }]);
    expect(defaultChanges([expiredA, B], 2, "UNRECORDED_USE", today)).toEqual([{ inventoryId: 2, delta: -7 }, { inventoryId: 1, delta: -1 }]);
  });

  it("takes expired lots first for the other reasons", () => {
    for (const reason of ["EXPIRED_DAMAGED", "COUNT_ERROR"] as const) {
      expect(defaultChanges([B, expiredA], 8, reason, today)).toEqual([{ inventoryId: 1, delta: -2 }]);
    }
  });

  it("puts a surplus on the lot received last and needs no reason", () => {
    expect(defaultChanges([A, B], 12, null, today)).toEqual([{ inventoryId: 2, delta: 2 }]);
  });

  it("changes nothing when the count matches", () => {
    expect(defaultChanges([A, B], 10, null, today)).toEqual([]);
  });

  it("handles a fractional system quantity", () => {
    const lot = { ...A, qty: 7.5 };
    const changes = defaultChanges([lot], 7, "COUNT_ERROR", today);
    expect(changes).toEqual([{ inventoryId: 1, delta: -0.5 }]);
    expect(checkChanges(changes, [lot], 7, "COUNT_ERROR")).toBeNull();
  });
});

describe("checkChanges", () => {
  const take = (inventoryId: number, delta: number) => ({ inventoryId, delta });
  it.each([
    ["NO_LOT", [], [], 1, null],
    ["NO_REASON", [take(1, -2)], [A, B], 8, null],
    ["BAD_QTY", [take(1, -2)], [A, B], 2.5, "COUNT_ERROR"],
    ["BAD_QTY", [take(1, 0), take(2, -2)], [A, B], 8, "COUNT_ERROR"],
    ["BAD_QTY", [take(1, 1), take(2, -3)], [A, B], 8, "COUNT_ERROR"],
    ["DUPLICATE_LOT", [take(1, -1), take(1, -1)], [A, B], 8, "COUNT_ERROR"],
    ["LOT_GONE", [take(9, -2)], [A, B], 8, "COUNT_ERROR"],
    ["OVER_LOT", [take(1, -4)], [A, B], 6, "COUNT_ERROR"],
    ["TOTAL_MISMATCH", [take(1, -1)], [A, B], 8, "COUNT_ERROR"],
  ] as const)("reports %s", (problem, changes, lots, counted, reason) => {
    expect(checkChanges([...changes], [...lots], counted, reason)).toBe(problem);
  });
});
