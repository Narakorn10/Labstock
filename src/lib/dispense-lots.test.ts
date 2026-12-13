
import { describe, expect, it } from "vitest";
import type { CartRowLike, Lot, PickResult } from "./dispense-lots";
import {
  groupLotsByLotNo,
  pickDispenseLot,
  reconcileCartWithLots,
} from "./dispense-lots";

const TODAY = "2026-12-13";

const makeLot = (
  inventoryId: number,
  lotNo: string,
  expDate: string,
  receivedOn: string,
  qty: number,
): Lot => ({ inventoryId, lotNo, expDate, receivedOn, qty });

const expectOk = (result: PickResult): Extract<PickResult, { ok: true }> => {
  if (!result.ok) throw new Error(`expected a pick, got ${result.reason}`);
  return result;
};

describe("groupLotsByLotNo", () => {
  it("merges every receiving round of the same lot", () => {
    const groups = groupLotsByLotNo([
      makeLot(11, "L1", "2027-01-31", "2026-01-01", 3),
      makeLot(12, " l1 ", "2027-02-28", "2026-02-01", 2),
    ]);

    expect(groups).toEqual([
      {
        inventoryId: 11,
        lotNo: "L1",
        expDate: "2027-01-31",
        receivedOn: "2026-01-01",
        qty: 5,
        rounds: [11, 12],
      },
    ]);
  });

  it("orders groups by expiry and keeps missing expiry last", () => {
    const groups = groupLotsByLotNo([
      makeLot(1, "NO-EXP", "", "", 1),
      makeLot(2, "LATE", "2027-12-31", "", 1),
      makeLot(3, "SOON", "2027-01-01", "", 1),
    ]);

    expect(groups.map((group) => group.lotNo)).toEqual([
      "SOON",
      "LATE",
      "NO-EXP",
    ]);
  });

  it("orders rounds inside a group and exposes the oldest one", () => {
    const groups = groupLotsByLotNo([
      makeLot(30, "L1", "2027-05-01", "2026-01-01", 1),
      makeLot(10, "L1", "2027-01-01", "2026-03-01", 2),
      makeLot(20, "L1", "", "2025-12-01", 4),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      inventoryId: 10,
      expDate: "2027-01-01",
      receivedOn: "2025-12-01",
      qty: 7,
      rounds: [10, 30, 20],
    });
  });

  it("skips rows with zero, negative or non-numeric quantity", () => {
    const groups = groupLotsByLotNo([
      makeLot(1, "ZERO", "", "", 0),
      makeLot(2, "NEG", "", "", -5),
      { ...makeLot(3, "NAN", "", "", 1), qty: Number.NaN },
      { ...makeLot(4, "TEXT", "", "", 1), qty: "3" as unknown as number },
      makeLot(5, "OK", "", "", 1),
    ]);

    expect(groups.map((group) => group.lotNo)).toEqual(["OK"]);
  });
});

describe("pickDispenseLot", () => {
  it("reports no stock when nothing is available", () => {
    const result = pickDispenseLot({
      lots: [],
      qtyInCart: () => 0,
      today: TODAY,
    });

    expect(result).toEqual({
      ok: false,
      reason: "no_stock",
      text: "ไม่พบสต็อกที่พร้อมใช้งาน",
    });
  });

  it("reports no stock when every row has already been used up", () => {
    const result = pickDispenseLot({
      lots: [makeLot(11, "L1", "2027-01-31", "", 0)],
      qtyInCart: () => 0,
      today: TODAY,
    });

    expect(result).toEqual({
      ok: false,
      reason: "no_stock",
      text: "ไม่พบสต็อกที่พร้อมใช้งาน",
    });
  });

  it("never silently falls back to another lot when the override is unknown", () => {
    const result = pickDispenseLot({
      lots: [makeLot(11, "L1", "2027-01-31", "", 5)],
      lotOverride: "L9",
      qtyInCart: () => 0,
      today: TODAY,
    });

    expect(result).toEqual({
      ok: false,
      reason: "lot_not_found",
      text: "ไม่พบล็อต L9 ในสต็อก",
    });
  });

  it("matches the override ignoring case and surrounding spaces", () => {
    const result = expectOk(
      pickDispenseLot({
        lots: [makeLot(11, "L1", "2027-01-31", "", 5)],
        lotOverride: " l1 ",
        qtyInCart: () => 0,
        today: TODAY,
      }),
    );

    expect(result.group.lotNo).toBe("L1");
    expect(result.group.inventoryId).toBe(11);
    expect(result.warnings).toEqual([]);
  });

  it("picks the first lot not at its cap and flags the guess", () => {
    const lots = [
      makeLot(11, "FIRST", "2027-01-31", "", 5),
      makeLot(12, "SECOND", "2027-02-28", "", 5),
    ];

    const result = expectOk(
      pickDispenseLot({
        lots,
        qtyInCart: (inventoryId) => (inventoryId === 11 ? 5 : 0),
        today: TODAY,
      }),
    );

    expect(result.group.lotNo).toBe("SECOND");
    expect(result.atCap).toBe(false);
    expect(result.warnings).toEqual([
      {
        code: "lot_guessed",
        text: "บาร์โค้ดไม่มีเลขล็อต ระบบเลือกล็อตที่หมดอายุก่อน ตรวจกับขวดจริง",
      },
    ]);
  });

  it("falls back to the earliest lot when every lot is at its cap", () => {
    const lots = [
      makeLot(11, "FIRST", "2027-01-31", "", 5),
      makeLot(12, "SECOND", "2027-02-28", "", 5),
    ];

    const result = expectOk(
      pickDispenseLot({ lots, qtyInCart: () => 5, today: TODAY }),
    );

    expect(result.group.lotNo).toBe("FIRST");
    expect(result.atCap).toBe(true);
    expect(result.warnings.map((warning) => warning.code)).toEqual([
      "lot_guessed",
    ]);
  });

  it("warns when the picked lot is already expired", () => {
    const result = expectOk(
      pickDispenseLot({
        lots: [makeLot(11, "OLD", "2026-01-01", "", 5)],
        lotOverride: "OLD",
        qtyInCart: () => 0,
        today: TODAY,
      }),
    );

    expect(result.warnings).toEqual([
      { code: "expired", text: "ล็อต OLD หมดอายุแล้ว (2026-01-01)" },
    ]);
  });

  it("does not warn about expiry when the lot expires today", () => {
    const result = expectOk(
      pickDispenseLot({
        lots: [makeLot(11, "TODAY", TODAY, "", 5)],
        lotOverride: "TODAY",
        qtyInCart: () => 0,
        today: TODAY,
      }),
    );

    expect(result.warnings).toEqual([]);
  });

  it("warns not_fefo when an earlier-expiring lot was skipped", () => {
    const result = expectOk(
      pickDispenseLot({
        lots: [
          makeLot(11, "SOON", "2027-01-01", "", 5),
          makeLot(12, "LATER", "2027-06-01", "", 5),
        ],
        lotOverride: "later",
        qtyInCart: () => 0,
        today: TODAY,
      }),
    );

    expect(result.group.lotNo).toBe("LATER");
    expect(result.warnings).toEqual([
      {
        code: "not_fefo",
        text: "มีล็อต SOON หมดอายุก่อน (2027-01-01) ควรใช้ก่อน",
      },
    ]);
  });

  it("does not warn not_fefo when the picked lot is already the earliest", () => {
    const result = expectOk(
      pickDispenseLot({
        lots: [
          makeLot(11, "SOON", "2027-01-01", "", 5),
          makeLot(12, "LATER", "2027-06-01", "", 5),
        ],
        lotOverride: "SOON",
        qtyInCart: () => 0,
        today: TODAY,
      }),
    );

    expect(result.group.lotNo).toBe("SOON");
    expect(result.warnings).toEqual([]);
  });
});

describe("reconcileCartWithLots", () => {
  const lotsByItem = new Map<string, Lot[]>([
    [
      "A",
      [
        makeLot(11, "L1", "2027-01-31", "2026-01-01", 3),
        makeLot(12, "L2", "2027-06-30", "2026-02-01", 4),
      ],
    ],
  ]);

  const row = (
    overrides: Partial<CartRowLike> = {},
  ): CartRowLike => ({
    cartId: "c0",
    itemId: "A",
    name: "พาราเซตามอล",
    lotNo: "L1",
    inventoryId: 11,
    qty: 1,
    maxQty: 3,
    ...overrides,
  });

  it("clamps quantity down to the remaining stock", () => {
    const cart = [row({ cartId: "c1", qty: 5, maxQty: 5 })];

    const result = reconcileCartWithLots(cart, lotsByItem);

    expect(result.notes).toEqual([
      "พาราเซตามอล ล็อต L1: เหลือ 3 ปรับจำนวนลงแล้ว",
    ]);
    expect(result.cart[0]).toMatchObject({
      inventoryId: 11,
      qty: 3,
      maxQty: 3,
    });
    expect(result.cart[0].availableLots).toHaveLength(2);
  });

  it("zeroes a row whose lot ran out", () => {
    const cart = [row({ cartId: "c2", lotNo: "L9", inventoryId: 99, qty: 2 })];

    const result = reconcileCartWithLots(cart, lotsByItem);

    expect(result.notes).toEqual([
      "พาราเซตามอล ล็อต L9: ไม่มีสต็อกแล้ว",
    ]);
    expect(result.cart[0]).toMatchObject({ qty: 0, maxQty: 0 });
  });

  it("keeps quantity when the stock is sufficient", () => {
    const cart = [row({ cartId: "c3", lotNo: "l1", qty: 2, maxQty: 3 })];

    const result = reconcileCartWithLots(cart, lotsByItem);

    expect(result.notes).toEqual([]);
    expect(result.cart[0]).toMatchObject({
      inventoryId: 11,
      qty: 2,
      maxQty: 3,
    });
    expect(
      result.cart[0].availableLots?.map((group) => group.lotNo),
    ).toEqual(["L1", "L2"]);
  });

  it("never mutates the incoming rows", () => {
    const original = row({ cartId: "c4", qty: 9, maxQty: 9 });
    const snapshot = { ...original };

    const result = reconcileCartWithLots([original], lotsByItem);

    expect(original).toEqual(snapshot);
    expect(result.cart[0]).not.toBe(original);
    expect(result.cart[0].qty).toBe(3);
    expect(result.notes).toHaveLength(1);
  });

  it("keeps an unchanged row object as-is", () => {
    const first = reconcileCartWithLots([row({ cartId: "c5" })], lotsByItem);
    const second = reconcileCartWithLots(first.cart, lotsByItem);

    expect(second.notes).toEqual([]);
    expect(second.cart[0]).toBe(first.cart[0]);
  });
});
