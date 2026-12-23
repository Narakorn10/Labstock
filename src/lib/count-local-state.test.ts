import { describe, expect, it } from "vitest";
import { changedLotItems, countStorageKey, countWeekStart, parseDrafts, splitByDay } from "./count-local-state";
import type { LotSnapshot } from "./count-local-state";

const lot = (itemId: string, inventoryId: number, qty: number): LotSnapshot => ({ itemId, inventoryId, qty });

describe("countWeekStart", () => {
  it("returns the same day for Monday 00:00 Thai time", () => {
    expect(countWeekStart(new Date("2026-12-14T00:00:00+07:00"))).toBe("2026-12-14");
  });

  it("keeps Sunday night in the previous week", () => {
    expect(countWeekStart(new Date("2026-12-13T23:59:59+07:00"))).toBe("2026-12-07");
  });

  it("treats 2026-12-13T17:00:00Z as Monday 00:00 Thai time", () => {
    expect(countWeekStart(new Date("2026-12-13T17:00:00Z"))).toBe("2026-12-14");
  });

  it("treats 2026-12-13T16:59:59Z as Sunday 23:59:59 Thai time", () => {
    expect(countWeekStart(new Date("2026-12-13T16:59:59Z"))).toBe("2026-12-07");
  });

  it("returns that week's Monday for a mid-week Wednesday", () => {
    expect(countWeekStart(new Date("2026-12-16T12:00:00+07:00"))).toBe("2026-12-14");
  });

  it("crosses the year boundary", () => {
    expect(countWeekStart(new Date("2027-01-01T10:00:00+07:00"))).toBe("2026-12-28");
  });
});

describe("countStorageKey", () => {
  const wednesday = new Date("2026-12-16T12:00:00+07:00");
  const nextWeek = new Date("2026-12-23T12:00:00+07:00");

  it("builds the documented key", () => {
    expect(countStorageKey("somchai", wednesday)).toBe("labstock_counts:somchai:2026-12-14");
  });

  it("trims and lowercases the username", () => {
    expect(countStorageKey("  Somchai ", wednesday)).toBe(countStorageKey("somchai", wednesday));
  });

  it("encodes the username so it cannot collide with the separators", () => {
    expect(countStorageKey("a:b", wednesday)).toBe("labstock_counts:a%3Ab:2026-12-14");
    expect(countStorageKey("som chai", wednesday)).toBe("labstock_counts:som%20chai:2026-12-14");
    expect(countStorageKey("a:b", wednesday)).not.toBe(countStorageKey("a", wednesday));
    expect(countStorageKey("a:b", wednesday)).not.toBe(countStorageKey("a", nextWeek));
  });

  it("throws for an empty username", () => {
    expect(() => countStorageKey("", wednesday)).toThrowError("username required");
  });

  it("throws for a blank username", () => {
    expect(() => countStorageKey("   ", wednesday)).toThrowError("username required");
  });
});

describe("changedLotItems", () => {
  it("returns [] for identical snapshots", () => {
    const snapshot = [lot("A-1", 1, 5), lot("A-1", 2, 3)];
    expect(changedLotItems(snapshot, [lot("A-1", 1, 5), lot("A-1", 2, 3)])).toEqual([]);
  });

  it("ignores the order of entries", () => {
    expect(changedLotItems([lot("A-1", 1, 5), lot("A-1", 2, 3)], [lot("A-1", 2, 3), lot("A-1", 1, 5)])).toEqual([]);
  });

  it("detects a qty change", () => {
    expect(changedLotItems([lot("A-1", 1, 5)], [lot("A-1", 1, 7)])).toEqual(["A-1"]);
  });

  it("detects an added lot", () => {
    expect(changedLotItems([lot("A-1", 1, 5)], [lot("A-1", 1, 5), lot("A-1", 2, 1)])).toEqual(["A-1"]);
  });

  it("detects a removed lot", () => {
    expect(changedLotItems([lot("A-1", 1, 5), lot("A-1", 2, 1)], [lot("A-1", 1, 5)])).toEqual(["A-1"]);
  });

  it("treats an item present only in after as changed", () => {
    expect(changedLotItems([], [lot("NEW-1", 1, 1)])).toEqual(["NEW-1"]);
  });

  it("treats an item present only in before as changed", () => {
    expect(changedLotItems([lot("OLD-1", 1, 1)], [])).toEqual(["OLD-1"]);
  });

  it("compares item ids case-insensitively", () => {
    expect(changedLotItems([lot("RG-1", 1, 5)], [lot("rg-1", 1, 5)])).toEqual([]);
    expect(changedLotItems([lot("RG-1", 1, 5)], [lot("rg-1", 1, 6)])).toEqual(["RG-1"]);
    expect(changedLotItems([lot("RG-1", 1, 5), lot("rg-1", 2, 1)], [lot("rg-1", 1, 5), lot("RG-1", 2, 1)])).toEqual([]);
  });

  it("returns the casing of the first occurrence", () => {
    expect(changedLotItems([lot("a-1", 1, 5), lot("A-1", 2, 1)], [lot("A-1", 1, 9)])).toEqual(["a-1"]);
    expect(changedLotItems([], [lot("New-1", 1, 1)])).toEqual(["New-1"]);
  });

  it("sorts and de-duplicates the result", () => {
    const before = [lot("b-1", 1, 1), lot("c-1", 1, 1), lot("a-1", 1, 1), lot("a-1", 1, 1)];
    const after = [lot("b-1", 1, 2), lot("c-1", 1, 2), lot("a-1", 1, 2), lot("a-1", 1, 2)];
    expect(changedLotItems(before, after)).toEqual(["a-1", "b-1", "c-1"]);
  });

  it("uses a 1e-9 tolerance for qty", () => {
    expect(changedLotItems([lot("A-1", 1, 5)], [lot("A-1", 1, 5.0000000001)])).toEqual([]);
    expect(changedLotItems([lot("A-1", 1, 5)], [lot("A-1", 1, 5.1)])).toEqual(["A-1"]);
  });
});

describe("parseDrafts", () => {
  it("reads saved counts with their day", () => {
    expect(parseDrafts('{"a":{"qty":5,"countedOn":"2026-12-21"}}')).toEqual({ a: { qty: 5, countedOn: "2026-12-21" } });
    expect(parseDrafts('{"a":{"qty":null,"countedOn":"2026-12-21","refilled":true}}')).toEqual({ a: { qty: null, countedOn: "2026-12-21", refilled: true } });
  });
  it("ignores anything it cannot trust", () => {
    expect(parseDrafts(null)).toEqual({});
    expect(parseDrafts("{bad")).toEqual({});
    expect(parseDrafts("null")).toEqual({});
    expect(parseDrafts('{"a":5,"b":{"qty":2},"c":{"qty":-1,"countedOn":"2026-12-21"},"d":{"qty":null,"countedOn":"2026-12-21"}}')).toEqual({});
  });
});

describe("splitByDay", () => {
  it("separates today's counts from earlier ones", () => {
    expect(splitByDay([{ id: "a", countedOn: "2026-12-21" }, { id: "b", countedOn: "2026-12-24" }], "2026-12-24"))
      .toEqual({ today: [{ id: "b", countedOn: "2026-12-24" }], earlier: [{ id: "a", countedOn: "2026-12-21" }] });
  });
});
