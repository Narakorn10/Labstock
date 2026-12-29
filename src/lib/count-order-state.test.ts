import { describe, expect, it } from "vitest";
import { countOrderState } from "./count-order-state";

const label = (status: "OPEN" | "CONFIRMED" | "CANCELLED", dispensedCount = 0, expired = false) =>
  countOrderState({ status, expired, dispensedCount, neededCount: 5 }).label;

describe("countOrderState", () => {
  it("shows how much was dispensed when a partly dispensed order was closed", () => {
    expect(label("CANCELLED", 3)).toBe("ปิดใบ: เบิกแล้ว 3/5");
  });
  it("says cancelled only when nothing was dispensed", () => {
    expect(label("CANCELLED")).toBe("ยกเลิก");
  });
  it("keeps the other states", () => {
    expect(label("OPEN", 2)).toBe("กำลังนับ");
    expect(label("CONFIRMED", 5)).toBe("เสร็จแล้ว");
    expect(label("OPEN", 2, true)).toBe("หมดรอบ");
  });
});
