import { describe, expect, it } from "vitest";
import { policyLabel, reviewWarnings, usageSummary } from "./order-suggestion-text";

describe("order suggestion text", () => {
  it("shows actionable warnings in Thai and drops the ones visible elsewhere", () => {
    expect(reviewWarnings([
      "FUTURE_DISPENSE_LOGS_EXCLUDED",
      "OPEN_PURCHASE_ORDER_WITHOUT_ETA",
      "OVERDUE_OPEN_PURCHASE_ORDER",
      "MISSING_APPROVED_CYCLE_QTY",
      "POLICY_DYNAMIC_VARIANCE",
    ])).toEqual(["มี PO ค้างไม่ระบุวันส่ง (ไม่นับ)", "มี PO เลยกำหนดส่ง (ไม่นับ)"]);
  });

  it("keeps an unknown code instead of hiding it", () => {
    expect(reviewWarnings(["SOMETHING_NEW"])).toEqual(["SOMETHING_NEW"]);
  });

  it("does not call an unapproved quantity approved", () => {
    expect(policyLabel(["MISSING_APPROVED_CYCLE_QTY"])).toBe("ตามนโยบาย (ยังไม่อนุมัติ)");
    expect(policyLabel([])).toBe("ค่าที่แล็บอนุมัติ");
  });

  it("states usage over the horizon and the balance at its end", () => {
    expect(usageSummary({ daily_demand_boxes: 0.134, horizon_days: 15, projected_balance_at_horizon: 0 }, "SET"))
      .toBe("ใช้ประมาณ 2 SET ใน 15 วัน · สิ้นรอบคาดเหลือ 0");
  });
});
