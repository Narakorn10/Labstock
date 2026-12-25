import { describe, expect, it } from "vitest";
import { countedAgo, draftsKey, editDraft, emptyDraft, evaluateRow, groupRows, lotSummary, oldestFirst, parseDrafts, saveInChunks, shownCuts, stepBoxes } from "./central-count-view";
import type { RefillLot } from "./refill-allocation";

const today = "2026-12-24";
const lots: RefillLot[] = [
  { inventoryId: 1, lotNo: "L1", expDate: "2027-01-01", receivedOn: "2026-09-01", qty: 3 },
  { inventoryId: 2, lotNo: "L2", expDate: "2027-06-01", receivedOn: "2026-11-01", qty: 7 },
];
const run = (patch: Partial<ReturnType<typeof emptyDraft>>, stock = lots) => evaluateRow("R1", stock, { ...emptyDraft(), ...patch }, today);

describe("evaluateRow", () => {
  it("is empty until a number is typed", () => expect(run({}).status).toBe("empty"));
  it("keeps 2.5 and a scanned barcode out", () => {
    expect(run({ text: "2.5" }).status).toBe("bad");
    expect(run({ text: "8850001112223" }).status).toBe("bad");
  });
  it("is ready at once when the count matches", () => {
    expect(run({ text: "10" })).toMatchObject({ status: "ready", diff: 0, entry: { itemId: "R1", countedQty: 10, reason: null, changes: [] } });
  });
  it("asks for a reason on a shortage, then sends the lots the user saw", () => {
    expect(run({ text: "8" }).status).toBe("need_reason");
    expect(run({ text: "8", reason: "UNRECORDED_USE" })).toMatchObject({
      status: "ready", diff: -2,
      entry: { changes: [{ inventoryId: 1, delta: -2 }], expectedLots: [{ inventoryId: 1, qty: 3 }, { inventoryId: 2, qty: 7 }] },
    });
  });
  it("takes from the picked lot first and spills over when it is not enough", () => {
    expect(run({ text: "8", reason: "UNRECORDED_USE", lotId: 2 }).entry?.changes).toEqual([{ inventoryId: 2, delta: -2 }]);
    expect(run({ text: "5", reason: "UNRECORDED_USE", lotId: 1 }).entry?.changes).toEqual([{ inventoryId: 1, delta: -3 }, { inventoryId: 2, delta: -2 }]);
  });
  it("puts a surplus on the picked lot without a reason", () => {
    expect(run({ text: "12" }).entry?.changes).toEqual([{ inventoryId: 2, delta: 2 }]);
    expect(run({ text: "12", lotId: 1 }).entry?.changes).toEqual([{ inventoryId: 1, delta: 2 }]);
  });
  it("cannot add stock to a reagent without any lot", () => expect(run({ text: "1" }, []).status).toBe("no_lot"));
});

describe("a shortage split by hand across lots", () => {
  const cut = (text: string, cuts: Record<string, string>) => run({ text, reason: "UNRECORDED_USE", cuts });
  it("sends exactly the amounts typed per lot", () => {
    expect(cut("7", { "1": "1", "2": "2" })).toMatchObject({ status: "ready", diff: -3, entry: { changes: [{ inventoryId: 1, delta: -1 }, { inventoryId: 2, delta: -2 }] } });
    expect(cut("7", { "1": "", "2": "3" }).entry?.changes).toEqual([{ inventoryId: 2, delta: -3 }]);
  });
  it("is not ready until the amounts add up to the shortage, and says how far off", () => {
    expect(cut("7", { "1": "1", "2": "1" })).toMatchObject({ status: "split", remaining: 1 });
    expect(cut("7", { "1": "2", "2": "2" })).toMatchObject({ status: "split", remaining: -1 });
  });
  it("flags a lot that has fewer boxes than typed", () => {
    expect(cut("5", { "1": "5", "2": "0" })).toMatchObject({ status: "split", remaining: 0, over: [1] });
  });
  it("rejects text that is not a whole number", () => expect(cut("7", { "1": "1.5", "2": "1" }).status).toBe("bad"));
  it("still needs a reason before any split counts", () => expect(run({ text: "7", cuts: { "1": "1", "2": "2" } }).status).toBe("need_reason"));
  it("shows the rule's split until the user types their own, and forgets theirs when the number changes", () => {
    expect(shownCuts(lots, 5, { ...emptyDraft(), reason: "UNRECORDED_USE" }, today)).toEqual({ "1": "3", "2": "2" });
    expect(shownCuts(lots, 5, { ...emptyDraft(), cuts: { "1": "1" } }, today)).toEqual({ "1": "1", "2": "" });
    const counted7 = editDraft(emptyDraft(), { ...emptyDraft(), text: "7" }, lots);
    const typed = editDraft(counted7, { ...counted7, cuts: { "1": "1" } }, lots);
    expect(editDraft(typed, { ...typed, text: "6" }, lots).cuts).toBeUndefined();
    expect(editDraft(typed, { ...typed, reason: "COUNT_ERROR" }, lots).cuts).toEqual({ "1": "1" });
  });
});

describe("a number typed against older stock", () => {
  const after: RefillLot[] = [{ ...lots[1] }];
  const counted = editDraft(emptyDraft(), { ...emptyDraft(), text: "8", reason: "UNRECORDED_USE" }, lots);

  it("is never ready once the stock is different", () => {
    expect(evaluateRow("R1", after, counted, today)).toEqual({ status: "changed", diff: 0 });
  });
  it("keeps the stock it was typed against when only the reason or lot changes", () => {
    const picked = editDraft(counted, { ...counted, lotId: 2 }, after);
    expect(evaluateRow("R1", after, picked, today).status).toBe("changed");
  });
  it("is counted afresh when a number is typed again", () => {
    const again = editDraft(counted, { ...counted, text: "7" }, after);
    expect(evaluateRow("R1", after, again, today)).toMatchObject({ status: "ready", diff: 0 });
  });
});

describe("a system quantity with decimals", () => {
  const half: RefillLot[] = [{ ...lots[0], qty: 7.5 }];
  it("can be confirmed as matching", () => {
    expect(run({ text: "7.5" }, half)).toMatchObject({ status: "ready", diff: 0, entry: { countedQty: 7.5, changes: [] } });
    expect(run({ text: "6.5" }, half).status).toBe("bad");
  });
  it("steps to whole boxes", () => {
    expect([stepBoxes(7.5, 1), stepBoxes(7.5, -1), stepBoxes(7, 1), stepBoxes(7, -1), stepBoxes(0, -1)]).toEqual([8, 7, 8, 6, 0]);
  });
});

describe("typed numbers kept on the device", () => {
  const drafts = { R1: { text: "8", reason: null, lotId: null, seen: [{ inventoryId: 1, qty: 3 }] } };
  it("is kept per user and per Thai day", () => {
    expect(draftsKey("Ann", "2026-12-24")).toBe("labstock_central_count:ann:2026-12-24");
  });
  it("comes back as typed, and drops anything unreadable or without the stock it was typed against", () => {
    expect(parseDrafts(JSON.stringify(drafts))).toEqual(drafts);
    expect(parseDrafts(JSON.stringify({ R1: { text: "8" }, R2: 5 }))).toEqual({});
    expect(parseDrafts("{oops")).toEqual({});
    expect(parseDrafts(null)).toEqual({});
  });
});

describe("saveInChunks", () => {
  const entries = Array.from({ length: 60 }, (_, i) => i);
  it("sends everything in small requests", async () => {
    const sizes: number[] = [];
    const outcome = await saveInChunks(entries, async (chunk) => { sizes.push(chunk.length); return chunk; }, () => undefined, 25);
    expect(sizes).toEqual([25, 25, 10]);
    expect(outcome.results).toHaveLength(60);
    expect(outcome.error).toBeNull();
  });
  it("keeps the results already saved when a later request fails", async () => {
    let calls = 0;
    const progress: number[] = [];
    const outcome = await saveInChunks(entries, async (chunk) => { if (++calls === 2) throw new Error("timeout"); return chunk; }, (done) => progress.push(done), 25);
    expect(outcome.results).toHaveLength(25);
    expect((outcome.error as Error).message).toBe("timeout");
    expect(calls).toBe(2);
    expect(progress).toEqual([25]);
  });
});

describe("ordering and age", () => {
  it("lists never counted first, then the longest ago", () => {
    const items = [{ itemId: "a", name: "A" }, { itemId: "b", name: "B" }, { itemId: "c", name: "C" }];
    expect(oldestFirst(items, { a: "2026-12-20T00:00:00Z", c: "2026-12-01T00:00:00Z" }).map((item) => item.itemId)).toEqual(["b", "c", "a"]);
  });
  it("says how long ago in Thai calendar days", () => {
    expect(countedAgo(undefined, today)).toBe("ยังไม่เคยนับคลัง");
    expect(countedAgo("2026-12-23T18:00:00Z", today)).toBe("นับคลังวันนี้");
    expect(countedAgo("2026-12-14T05:00:00Z", today)).toBe("ยังไม่ได้นับคลัง 10 วัน");
  });
});

describe("groupRows", () => {
  const row = (itemId: string, machineType: string, reagentType: string, status: "ready" | "empty" | "need_reason" = "empty") =>
    ({ itemId, item: { machineType, reagentType }, result: { status } });
  const shape = (groups: ReturnType<typeof groupRows<ReturnType<typeof row>>>) =>
    groups.map((machine) => [machine.machine, machine.types.map((type) => [type.type, type.rows.map((r) => r.itemId)])]);

  it("puts machine, then type, both by name, and keeps the given order inside a type", () => {
    const groups = groupRows([row("3", "XN", "Reagent"), row("1", "AU", "Control"), row("2", "XN", "Calibrator"), row("4", "XN", "Reagent")]);
    expect(shape(groups)).toEqual([
      ["AU", [["Control", ["1"]]]],
      ["XN", [["Calibrator", ["2"]], ["Reagent", ["3", "4"]]]],
    ]);
  });
  it("puts a missing machine or type under อื่นๆ, last", () => {
    const groups = groupRows([row("1", "  ", ""), row("2", "โคบาส", "Reagent"), row("3", "AU", ""), row("4", "AU", "ยา")]);
    expect(groups.map((g) => g.machine)).toEqual(["โคบาส", "AU", "อื่นๆ"]);
    expect(groups[1].types.map((t) => t.type)).toEqual(["ยา", "อื่นๆ"]);
  });
  it("counts only rows that are ready to save", () => {
    const [machine] = groupRows([row("1", "AU", "A", "ready"), row("2", "AU", "A", "need_reason"), row("3", "AU", "B", "ready"), row("4", "AU", "B")]);
    expect(machine).toMatchObject({ counted: 2, total: 4 });
    expect(machine.types.map((t) => [t.counted, t.total])).toEqual([[1, 2], [1, 2]]);
  });
  it("is empty for no rows", () => expect(groupRows([])).toEqual([]));
});

describe("a surplus split into lots, including new ones", () => {
  const fresh = (patch: Partial<{ lotNo: string; expDate: string; qty: string }> = {}) => ({ lotNo: "N1", expDate: "2027-12-31", qty: "2", ...patch });
  it("still puts an untouched surplus on the latest lot", () => expect(run({ text: "12" }).entry).toMatchObject({ changes: [{ inventoryId: 2, delta: 2 }] }));
  it("splits across existing lots as typed", () => {
    expect(run({ text: "13", cuts: { "1": "1", "2": "2" } }).entry?.changes).toEqual([{ inventoryId: 1, delta: 1 }, { inventoryId: 2, delta: 2 }]);
    expect(run({ text: "13", cuts: { "1": "1" } })).toMatchObject({ status: "split", remaining: 2 });
  });
  it("sends a new lot, alone or with existing ones", () => {
    expect(run({ text: "12", newLots: [fresh()] })).toMatchObject({ status: "ready", entry: { changes: [], newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: 2 }] } });
    expect(run({ text: "13", cuts: { "1": "1" }, newLots: [fresh()] }).entry).toMatchObject({ changes: [{ inventoryId: 1, delta: 1 }], newLots: [{ qty: 2 }] });
  });
  it("lets a reagent without any lot take a new one", () => expect(run({ text: "2", newLots: [fresh()] }, []).status).toBe("ready"));
  it("waits for a complete, real, unique new lot", () => {
    for (const bad of [fresh({ lotNo: "  " }), fresh({ expDate: "" }), fresh({ expDate: "2027-02-30" }), fresh({ expDate: "2570-01-01" })]) {
      expect(run({ text: "12", newLots: [bad] }).status).toBe("lot_info");
    }
    expect(run({ text: "12", newLots: [fresh({ qty: "1" }), fresh({ qty: "1", lotNo: "n1" })] }).status).toBe("lot_info");
  });
  it("ignores new lots once the count is no longer a surplus", () => expect(run({ text: "10", newLots: [fresh()] }).entry).toMatchObject({ changes: [] }));
  it("leaves existing boxes blank when a new lot is being added", () => expect(shownCuts(lots, 12, { ...emptyDraft(), newLots: [fresh()] }, today)).toEqual({ "1": "", "2": "" }));
  it("keeps the typed new lot when the number changes, and drops a broken saved draft", () => {
    const typed = { ...emptyDraft(), text: "12", newLots: [fresh()], seen: [] };
    expect(editDraft(typed, { ...typed, text: "13" }, lots).newLots).toEqual([fresh()]);
    expect(parseDrafts(JSON.stringify({ a: typed, b: { ...typed, newLots: "x" } }))).toEqual({ a: typed });
  });
});

describe("lotSummary", () => {
  it("names every lot that changes, existing and new", () => {
    const entry = run({ text: "15", cuts: { "2": "2" }, newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: "3" }] }).entry!;
    expect(lotSummary(lots, entry)).toEqual(["Lot L2 (2)", "Lot ใหม่ N1 (3)"]);
    expect(lotSummary(lots, entry, true)[1]).toBe("Lot ใหม่ N1 · หมดอายุ 2027-12-31 (3)");
    expect(lotSummary(lots, run({ text: "8", reason: "COUNT_ERROR" }).entry!)).toEqual(["Lot L1 (2)"]);
  });
});
