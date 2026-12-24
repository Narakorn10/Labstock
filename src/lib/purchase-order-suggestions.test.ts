import { describe, expect, it, vi } from "vitest";

// Pure calculation tests: the suggestions module reaches @/lib/db through scoped-db, and neon() throws without a DATABASE_URL.
vi.mock("@/lib/db", () => ({ default: vi.fn() }));

import { calculateSuggestion } from "./purchase-order-suggestions";

const NOW = new Date("2026-08-10T00:00:00.000Z");

type SuggestionV5 = {
  policy_order_qty: number;
  dynamic_order_qty: number;
  theoretical_monthly_qty: number;
  variance_abs_qty: number;
  variance_percent: number;
  confidence: unknown;
  data_quality: unknown;
  review_reasons: unknown;
  auto_selectable: boolean;
  expiry_assessment: {
    expired_qty_excluded: number;
    expiring_within_horizon_qty: number;
    nearest_expiry_date: string | null;
  };
};

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    item_id: "GLUCOSE",
    name: "Glucose",
    unit: "box",
    vendor: "Test vendor",
    min_threshold: 0,
    weekly_target: 0,
    quantity: 0,
    tests_per_box: 100,
    avg_patient_tests_per_month: 100,
    iqc_tests_per_month: 0,
    approved_monthly_target_boxes: 5,
    approved_order_qty_boxes: 3,
    approved_cycle_qty_boxes: 3,
    orders_per_month: 2,
    lead_time_days: 7,
    safety_stock_boxes: 0,
    min_order_qty_boxes: 1,
    order_multiple_boxes: 1,
    inventory_lots: [],
    on_order_lots: [],
    committed_no_eta_qty: 0,
    usage_daily_demand: 0,
    usage_record_days: 0,
    usage_span_days: 0,
    ...overrides,
  } as Parameters<typeof calculateSuggestion>[0];
}

function fields(result: unknown) {
  return result as SuggestionV5;
}

function reasonText(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).map(String);
  return [];
}

function hasReason(result: unknown, pattern: RegExp) {
  return reasonText(fields(result).review_reasons).some((reason) => pattern.test(reason));
}

describe("calculateSuggestion v5 policy and live-demand contract", () => {
  it.each([
    ["GLUCOSE", 100, 100, 360, 5],
    ["BUN", 100, 200, 180, 4],
    ["CREATININE", 100, 100, 48, 1],
  ])("rounds the theoretical formula for %s", (itemId, testsPerBox, average, iqc, expected) => {
    const result = calculateSuggestion(makeRow({
      item_id: itemId,
      tests_per_box: testsPerBox,
      avg_patient_tests_per_month: average,
      iqc_tests_per_month: iqc,
    }), NOW);

    expect(fields(result).theoretical_monthly_qty).toBe(expected);
  });

  it.each([
    ["CO2", 25, 15],
    ["MG", 15, 7],
  ])("preserves the manual monthly and per-cycle policy for %s", (itemId, monthly, cycle) => {
    const result = calculateSuggestion(makeRow({
      item_id: itemId,
      name: itemId,
      approved_monthly_target_boxes: monthly,
      approved_order_qty_boxes: cycle,
      approved_cycle_qty_boxes: cycle,
      tests_per_box: 100,
      avg_patient_tests_per_month: 100,
      iqc_tests_per_month: 48,
    }), NOW);
    const v5 = fields(result);

    expect(result.monthly_target_boxes).toBe(monthly);
    expect(result.planned_order_qty_boxes).toBe(cycle);
    expect(v5.policy_order_qty).toBe(cycle);
    expect(result.orders_per_month).toBe(2);
  });

  it("uses the item-specific IQC input in the theoretical formula", () => {
    const rows = [360, 180, 48].map((iqc) => makeRow({
      item_id: `IQC-${iqc}`,
      tests_per_box: 100,
      avg_patient_tests_per_month: 100,
      iqc_tests_per_month: iqc,
    }));

    expect(rows.map((row) => fields(calculateSuggestion(row, NOW)).theoretical_monthly_qty)).toEqual([5, 3, 1]);
  });

  it("keeps a manual policy usable when formula inputs are not yet supplied", () => {
    const result = calculateSuggestion(makeRow({
      tests_per_box: 0,
      avg_patient_tests_per_month: 0,
      iqc_tests_per_month: 0,
      approved_monthly_target_boxes: 15,
      approved_order_qty_boxes: 7,
      approved_cycle_qty_boxes: 7,
      weekly_target: 0,
    }), NOW);
    const v5 = fields(result);

    expect(v5.theoretical_monthly_qty).toBeNull();
    expect(v5.policy_order_qty).toBe(7);
    expect(result.monthly_target_boxes).toBe(15);
    expect(result.planned_order_qty_boxes).toBe(7);
  });

  it("does not alias ISE consumables to virtual sodium, potassium, or chloride rows", () => {
    const itemIds = ["ISE BUFFER", "ISE REFERENCE", "ISE MID STANDARD", "SODIUM", "POTASSIUM", "CHLORIDE"];
    const results = itemIds.map((itemId) => calculateSuggestion(makeRow({
      item_id: itemId,
      name: itemId,
      approved_monthly_target_boxes: 2,
      approved_order_qty_boxes: 1,
      approved_cycle_qty_boxes: 1,
    }), NOW));

    expect(results.map((result) => result.item_id)).toEqual(itemIds);
    expect(new Set(results.map((result) => result.item_id)).size).toBe(itemIds.length);
  });

  it("uses live dispense history when the usage was recorded on three days spanning 21 or more", () => {
    const result = calculateSuggestion(makeRow({
      usage_daily_demand: 1,
      usage_record_days: 4,
      usage_span_days: 28,
      approved_monthly_target_boxes: 20,
      approved_order_qty_boxes: 10,
    }), NOW);
    const v5 = fields(result);

    expect(result.calculation_breakdown.demandSource).toBe("actual_dispense_history");
    expect(v5.confidence).toEqual(expect.stringMatching(/high|sufficient/i));
    expect(result.monthly_target_boxes).toBe(30);
    expect(v5.data_quality).toBeDefined();
  });

  it("falls back to the approved policy when the records span under 21 days", () => {
    const result = calculateSuggestion(makeRow({
      usage_daily_demand: 0.5,
      usage_record_days: 3,
      usage_span_days: 6,
      approved_monthly_target_boxes: 20,
      approved_order_qty_boxes: 10,
    }), NOW);
    const v5 = fields(result);

    expect(result.calculation_breakdown.demandSource).toBe("approved_policy");
    expect(result.monthly_target_boxes).toBe(20);
    expect(v5.confidence).toEqual(expect.stringMatching(/low|insufficient/i));
    expect(
      hasReason(result, /history|observation|confidence|7|ข้อมูล/i)
      || reasonText(v5.data_quality).some((reason) => /history|observation|confidence|7|ข้อมูล/i.test(reason)),
    ).toBe(true);
  });

  it("uses approved policy projection when there is no dispense history", () => {
    const result = calculateSuggestion(makeRow({
      usage_daily_demand: 0,
      usage_record_days: 0,
      usage_span_days: 0,
      approved_monthly_target_boxes: 12,
      approved_order_qty_boxes: 6,
    }), NOW);
    const v5 = fields(result);

    expect(result.calculation_breakdown.demandSource).toBe("approved_policy");
    expect(result.monthly_target_boxes).toBe(12);
    expect(v5.data_quality).toBeDefined();
    expect(
      hasReason(result, /history|dispense|usage|เบิก|ข้อมูล/i)
      || reasonText(v5.data_quality).some((reason) => /history|dispense|usage|เบิก|ข้อมูล/i.test(reason)),
    ).toBe(true);
  });

  it("uses FEFO and ignores already-expired lots", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 15,
      approved_order_qty_boxes: 7,
      inventory_lots: [
        { quantity: 100, exp_date: "2026-08-09" },
        { quantity: 2, exp_date: "2026-08-11" },
        { quantity: 11, exp_date: "2026-09-01" },
      ],
    }), NOW);

    expect(result.projected_balance_at_horizon).toBeGreaterThan(0);
    expect(result.projected_balance_at_horizon).toBeLessThan(10);
    expect(result.stockout_date).toBeNull();
    expect(result.expiry_assessment).toEqual({
      expired_qty_excluded: 100,
      expiring_within_horizon_qty: 2,
      nearest_expiry_date: "2026-08-11",
    });
  });

  it("counts an on-order lot with ETA in the projection", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 3,
      approved_order_qty_boxes: 2,
      inventory_lots: [{ quantity: 1, exp_date: "2026-12-31" }],
      on_order_lots: [{ quantity: 3, eta_date: "2026-08-12" }],
    }), NOW);

    expect(result.on_order_qty).toBe(3);
    expect(fields(result).dynamic_order_qty).toBe(0);
    expect(result.stockout_date).toBeNull();
  });

  it("does not treat an overdue unreceived PO as available stock", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 3,
      approved_order_qty_boxes: 2,
      inventory_lots: [],
      on_order_lots: [{ quantity: 3, eta_date: "2026-08-09" }],
    }), NOW);

    expect(result.on_order_qty).toBe(3);
    expect(result.overdue_on_order_qty).toBe(3);
    expect(fields(result).dynamic_order_qty).toBeGreaterThan(0);
    expect(result.suggested_order_qty).toBe(2);
    expect(fields(result).auto_selectable).toBe(false);
    expect(hasReason(result, /OVERDUE_OPEN_PURCHASE_ORDER|overdue|late/i)).toBe(true);
  });

  it("flags an open purchase order without ETA for manual review and excludes it from auto-selection", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 3,
      approved_order_qty_boxes: 2,
      inventory_lots: [{ quantity: 3, exp_date: "2026-12-31" }],
      committed_no_eta_qty: 10,
    }), NOW);

    expect(fields(result).auto_selectable).toBe(false);
    expect(hasReason(result, /eta|กำหนดส่ง|manual|ทบทวน/i)).toBe(true);
    expect(result.warnings.join(" ")).toMatch(/ETA/i);
  });

  it("does not order when non-expired stock covers the next cycle and lead-time horizon", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 30,
      approved_order_qty_boxes: 15,
      inventory_lots: [{ quantity: 50, exp_date: "2026-12-31" }],
    }), NOW);

    expect(fields(result).dynamic_order_qty).toBe(0);
    expect(result.suggested_order_qty).toBe(0);
  });

  it("marks a stockout before lead time as urgent", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 30,
      approved_order_qty_boxes: 15,
      inventory_lots: [{ quantity: 1, exp_date: "2026-12-31" }],
    }), NOW);

    expect(result.expedite_required).toBe(true);
    expect(fields(result).auto_selectable).toBe(true);
    expect(result.stockout_date).not.toBeNull();
    expect(hasReason(result, /lead|stockout|ขาด|เร่ง/i)).toBe(true);
  });

  it("rounds a dynamic result up to both the minimum and order multiple", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 2,
      approved_order_qty_boxes: 2,
      safety_stock_boxes: 2,
      min_order_qty_boxes: 4,
      order_multiple_boxes: 3,
      inventory_lots: [{ quantity: 1, exp_date: "2026-12-31" }],
    }), NOW);

    expect(fields(result).dynamic_order_qty).toBe(6);
    expect(fields(result).dynamic_order_qty % 3).toBe(0);
    expect(fields(result).dynamic_order_qty).toBeGreaterThanOrEqual(4);
  });

  it("reports the approved-vs-live variance and requests review at two boxes or twenty percent", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 30,
      approved_order_qty_boxes: 15,
      usage_daily_demand: 4,
      usage_record_days: 4,
      usage_span_days: 28,
      inventory_lots: [],
    }), NOW);
    const v5 = fields(result);

    expect(v5.dynamic_order_qty).toBeGreaterThan(v5.policy_order_qty);
    expect(v5.variance_abs_qty).toBeGreaterThanOrEqual(2);
    const variancePercent = v5.variance_percent <= 1 ? v5.variance_percent * 100 : v5.variance_percent;
    expect(variancePercent).toBeGreaterThanOrEqual(20);
    expect(hasReason(result, /variance|approved|policy|ทบทวน|ต่าง/i)).toBe(true);
  });

  it("requests review when the absolute difference is two boxes even below twenty percent", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 30,
      approved_order_qty_boxes: 12,
      review_days: 14,
      inventory_lots: [],
    }), NOW);
    const v5 = fields(result);
    expect(v5.dynamic_order_qty).toBe(14);
    expect(v5.variance_abs_qty).toBe(2);
    expect(v5.variance_percent).toBeCloseTo(16.67, 2);
    expect(hasReason(result, /POLICY_DYNAMIC_VARIANCE|variance|ทบทวน/i)).toBe(true);
  });

  it("requests review at twenty percent even when the difference is only one box", () => {
    const result = calculateSuggestion(makeRow({
      approved_monthly_target_boxes: 7.5,
      approved_order_qty_boxes: 5,
      inventory_lots: [],
    }), NOW);
    const v5 = fields(result);
    expect(v5.dynamic_order_qty).toBe(4);
    expect(v5.variance_abs_qty).toBe(1);
    expect(v5.variance_percent).toBe(20);
    expect(hasReason(result, /POLICY_DYNAMIC_VARIANCE|variance|ทบทวน/i)).toBe(true);
  });

  it.each([
    ["two recorded days", { usage_record_days: 2, usage_span_days: 40 }, false],
    ["a 20 day span", { usage_record_days: 3, usage_span_days: 20 }, false],
    ["three days over 21", { usage_record_days: 3, usage_span_days: 21 }, true],
  ])("live usage eligibility with %s", (_name, usage, eligible) => {
    const result = calculateSuggestion(makeRow({ usage_daily_demand: 1, ...usage }), NOW);
    expect(fields(result).data_quality).toMatchObject({ live_usage_eligible: eligible });
  });

  it.each([
    ["short history above the policy", { usage_daily_demand: 2, usage_record_days: 2, usage_span_days: 10 }, 60],
    ["short history below the policy", { usage_daily_demand: 0.1, usage_record_days: 2, usage_span_days: 10 }, 5],
    ["partial history below the policy", { usage_daily_demand: 0.1, usage_record_days: 3, usage_span_days: 30, usage_partial: true }, 5],
    ["partial history above the policy", { usage_daily_demand: 2, usage_record_days: 3, usage_span_days: 30, usage_partial: true }, 60],
    ["full history below the policy", { usage_daily_demand: 0.1, usage_record_days: 3, usage_span_days: 30 }, 3],
  ])("takes the higher of policy and measured demand when history is weak: %s", (_name, usage, monthly) => {
    expect(calculateSuggestion(makeRow(usage), NOW).monthly_target_boxes).toBeCloseTo(monthly, 5);
  });

  it("does not let stale refill history lower the demand, and says so", () => {
    const result = calculateSuggestion(makeRow({ usage_daily_demand: 0.1, usage_record_days: 3, usage_span_days: 30, usage_stale: true }), NOW);
    expect(result.monthly_target_boxes).toBe(5);
    expect(hasReason(result, /REFILL_HISTORY_STALE/)).toBe(true);
  });

  it("warns when part of the usage history could not be read", () => {
    const result = calculateSuggestion(makeRow({ usage_partial: true }), NOW);
    expect(hasReason(result, /REFILL_HISTORY_UNAVAILABLE/)).toBe(true);
  });

  it("surfaces excluded future-dated logs as a data-quality warning", () => {
    const result = calculateSuggestion(makeRow({
      future_dispense_log_count: 3,
      usage_daily_demand: 1,
      usage_record_days: 4,
      usage_span_days: 28,
    }), NOW);
    expect(fields(result).data_quality).toMatchObject({ future_dispense_log_count: 3 });
    expect(hasReason(result, /FUTURE_DISPENSE_LOGS_EXCLUDED|future/i)).toBe(true);
  });

  it("uses Bangkok calendar dates at the UTC day boundary", () => {
    const row = makeRow({
      approved_monthly_target_boxes: 30,
      approved_order_qty_boxes: 15,
      inventory_lots: [],
    });

    const beforeMidnight = calculateSuggestion(row, new Date("2026-08-10T16:59:59.000Z"));
    const afterMidnight = calculateSuggestion(row, new Date("2026-08-10T17:00:00.000Z"));

    expect(beforeMidnight.stockout_date).toBe("2026-08-10");
    expect(afterMidnight.stockout_date).toBe("2026-08-11");
  });
});
