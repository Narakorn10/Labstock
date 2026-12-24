import { describe, expect, it } from "vitest";
import { countedAgo, editDraft, emptyDraft, evaluateRow, oldestFirst } from "./central-count-view";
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
