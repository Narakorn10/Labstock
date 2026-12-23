import { describe, expect, it } from "vitest";
import { checkRows, defaultRows, expiredQty, isExpired, rowsFor, sortFefo, usableQty, type RefillLot } from "./refill-allocation";

const today = "2026-12-23";
const lot = (inventoryId: number, lotNo: string, expDate: string | null, qty: number): RefillLot => ({ inventoryId, lotNo, expDate, receivedOn: "2026-11-01", qty });
const A = lot(1, "A", "2027-01-10", 5);
const B = lot(2, "B", "2027-08-01", 6);
const X = lot(3, "X", "2026-12-22", 4);
const N = lot(4, "N", null, 9);

describe("FEFO defaults", () => {
  it("takes the lot that expires first and spills into the next", () => {
    expect(defaultRows([B, A], 3, today)).toEqual([{ inventoryId: 1, qty: 3 }]);
    expect(defaultRows([A, B], 7, today)).toEqual([{ inventoryId: 1, qty: 5 }, { inventoryId: 2, qty: 2 }]);
  });
  it("never picks an expired lot", () => {
    expect(defaultRows([X, A], 3, today)).toEqual([{ inventoryId: 1, qty: 3 }]);
    expect(defaultRows([X], 3, today)).toEqual([]);
  });
  it("puts lots without an expiry date last", () => {
    expect(sortFefo([N, B, A]).map((l) => l.inventoryId)).toEqual([1, 2, 4]);
    expect(sortFefo([{ ...N, expDate: "" }, A]).map((l) => l.inventoryId)).toEqual([1, 4]);
  });
  it("counts the expiry day itself as usable", () => {
    expect(isExpired({ ...A, expDate: today }, today)).toBe(false);
    expect(isExpired({ ...N, expDate: "" }, today)).toBe(false);
  });
  it("adds up usable and expired stock", () => {
    expect(usableQty([A, X, N], today)).toBe(14);
    expect(expiredQty([A, X], today)).toBe(4);
  });
});

describe("checkRows", () => {
  it("accepts a later lot the user really took", () => {
    expect(checkRows([{ inventoryId: 2, qty: 3 }], [A, B], 3, today)).toBeNull();
  });
  it("names each problem", () => {
    expect(checkRows([{ inventoryId: 2, qty: 2 }], [A, B], 3, today)).toBe("TOTAL_MISMATCH");
    expect(checkRows([], [A, B], 3, today)).toBe("TOTAL_MISMATCH");
    expect(checkRows([{ inventoryId: 9, qty: 3 }], [A, B], 3, today)).toBe("LOT_GONE");
    expect(checkRows([{ inventoryId: 1, qty: 6 }], [A, B], 6, today)).toBe("OVER_LOT");
    expect(checkRows([{ inventoryId: 1, qty: 1 }, { inventoryId: 1, qty: 2 }], [A, B], 3, today)).toBe("DUPLICATE_LOT");
    expect(checkRows([{ inventoryId: 3, qty: 3 }], [X, A], 3, today)).toBe("EXPIRED_LOT");
    expect(checkRows([{ inventoryId: 1, qty: 1.5 }], [A], 1.5, today)).toBe("BAD_QTY");
    expect(checkRows([{ inventoryId: 1, qty: 0 }], [A], 3, today)).toBe("BAD_QTY");
  });
});

describe("rowsFor", () => {
  const choice = { needed: 3, rows: [{ inventoryId: 2, qty: 3 }] };
  it("uses FEFO until the user chooses", () => {
    expect(rowsFor(undefined, [A, B], 3, today)).toEqual([{ inventoryId: 1, qty: 3 }]);
    expect(rowsFor(choice, [A, B], 3, today)).toEqual([{ inventoryId: 2, qty: 3 }]);
  });
  it("starts over when the needed amount changed", () => {
    expect(rowsFor(choice, [A, B], 4, today)).toEqual([{ inventoryId: 1, qty: 4 }]);
  });
  it("keeps a choice whose lot is gone so the user is told, never swapped silently", () => {
    const kept = rowsFor(choice, [A], 3, today);
    expect(kept).toEqual([{ inventoryId: 2, qty: 3 }]);
    expect(checkRows(kept, [A], 3, today)).toBe("LOT_GONE");
  });
});
