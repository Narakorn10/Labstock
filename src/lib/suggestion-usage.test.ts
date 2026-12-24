import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: vi.fn() }));

import type { CountEvent } from "./real-usage";
import { summarizeUsage } from "./suggestion-usage";

const TODAY = "2026-08-31";
const ago = (days: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const direct = (daysAgo: number, qty: number, itemId = "A") => ({ itemId, date: ago(daysAgo), qty });
const count = (daysAgo: number, qty: number, itemId = "A"): CountEvent => ({
  itemId, name: itemId, date: ago(daysAgo), qty, kind: qty > 0 ? "refill" : "zero",
});
const run = (input: Partial<Parameters<typeof summarizeUsage>[0]>) =>
  summarizeUsage({ today: TODAY, direct: [], refills: [], unrecorded: [], ...input }).get("a");

describe("summarizeUsage", () => {
  it("spreads a refill over the period before the count and ends the window the day before the last count", () => {
    // counted 29, 15 and 1 days ago; 14 boxes at each of the last two counts = 1 a day over 28 days
    const usage = run({ refills: [count(29, 0), count(15, 14), count(1, 14)] })!;
    expect(usage.dailyDemand).toBeCloseTo(1, 5);
    expect(usage.recordDays).toBe(2);
    expect(usage.spanDays).toBe(15);
  });

  it("adds direct dispense up to today on top of the refill share", () => {
    const usage = run({ direct: [direct(20, 7), direct(2, 7)], refills: [count(29, 0), count(1, 28)] })!;
    expect(usage.dailyDemand).toBeCloseTo(1 + 14 / 30, 5); // refill 28 over 28 days, direct 14 over 30
    expect(usage.recordDays).toBe(3);
    expect(usage.spanDays).toBe(20);
  });

  it("counts direct dispense made after the last count", () => {
    const usage = run({ direct: [direct(0, 60)], refills: [count(29, 0), count(1, 28)] })!;
    expect(usage.dailyDemand).toBeCloseTo(1 + 60 / 30, 5);
  });

  it.each([14, 15, 29])("does not dilute refills with the %i days since the last count", (last) => {
    const usage = run({ refills: [0, 1, 2, 3].map((week) => count(last + week * 7, 7)) })!;
    expect(usage.dailyDemand).toBeCloseTo(1, 5);
  });

  it("drops refills when the last count is older than 60 days", () => {
    expect(run({ refills: [count(70, 14)] })).toBeUndefined();
  });

  it("flags history as stale when refills are too old to use, so it cannot lower the demand", () => {
    const direct3 = [direct(1, 1), direct(15, 1), direct(30, 1)];
    expect(run({ direct: direct3, refills: [count(66, 7), count(59, 7)] })!.stale).toBe(false);
    expect(run({ direct: direct3, refills: [count(67, 7), count(60, 7)] })!.stale).toBe(true);
  });

  it("never divides refills by fewer than 21 days", () => {
    expect(run({ refills: [count(1, 21)] })!.dailyDemand).toBeCloseTo(1, 5);
  });

  it("averages refills from the first count in the window, including counts that needed nothing", () => {
    const zeros = [49, 42, 35, 28, 21, 14, 7].map((days) => count(days + 1, 0));
    const usage = run({ refills: [...zeros, count(1, 7)] })!;
    expect(usage.dailyDemand).toBeCloseTo(0.6 * (7 / 30), 5); // 49 days: weighted, all of it in the last 30
  });

  it("never divides thin direct history by fewer than 21 days", () => {
    expect(run({ direct: [direct(0, 21)] })!.dailyDemand).toBeCloseTo(1, 5);
  });

  it("never divides a first central count by fewer than 21 days", () => {
    expect(run({ unrecorded: [count(1, 21)] })!.dailyDemand).toBeCloseTo(1, 5);
  });

  it("weights the last 30 days at 60% when at least 14 older days exist", () => {
    const usage = run({ direct: [direct(59, 30), direct(0, 30)] })!;
    expect(usage.dailyDemand).toBeCloseTo(0.6 * (30 / 30) + 0.4 * (30 / 30), 5);
    const skewed = run({ direct: [direct(59, 30), direct(0, 60)] })!;
    expect(skewed.dailyDemand).toBeCloseTo(0.6 * 2 + 0.4 * 1, 5);
    expect(skewed.spanDays).toBe(60);
  });

  it("uses a plain average when the older part is under 14 days", () => {
    const usage = run({ direct: [direct(30, 31), direct(0, 0.0001)] })!;
    expect(usage.dailyDemand).toBeCloseTo(31.0001 / 31, 5);
  });

  it("drops dispense older than 60 days", () => {
    expect(run({ direct: [direct(60, 99)] })).toBeUndefined();
  });

  it("spreads unrecorded central-count shortages the same way", () => {
    const usage = run({ unrecorded: [count(31, 0), count(1, 30)] })!;
    expect(usage.dailyDemand).toBeCloseTo(1, 5);
  });

  it("matches item ids regardless of case", () => {
    const usage = run({ direct: [direct(5, 1, "a")], refills: [count(29, 0, "A"), count(1, 28, "A")] })!;
    expect(usage.recordDays).toBe(2);
  });
});
