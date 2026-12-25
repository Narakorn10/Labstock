import { demandSourceLabels, formatExpiryDate, policyLabel, reviewWarnings, usageSummary } from "@/lib/order-suggestion-text";

export function LiffCatalogSuggestion({ itemId, unit, policyQty, dynamicQty, reviewReasons, autoSelectable }: {
  itemId: string;
  unit: string;
  policyQty: number;
  dynamicQty: number;
  reviewReasons: string[];
  autoSelectable: boolean;
}) {
  // A reagent without a policy has its own notice on the card.
  const others = reviewReasons.filter((reason) => reason !== "NO_ORDER_POLICY");
  const warnings = reviewWarnings(others);
  return (
    <>
      <p className="mt-1 text-xs text-ink-muted">{`${itemId} · ${policyLabel(reviewReasons)} ${policyQty} · ตามการใช้จริง ${dynamicQty} ${unit}`}</p>
      {!autoSelectable && others.length > 0 && <p className="mt-1 text-xs font-medium text-warn">{`ตรวจสอบเองก่อนเลือก${warnings.length ? `: ${warnings.join(" · ")}` : ""}`}</p>}
    </>
  );
}

export function LiffSuggestionDetails({ unit, confidence, reviewReasons, context }: {
  unit: string;
  confidence?: "high" | "low" | "none";
  reviewReasons: string[];
  context?: {
    projected_balance_at_horizon: number;
    safety_stock_boxes: number;
    lead_time_days: number;
    horizon_days: number;
    expiry_assessment: { expired_qty_excluded: number; expiring_within_horizon_qty: number; nearest_expiry_date: string | null };
    calculation_breakdown: { demandSource: string; dailyDemandBoxes: number };
  };
}) {
  const warnings = reviewWarnings(reviewReasons);
  const expiry = context?.expiry_assessment;
  return (
    <div className="mt-2 space-y-1.5 text-xs text-ink-muted">
      {context && <p className="text-ink">{usageSummary({ ...context, daily_demand_boxes: context.calculation_breakdown.dailyDemandBoxes }, unit)}</p>}
      {!!expiry?.expired_qty_excluded && <p className="font-medium text-warn">{`ไม่นับสต็อกหมดอายุแล้ว ${expiry.expired_qty_excluded} ${unit}`}</p>}
      {!!expiry?.expiring_within_horizon_qty && <p className="font-medium text-warn">{`จะหมดอายุในรอบนี้ ${expiry.expiring_within_horizon_qty} ${unit}${expiry.nearest_expiry_date ? ` (ใกล้สุด ${formatExpiryDate(expiry.nearest_expiry_date)})` : ""}`}</p>}
      {warnings.length > 0 && <p className="font-medium text-warn">{warnings.join(" · ")}</p>}
      {context && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">ที่มาของตัวเลข</summary>
          <p>{`ใช้ ${context.calculation_breakdown.dailyDemandBoxes} ${unit}/วัน จาก${demandSourceLabels[context.calculation_breakdown.demandSource] ?? context.calculation_breakdown.demandSource}`}</p>
          <p>{`รอบสั่ง ${context.horizon_days} วัน · รอของ ${context.lead_time_days} วัน · Safety stock ${context.safety_stock_boxes} ${unit}`}</p>
          <p>{`ความเชื่อมั่น: ${confidence === "high" ? "สูง" : confidence === "low" ? "ต่ำ" : "ยังไม่มีข้อมูล"}`}</p>
          {reviewReasons.includes("FUTURE_DISPENSE_LOGS_EXCLUDED") && <p>ไม่นับรายการเบิกที่ลงวันที่ในอนาคต</p>}
        </details>
      )}
    </div>
  );
}
