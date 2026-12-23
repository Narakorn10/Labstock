import { describe, expect, it } from "vitest";
import { inGroup, keepAvailable, machineGroups, nextPendingId, parseCountInput, splitByUse, stepCount, toggle, typeCount, typeGroups } from "./count-entry";

const items = [
  { itemId: "a", machineType: "AU 5800", reagentType: "Chemistry" },
  { itemId: "b", machineType: "AU 5800", reagentType: "Calibrator" },
  { itemId: "c", machineType: "DXI 800", reagentType: "Calibrator" },
  { itemId: "d", machineType: "", reagentType: "Cup" },
];

describe("groups", () => {
  it("splits reagents that are counted from those dispensed during work", () => {
    expect(splitByUse([{ itemId: "A" }, { itemId: "b" }], ["a"])).toEqual({ count: [{ itemId: "A" }], dispense: [{ itemId: "b" }] });
  });
  it("counts progress per machine and per type", () => {
    expect(machineGroups(items, new Set(["a"]))).toEqual([
      { key: "AU 5800", counted: 1, total: 2 }, { key: "DXI 800", counted: 0, total: 1 }, { key: "อื่นๆ", counted: 0, total: 1 }]);
    expect(typeGroups(items, ["DXI 800"], new Set())).toEqual([{ key: "Calibrator", counted: 0, total: 1 }]);
    expect(typeGroups(items, ["AU 5800", "DXI 800"], new Set(["c"]))).toEqual([{ key: "Calibrator", counted: 1, total: 2 }, { key: "Chemistry", counted: 0, total: 1 }]);
  });
  it("filters by machine and type", () => {
    expect(items.filter((i) => inGroup(i, ["AU 5800"], ["Calibrator"])).map((i) => i.itemId)).toEqual(["b"]);
    expect(items.filter((i) => inGroup(i, ["AU 5800", "DXI 800"], ["Calibrator", "Chemistry"])).map((i) => i.itemId)).toEqual(["a", "b", "c"]);
    expect(items.filter((i) => inGroup(i, [], []))).toHaveLength(4);
    expect(inGroup(items[3], ["อื่นๆ"], [])).toBe(true);
  });
  it("selects several choices at once and drops those that no longer exist", () => {
    expect(toggle(["a"], "b")).toEqual(["a", "b"]);
    expect(toggle(["a", "b"], "a")).toEqual(["b"]);
    expect(keepAvailable(["Cup", "Calibrator"], [{ key: "Calibrator", counted: 0, total: 1 }])).toEqual(["Calibrator"]);
  });
});

describe("entry", () => {
  it("accepts whole numbers only", () => {
    expect(parseCountInput("")).toBe("");
    expect(parseCountInput("12")).toBe(12);
    expect(parseCountInput("2.5")).toBeNull();
    expect(parseCountInput("-3")).toBeNull();
    expect(parseCountInput("10000")).toBeNull();
  });
  it("never turns a rejected entry into another number while it is typed key by key", () => {
    const typed = (keys: string) => [...keys].reduce((box, key) => typeCount(box.text + key), typeCount(""));
    expect(typed("12")).toEqual({ text: "12", actual: 12, invalid: false });
    expect(typed("2.5")).toEqual({ text: "2.5", actual: "", invalid: true });
    expect(typed("1-2")).toEqual({ text: "1-2", actual: "", invalid: true });
    expect(typed("8851234567890")).toEqual({ text: "8851234567890", actual: "", invalid: true });
    expect(typeCount("")).toEqual({ text: "", actual: "", invalid: false });
  });
  it("steps without going below zero", () => {
    expect(stepCount("", 1)).toBe(1);
    expect(stepCount("", -1)).toBe(0);
    expect(stepCount(0, -1)).toBe(0);
    expect(stepCount(9999, 1)).toBe(9999);
  });
  it("finds the next uncounted row and wraps", () => {
    expect(nextPendingId(["a", "b", "c"], "a", new Set(["a", "b"]))).toBe("c");
    expect(nextPendingId(["a", "b"], "b", new Set(["b"]))).toBe("a");
    expect(nextPendingId(["a"], "a", new Set(["a"]))).toBeNull();
    expect(nextPendingId(["a", "b"], "a", new Set())).toBe("b");
  });
});
