import { describe, expect, it } from "vitest";
import type { Lot } from "./dispense-lots";
import type { ApplyScanResult, DispenseCartRowBase } from "./dispense-scan";
import {
  addScanUnit,
  applyDispenseScan,
  scanSuccessMessage,
  formatDoneLabel,
  summarizeCart,
  todayInBangkok,
  undoScanUnit,
} from "./dispense-scan";

const TODAY = "2026-12-13";
const ITEM_ID = "A";
const NAME = "พาราเซตามอล";
const UNIT = "เม็ด";

const makeLot = (
  inventoryId: number,
  lotNo: string,
  expDate: string,
  receivedOn: string,
  qty: number,
): Lot => ({ inventoryId, lotNo, expDate, receivedOn, qty });

const makeMatch = (
  lots: Lot[],
  overrides: Partial<{ itemId: string; name: string; unit: string }> = {},
) => ({
  itemId: ITEM_ID,
  name: NAME,
  unit: UNIT,
  lots,
  ...overrides,
});

const makeRow = (
  overrides: Partial<DispenseCartRowBase> = {},
): DispenseCartRowBase => ({
  cartId: "c1",
  itemId: ITEM_ID,
  name: NAME,
  lotNo: "L1",
  qty: 1,
  unit: UNIT,
  inventoryId: 11,
  maxQty: 5,
  expDate: "2027-01-31",
  receivedOn: "2026-01-01",
  availableLots: [],
  ...overrides,
});

const createCartId = (itemId: string) => `new-${itemId}`;

const expectApplied = (
  result: ApplyScanResult<DispenseCartRowBase>,
): Extract<ApplyScanResult<DispenseCartRowBase>, { ok: true }> => {
  if (!result.ok) throw new Error(`expected success, got ${result.reason}`);
  return result;
};

describe("todayInBangkok", () => {
  it("returns the Bangkok date for a UTC instant", () => {
    expect(todayInBangkok(new Date("2026-12-13T18:30:00Z"))).toBe("2026-12-14");
  });

  it("keeps the same date late in the Bangkok evening", () => {
    expect(todayInBangkok(new Date("2026-12-13T16:59:00Z"))).toBe("2026-12-13");
  });
});

describe("applyDispenseScan", () => {
  it("creates a new row at the front of the cart", () => {
    const cart = [makeRow({ cartId: "old", itemId: "B", inventoryId: 21 })];

    const result = expectApplied(
      applyDispenseScan({
        cart,
        match: makeMatch([makeLot(11, "L1", "2027-01-31", "2026-01-01", 5)]),
        today: TODAY,
        createCartId,
      }),
    );

    expect(result.isNewRow).toBe(true);
    expect(result.cart).toHaveLength(2);
    expect(result.cart[0]).toBe(result.row);
    expect(result.row).toMatchObject({
      cartId: "new-A",
      inventoryId: 11,
      itemId: ITEM_ID,
      name: NAME,
      lotNo: "L1",
      expDate: "2027-01-31",
      receivedOn: "2026-01-01",
      qty: 1,
      unit: UNIT,
      maxQty: 5,
    });
    expect(result.row.availableLots?.map((group) => group.lotNo)).toEqual([
      "L1",
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("increments the quantity of an existing row for the same lot", () => {
    const cart = [makeRow({ cartId: "c1", qty: 2 })];

    const result = expectApplied(
      applyDispenseScan({
        cart,
        match: makeMatch([makeLot(11, "L1", "2027-01-31", "2026-01-01", 5)]),
        today: TODAY,
        createCartId,
      }),
    );

    expect(result.isNewRow).toBe(false);
    expect(result.cart).toHaveLength(1);
    expect(result.cart[0]).toBe(result.row);
    expect(result.row).toMatchObject({ qty: 3, maxQty: 5 });
    expect(result.row.availableLots).toHaveLength(1);
  });

  it("counts several receiving rounds toward one lot cap", () => {
    const lots = [
      makeLot(11, "L1", "2027-01-31", "2026-01-01", 3),
      makeLot(12, " l1 ", "2027-02-28", "2026-02-01", 2),
    ];

    const first = expectApplied(
      applyDispenseScan({
        cart: [makeRow({ qty: 4 })],
        match: makeMatch(lots),
        today: TODAY,
        createCartId,
      }),
    );

    expect(first.row.qty).toBe(5);
    expect(first.row.maxQty).toBe(5);

    const second = applyDispenseScan({
      cart: first.cart,
      match: makeMatch(lots),
      today: TODAY,
      createCartId,
    });

    expect(second).toEqual({
      ok: false,
      reason: "at_cap",
      text: `${NAME} ล็อต L1 เบิกครบ 5 ${UNIT} ตามสต็อกแล้ว`,
    });
    expect(first.cart[0].qty).toBe(5);
  });

  it("reports at_cap and leaves the cart untouched", () => {
    const cart = [makeRow({ qty: 5 })];

    const result = applyDispenseScan({
      cart,
      match: makeMatch([makeLot(11, "L1", "2027-01-31", "2026-01-01", 5)]),
      today: TODAY,
      createCartId,
    });

    expect(result).toEqual({
      ok: false,
      reason: "at_cap",
      text: `${NAME} ล็อต L1 เบิกครบ 5 ${UNIT} ตามสต็อกแล้ว`,
    });
    expect(cart[0].qty).toBe(5);
  });

  it("reports lot_not_found and leaves the cart untouched", () => {
    const cart = [makeRow({ qty: 2 })];
    const snapshot = cart.map((row) => ({ ...row }));

    const result = applyDispenseScan({
      cart,
      match: makeMatch([makeLot(11, "L1", "2027-01-31", "2026-01-01", 5)]),
      lotOverride: "L9",
      today: TODAY,
      createCartId,
    });

    expect(result).toEqual({
      ok: false,
      reason: "lot_not_found",
      text: "ไม่พบล็อต L9 ในสต็อก",
    });
    expect(cart).toEqual(snapshot);
  });

  it("reports no_stock when the item has no usable lots", () => {
    const cart: DispenseCartRowBase[] = [];

    const result = applyDispenseScan({
      cart,
      match: makeMatch([]),
      today: TODAY,
      createCartId,
    });

    expect(result).toEqual({
      ok: false,
      reason: "no_stock",
      text: "ไม่พบสต็อกที่พร้อมใช้งาน",
    });
    expect(cart).toEqual([]);
  });

  it("passes through the expired and not_fefo warnings", () => {
    const expired = expectApplied(
      applyDispenseScan({
        cart: [],
        match: makeMatch([makeLot(11, "OLD", "2026-01-01", "", 5)]),
        lotOverride: "OLD",
        today: TODAY,
        createCartId,
      }),
    );

    expect(expired.warnings).toEqual([
      { code: "expired", text: "ล็อต OLD หมดอายุแล้ว (2026-01-01)" },
    ]);

    const skipped = expectApplied(
      applyDispenseScan({
        cart: [],
        match: makeMatch([
          makeLot(11, "SOON", "2027-01-01", "", 5),
          makeLot(12, "LATER", "2027-06-01", "", 5),
        ]),
        lotOverride: "later",
        today: TODAY,
        createCartId,
      }),
    );

    expect(skipped.row.lotNo).toBe("LATER");
    expect(skipped.warnings).toEqual([
      {
        code: "not_fefo",
        text: "มีล็อต SOON หมดอายุก่อน (2027-01-01) ควรใช้ก่อน",
      },
    ]);
  });

  it("never mutates the incoming cart or its rows", () => {
    const original = makeRow({ cartId: "c1", qty: 2 });
    const cart = [original];
    const snapshot = { ...original };

    const result = expectApplied(
      applyDispenseScan({
        cart,
        match: makeMatch([makeLot(11, "L1", "2027-01-31", "2026-01-01", 5)]),
        today: TODAY,
        createCartId,
      }),
    );

    expect(original).toEqual(snapshot);
    expect(result.cart).not.toBe(cart);
    expect(result.row).not.toBe(original);
    expect(result.row.qty).toBe(3);
  });
});

describe("undoScanUnit", () => {
  it("decrements a row without mutating it", () => {
    const row = { cartId: "c1", qty: 3 };
    const cart = [row];

    const next = undoScanUnit(cart, "c1");

    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ cartId: "c1", qty: 2 });
    expect(next[0]).not.toBe(row);
    expect(row.qty).toBe(3);
  });

  it("removes the row when its last unit is undone", () => {
    const cart = [
      { cartId: "c1", qty: 1 },
      { cartId: "c2", qty: 2 },
    ];

    const next = undoScanUnit(cart, "c1");

    expect(next).toEqual([{ cartId: "c2", qty: 2 }]);
    expect(next).not.toBe(cart);
  });

  it("returns the same reference when the row is missing", () => {
    const cart = [{ cartId: "c1", qty: 2 }];

    expect(undoScanUnit(cart, "nope")).toBe(cart);
  });
});

describe("summarizeCart", () => {
  it("counts only rows that still have units", () => {
    expect(
      summarizeCart([
        { qty: 2 },
        { qty: 0 },
        { qty: 3 },
        { qty: -1 },
      ]),
    ).toEqual({ rows: 2, units: 5 });
  });

  it("returns zeros for an empty cart", () => {
    expect(summarizeCart([])).toEqual({ rows: 0, units: 0 });
  });
});

describe("formatDoneLabel", () => {
  it("shows a plain label for an empty summary", () => {
    expect(formatDoneLabel({ rows: 0, units: 0 })).toBe("เสร็จ");
  });

  it("shows rows and units in the label", () => {
    expect(formatDoneLabel({ rows: 3, units: 7 })).toBe(
      "เสร็จ (3 รายการ · 7 หน่วย)",
    );
  });
});

describe("addScanUnit", () => {
  it("adds one unit to the row", () => {
    const cart = [makeRow({ cartId: "c1", qty: 2, maxQty: 5 })];
    const result = addScanUnit(cart, "c1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.row.qty).toBe(3);
    expect(result.cart[0].qty).toBe(3);
    expect(cart[0].qty).toBe(2);
  });

  it("refuses to go past the lot stock", () => {
    const cart = [makeRow({ cartId: "c1", qty: 5, maxQty: 5, lotNo: "L1", unit: UNIT })];
    const result = addScanUnit(cart, "c1");
    expect(result).toEqual({ ok: false, text: `${NAME} ล็อต L1 เบิกครบ 5 ${UNIT} ตามสต็อกแล้ว` });
  });

  it("returns not ok for an unknown row", () => {
    expect(addScanUnit([makeRow({ cartId: "c1" })], "zz").ok).toBe(false);
  });
});

describe("scanSuccessMessage", () => {
  it("names the reagent, lot and running total", () => {
    expect(scanSuccessMessage({ name: NAME, lotNo: "L1", qty: 3, unit: UNIT })).toBe(
      `✓ ${NAME} ล็อต L1 — รวม 3 ${UNIT}`,
    );
  });

  it("shows a dash when the lot is empty", () => {
    expect(scanSuccessMessage({ name: NAME, lotNo: "", qty: 1, unit: UNIT })).toBe(`✓ ${NAME} ล็อต - — รวม 1 ${UNIT}`);
  });
});
