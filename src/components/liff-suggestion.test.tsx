import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LiffCatalogSuggestion, LiffSuggestionDetails } from "./liff-suggestion";

const context = {
  projected_balance_at_horizon: 0,
  safety_stock_boxes: 1,
  lead_time_days: 7,
  horizon_days: 15,
  expiry_assessment: { expired_qty_excluded: 0, expiring_within_horizon_qty: 0, nearest_expiry_date: null as string | null },
  calculation_breakdown: { demandSource: "actual_dispense_history", dailyDemandBoxes: 0.134 },
};

describe("LiffCatalogSuggestion", () => {
  const html = (reviewReasons: string[], autoSelectable = true) => renderToStaticMarkup(
    <LiffCatalogSuggestion itemId="R1" unit="SET" policyQty={2} dynamicQty={3} reviewReasons={reviewReasons} autoSelectable={autoSelectable} />,
  );

  it("names both quantities the way the web order screen does", () => {
    expect(html([])).toContain("R1 · ค่าที่แล็บอนุมัติ 2 · ตามการใช้จริง 3 SET");
    expect(html(["MISSING_APPROVED_CYCLE_QTY"])).toContain("ตามนโยบาย (ยังไม่อนุมัติ) 2");
  });

  it("explains a held item in Thai, without codes", () => {
    const markup = html(["OVERDUE_OPEN_PURCHASE_ORDER"], false);
    expect(markup).toContain("ตรวจสอบเองก่อนเลือก: มี PO เลยกำหนดส่ง (ไม่นับ)");
    expect(markup).not.toContain("OVERDUE_OPEN_PURCHASE_ORDER");
  });

  it("still says to check a held item whose only reason is shown elsewhere", () => {
    const markup = html(["POLICY_DYNAMIC_VARIANCE"], false);
    expect(markup).toContain("ตรวจสอบเองก่อนเลือก</p>");
  });

  it("leaves a reagent without a policy to its own notice", () => {
    expect(html(["NO_ORDER_POLICY"], false)).not.toContain("ตรวจสอบเองก่อนเลือก");
  });
});

describe("LiffSuggestionDetails", () => {
  const html = (patch: Partial<typeof context> = {}, reviewReasons: string[] = []) => renderToStaticMarkup(
    <LiffSuggestionDetails unit="SET" confidence="low" reviewReasons={reviewReasons} context={{ ...context, ...patch }} />,
  );

  it("shows usage and warnings first and folds the calculation away", () => {
    const markup = html({}, ["INSUFFICIENT_DISPENSE_HISTORY"]);
    const [visible, folded] = markup.split("<details");
    expect(visible).toContain("ใช้ประมาณ 2 SET ใน 15 วัน · สิ้นรอบคาดเหลือ 0");
    expect(visible).toContain("ประวัติการใช้ยังน้อย");
    expect(folded).toContain("ที่มาของตัวเลข");
    expect(folded).toContain("จากยอดเบิกจริง");
    expect(folded).toContain("Safety stock 1 SET");
    expect(folded).toContain("ความเชื่อมั่น: ต่ำ");
  });

  it("keeps expiry warnings visible", () => {
    const [visible] = html({ expiry_assessment: { expired_qty_excluded: 1, expiring_within_horizon_qty: 2, nearest_expiry_date: "2027-01-05" } }).split("<details");
    expect(visible).toContain("ไม่นับสต็อกหมดอายุแล้ว 1 SET");
    expect(visible).toContain("จะหมดอายุในรอบนี้ 2 SET");
  });
});
