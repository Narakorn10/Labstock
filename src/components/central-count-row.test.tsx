import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptyDraft, evaluateRow } from "@/lib/central-count-view";
import type { RefillLot } from "@/lib/refill-allocation";
import CentralCountRow from "./central-count-row";

const lots: RefillLot[] = [
  { inventoryId: 1, lotNo: "L1", expDate: "2027-01-01", receivedOn: "2026-09-01", qty: 3 },
  { inventoryId: 2, lotNo: "L2", expDate: "2027-06-01", receivedOn: "2026-11-01", qty: 7 },
];
const html = (patch: Partial<ReturnType<typeof emptyDraft>>, stock = lots, note?: string, minThreshold = 2) => {
  const draft = { ...emptyDraft(), ...patch };
  return renderToStaticMarkup(
    <CentralCountRow itemId="R1" name="GLUCOSE" unit="กล่อง" minThreshold={minThreshold} lots={stock} draft={draft} result={evaluateRow("R1", stock, draft, "2026-12-24")} age="ยังไม่เคยนับคลัง" note={note} onChange={() => undefined} />,
  );
};

describe("CentralCountRow", () => {
  it("colours the system quantity and says why, not by colour alone", () => {
    const ok = html({});
    expect(ok).toContain("text-ok");
    expect(ok).not.toContain("ใกล้หมด");
    for (const markup of [ok, html({}, lots, undefined, 10)]) expect(markup).not.toMatch(/bg-(ok|warn|crit)/);
    const low = html({}, lots, undefined, 10);
    expect(low).toContain("text-warn");
    expect(low).toContain("ใกล้หมด");
    const out = html({}, [], undefined, 0);
    expect(out).toContain("text-crit");
    expect(out).toContain("หมดสต๊อก");
  });
  it("shows the system quantity and offers one tap for a match", () => {
    expect(html({})).toContain("ในระบบ 10 กล่อง");
    expect(html({})).toContain(">ตรง<");
    expect(html({})).toContain('type="text"');
  });
  it("shows the three reasons and the lot picker on a shortage only", () => {
    const short = html({ text: "8" });
    for (const reason of ["หยิบไปไม่ได้บันทึก", "หมดอายุ/เสีย", "รับหรือนับผิด"]) expect(short).toContain(reason);
    expect(short).not.toContain("หักจาก");
    expect(html({ text: "8", reason: "COUNT_ERROR" })).toContain("หักจาก Lot L1 (2)");
    expect(html({ text: "10" })).not.toContain("หยิบไปไม่ได้บันทึก");
  });
  it("lets each lot's amount be typed on a shortage, and says what is missing", () => {
    const split = html({ text: "7", reason: "COUNT_ERROR", cuts: { "1": "1", "2": "1" } });
    expect(split).toContain("หักจากแต่ละ Lot");
    expect(split).toContain("หักจาก Lot L1 GLUCOSE");
    expect(split).toContain("ยังต้องหักอีก 1 กล่อง");
    expect(html({ text: "5", reason: "COUNT_ERROR", cuts: { "1": "5", "2": "0" } })).toContain("ใส่เกินจำนวนที่ Lot นั้นมี");
    expect(html({ text: "7", reason: "COUNT_ERROR", cuts: { "1": "1", "2": "2" } })).not.toContain("role=\"alert\"");
    expect(html({ text: "7" })).not.toContain("หักจากแต่ละ Lot");
    expect(html({ text: "12" })).not.toContain("หักจากแต่ละ Lot");
  });
  it("offers a lot but no reason on a surplus", () => {
    expect(html({ text: "12" })).toContain("เพิ่มเข้า");
    expect(html({ text: "12" })).not.toContain("หมดอายุ/เสีย");
  });
  it("empties a number that was typed against older stock", () => {
    const stale = html({ text: "8", seen: [{ inventoryId: 1, qty: 9 }] });
    expect(stale).toContain("ยอดเปลี่ยน ให้นับใหม่");
    expect(stale).toContain('value=""');
  });
  it("explains a bad entry, a reagent without lots and a changed stock", () => {
    expect(html({ text: "2.5" })).toContain("ใส่ได้เฉพาะจำนวนเต็ม");
    expect(html({ text: "1" }, [])).toContain("รับเข้า");
    expect(html({}, lots, "ยอดเปลี่ยน ให้นับใหม่")).toContain("ยอดเปลี่ยน ให้นับใหม่");
  });
});

describe("CentralCountRow surplus", () => {
  it("offers per-lot boxes and a new lot button", () => {
    const over = html({ text: "12" });
    expect(over).toContain("ใส่เข้า Lot L1 GLUCOSE");
    expect(over).toContain("เพิ่ม Lot ใหม่");
    expect(html({ text: "1" }, [])).toContain("เพิ่ม Lot ใหม่");
  });
  it("shows the new lot fields and warns on an expired one", () => {
    const draft = { ...emptyDraft(), text: "12", newLots: [{ lotNo: "N1", expDate: "2026-01-01", qty: "2" }] };
    const markup = renderToStaticMarkup(<CentralCountRow itemId="R1" name="GLUCOSE" unit="กล่อง" minThreshold={2} lots={lots} draft={draft} result={evaluateRow("R1", lots, draft, "2026-12-24")} today="2026-12-24" age="" onChange={() => undefined} />);
    for (const label of ["เลข Lot ใหม่", "วันหมดอายุ Lot ใหม่", "จำนวน Lot ใหม่"]) expect(markup).toContain(label);
    expect(markup).toContain("หมดอายุแล้ว");
  });
});

describe("CentralCountRow summary line", () => {
  it("includes new lots next to existing ones", () => {
    expect(html({ text: "15", cuts: { "2": "2" }, newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: "3" }] })).toContain("เพิ่มเข้า Lot L2 (2), Lot ใหม่ N1 (3)");
    expect(html({ text: "12", newLots: [{ lotNo: "N1", expDate: "2027-12-31", qty: "2" }] })).toContain("เพิ่มเข้า Lot ใหม่ N1 (2)");
  });
});
