const warningText: Record<string, string> = {
  NO_DISPENSE_HISTORY: "ไม่มีประวัติการใช้ 60 วัน",
  INSUFFICIENT_DISPENSE_HISTORY: "ประวัติการใช้ยังน้อย",
  REFILL_HISTORY_STALE: "ไม่ได้นับเบิกเติมเกิน 60 วัน",
  REFILL_HISTORY_UNAVAILABLE: "อ่านประวัตินับคลังไม่ได้",
  OPEN_PURCHASE_ORDER_WITHOUT_ETA: "มี PO ค้างไม่ระบุวันส่ง (ไม่นับ)",
  OVERDUE_OPEN_PURCHASE_ORDER: "มี PO เลยกำหนดส่ง (ไม่นับ)",
  STOCKOUT_BEFORE_LEAD_TIME: "อาจหมดก่อนของมาถึง",
  POLICY_SOURCE_NEEDS_REVIEW: "นโยบายรายการนี้รอตรวจสอบ",
  NO_ORDER_POLICY: "ยังไม่ได้ตั้งนโยบายสั่งซื้อ",
};

// Already visible on screen (button label, the two quantities) or kept under the details toggle.
const notWarned = new Set(["MISSING_APPROVED_CYCLE_QTY", "POLICY_DYNAMIC_VARIANCE", "FUTURE_DISPENSE_LOGS_EXCLUDED"]);

export function reviewWarnings(reasons: string[]) {
  return reasons.filter((reason) => !notWarned.has(reason)).map((reason) => warningText[reason] ?? reason);
}

export function policyLabel(reasons: string[]) {
  return reasons.includes("MISSING_APPROVED_CYCLE_QTY") ? "ตามนโยบาย (ยังไม่อนุมัติ)" : "ค่าที่แล็บอนุมัติ";
}

export function usageSummary(
  context: { daily_demand_boxes: number; horizon_days: number; projected_balance_at_horizon: number },
  unit: string,
) {
  const used = Math.round(context.daily_demand_boxes * context.horizon_days * 10) / 10;
  return `ใช้ประมาณ ${used} ${unit} ใน ${context.horizon_days} วัน · สิ้นรอบคาดเหลือ ${context.projected_balance_at_horizon}`;
}

export const demandSourceLabels: Record<string, string> = {
  actual_dispense_history: "ยอดเบิกจริง",
  approved_policy: "แผนที่แล็บอนุมัติ",
  documented_withdrawal: "ยอดเบิกที่บันทึกไว้",
  policy_formula: "สูตรปริมาณตรวจและ IQC",
  weekly_target: "เป้าหมายรายสัปดาห์",
};

export function formatExpiryDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
}
