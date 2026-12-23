import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RefillLotPicker, { addRow, changeLot, PROBLEM_TEXT } from "./refill-lot-picker";
import type { LotRow, RefillLot } from "@/lib/refill-allocation";

const today = "2026-12-23";
const lot = (inventoryId: number, lotNo: string, expDate: string | null, qty: number): RefillLot => ({ inventoryId, lotNo, expDate, receivedOn: "2026-11-01", qty });
const A = lot(1, "A", "2027-01-10", 5);
const B = lot(2, "B", "2027-08-01", 6);
const X = lot(3, "X", "2026-12-22", 4);
const N = lot(4, "N", null, 9);
const html = (rows: LotRow[], lots = [X, A, B], needed = 3) => renderToStaticMarkup(
  <RefillLotPicker itemName="ISE BUFFER" unit="กล่อง" lots={lots} needed={needed} rows={rows} today={today} onChange={() => undefined} />,
);

describe("changeLot / addRow", () => {
  it("keeps the quantity when the lot changes", () => {
    expect(changeLot([{ inventoryId: 1, qty: 3 }], 0, 2, 3)).toEqual([{ inventoryId: 2, qty: 3 }]);
    expect(changeLot([{ inventoryId: 1, qty: 5 }, { inventoryId: 4, qty: 1 }], 0, 2, 6)).toEqual([{ inventoryId: 2, qty: 5 }, { inventoryId: 4, qty: 1 }]);
  });
  it("moves one unit to the next usable lot", () => {
    expect(addRow([{ inventoryId: 2, qty: 3 }], [X, A, B], today)).toEqual([{ inventoryId: 2, qty: 2 }, { inventoryId: 1, qty: 1 }]);
  });
  it("adds nothing when there is no lot or no unit to move", () => {
    expect(addRow([{ inventoryId: 1, qty: 3 }], [X, A], today)).toEqual([{ inventoryId: 1, qty: 3 }]);
    expect(addRow([{ inventoryId: 1, qty: 1 }], [A, B], today)).toEqual([{ inventoryId: 1, qty: 1 }]);
  });
});

describe("RefillLotPicker", () => {
  it("lists every lot, with expired ones shown but disabled", () => {
    const out = html([{ inventoryId: 2, qty: 3 }]);
    expect(out).toContain("เหลือ 6");
    expect(out).toMatch(/aria-label="เลือก Lot ISE BUFFER"/);
    expect(out).toMatch(/<option[^>]*disabled=""[^>]*>[^<]*\(หมดอายุ\)/);
    expect(out).not.toContain('role="alert"');
  });
  it("hides quantity boxes for one lot and shows them for two", () => {
    expect(html([{ inventoryId: 1, qty: 3 }])).not.toContain("<input");
    expect(html([{ inventoryId: 1, qty: 2 }, { inventoryId: 2, qty: 1 }])).toContain("<input");
  });
  it("says what is wrong", () => {
    expect(html([{ inventoryId: 2, qty: 2 }])).toContain(PROBLEM_TEXT.TOTAL_MISMATCH);
    expect(html([{ inventoryId: 9, qty: 3 }])).toContain(PROBLEM_TEXT.LOT_GONE);
  });
  it("shows a lot without an expiry date", () => {
    expect(html([{ inventoryId: 4, qty: 3 }], [N])).toContain("ไม่มีวันหมดอายุ");
  });
});
