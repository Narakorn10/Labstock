import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countRunCleared, countRunFinished, countRunOpened, countRunTiming, countRunTouched, createCartTimer, MAX_TIMING_MS, newRun, parseTiming, runTiming, touchRun } from "./work-timing";

const VALID = { runId: "run-1", sinceOpenMs: 5000, sinceFirstItemMs: 3000, longestGapMs: 1000 };

describe("runTiming", () => {
  it("measures from the opening and from the first item, with the longest pause", () => {
    let run = newRun(1000, "r");
    run = touchRun(run, 4000);
    run = touchRun(run, 9000);
    run = touchRun(run, 10_000);
    expect(runTiming(run, 12_000)).toEqual({ runId: "r", sinceOpenMs: 11_000, sinceFirstItemMs: 8000, longestGapMs: 5000 });
  });

  it("counts a pause that is still going on when the user confirms", () => {
    expect(runTiming(touchRun(newRun(0, "r"), 1000), 61_000).longestGapMs).toBe(60_000);
  });
});

describe("parseTiming", () => {
  it("keeps the known fields only", () => {
    expect(parseTiming({ ...VALID, pin: "1234" })).toEqual(VALID);
    expect(parseTiming({ ...VALID, sinceOpenMs: null })).toEqual({ ...VALID, sinceOpenMs: null });
  });

  it.each([
    ["nothing", undefined], ["null", null], ["text", "x"], ["a list", [1]], ["no run id", { ...VALID, runId: undefined }],
    ["free text as run id", { ...VALID, runId: "hello world" }], ["a long run id", { ...VALID, runId: "a".repeat(65) }],
    ["a negative time", { ...VALID, sinceOpenMs: -1 }], ["over a day", { ...VALID, sinceFirstItemMs: MAX_TIMING_MS + 1 }],
    ["a fraction", { ...VALID, longestGapMs: 1.5 }], ["a number as text", { ...VALID, sinceOpenMs: "5" }],
    ["no start at all", { ...VALID, sinceOpenMs: null, sinceFirstItemMs: null }],
  ])("drops %s", (_name, raw) => {
    expect(parseTiming(raw)).toBeUndefined();
  });
});

describe("createCartTimer", () => {
  it("gives the second dispense on an open page its own run without an opening time", () => {
    let now = 0;
    const timer = createCartTimer(() => now);
    timer.opened();
    now = 2000; timer.opened(); // a repeated mount keeps the first time
    now = 3000; timer.cartChanged(1);
    now = 5000;
    const first = timer.timing()!;
    expect(first).toMatchObject({ sinceOpenMs: 5000, sinceFirstItemMs: 2000 });
    expect(timer.timing()).toEqual(first); // a retry after a failed submit is the same run
    timer.finished();
    now = 100_000; timer.cartChanged(1);
    now = 101_000;
    const second = timer.timing()!;
    expect(second).toMatchObject({ sinceOpenMs: null, sinceFirstItemMs: 1000 });
    expect(second.runId).not.toBe(first.runId);
  });

  it("starts the clock again when the cart is emptied, but keeps the opening time", () => {
    let now = 0;
    const timer = createCartTimer(() => now);
    timer.opened();
    now = 1000; timer.cartChanged(1);
    now = 2000; timer.cartChanged(0);
    now = 500_000; timer.cartChanged(1);
    now = 501_000;
    expect(timer.timing()).toMatchObject({ sinceOpenMs: 501_000, sinceFirstItemMs: 1000, longestGapMs: 1000 });
  });

  it("never throws", () => {
    const timer = createCartTimer(() => { throw new Error("clock"); });
    expect(() => { timer.opened(); timer.cartChanged(1); timer.finished(); }).not.toThrow();
    expect(timer.timing()).toBeUndefined();
  });
});

describe("count run", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("survives a reload and keeps one run for the day", () => {
    countRunOpened("Mam", "2026-12-28", 1000);
    countRunTouched("Mam", "2026-12-28", 5000);
    countRunOpened("mam ", "2026-12-28", 9000);
    const first = countRunTiming("Mam", "2026-12-28", 11_000)!;
    expect(first).toMatchObject({ sinceOpenMs: 10_000, sinceFirstItemMs: 6000 });
    expect(countRunTiming("Mam", "2026-12-28", 12_000)!.runId).toBe(first.runId);
  });

  it("gives a second count after a refill its own run, but not the rest of the first count", () => {
    countRunOpened("mam", "2026-12-28", 0);
    countRunTouched("mam", "2026-12-28", 1000);
    const first = countRunTiming("mam", "2026-12-28", 5000)!;
    countRunFinished("mam", "2026-12-28");
    expect(countRunTiming("mam", "2026-12-28", 6000)!.runId).toBe(first.runId);
    countRunTouched("mam", "2026-12-28", 900_000);
    countRunTouched("mam", "2026-12-28", 901_000);
    const second = countRunTiming("mam", "2026-12-28", 902_000)!;
    expect(second).toMatchObject({ sinceOpenMs: null, sinceFirstItemMs: 2000 });
    expect(second.runId).not.toBe(first.runId);
  });

  it("starts the clock again when all counts are cleared, but keeps the opening time", () => {
    countRunOpened("mam", "2026-12-28", 0);
    countRunTouched("mam", "2026-12-28", 1000);
    countRunCleared("mam", "2026-12-28");
    countRunTouched("mam", "2026-12-28", 50_000);
    expect(countRunTiming("mam", "2026-12-28", 60_000)).toMatchObject({ sinceOpenMs: 60_000, sinceFirstItemMs: 10_000 });
  });

  it("starts again on another day and for another user", () => {
    countRunOpened("mam", "2026-12-28", 1000);
    expect(countRunTiming("mam", "2026-12-29", 2000)).toBeUndefined();
    expect(countRunTiming("other", "2026-12-28", 2000)).toBeUndefined();
  });

  it("ignores broken storage", () => {
    store.set("labstock_count_run:mam:2026-12-28", "{oops");
    expect(countRunTiming("mam", "2026-12-28")).toBeUndefined();
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } });
    expect(() => { countRunOpened("mam", "2026-12-28"); countRunTouched("mam", "2026-12-28"); }).not.toThrow();
    expect(countRunTiming("mam", "2026-12-28")).toBeUndefined();
  });
});
