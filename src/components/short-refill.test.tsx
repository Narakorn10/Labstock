import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { rowsStartingWith, takeable, type RefillLot } from "@/lib/refill-allocation";
import ShortRefillAmount from "./short-refill-amount";

const TODAY = "2026-12-29";
const lot = (inventoryId: number, qty: number, expDate: string): RefillLot => ({ inventoryId, lotNo: `L${inventoryId}`, expDate, receivedOn: "2026-12-01", qty });
const lots = [lot(1, 2, "2027-01-01"), lot(2, 4, "2027-06-01"), lot(3, 9, "2026-01-01")];

describe("short refill", () => {
  it("takes what is needed, or the whole unexpired boxes there are", () => {
    expect(takeable(lots, 5, TODAY)).toBe(5);
    expect(takeable(lots, 8, TODAY)).toBe(6);
    expect(takeable([lot(1, 2.5, "2027-01-01")], 8, TODAY)).toBe(2);
    expect(takeable([], 8, TODAY)).toBe(0);
  });
  it("starts with the lot the user took, FEFO covers the rest", () => {
    expect(rowsStartingWith(2, lots, 5, TODAY)).toEqual([{ inventoryId: 2, qty: 4 }, { inventoryId: 1, qty: 1 }]);
    expect(rowsStartingWith(2, lots, 3, TODAY)).toEqual([{ inventoryId: 2, qty: 3 }]);
    expect(rowsStartingWith(3, lots, 3, TODAY)).toEqual([{ inventoryId: 1, qty: 2 }, { inventoryId: 2, qty: 1 }]);
  });
  it("says that the item ends short, and that 0 leaves it waiting", () => {
    const html = (take: number) => renderToStaticMarkup(<ShortRefillAmount itemName="GLU" unit="กล่อง" needed={5} max={3} take={take} onChange={() => undefined} />);
    expect(html(3)).toContain("เบิก 3 แล้วจบรายการนี้ ส่วนที่ขาด 2");
    expect(html(0)).toContain("ค้างไว้ในใบงาน");
  });
});
